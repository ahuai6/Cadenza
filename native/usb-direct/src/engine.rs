// A USB DAC driven by the app: the music's PCM in Media3's encodings in, the device's own format out over isochronous
// transfers, bit for bit where the formats allow (16-bit into 16 or wider, 24-bit — also as 32-bit float, which holds
// 24 bits exactly — into 24 or 32). A rate the device lacks is resampled; that and a narrower device are the only ways
// a sample changes.
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;

use rubato::audioadapter_buffers::direct::SequentialSliceOfVecs;
use rubato::audioadapter_buffers::owned::InterleavedOwned;
use rubato::{Fft, FixedSync, Resampler};

use crate::bus::{Bus, Iso};
use crate::uac::{self, Alt, Pacer, Rates, SFmt, Sync as Timing};

/// The input sample encodings, as Media3 hands them over (the app maps its C.ENCODING_* to these).
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Enc {
    S16,
    S24,
    S32,
    F32,
}

impl Enc {
    pub fn from_code(c: i32) -> Option<Enc> {
        Some(match c {
            16 => Enc::S16,
            24 => Enc::S24,
            32 => Enc::S32,
            0x46 => Enc::F32,
            _ => return None,
        })
    }
    fn bytes(self) -> usize {
        match self {
            Enc::S16 => 2,
            Enc::S24 => 3,
            Enc::S32 | Enc::F32 => 4,
        }
    }
    /// the bits that count in it
    fn bits(self) -> u32 {
        match self {
            Enc::S16 => 16,
            Enc::S24 | Enc::F32 => 24,
            Enc::S32 => 32,
        }
    }
    /// one sample, left-justified in i32
    #[inline]
    fn read(self, b: &[u8]) -> i32 {
        match self {
            Enc::S16 => (i16::from_le_bytes([b[0], b[1]]) as i32) << 16,
            Enc::S24 => ((b[0] as i32) << 8) | ((b[1] as i32) << 16) | ((b[2] as i8 as i32) << 24),
            Enc::S32 => i32::from_le_bytes([b[0], b[1], b[2], b[3]]),
            Enc::F32 => to_i32(f32::from_le_bytes([b[0], b[1], b[2], b[3]])),
        }
    }
}

#[inline]
fn to_i32(x: f32) -> i32 {
    // (a 24-bit sample k / 2^23 lands exactly on k << 8)
    (x as f64 * 2_147_483_648.0).round().clamp(i32::MIN as f64, i32::MAX as f64) as i32
}

/// One sample in the device's format.
#[inline]
fn put(fmt: SFmt, v: i32, out: &mut VecDeque<u8>) {
    match fmt {
        SFmt::I16 => out.extend(((v >> 16) as i16).to_le_bytes()),
        SFmt::I24 => out.extend(&(v >> 8).to_le_bytes()[..3]),
        SFmt::I32v24 => out.extend((v & !0xff).to_le_bytes()),
        SFmt::I32 => out.extend(v.to_le_bytes()),
    }
}

/// How long the ring holds (s): enough for the player's writes to come in bursts.
const RING_S: f64 = 0.25;
/// Transfers in flight, and the time each spans (s).
const TRANSFERS: usize = 6;
const TRANSFER_S: f64 = 0.002;

struct Ring {
    buf: VecDeque<u8>,
    cap: usize,
    playing: bool,
    muted: bool,
    /// a flush: frames counted before it do not count after
    gen: u64,
}

struct Shared {
    ring: Mutex<Ring>,
    frame: usize,
    rate: u32,
    played: AtomicU64,
    underruns: AtomicU32,
    stop: AtomicBool,
    failed: Mutex<Option<String>>,
}

struct Stream {
    shared: Arc<Shared>,
    thread: Option<JoinHandle<()>>,
    alt: Alt,
    conv: Conv,
}

/// The input as it comes, to the device's format (resampled where the rate is not the device's).
struct Conv {
    enc: Enc,
    ch: usize,
    fmt: SFmt,
    rs: Option<Resample>,
    /// the volume applied to the samples where the device has none of its own (1: untouched)
    gain: f64,
}

