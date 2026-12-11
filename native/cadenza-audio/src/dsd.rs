// DSD (1-bit audio at 2.8224 MHz and up) from DSF and DSDIFF (.dff) files. Every path reads it as PCM through a
// two-stage decimating filter (the standard output, analysis, Hi-Fi on a device without DoP); a DAC that takes DoP can
// be sent the bits themselves instead, sixteen to a 24-bit word (the player stamps the DoP markers as it writes).
//
// PCM: 88.2 kHz (96 kHz for the 48 kHz family), passband flat to 24 kHz, everything above the new Nyquist down at least
// 100 dB — DSD's noise shaping puts most of its noise just above the audio band, and none of it may fold back. Stage A
// takes 8 bits to one value with a 128-tap FIR evaluated a byte at a time through lookup tables; stage B is an ordinary
// FIR decimator to the final rate. Both are linear phase, and their delay is taken out, so frame n is the music at
// n / rate seconds (seeking and gapless joins stay exact). DSD's 0 dB is ±1, so SACD material peaks near -6 dBFS.
use std::io::{Read, Seek, SeekFrom};

use symphonia::core::io::MediaSource;

/// A byte of DSD silence: equal ones and zeros (the idle pattern DACs and SACD encoders use).
pub const IDLE: u8 = 0x69;
const TAPS_A: usize = 128;
const ATTEN_DB: f64 = 100.0;
const PASS_HZ: f64 = 24_000.0;

#[derive(Clone, Copy, Debug, PartialEq)]
enum Kind {
    /// blocks of `block` bytes per channel, one channel after another; `lsb`: the first bit is the low one
    Dsf { block: usize, lsb: bool },
    /// a byte per channel, interleaved, first bit the high one
    Dff,
}

#[derive(Clone, Debug)]
pub struct DsdFile {
    /// bits per second per channel
    pub rate: u32,
    pub ch: usize,
    /// bits per channel
    pub samples: u64,
    data: u64,
    kind: Kind,
}

impl DsdFile {
    /// "DSD64" and so on: the rate as a multiple of 44.1 kHz (48 kHz for that family)
    pub fn name(&self) -> String {
        let base = if self.rate % 44_100 == 0 { 44_100 } else { 48_000 };
        format!("DSD{}", self.rate / base)
    }
    pub fn container(&self) -> &'static str {
        match self.kind {
            Kind::Dsf { .. } => "dsf",
            Kind::Dff => "dff",
        }
    }
    /// the PCM rate it is read at
    pub fn pcm_rate(&self) -> u32 {
        if self.rate % 44_100 == 0 { 88_200 } else { 96_000 }
    }
    /// the rate of its DoP words
    pub fn dop_rate(&self) -> u32 {
        self.rate / 16
    }
    fn bytes(&self) -> u64 {
        self.samples.div_ceil(8)
    }
}

/// A DSD file, by its extension.
pub fn is_dsd(path: &str) -> bool {
    let ext = std::path::Path::new(path).extension().and_then(|e| e.to_str()).map(|e| e.to_ascii_lowercase());
    matches!(ext.as_deref(), Some("dsf") | Some("dff"))
}

fn u32le(b: &[u8]) -> u32 {
    u32::from_le_bytes(b[..4].try_into().unwrap())
}
fn u64le(b: &[u8]) -> u64 {
    u64::from_le_bytes(b[..8].try_into().unwrap())
}
fn u64be(b: &[u8]) -> u64 {
    u64::from_be_bytes(b[..8].try_into().unwrap())
}

fn check(rate: u32, ch: usize, samples: u64) -> Result<(), String> {
    let base = if rate % 44_100 == 0 { 44_100 } else if rate % 48_000 == 0 { 48_000 } else { 0 };
    // (DSD64 to DSD512; one to six channels as SACD has)
    if base == 0 || !(64..=512).contains(&(rate / base)) || !(rate / base).is_power_of_two() {
        return Err(format!("unsupported DSD rate {rate}"));
    }
    if !(1..=6).contains(&ch) {
        return Err(format!("unsupported DSD channel count {ch}"));
    }
    if samples == 0 {
        return Err("empty DSD stream".into());
    }
    Ok(())
}

