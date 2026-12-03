// A song's file as the decoders read it. Most files are whole on disk and read as they are. An online song that is still
// arriving is a file of its full length, filled in as its pieces come, with a map of what has arrived beside it
// (`<file>.ranges`, written by the desktop's downloader, electron/online-stream.cjs). A read of a piece not there yet
// waits for it, and says where it is waiting (`<file>.want-<pid>`) so the downloader fetches that piece next: playback,
// the Hi-Fi output and the rhythm analysis all read a song while it arrives, each from where it needs.
//
// The map: `CDR1 <length> <state> <count> <start> <end>… <count>`, one line. State `o` is still arriving, `d` whole and
// `e` failed. The repeated count at the end tells a whole map from one caught while it is being written (read again).
// With no map beside it, a file is whole (the downloader removes the map once the file is complete).
use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use symphonia::core::io::MediaSource;

/** how often a waiting read looks at the map again */
const POLL: Duration = Duration::from_millis(40);
/** how long a read waits with nothing new arriving before it gives up (the downloader renews its address and retries
 *  well within this) */
const STALL: Duration = Duration::from_secs(60);

#[derive(Clone, Debug, PartialEq)]
pub enum State {
    Open,
    Done,
    Failed,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Map {
    pub len: u64,
    pub state: State,
    /** arrived pieces, [start, end) */
    pub ranges: Vec<(u64, u64)>,
}

pub fn ranges_path(file: &Path) -> PathBuf {
    let mut p = file.as_os_str().to_owned();
    p.push(".ranges");
    PathBuf::from(p)
}

/** a map as written, or None when it is not a whole one */
pub fn parse_map(text: &str) -> Option<Map> {
    let mut it = text.split_ascii_whitespace();
    if it.next()? != "CDR1" {
        return None;
    }
    let len: u64 = it.next()?.parse().ok()?;
    let state = match it.next()? {
        "o" => State::Open,
        "d" => State::Done,
        "e" => State::Failed,
        _ => return None,
    };
    let n: usize = it.next()?.parse().ok()?;
    let mut ranges = Vec::with_capacity(n);
    for _ in 0..n {
        let s: u64 = it.next()?.parse().ok()?;
        let e: u64 = it.next()?.parse().ok()?;
        if s > e || e > len {
            return None;
        }
        ranges.push((s, e));
    }
    let tail: usize = it.next()?.parse().ok()?;
    if tail != n || it.next().is_some() {
        return None;
    }
    Some(Map { len, state, ranges })
}

/** whether a song's file is still arriving (a map beside it) */
pub fn arriving(path: &str) -> bool {
    ranges_path(Path::new(path)).exists()
}

/** Open a song's file: as it is when whole, or as one still arriving. */
pub fn open(path: &str) -> io::Result<Box<dyn MediaSource>> {
    let file = File::open(path)?;
    let map = ranges_path(Path::new(path));
    match std::fs::read_to_string(&map) {
        Ok(text) => {
            // (a map caught mid-write is read again; one that never reads whole is taken as no map)
            let mut parsed = parse_map(&text);
            for _ in 0..25 {
                if parsed.is_some() {
                    break;
                }
                std::thread::sleep(POLL);
                match std::fs::read_to_string(&map) {
                    Ok(t) => parsed = parse_map(&t),
                    Err(_) => break,
                }
            }
            match parsed {
                Some(m) if m.state == State::Failed => Err(io::Error::other("stream failed")),
                Some(m) if m.state == State::Open => Ok(Box::new(Arriving::new(file, Path::new(path), m))),
                _ => Ok(Box::new(file)),
            }
        }
        Err(_) => Ok(Box::new(file)),
    }
}

/** a file still arriving */
pub struct Arriving {
    file: File,
    map_path: PathBuf,
    want_path: PathBuf,
    map: Map,
    pos: u64,
    wanting: bool,
}

impl Arriving {
    fn new(file: File, path: &Path, map: Map) -> Self {
        let mut want = path.as_os_str().to_owned();
        want.push(format!(".want-{}", std::process::id()));
        Arriving { file, map_path: ranges_path(path), want_path: PathBuf::from(want), map, pos: 0, wanting: false }
    }
    /** the bytes from `at` on that are there, or None when none are */
    fn ready(&self, at: u64) -> Option<u64> {
        if self.map.state == State::Done {
            return Some(self.map.len.saturating_sub(at));
        }
        self.map.ranges.iter().find(|(s, e)| *s <= at && at < *e).map(|(_, e)| e - at)
    }
    /** read the map again; false when it is gone or failed for good */
    fn refresh(&mut self) -> io::Result<()> {
        match std::fs::read_to_string(&self.map_path) {
            Ok(text) => {
                if let Some(m) = parse_map(&text) {
                    if m.state == State::Failed {
                        return Err(io::Error::other("stream failed"));
                    }
                    self.map = m;
                }
                Ok(())
            }
            // (the map is removed once the file is whole)
            Err(e) if e.kind() == io::ErrorKind::NotFound => {
                self.map.state = State::Done;
                Ok(())
            }
            Err(e) => Err(e),
        }
    }
    fn want(&mut self, at: u64) {
        let _ = std::fs::write(&self.want_path, format!("{at}\n"));
        self.wanting = true;
    }
    fn wanted(&mut self) {
        if self.wanting {
            let _ = std::fs::remove_file(&self.want_path);
            self.wanting = false;
        }
    }
    /** wait until some bytes from `at` on are there; how many */
    fn wait(&mut self, at: u64) -> io::Result<u64> {
        if let Some(n) = self.ready(at) {
            return Ok(n);
        }
        self.refresh()?;
        if let Some(n) = self.ready(at) {
            return Ok(n);
        }
        self.want(at);
        let mut arrived = self.arrived();
        let mut since = Instant::now();
        loop {
            std::thread::sleep(POLL);
            let result = self.refresh();
            if let Err(e) = result {
                self.wanted();
                return Err(e);
            }
            if let Some(n) = self.ready(at) {
                self.wanted();
                return Ok(n);
            }
            let now = self.arrived();
            if now != arrived {
                arrived = now;
                since = Instant::now();
                // (said again: the downloader may have taken up another reader's place meanwhile)
                self.want(at);
            } else if since.elapsed() > STALL {
                self.wanted();
                return Err(io::Error::new(io::ErrorKind::TimedOut, "stream stalled"));
            }
        }
    }
    fn arrived(&self) -> u64 {
        self.map.ranges.iter().map(|(s, e)| e - s).sum()
    }
}

impl Drop for Arriving {
    fn drop(&mut self) {
        self.wanted();
    }
}

impl Read for Arriving {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if buf.is_empty() || self.pos >= self.map.len {
            return Ok(0);
        }
        let n = self.wait(self.pos)?.min(buf.len() as u64) as usize;
        self.file.seek(SeekFrom::Start(self.pos))?;
        let got = self.file.read(&mut buf[..n])?;
        self.pos += got as u64;
        Ok(got)
    }
}