struct Resample {
    fft: Fft<f32>,
    pend: Vec<Vec<f32>>,
    /// device frames per input frame
    ratio: f64,
    /// input frames taken and device frames made since the start (or a flush), and the leading frames of the
    /// resampler's own delay still to drop, so the stream's time is the song's
    taken: u64,
    made: u64,
    skip: usize,
}

impl Resample {
    /// One chunk through: its output into the ring, less the delay still to drop and beyond `most` frames.
    fn run(&mut self, fmt: SFmt, ring: &mut VecDeque<u8>, most: u64) {
        let mut out = InterleavedOwned::new(0.0f32, 2, self.fft.output_frames_max());
        let got = SequentialSliceOfVecs::new(&self.pend[..], 2, RS_CHUNK)
            .ok()
            .and_then(|input| self.fft.process_into_buffer(&input, &mut out, None).ok())
            .map_or(0, |(_, made)| made);
        let data = out.take_data();
        let from = self.skip.min(got);
        self.skip -= from;
        let keep = ((got - from) as u64).min(most.saturating_sub(self.made)) as usize;
        for v in &data[from * 2..(from + keep) * 2] {
            put(fmt, to_i32(*v), ring);
        }
        self.made += keep as u64;
        self.pend[0].clear();
        self.pend[1].clear();
    }
    fn reset(&mut self) {
        self.fft.reset();
        self.pend[0].clear();
        self.pend[1].clear();
        self.taken = 0;
        self.made = 0;
        self.skip = self.fft.output_delay();
    }
}

const RS_CHUNK: usize = 1024;

impl Conv {
    /// Convert whole input frames from `data` into `ring`, as many as fit; the input bytes taken.
    fn push(&mut self, data: &[u8], ring: &mut Ring, frame_out: usize) -> usize {
        let fin = self.enc.bytes() * self.ch;
        let frames = data.len() / fin;
        let room = (ring.cap.saturating_sub(ring.buf.len())) / frame_out;
        // (a resampler holds a chunk back: take input only while its output still fits)
        let take = if self.rs.is_some() {
            if room < 2 * RS_CHUNK { 0 } else { frames.min(RS_CHUNK) }
        } else {
            frames.min(room)
        };
        for f in 0..take {
            let s = &data[f * fin..(f + 1) * fin];
            let b = self.enc.bytes();
            let mut l = self.enc.read(&s[..b]);
            let mut r = if self.ch > 1 { self.enc.read(&s[b..2 * b]) } else { l };
            if self.gain != 1.0 {
                l = (l as f64 * self.gain).round() as i32;
                r = (r as f64 * self.gain).round() as i32;
            }
            match self.rs.as_mut() {
                None => {
                    put(self.fmt, l, &mut ring.buf);
                    put(self.fmt, r, &mut ring.buf);
                }
                Some(rs) => {
                    rs.pend[0].push(l as f32 / 2_147_483_648.0);
                    rs.pend[1].push(r as f32 / 2_147_483_648.0);
                    rs.taken += 1;
                    if rs.pend[0].len() == RS_CHUNK {
                        rs.run(self.fmt, &mut ring.buf, u64::MAX);
                    }
                }
            }
        }
        take * fin
    }
    /// The end of the input: what the resampler still holds, played out to the song's last sample. True when done
    /// (false: no room yet, called again).
    fn drain(&mut self, ring: &mut Ring, frame_out: usize) -> bool {
        let Some(rs) = self.rs.as_mut() else { return true };
        let want = (rs.taken as f64 * rs.ratio).round() as u64;
        while rs.made < want {
            if ring.cap.saturating_sub(ring.buf.len()) / frame_out < 2 * RS_CHUNK {
                return false;
            }
            rs.pend[0].resize(RS_CHUNK, 0.0);
            rs.pend[1].resize(RS_CHUNK, 0.0);
            rs.run(self.fmt, &mut ring.buf, want);
        }
        true
    }
}