/// Read a DSF or DSDIFF header.
pub fn probe(src: &mut dyn MediaSource) -> Result<DsdFile, String> {
    let io = |e: std::io::Error| format!("DSD read: {e}");
    src.seek(SeekFrom::Start(0)).map_err(io)?;
    let mut head = [0u8; 16];
    src.read_exact(&mut head).map_err(io)?;
    if &head[..4] == b"DSD " {
        // DSD chunk (28 bytes), then "fmt " (52), then "data"
        let fmt_at = u64le(&head[4..12]);
        src.seek(SeekFrom::Start(fmt_at)).map_err(io)?;
        let mut f = [0u8; 52];
        src.read_exact(&mut f).map_err(io)?;
        if &f[..4] != b"fmt " || u32le(&f[16..]) != 0 {
            return Err("not a raw DSD stream (DSF)".into());
        }
        let size = u64le(&f[4..12]);
        let ch = u32le(&f[24..]) as usize;
        let rate = u32le(&f[28..]);
        let bits = u32le(&f[32..]);
        let samples = u64le(&f[36..]);
        let block = u32le(&f[44..]) as usize;
        if !(bits == 1 || bits == 8) || block == 0 || block > 1 << 20 {
            return Err("unsupported DSF layout".into());
        }
        let data_at = fmt_at + size;
        src.seek(SeekFrom::Start(data_at)).map_err(io)?;
        let mut d = [0u8; 12];
        src.read_exact(&mut d).map_err(io)?;
        if &d[..4] != b"data" {
            return Err("DSF data chunk missing".into());
        }
        check(rate, ch, samples)?;
        return Ok(DsdFile { rate, ch, samples, data: data_at + 12, kind: Kind::Dsf { block, lsb: bits == 1 } });
    }
    if &head[..4] == b"FRM8" && &head[12..16] == b"DSD " {
        let end = 12 + u64be(&head[4..12]);
        let (mut rate, mut ch, mut data) = (0u32, 0usize, None::<(u64, u64)>);
        let mut at = 16u64;
        while at + 12 <= end {
            src.seek(SeekFrom::Start(at)).map_err(io)?;
            let mut c = [0u8; 12];
            src.read_exact(&mut c).map_err(io)?;
            let size = u64be(&c[4..12]);
            let body = at + 12;
            match &c[..4] {
                b"PROP" => {
                    // "SND " and its own local chunks
                    let mut p = body + 4;
                    while p + 12 <= body + size {
                        src.seek(SeekFrom::Start(p)).map_err(io)?;
                        let mut s = [0u8; 12];
                        src.read_exact(&mut s).map_err(io)?;
                        let n = u64be(&s[4..12]);
                        let mut v = [0u8; 4];
                        match &s[..4] {
                            b"FS  " => {
                                src.read_exact(&mut v).map_err(io)?;
                                rate = u32::from_be_bytes(v);
                            }
                            b"CHNL" => {
                                src.read_exact(&mut v[..2]).map_err(io)?;
                                ch = u16::from_be_bytes([v[0], v[1]]) as usize;
                            }
                            b"CMPR" => {
                                src.read_exact(&mut v).map_err(io)?;
                                if &v != b"DSD " {
                                    return Err("compressed (DST) DSDIFF is not supported".into());
                                }
                            }
                            _ => {}
                        }
                        p += 12 + n + (n & 1);
                    }
                }
                b"DSD " => data = Some((body, size)),
                b"DST " => return Err("compressed (DST) DSDIFF is not supported".into()),
                _ => {}
            }
            at = body + size + (size & 1);
        }
        let (body, size) = data.ok_or("DSDIFF sound data missing")?;
        if ch == 0 {
            return Err("DSDIFF channel count missing".into());
        }
        let samples = size / ch as u64 * 8;
        check(rate, ch, samples)?;
        return Ok(DsdFile { rate, ch, samples, data: body, kind: Kind::Dff });
    }
    Err("not a DSD file".into())
}