impl Seek for Arriving {
    fn seek(&mut self, to: SeekFrom) -> io::Result<u64> {
        let next = match to {
            SeekFrom::Start(n) => n as i128,
            SeekFrom::End(d) => self.map.len as i128 + d as i128,
            SeekFrom::Current(d) => self.pos as i128 + d as i128,
        };
        if next < 0 {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "seek before start"));
        }
        self.pos = next as u64;
        Ok(self.pos)
    }
}

impl MediaSource for Arriving {
    fn is_seekable(&self) -> bool {
        true
    }
    fn byte_len(&self) -> Option<u64> {
        Some(self.map.len)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn map_text(len: u64, state: &str, ranges: &[(u64, u64)]) -> String {
        let mut s = format!("CDR1 {len} {state} {}", ranges.len());
        for (a, b) in ranges {
            s += &format!(" {a} {b}");
        }
        s + &format!(" {}\n", ranges.len())
    }

    #[test]
    fn reads_whole_and_torn_maps() {
        let m = parse_map(&map_text(100, "o", &[(0, 10), (40, 60)])).unwrap();
        assert_eq!(m.ranges, vec![(0, 10), (40, 60)]);
        assert_eq!(m.state, State::Open);
        assert!(parse_map("CDR1 100 o 2 0 10 40").is_none());
        assert!(parse_map("CDR1 100 o 1 0 200 1").is_none());
        assert!(parse_map("").is_none());
    }

    #[test]
    fn waits_for_what_has_not_arrived_and_says_where() {
        let dir = std::env::temp_dir().join(format!("cadenza-source-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("song.mp3");
        let data: Vec<u8> = (0..200u32).map(|i| i as u8).collect();
        // the file at its full length, only its first 50 bytes there
        let mut f = File::create(&file).unwrap();
        f.write_all(&data[..50]).unwrap();
        f.set_len(200).unwrap();
        drop(f);
        let ranges = ranges_path(&file);
        std::fs::write(&ranges, map_text(200, "o", &[(0, 50)])).unwrap();
        let mut src = open(file.to_str().unwrap()).unwrap();
        assert_eq!(src.byte_len(), Some(200));
        let mut head = [0u8; 80];
        // (a read returns what is there)
        assert_eq!(src.read(&mut head).unwrap(), 50);
        src.seek(SeekFrom::Start(120)).unwrap();
        let want = dir.join(format!("song.mp3.want-{}", std::process::id()));
        let writer = {
            let file = file.clone();
            let ranges = ranges.clone();
            let want = want.clone();
            let data = data.clone();
            std::thread::spawn(move || {
                // the reader says where it waits; that piece arrives
                let start = Instant::now();
                while !want.exists() {
                    assert!(start.elapsed() < Duration::from_secs(5));
                    std::thread::sleep(Duration::from_millis(10));
                }
                assert_eq!(std::fs::read_to_string(&want).unwrap().trim(), "120");
                let mut f = std::fs::OpenOptions::new().write(true).open(&file).unwrap();
                f.seek(SeekFrom::Start(100)).unwrap();
                f.write_all(&data[100..200]).unwrap();
                drop(f);
                std::fs::write(&ranges, map_text(200, "o", &[(0, 50), (100, 200)])).unwrap();
            })
        };
        let mut tail = [0u8; 100];
        let n = src.read(&mut tail).unwrap();
        writer.join().unwrap();
        assert_eq!(n, 80);
        assert_eq!(&tail[..n], &data[120..200]);
        assert!(!want.exists(), "the wait is withdrawn once served");
        // the map removed: the file is whole
        std::fs::remove_file(&ranges).unwrap();
        let mut f = File::create(&file).unwrap();
        f.write_all(&data).unwrap();
        drop(f);
        src.seek(SeekFrom::Start(60)).unwrap();
        let mut mid = [0u8; 10];
        assert_eq!(src.read(&mut mid).unwrap(), 10);
        assert_eq!(&mid, &data[60..70]);
        // a failed stream fails its readers
        std::fs::write(&ranges, map_text(200, "e", &[])).unwrap();
        assert!(open(file.to_str().unwrap()).is_err());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