/// The DAC: its descriptors, the bus, the stream playing (if any).
pub struct Dac {
    bus: Arc<dyn Bus>,
    pub desc: uac::Device,
    pub high: bool,
    /// each UAC2 clock's rates
    clocks: Vec<(u8, Vec<u32>)>,
    stream: Option<Stream>,
    error: String,
    /// the volume as the samples carry it, kept for the next stream (no hardware volume)
    soft_gain: f64,
    /// the hardware volume's range (1/256 dB), read once
    hw_range: Option<(i16, i16)>,
}

impl Dac {
    pub fn open(bus: Arc<dyn Bus>, raw: &[u8]) -> Result<Dac, String> {
        let desc = uac::parse(raw)?;
        let high = bus.high_speed();
        let mut clocks = Vec::new();
        for a in &desc.alts {
            if let Rates::Clock(id) = a.rates {
                if !clocks.iter().any(|(c, _)| *c == id) {
                    clocks.push((id, clock_rates(bus.as_ref(), desc.control, id)));
                }
            }
        }
        let hw_range = desc.volume.and_then(|unit| volume_range(bus.as_ref(), &desc, unit));
        Ok(Dac { bus, desc, high, clocks, stream: None, error: String::new(), soft_gain: 1.0, hw_range })
    }
    fn clock_of(&self, a: &Alt) -> &[u32] {
        match a.rates {
            Rates::Clock(id) => self.clocks.iter().find(|(c, _)| *c == id).map(|(_, r)| &r[..]).unwrap_or(&[]),
            _ => &[],
        }
    }
    /// What the device plays, stereo: (rate, format).
    pub fn formats(&self) -> Vec<(u32, SFmt)> {
        let mut out = Vec::new();
        for a in &self.desc.alts {
            let one = uac::Device { alts: vec![a.clone()], ..self.desc.clone() };
            for f in uac::formats(&one, self.clock_of(a), self.high) {
                if !out.contains(&f) {
                    out.push(f);
                }
            }
        }
        out.sort_by_key(|(r, f)| (*r, f.valid(), f.bytes()));
        out
    }
    /// The device rate and format for an input: its own rate where the device has it, in a format that holds every bit
    /// (the narrowest such); else the nearest rate of its family (resampled).
    pub fn choose(&self, rate: u32, enc: Enc) -> Option<(u32, SFmt)> {
        let all = self.formats();
        let holds = |f: &SFmt| f.valid() >= enc.bits();
        let best_at = |r: u32| {
            let at: Vec<SFmt> = all.iter().filter(|(x, _)| *x == r).map(|(_, f)| *f).collect();
            at.iter().copied().filter(holds).min_by_key(|f| (f.valid(), f.bytes())).or_else(|| at.iter().copied().max_by_key(|f| f.valid()))
        };
        if let Some(f) = best_at(rate) {
            return Some((rate, f));
        }
        let family = |r: u32| r % 44_100 == 0;
        let mut rates: Vec<u32> = all.iter().map(|(r, _)| *r).collect();
        rates.dedup();
        let pick = rates.iter().copied().filter(|r| family(*r) == family(rate) && *r >= rate).min()
            .or_else(|| rates.iter().copied().filter(|r| *r >= rate).min())
            .or_else(|| rates.iter().copied().max())?;
        best_at(pick).map(|f| (pick, f))
    }
    /// Start a stream for input at `rate`, `ch` channels, `enc`: the device rate it plays at.
    pub fn start(&mut self, rate: u32, ch: usize, enc: Enc) -> Result<u32, String> {
        self.halt();
        let (dev_rate, fmt) = self.choose(rate, enc).ok_or("the device plays none of this")?;
        let alt = self.desc.alts.iter()
            .find(|a| a.ch == 2 && a.format() == Some(fmt) && a.takes(dev_rate, self.clock_of(a)))
            .cloned()
            .ok_or("no setting for the format")?;
        let io = |e: std::io::Error| e.to_string();
        self.bus.set_interface(alt.iface, alt.alt).map_err(io)?;
        match alt.rates {
            Rates::Clock(id) => {
                let mut v = dev_rate.to_le_bytes();
                self.bus.control(0x21, 0x01, 0x0100, (id as u16) << 8 | self.desc.control as u16, &mut v).map_err(io)?;
            }
            _ if alt.freq_control => {
                let mut v = [dev_rate as u8, (dev_rate >> 8) as u8, (dev_rate >> 16) as u8];
                self.bus.control(0x22, 0x01, 0x0100, alt.ep as u16, &mut v).map_err(io)?;
            }
            _ => {}
        }
        let frame = 2 * fmt.bytes();
        let shared = Arc::new(Shared {
            ring: Mutex::new(Ring { buf: VecDeque::new(), cap: ((dev_rate as f64 * RING_S) as usize) * frame, playing: false, muted: false, gen: 0 }),
            frame,
            rate: dev_rate,
            played: AtomicU64::new(0),
            underruns: AtomicU32::new(0),
            stop: AtomicBool::new(false),
            failed: Mutex::new(None),
        });
        let rs = (dev_rate != rate).then(|| {
            let fft = Fft::<f32>::new(rate as usize, dev_rate as usize, RS_CHUNK, 2, FixedSync::Input).expect("resampler");
            let skip = fft.output_delay();
            Resample {
                fft,
                pend: vec![Vec::with_capacity(RS_CHUNK), Vec::with_capacity(RS_CHUNK)],
                ratio: dev_rate as f64 / rate as f64,
                taken: 0,
                made: 0,
                skip,
            }
        });
        let gain = self.stream.as_ref().map_or(self.soft_gain, |s| s.conv.gain);
        let conv = Conv { enc, ch: ch.max(1), fmt, rs, gain };
        let (bus, s2, a2, high) = (self.bus.clone(), shared.clone(), alt.clone(), self.high);
        let thread = std::thread::Builder::new().name("usb-audio".into()).spawn(move || {
            if let Err(e) = run(bus.as_ref(), &a2, high, &s2) {
                *s2.failed.lock().unwrap() = Some(e);
            }
        }).map_err(|e| e.to_string())?;
        self.stream = Some(Stream { shared, thread: Some(thread), alt, conv });
        Ok(dev_rate)
    }
    /// The volume (linear, 0..1): on the device's own volume control where it has one (the samples untouched); else on
    /// the samples, which then stay untouched only at 1. True when the device took it.
    pub fn set_volume(&mut self, gain: f64) -> bool {
        let gain = gain.clamp(0.0, 1.0);
        if let (Some(unit), Some((lo, hi))) = (self.desc.volume, self.hw_range) {
            let db256 = if gain <= 0.0 { lo as f64 } else { (20.0 * gain.log10() * 256.0).clamp(lo as f64, hi as f64) };
            let mut v = (db256.round() as i16).to_le_bytes();
            let index = (unit as u16) << 8 | self.desc.control as u16;
            if self.bus.control(0x21, 0x01, 0x0200, index, &mut v).is_ok() {
                self.set_soft(1.0);
                return true;
            }
        }
        self.set_soft(gain);
        false
    }
    fn set_soft(&mut self, gain: f64) {
        self.soft_gain = gain;
        if let Some(s) = self.stream.as_mut() {
            s.conv.gain = gain;
        }
    }
    /// Input bytes into the ring (whole frames, as many as fit): the bytes taken.
    pub fn write(&mut self, data: &[u8]) -> usize {
        let Some(s) = self.stream.as_mut() else { return 0 };
        let mut ring = s.shared.ring.lock().unwrap();
        s.conv.push(data, &mut ring, s.shared.frame)
    }
    /// The end of the input: see Conv::drain.
    pub fn drain(&mut self) -> bool {
        let Some(s) = self.stream.as_mut() else { return true };
        let mut ring = s.shared.ring.lock().unwrap();
        s.conv.drain(&mut ring, s.shared.frame)
    }
    pub fn set_playing(&self, on: bool) {
        if let Some(s) = &self.stream {
            s.shared.ring.lock().unwrap().playing = on;
        }
    }
    pub fn set_muted(&self, on: bool) {
        if let Some(s) = &self.stream {
            s.shared.ring.lock().unwrap().muted = on;
        }
    }
    /// Drop what is queued; the position starts again from 0.
    pub fn flush(&mut self) {
        if let Some(s) = self.stream.as_mut() {
            let mut r = s.shared.ring.lock().unwrap();
            r.buf.clear();
            r.gen += 1;
            s.shared.played.store(0, Ordering::SeqCst);
            if let Some(rs) = s.conv.rs.as_mut() {
                rs.reset();
            }
        }
    }
    /// Frames the device has been sent since the start (or the last flush), at its rate; and the rate.
    pub fn played(&self) -> (u64, u32) {
        self.stream.as_ref().map(|s| (s.shared.played.load(Ordering::SeqCst), s.shared.rate)).unwrap_or((0, 0))
    }
    pub fn queued_frames(&self) -> usize {
        self.stream.as_ref().map(|s| s.shared.ring.lock().unwrap().buf.len() / s.shared.frame).unwrap_or(0)
    }
    pub fn capacity_frames(&self) -> usize {
        self.stream.as_ref().map(|s| s.shared.ring.lock().unwrap().cap / s.shared.frame).unwrap_or(0)
    }
    pub fn underruns(&self) -> u32 {
        self.stream.as_ref().map(|s| s.shared.underruns.load(Ordering::SeqCst)).unwrap_or(0)
    }
    pub fn failure(&self) -> Option<String> {
        self.stream.as_ref().and_then(|s| s.shared.failed.lock().unwrap().clone())
    }
    /// Stop streaming and put the interface back to its idle setting.
    pub fn halt(&mut self) {
        if let Some(mut s) = self.stream.take() {
            s.shared.stop.store(true, Ordering::SeqCst);
            if let Some(t) = s.thread.take() {
                let _ = t.join();
            }
            let _ = self.bus.set_interface(s.alt.iface, 0);
        }
    }
    /// Everything stopped, and the device given back to the system's own audio driver.
    pub fn close(mut self) {
        self.halt();
        let mut ifaces = vec![self.desc.control];
        for a in &self.desc.alts {
            if !ifaces.contains(&a.iface) {
                ifaces.push(a.iface);
            }
        }
        self.bus.reattach(&ifaces);
    }
    pub fn set_error(&mut self, e: String) {
        self.error = e;
    }
    pub fn error(&self) -> &str {
        &self.error
    }
}