/// Kaiser-windowed sinc lowpass of `n` taps, cutoff `fc` in cycles per sample, unity gain at DC.
fn lowpass(n: usize, fc: f64, beta: f64) -> Vec<f64> {
    let i0 = |x: f64| {
        // the modified Bessel function of the first kind, order 0 (its series converges fast for these sizes)
        let (mut sum, mut term, mut k) = (1.0, 1.0, 1.0);
        while term > 1e-12 * sum {
            term *= (x / (2.0 * k)).powi(2);
            sum += term;
            k += 1.0;
        }
        sum
    };
    let mid = (n - 1) as f64 / 2.0;
    let mut h: Vec<f64> = (0..n)
        .map(|i| {
            let t = i as f64 - mid;
            let sinc = if t == 0.0 { 2.0 * fc } else { (2.0 * std::f64::consts::PI * fc * t).sin() / (std::f64::consts::PI * t) };
            let r = (2.0 * i as f64 / (n - 1) as f64 - 1.0).clamp(-1.0, 1.0);
            sinc * i0(beta * (1.0 - r * r).sqrt()) / i0(beta)
        })
        .collect();
    let sum: f64 = h.iter().sum();
    for x in &mut h {
        *x /= sum;
    }
    h
}

/// The two-stage decimator for one stream: DSD bytes (first bit high) in, PCM out.
struct Decimator {
    /// stage A: a table per byte of its window, newest byte first
    tables: Vec<[f32; 256]>,
    /// stage B (symmetric: the same read either way)
    taps: Vec<f32>,
    /// stage A values per stage B value
    m: usize,
    /// per channel: stage A's last bytes (a ring) and stage B's history (written twice, so a window is one slice)
    rings: Vec<[u8; TAPS_A / 8]>,
    hist: Vec<Vec<f32>>,
    /// the next write position in the rings and histories
    at_a: usize,
    at_b: usize,
}

impl Decimator {
    fn new(file: &DsdFile) -> Decimator {
        let beta = 0.1102 * (ATTEN_DB - 8.7);
        let r1 = file.rate as f64 / 8.0;
        let out = file.pcm_rate() as f64;
        // stage A: flat well past the audio band; its images (around multiples of r1) gone before stage B's band
        let a = lowpass(TAPS_A, 0.3 / 8.0, beta);
        let mut tables = vec![[0f32; 256]; TAPS_A / 8];
        for (i, table) in tables.iter_mut().enumerate() {
            for (v, slot) in table.iter_mut().enumerate() {
                // bit t of the byte (t = 0 the high, earliest bit) is tap 8i + 7 - t, counted back from the newest bit
                let mut s = 0.0;
                for t in 0..8 {
                    let bit = (v >> (7 - t)) & 1;
                    s += a[8 * i + 7 - t] * if bit == 1 { 1.0 } else { -1.0 };
                }
                *slot = s as f32;
            }
        }
        // stage B: flat to 24 kHz, at least 100 dB down from the output's Nyquist on
        let width = (out / 2.0 - PASS_HZ) / r1;
        let m = (r1 / out).round() as usize;
        let least = ((ATTEN_DB - 8.0) / (2.285 * 2.0 * std::f64::consts::PI * width)).ceil() as usize + 1;
        // odd, and long enough that stage A's 8 bytes and stage B's centre add up to whole frames: then frame k stands
        // for byte k m exactly (to stage A's half bit)
        let half = ((TAPS_A / 16 + (least - 1) / 2).div_ceil(m)) * m - TAPS_A / 16;
        let fc = (PASS_HZ + out / 2.0) / 2.0 / r1;
        let taps: Vec<f32> = lowpass(2 * half + 1, fc, beta).iter().map(|&x| x as f32).collect();
        let ch = file.ch;
        let len = taps.len();
        Decimator { tables, taps, m, rings: vec![[IDLE; TAPS_A / 8]; ch], hist: vec![vec![0.0; 2 * len]; ch], at_a: 0, at_b: 0 }
    }
    /// Frames between the one a window's newest byte falls in and the one its centre stands for: stage A's centre is
    /// 63.5 bits (8 bytes from the start of the newest) back, stage B's (taps - 1) / 2 values.
    fn delay(&self) -> u64 {
        ((TAPS_A / 16 + (self.taps.len() - 1) / 2) / self.m) as u64
    }
    fn reset(&mut self) {
        for r in &mut self.rings {
            r.fill(IDLE);
        }
        for h in &mut self.hist {
            h.fill(0.0);
        }
        self.at_a = 0;
        self.at_b = 0;
    }
    /// Take one byte per channel (`bytes[c]`) through stage A into stage B's history.
    #[inline]
    fn push(&mut self, bytes: &[u8]) {
        let w = TAPS_A / 8;
        let len = self.taps.len();
        for (c, &byte) in bytes.iter().enumerate() {
            let ring = &mut self.rings[c];
            ring[self.at_a] = byte;
            let mut v = 0f32;
            for (i, table) in self.tables.iter().enumerate() {
                v += table[ring[(self.at_a + w - i) % w] as usize];
            }
            let h = &mut self.hist[c];
            h[self.at_b] = v;
            h[self.at_b + len] = v;
        }
        self.at_a = (self.at_a + 1) % w;
        self.at_b = (self.at_b + 1) % len;
    }
    /// The PCM frame from the histories as they stand (the newest value written last).
    #[inline]
    fn frame(&self, out: &mut [f32]) {
        let len = self.taps.len();
        // newest value at at_b - 1: the window [at_b, at_b + len) of the doubled history runs oldest to newest
        for (c, h) in self.hist.iter().enumerate() {
            let window = &h[self.at_b..self.at_b + len];
            out[c] = window.iter().zip(&self.taps).map(|(x, t)| x * t).sum();
        }
    }
}