/// The master volume's range in 1/256 dB (UAC1: GET_MIN and GET_MAX; UAC2: the first RANGE sub-range).
fn volume_range(bus: &dyn Bus, desc: &uac::Device, unit: u8) -> Option<(i16, i16)> {
    let index = (unit as u16) << 8 | desc.control as u16;
    let le = |b: &[u8]| i16::from_le_bytes([b[0], b[1]]);
    if desc.uac2 {
        let mut r = [0u8; 8];
        let n = bus.control(0xa1, 0x02, 0x0200, index, &mut r).ok()?;
        (n >= 8).then(|| (le(&r[2..4]), le(&r[4..6])))
    } else {
        let (mut lo, mut hi) = ([0u8; 2], [0u8; 2]);
        bus.control(0xa1, 0x82, 0x0200, index, &mut lo).ok()?;
        bus.control(0xa1, 0x83, 0x0200, index, &mut hi).ok()?;
        Some((le(&lo), le(&hi)))
    }
}

/// A UAC2 clock's rates (RANGE request): its discrete rates, and the common ones inside a continuous range.
fn clock_rates(bus: &dyn Bus, control: u8, id: u8) -> Vec<u32> {
    let index = (id as u16) << 8 | control as u16;
    let mut head = [0u8; 2];
    if bus.control(0xa1, 0x02, 0x0100, index, &mut head).is_err() {
        return Vec::new();
    }
    let n = u16::from_le_bytes(head) as usize;
    let mut all = vec![0u8; 2 + 12 * n.min(64)];
    let got = bus.control(0xa1, 0x02, 0x0100, index, &mut all).unwrap_or(0);
    const COMMON: [u32; 10] = [44_100, 48_000, 88_200, 96_000, 176_400, 192_000, 352_800, 384_000, 705_600, 768_000];
    let mut rates = Vec::new();
    for i in 0..n.min(64) {
        let at = 2 + 12 * i;
        if at + 12 > got {
            break;
        }
        let v = |o: usize| u32::from_le_bytes(all[at + o..at + o + 4].try_into().unwrap());
        let (lo, hi, res) = (v(0), v(4), v(8));
        if lo == hi {
            rates.push(lo);
        } else {
            rates.extend(COMMON.iter().copied().filter(|r| (lo..=hi).contains(r) && (res == 0 || (r - lo) % res == 0)));
        }
    }
    rates.sort_unstable();
    rates.dedup();
    rates
}

/// The stream: transfers kept in flight, each refilled from the ring (or silence) as it comes back; the feedback
/// endpoint read for an asynchronous device.
fn run(bus: &dyn Bus, alt: &Alt, high: bool, sh: &Shared) -> Result<(), String> {
    let bus_frames = uac::bus_frames_per_packet(alt, high);
    let pps = uac::packets_per_second(alt, high);
    let most = (sh.rate.div_ceil(pps) + 1).min(alt.max_packet / sh.frame as u32);
    let mut pacer = Pacer::new(sh.rate, pps, most);
    let per = ((pps as f64 * TRANSFER_S).round() as usize).max(1);
    let mut data: Vec<Iso> = (0..TRANSFERS).map(|_| Iso::new(alt.ep, per, most as usize * sh.frame)).collect();
    // what each transfer took from the ring, and under which flush
    let mut took = vec![(0u64, 0u64); TRANSFERS];
    let mut fb: Vec<Iso> = match (alt.sync, alt.feedback) {
        (Timing::Async, Some((ep, _))) => (0..2).map(|_| Iso::new(ep, 1, 4)).collect(),
        _ => Vec::new(),
    };
    let mut in_flight = 0usize;
    let fill = |iso: &mut Iso, pacer: &mut Pacer| -> (u64, u64) {
        let mut ring = sh.ring.lock().unwrap();
        let gen = ring.gen;
        let mut at = 0usize;
        let mut taken = 0u64;
        for p in 0..iso.lens.len() {
            let n = pacer.next() as usize * sh.frame;
            let real = if ring.playing { n.min(ring.buf.len() / sh.frame * sh.frame) } else { 0 };
            if ring.playing && real < n {
                sh.underruns.fetch_add(1, Ordering::Relaxed);
            }
            let muted = ring.muted;
            for (i, b) in ring.buf.drain(..real).enumerate() {
                iso.data[at + i] = if muted { 0 } else { b };
            }
            iso.data[at + real..at + n].fill(0);
            iso.lens[p] = n as u32;
            at += n;
            taken += (real / sh.frame) as u64;
        }
        (taken, gen)
    };
    for (i, iso) in data.iter_mut().enumerate() {
        took[i] = fill(iso, &mut pacer);
        bus.submit(iso.layout(i)).map_err(|e| format!("submit: {e}"))?;
        in_flight += 1;
    }
    for (i, iso) in fb.iter_mut().enumerate() {
        iso.lens[0] = 4;
        bus.submit(iso.layout(TRANSFERS + i)).map_err(|e| format!("feedback: {e}"))?;
        in_flight += 1;
    }
    let mut stopping = false;
    while in_flight > 0 {
        if sh.stop.load(Ordering::SeqCst) && !stopping {
            stopping = true;
            for iso in data.iter_mut().chain(fb.iter_mut()) {
                bus.discard(iso.raw());
            }
        }
        let raw = bus.reap().map_err(|e| format!("reap: {e}"))?;
        let id = Iso::id_at(raw);
        in_flight -= 1;
        if id < TRANSFERS {
            let iso = &mut data[id];
            iso.read_back();
            let (n, gen) = took[id];
            if iso.status == 0 && gen == sh.ring.lock().unwrap().gen {
                sh.played.fetch_add(n, Ordering::SeqCst);
            }
            if stopping {
                continue;
            }
            took[id] = fill(iso, &mut pacer);
            bus.submit(iso.layout(id)).map_err(|e| format!("submit: {e}"))?;
            in_flight += 1;
        } else if let Some(iso) = fb.get_mut(id - TRANSFERS) {
            iso.read_back();
            if iso.status == 0 {
                let n = iso.actual[0] as usize;
                pacer.feedback(&iso.data[..n.min(4)], bus_frames);
            }
            if stopping {
                continue;
            }
            iso.lens[0] = 4;
            bus.submit(iso.layout(id)).map_err(|e| format!("feedback: {e}"))?;
            in_flight += 1;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bus::fake::Fake;
    use std::time::Duration;

    /// A UAC2 high-speed asynchronous DAC (24 bits in 32 and 32 bits, stereo), clock 41 behind terminal 2.
    fn descriptors() -> Vec<u8> {
        let mut d = vec![18, 1, 0, 2, 0xef, 2, 1, 64, 0, 0, 0, 0, 0, 1, 1, 2, 3, 1];
        d.extend_from_slice(&[9, 2, 0, 0, 2, 1, 0, 0x80, 50]);
        d.extend_from_slice(&[9, 4, 0, 0, 0, 1, 1, 0x20, 0]);
        d.extend_from_slice(&[9, 0x24, 0x01, 0, 2, 8, 0, 0, 0]);
        d.extend_from_slice(&[8, 0x24, 0x0a, 41, 3, 7, 0, 0]);
        d.extend_from_slice(&[17, 0x24, 0x02, 2, 0x01, 0x01, 0, 41, 2, 3, 0, 0, 0, 0, 0, 0, 0]);
        d.extend_from_slice(&[9, 4, 1, 0, 0, 1, 2, 0x20, 0]);
        for (alt, bits) in [(1u8, 24u8), (2, 32)] {
            d.extend_from_slice(&[9, 4, 1, alt, 2, 1, 2, 0x20, 0]);
            let mut g = vec![16u8, 0x24, 0x01, 2, 0, 1];
            g.extend_from_slice(&1u32.to_le_bytes());
            g.extend_from_slice(&[2, 3, 0, 0, 0, 0]);
            d.extend_from_slice(&g);
            d.extend_from_slice(&[6, 0x24, 0x02, 1, 4, bits]);
            d.extend_from_slice(&[7, 5, 0x01, 0b0000_0101, 0x00, 0x04, 1]);
            d.extend_from_slice(&[8, 0x25, 0x01, 0, 0, 0, 0, 0]);
            d.extend_from_slice(&[7, 5, 0x81, 0b0001_0001, 4, 0, 4]);
        }
        d
    }

    fn dac(rates: &[u32]) -> (Arc<Fake>, Dac) {
        let fake = Arc::new(Fake::new(true, 8));
        fake.state.lock().unwrap().clock = rates.to_vec();
        let dac = Dac::open(fake.clone(), &descriptors()).unwrap();
        (fake, dac)
    }

    #[test]
    fn a_24_bit_song_as_float_reaches_the_dac_bit_for_bit() {
        let (fake, mut dac) = dac(&[44_100, 48_000, 96_000]);
        assert_eq!(dac.choose(96_000, Enc::F32), Some((96_000, SFmt::I32v24)));
        assert_eq!(dac.start(96_000, 2, Enc::F32).unwrap(), 96_000);
        // the rate set on clock 41, through the AudioControl interface; the 24-bit setting chosen
        {
            let s = fake.state.lock().unwrap();
            assert!(s.controls.iter().any(|c| c.0 == 0x21 && c.3 == 41 << 8 && c.4 == 96_000u32.to_le_bytes()));
            assert_eq!(s.interfaces.last(), Some(&(1, 1)));
        }
        // a 24-bit ramp, as Media3 hands high-resolution PCM over: 32-bit float
        let frames = 9600usize;
        let samples: Vec<i32> = (0..frames as i32 * 2).map(|i| (i * 977 % (1 << 23)) - (1 << 22)).collect();
        let mut input = Vec::new();
        for &k in &samples {
            input.extend_from_slice(&((k as f32) / 8_388_608.0).to_le_bytes());
        }
        dac.set_playing(true);
        let mut at = 0;
        while at < input.len() {
            at += dac.write(&input[at..]);
            std::thread::sleep(Duration::from_millis(5));
        }
        while dac.played().0 < frames as u64 {
            std::thread::sleep(Duration::from_millis(5));
        }
        dac.halt();
        let s = fake.state.lock().unwrap();
        let got: Vec<i32> = s.received.chunks_exact(4).map(|b| i32::from_le_bytes(b.try_into().unwrap())).collect();
        let first = got.iter().position(|&v| v != 0).unwrap();
        // (the ramp's first sample is not 0; every later one is k << 8 exactly)
        for (i, &k) in samples.iter().enumerate() {
            assert_eq!(got[first + i], k << 8, "sample {i}");
        }
        assert_eq!(s.interfaces.last(), Some(&(1, 0)));
    }

    #[test]
    fn without_a_hardware_volume_the_samples_carry_it_and_full_volume_leaves_them_untouched() {
        let (fake, mut dac) = dac(&[48_000]);
        assert!(!dac.set_volume(0.5));
        dac.start(48_000, 2, Enc::S16).unwrap();
        let input: Vec<u8> = [0x4000i16, -0x4000].iter().cycle().take(4800).flat_map(|v| v.to_le_bytes()).collect();
        dac.set_playing(true);
        dac.write(&input);
        while dac.played().0 < 2400 {
            std::thread::sleep(Duration::from_millis(5));
        }
        dac.halt();
        let s = fake.state.lock().unwrap();
        let got: Vec<i32> = s.received.chunks_exact(4).map(|b| i32::from_le_bytes(b.try_into().unwrap())).filter(|v| *v != 0).collect();
        assert!(got.len() >= 4800 && got.iter().all(|v| v.abs() == 0x2000 << 16), "{:?}", &got[..4]);
        drop(s);
        // at full volume the samples go untouched (checked bit for bit in the 24-bit test)
        assert!(!dac.set_volume(1.0));
    }

    #[test]
    fn packets_follow_the_feedback_of_an_asynchronous_dac() {
        let (fake, mut dac) = dac(&[48_000]);
        // 48.012 kHz asked for, 16.16 frames per microframe
        let fb = ((48_012.0 / 8000.0) * 65536.0) as u32;
        fake.state.lock().unwrap().feedback = fb.to_le_bytes().to_vec();
        dac.start(48_000, 2, Enc::S16).unwrap();
        dac.set_playing(true);
        std::thread::sleep(Duration::from_millis(400));
        // nothing was written: silence, counted as underruns while playing
        assert!(dac.underruns() > 0);
        dac.halt();
        let s = fake.state.lock().unwrap();
        // after the first transfers (nominal), 8000 packets a second at 6.0015 frames: sixes with a seven in ~667
        let tail = &s.packet_frames[s.packet_frames.len() / 2..];
        let mean = tail.iter().sum::<u32>() as f64 / tail.len() as f64;
        assert!((mean - 6.0015).abs() < 0.0008, "{mean}");
    }

    #[test]
    fn a_rate_the_dac_lacks_is_resampled_and_closing_gives_the_device_back() {
        let (fake, mut dac) = dac(&[96_000]);
        assert_eq!(dac.choose(44_100, Enc::S16), Some((96_000, SFmt::I32v24)));
        assert_eq!(dac.start(44_100, 1, Enc::S16).unwrap(), 96_000);
        let tone: Vec<u8> = (0..44_100).flat_map(|i| (((i as f64 * 0.1).sin() * 8000.0) as i16).to_le_bytes()).collect();
        dac.set_playing(true);
        let mut at = 0;
        while at < tone.len() {
            at += dac.write(&tone[at..]);
            std::thread::sleep(Duration::from_millis(2));
        }
        while !dac.drain() {
            std::thread::sleep(Duration::from_millis(2));
        }
        // a second of the song is a second at the device's rate, to the frame
        while dac.queued_frames() > 0 {
            std::thread::sleep(Duration::from_millis(5));
        }
        std::thread::sleep(Duration::from_millis(30));
        assert_eq!(dac.played().0, 96_000);
        dac.close();
        let s = fake.state.lock().unwrap();
        assert_eq!(s.reattached, vec![0, 1]);
    }
}