/// A DSD stream read as PCM or as DoP words. Frames are left-justified i32 in the decoder's convention.
pub struct Dsd {
    src: Box<dyn MediaSource>,
    pub file: DsdFile,
    dop: bool,
    dec: Decimator,
    /// the next byte (per channel) to read
    at: u64,
    /// the next frame due, and the first one wanted (earlier ones only warm the filters after a seek)
    next: u64,
    from: u64,
    raw: Vec<u8>,
    chans: Vec<Vec<u8>>,
    frame: Vec<f32>,
    bytes: Vec<u8>,
}

/// bytes read at a time, per channel (a DSF block)
const CHUNK: usize = 4096;

impl Dsd {
    pub fn open(mut src: Box<dyn MediaSource>) -> Result<Dsd, String> {
        let file = probe(src.as_mut())?;
        let dec = Decimator::new(&file);
        let ch = file.ch;
        let mut d = Dsd { src, file, dop: false, dec, at: 0, next: 0, from: 0, raw: Vec::new(), chans: vec![Vec::new(); ch], frame: vec![0.0; ch], bytes: vec![0; ch] };
        d.seek(0)?;
        Ok(d)
    }
    /// Read as DoP words (at dop_rate) instead of PCM, from frame 0.
    pub fn set_dop(&mut self, dop: bool) -> Result<(), String> {
        self.dop = dop;
        self.seek(0)
    }
    pub fn rate(&self) -> u32 {
        if self.dop { self.file.dop_rate() } else { self.file.pcm_rate() }
    }
    /// frames in the whole stream
    pub fn frames(&self) -> u64 {
        if self.dop { self.file.samples / 16 } else { self.file.samples / (8 * self.dec.m as u64) }
    }
    /// Go to frame `n`.
    pub fn seek(&mut self, n: u64) -> Result<(), String> {
        let n = n.min(self.frames());
        self.from = n;
        if self.dop {
            self.at = n * 2;
            self.next = n;
            return Ok(());
        }
        // start early enough that both filters are full of real music by frame n
        let m = self.dec.m as u64;
        let warm = (TAPS_A / 8 + self.dec.taps.len()) as u64 + m;
        let first = ((n + self.dec.delay()) * m).saturating_sub(warm) / m * m;
        self.dec.reset();
        self.at = first;
        self.next = n;
        Ok(())
    }
    /// Bytes `[first, first + n)` of every channel into `chans`, first bit high; idle past the end.
    fn read_bytes(&mut self, first: u64, n: usize) -> Result<(), String> {
        let io = |e: std::io::Error| format!("DSD read: {e}");
        let ch = self.file.ch;
        let total = self.file.bytes();
        for c in &mut self.chans {
            c.clear();
            c.resize(n, IDLE);
        }
        let real = total.saturating_sub(first).min(n as u64) as usize;
        if real == 0 {
            return Ok(());
        }
        match self.file.kind {
            Kind::Dff => {
                self.raw.resize(real * ch, 0);
                self.src.seek(SeekFrom::Start(self.file.data + first * ch as u64)).map_err(io)?;
                self.src.read_exact(&mut self.raw).map_err(io)?;
                for (i, frame) in self.raw.chunks_exact(ch).enumerate() {
                    for (c, &b) in frame.iter().enumerate() {
                        self.chans[c][i] = b;
                    }
                }
            }
            Kind::Dsf { block, lsb } => {
                let mut done = 0usize;
                while done < real {
                    let byte = first + done as u64;
                    let (index, within) = (byte / block as u64, (byte % block as u64) as usize);
                    let take = (block - within).min(real - done);
                    for c in 0..ch {
                        let at = self.file.data + (index * ch as u64 + c as u64) * block as u64 + within as u64;
                        self.src.seek(SeekFrom::Start(at)).map_err(io)?;
                        self.src.read_exact(&mut self.chans[c][done..done + take]).map_err(io)?;
                    }
                    done += take;
                }
                if lsb {
                    for c in &mut self.chans {
                        for b in &mut c[..real] {
                            *b = b.reverse_bits();
                        }
                    }
                }
            }
        }
        Ok(())
    }
    /// The next frames into `out` (interleaved); 0 at the end.
    pub fn read(&mut self, out: &mut Vec<i32>) -> Result<usize, String> {
        out.clear();
        let total = self.frames();
        if self.next >= total {
            return Ok(0);
        }
        let ch = self.file.ch;
        if self.dop {
            let n = ((total - self.next) as usize).min(CHUNK / 2);
            self.read_bytes(self.at, n * 2)?;
            for i in 0..n {
                for c in 0..ch {
                    let (a, b) = (self.chans[c][2 * i], self.chans[c][2 * i + 1]);
                    out.push(((a as i32) << 16) | ((b as i32) << 8));
                }
            }
            self.at += n as u64 * 2;
            self.next += n as u64;
            return Ok(n);
        }
        let m = self.dec.m as u64;
        let delay = self.dec.delay();
        let mut produced = 0;
        while produced == 0 {
            let first = self.at;
            self.read_bytes(first, CHUNK)?;
            for i in 0..CHUNK {
                for c in 0..ch {
                    self.bytes[c] = self.chans[c][i];
                }
                self.dec.push(&self.bytes);
                let byte = first + i as u64;
                if (byte + 1) % m != 0 {
                    continue;
                }
                // a frame is due after every m-th byte: the one its window's centre stands for
                let Some(k) = ((byte + 1) / m).checked_sub(delay) else { continue };
                if k < self.from || k >= total {
                    continue;
                }
                self.dec.frame(&mut self.frame);
                for &v in &self.frame {
                    out.push((v as f64 * 2_147_483_648.0).round().clamp(i32::MIN as f64, i32::MAX as f64) as i32);
                }
                produced += 1;
                self.next = k + 1;
            }
            self.at += CHUNK as u64;
            if self.next >= total {
                break;
            }
        }
        Ok(produced)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    /// A second-order delta-sigma modulator: a sine at `amp` (of full scale) as `n` DSD bits, first bit high.
    fn modulate(rate: u32, hz: f64, amp: f64, n: usize) -> Vec<u8> {
        let (mut i1, mut i2, mut y) = (0.0f64, 0.0f64, 0.0f64);
        let mut out = vec![0u8; n / 8];
        for k in 0..n {
            let x = amp * (2.0 * std::f64::consts::PI * hz * k as f64 / rate as f64).sin();
            i1 += x - y;
            i2 += i1 - y;
            y = if i2 >= 0.0 { 1.0 } else { -1.0 };
            if y > 0.0 {
                out[k / 8] |= 0x80 >> (k % 8);
            }
        }
        out
    }

    /// A stereo DSF file of the two channels' bytes (first bit high in `chans`; stored LSB first as DSF usually is).
    fn dsf(rate: u32, chans: &[Vec<u8>]) -> Vec<u8> {
        let block = 4096usize;
        let bytes = chans[0].len();
        let blocks = bytes.div_ceil(block);
        let mut data = vec![0u8; blocks * block * chans.len()];
        for (c, ch) in chans.iter().enumerate() {
            for (i, &b) in ch.iter().enumerate() {
                data[(i / block * chans.len() + c) * block + i % block] = b.reverse_bits();
            }
        }
        let mut f = Vec::new();
        f.extend_from_slice(b"DSD ");
        f.extend_from_slice(&28u64.to_le_bytes());
        f.extend_from_slice(&((28 + 52 + 12 + data.len()) as u64).to_le_bytes());
        f.extend_from_slice(&0u64.to_le_bytes());
        f.extend_from_slice(b"fmt ");
        f.extend_from_slice(&52u64.to_le_bytes());
        for v in [1u32, 0, 2, chans.len() as u32, rate, 1] {
            f.extend_from_slice(&v.to_le_bytes());
        }
        f.extend_from_slice(&((bytes * 8) as u64).to_le_bytes());
        f.extend_from_slice(&(block as u32).to_le_bytes());
        f.extend_from_slice(&0u32.to_le_bytes());
        f.extend_from_slice(b"data");
        f.extend_from_slice(&((12 + data.len()) as u64).to_le_bytes());
        f.extend_from_slice(&data);
        f
    }

    fn open(bytes: Vec<u8>) -> Dsd {
        Dsd::open(Box::new(Cursor::new(bytes))).unwrap()
    }

    fn read_all(d: &mut Dsd) -> Vec<i32> {
        let (mut all, mut buf) = (Vec::new(), Vec::new());
        while d.read(&mut buf).unwrap() > 0 {
            all.extend_from_slice(&buf);
        }
        all
    }

    /// The amplitude of `hz` in one channel, and what is left once it is taken out (in dB below it).
    fn tone(x: &[f64], rate: f64, hz: f64) -> (f64, f64) {
        let w = 2.0 * std::f64::consts::PI * hz / rate;
        let (mut s, mut c) = (0.0, 0.0);
        for (i, v) in x.iter().enumerate() {
            s += v * (w * i as f64).sin();
            c += v * (w * i as f64).cos();
        }
        let (s, c) = (2.0 * s / x.len() as f64, 2.0 * c / x.len() as f64);
        let amp = (s * s + c * c).sqrt();
        let rest: f64 = x.iter().enumerate().map(|(i, v)| (v - s * (w * i as f64).sin() - c * (w * i as f64).cos()).powi(2)).sum::<f64>() / x.len() as f64;
        (amp, 10.0 * (rest / (amp * amp / 2.0)).log10())
    }

    #[test]
    fn dsf_reads_as_pcm_with_the_tone_kept_and_the_noise_gone() {
        let rate = 2_822_400;
        let left = modulate(rate, 1000.0, 0.5, rate as usize);
        let right = modulate(rate, 3000.0, 0.25, rate as usize);
        let mut d = open(dsf(rate, &[left, right]));
        assert_eq!(d.file.name(), "DSD64");
        assert_eq!(d.rate(), 88_200);
        assert_eq!(d.frames(), 88_200);
        let pcm = read_all(&mut d);
        assert_eq!(pcm.len(), 88_200 * 2);
        // the middle half second: well clear of the edges
        let ch = |c: usize| -> Vec<f64> { pcm.chunks_exact(2).skip(22_050).take(44_100).map(|f| f[c] as f64 / 2_147_483_648.0).collect() };
        let (a, rest) = tone(&ch(0), 88_200.0, 1000.0);
        assert!((a - 0.5).abs() < 0.005, "left 1 kHz at {a}");
        assert!(rest < -60.0, "left noise {rest} dB");
        let (b, rest) = tone(&ch(1), 88_200.0, 3000.0);
        assert!((b - 0.25).abs() < 0.0025, "right 3 kHz at {b}");
        assert!(rest < -55.0, "right noise {rest} dB");
    }

    #[test]
    fn pcm_is_on_time_and_a_seek_lands_on_the_same_samples() {
        let rate = 2_822_400;
        let left = modulate(rate, 1000.0, 0.5, rate as usize / 2);
        let mut d = open(dsf(rate, &[left.clone(), left]));
        let all = read_all(&mut d);
        // no delay: frame n is the tone at n / 88200 s (sin phase 0 at the start)
        let at = |n: usize| all[n * 2] as f64 / 2_147_483_648.0;
        for n in [8_820usize, 13_000, 20_000] {
            let want = 0.5 * (2.0 * std::f64::consts::PI * 1000.0 * n as f64 / 88_200.0).sin();
            assert!((at(n) - want).abs() < 0.01, "frame {n}: {} against {want}", at(n));
        }
        d.seek(13_000).unwrap();
        let mut buf = Vec::new();
        d.read(&mut buf).unwrap();
        for i in 0..64 {
            assert_eq!(buf[i * 2], all[(13_000 + i) * 2], "frame {}", 13_000 + i);
        }
    }

    #[test]
    fn dop_words_carry_the_bits_in_order() {
        let rate = 2_822_400;
        let left: Vec<u8> = (0..8192u32).map(|i| i as u8).collect();
        let right: Vec<u8> = (0..8192u32).map(|i| !(i as u8)).collect();
        let mut d = open(dsf(rate, &[left, right]));
        d.set_dop(true).unwrap();
        assert_eq!(d.rate(), 176_400);
        let w = read_all(&mut d);
        assert_eq!(w.len(), 4096 * 2);
        // frame 1: left bytes 2 and 3, right their complements; marker byte left for the player, low byte 0
        assert_eq!(w[2], (2 << 16) | (3 << 8));
        assert_eq!(w[3], (0xFD << 16) | (0xFC << 8));
        d.seek(100).unwrap();
        let mut buf = Vec::new();
        d.read(&mut buf).unwrap();
        assert_eq!(buf[0], (200 << 16) | (201 << 8));
    }

    #[test]
    fn dff_reads_like_dsf() {
        let rate = 2_822_400;
        let left = modulate(rate, 1000.0, 0.5, rate as usize / 4);
        let right = modulate(rate, 500.0, 0.5, rate as usize / 4);
        let mut sound = Vec::new();
        for i in 0..left.len() {
            sound.push(left[i]);
            sound.push(right[i]);
        }
        let chunk = |id: &[u8], body: &[u8]| -> Vec<u8> {
            let mut c = id.to_vec();
            c.extend_from_slice(&(body.len() as u64).to_be_bytes());
            c.extend_from_slice(body);
            if body.len() % 2 == 1 {
                c.push(0);
            }
            c
        };
        let mut prop = b"SND ".to_vec();
        prop.extend(chunk(b"FS  ", &rate.to_be_bytes()));
        let mut chnl = 2u16.to_be_bytes().to_vec();
        chnl.extend_from_slice(b"SLFTSRGT");
        prop.extend(chunk(b"CHNL", &chnl));
        prop.extend(chunk(b"CMPR", b"DSD \x14not compressed\x00"));
        let mut body = b"DSD ".to_vec();
        body.extend(chunk(b"FVER", &0x0105_0000u32.to_be_bytes()));
        body.extend(chunk(b"PROP", &prop));
        body.extend(chunk(b"DSD ", &sound));
        let file = chunk(b"FRM8", &body);
        let mut a = open(file);
        let mut b = open(dsf(rate, &[left.clone(), right.clone()]));
        assert_eq!(a.frames(), b.frames());
        assert_eq!(read_all(&mut a), read_all(&mut b));
    }

    #[test]
    fn dst_and_other_files_are_refused() {
        assert!(Dsd::open(Box::new(Cursor::new(b"RIFF....WAVEfmt ".to_vec()))).is_err());
    }
}
