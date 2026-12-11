// USB Audio Class 1.0 and 2.0 devices as an app drives them itself (Android's USB host: an own driver beside the system's
// audio path, docs/records/USB-DIRECT.md): what a device's descriptors say it plays, and how many samples each
// isochronous packet carries. Only the playback side and plain PCM (Type I) are read; DoP rides on 24- or 32-bit PCM.
//
// References: USB Device Class Definition for Audio Devices 1.0 and 2.0 (descriptor layouts, Type I formats, sampling
// frequency control), USB 2.0 §5.12.4 (isochronous feedback), Linux sound/usb (packet sizing, feedback shift detection).
/// A sample format a USB endpoint carries: bytes in the packet and bits that count.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SFmt {
    I16,
    I24,
    /// 24 bits, left-justified in 32
    I32v24,
    I32,
}

impl SFmt {
    pub fn bytes(self) -> usize {
        match self {
            SFmt::I16 => 2,
            SFmt::I24 => 3,
            SFmt::I32v24 | SFmt::I32 => 4,
        }
    }
    pub fn valid(self) -> u32 {
        match self {
            SFmt::I16 => 16,
            SFmt::I24 | SFmt::I32v24 => 24,
            SFmt::I32 => 32,
        }
    }
}

const INTERFACE: u8 = 4;
const ENDPOINT: u8 = 5;
const CS_INTERFACE: u8 = 0x24;
const AUDIO: u8 = 1;
const CONTROL: u8 = 1;
const STREAMING: u8 = 2;
/// bInterfaceProtocol of an Audio 2.0 interface
const IP_2: u8 = 0x20;

/// The sample rates an alternate setting takes: listed, a continuous range, or asked of a UAC2 clock at run time.
#[derive(Clone, Debug, PartialEq)]
pub enum Rates {
    List(Vec<u32>),
    Range(u32, u32),
    Clock(u8),
}

/// How the device keeps time with the stream.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Sync {
    /// the device's own clock; it says how fast to send on a feedback endpoint
    Async,
    /// the device follows the host: packets at the nominal rate
    Adaptive,
    Synchronous,
}

/// One playback alternate setting: an interface, its format and its isochronous OUT endpoint.
#[derive(Clone, Debug, PartialEq)]
pub struct Alt {
    pub iface: u8,
    pub alt: u8,
    pub ch: u8,
    /// bytes per sample in a packet
    pub subslot: u8,
    pub bits: u8,
    pub rates: Rates,
    pub ep: u8,
    /// bytes per (micro)frame the endpoint can carry, every transaction counted
    pub max_packet: u32,
    pub interval: u8,
    pub sync: Sync,
    /// the feedback endpoint (IN) of an asynchronous one, and its interval
    pub feedback: Option<(u8, u8)>,
    /// UAC1: the endpoint takes a sampling frequency (SET_CUR to the endpoint)
    pub freq_control: bool,
}

impl Alt {
    /// The sample format this setting carries, as the player names it; None for what it does not send.
    pub fn format(&self) -> Option<SFmt> {
        match (self.subslot, self.bits) {
            (2, 16) => Some(SFmt::I16),
            (3, 24) => Some(SFmt::I24),
            (4, 24) => Some(SFmt::I32v24),
            (4, 32) => Some(SFmt::I32),
            _ => None,
        }
    }
    pub fn takes(&self, rate: u32, clock: &[u32]) -> bool {
        match &self.rates {
            Rates::List(l) => l.contains(&rate),
            Rates::Range(lo, hi) => (*lo..=*hi).contains(&rate),
            Rates::Clock(_) => clock.contains(&rate),
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Device {
    pub uac2: bool,
    /// the AudioControl interface (UAC2 clock and feature requests go to it)
    pub control: u8,
    /// the feature unit on the playback path with a master volume, if any: (unit id, UAC2)
    pub volume: Option<u8>,
    pub alts: Vec<Alt>,
}

fn le16(b: &[u8]) -> u16 {
    u16::from_le_bytes([b[0], b[1]])
}
fn le24(b: &[u8]) -> u32 {
    b[0] as u32 | (b[1] as u32) << 8 | (b[2] as u32) << 16
}
fn le32(b: &[u8]) -> u32 {
    u32::from_le_bytes([b[0], b[1], b[2], b[3]])
}

/// Read a device's whole descriptor set (device, then configuration with everything under it).
pub fn parse(raw: &[u8]) -> Result<Device, String> {
    let mut at = 0usize;
    let (mut class, mut sub, mut proto) = (0u8, 0u8, 0u8);
    let mut dev = Device { uac2: false, control: 0, volume: None, alts: Vec::new() };
    let mut control_found = false;
    // the alternate setting being read, until the next interface descriptor
    let mut cur: Option<Alt> = None;
    let mut pcm = false;
    // a feature unit with a master volume (UAC1: bmaControls[0] bit 1; UAC2: bits 2-3 of the master's controls)
    let mut units: Vec<u8> = Vec::new();
    // UAC2: the clock of each input terminal, and what each clock selector or multiplier takes its clock from
    let mut terminal_clock: Vec<(u8, u8)> = Vec::new();
    let mut clock_from: Vec<(u8, u8)> = Vec::new();
    // each setting's terminal link (AS_GENERAL), to find its clock
    let mut links: Vec<u8> = Vec::new();
    let flush = |cur: &mut Option<Alt>, pcm: bool, dev: &mut Device| {
        if let Some(a) = cur.take() {
            if pcm && a.ep != 0 && a.format().is_some() && a.ch > 0 {
                dev.alts.push(a);
            }
        }
    };
    while at + 2 <= raw.len() {
        let len = raw[at] as usize;
        if len < 2 || at + len > raw.len() {
            break;
        }
        let d = &raw[at..at + len];
        at += len;
        match d[1] {
            INTERFACE if len >= 9 => {
                flush(&mut cur, pcm, &mut dev);
                let (iface, alt) = (d[2], d[3]);
                (class, sub, proto) = (d[5], d[6], d[7]);
                pcm = false;
                if class == AUDIO && sub == CONTROL && !control_found {
                    control_found = true;
                    dev.control = iface;
                    dev.uac2 = proto == IP_2;
                }
                if class == AUDIO && sub == STREAMING && alt != 0 {
                    cur = Some(Alt {
                        iface,
                        alt,
                        ch: 0,
                        subslot: 0,
                        bits: 0,
                        rates: Rates::List(Vec::new()),
                        ep: 0,
                        max_packet: 0,
                        interval: 1,
                        sync: Sync::Synchronous,
                        feedback: None,
                        freq_control: false,
                    });
                }
            }
            CS_INTERFACE if class == AUDIO && sub == CONTROL && len >= 4 => {
                match d[2] {
                    // UAC2 input terminal: its clock (bCSourceID)
                    0x02 if proto == IP_2 && len >= 8 => terminal_clock.push((d[3], d[7])),
                    // clock selector (its first input) and clock multiplier (its source)
                    0x0b if len >= 6 => clock_from.push((d[3], d[5])),
                    0x0c if len >= 5 => clock_from.push((d[3], d[4])),
                    _ => {}
                }
                // a feature unit (subtype 6) with a master volume
                if d[2] == 0x06 {
                    let id = d[3];
                    let master_volume = if proto == IP_2 {
                        len >= 9 && le32(&d[5..9]) & 0b1100 != 0
                    } else {
                        len >= 7 && d[5] >= 1 && d[6] & 0b10 != 0
                    };
                    if master_volume {
                        units.push(id);
                    }
                }
            }
            CS_INTERFACE if class == AUDIO && sub == STREAMING && len >= 4 => {
                let Some(a) = cur.as_mut() else { continue };
                match d[2] {
                    // AS_GENERAL: plain PCM only (UAC1 wFormatTag 1; UAC2 bmFormats bit 0), the channel count in UAC2
                    0x01 if proto == IP_2 && len >= 11 => {
                        pcm = d[5] == 1 && le32(&d[6..10]) & 1 != 0;
                        a.ch = d[10];
                        links.push(d[3]);
                    }
                    0x01 if len >= 7 => pcm = le16(&d[5..7]) == 1,
                    // FORMAT_TYPE I
                    0x02 if d[3] == 1 => {
                        if proto == IP_2 && len >= 6 {
                            a.subslot = d[4];
                            a.bits = d[5];
                            a.rates = Rates::Clock(links.last().copied().unwrap_or(0));
                        } else if len >= 8 {
                            a.ch = d[4];
                            a.subslot = d[5];
                            a.bits = d[6];
                            let n = d[7] as usize;
                            a.rates = if n == 0 && len >= 14 {
                                Rates::Range(le24(&d[8..11]), le24(&d[11..14]))
                            } else {
                                Rates::List((0..n).filter(|i| 8 + 3 * i + 3 <= len).map(|i| le24(&d[8 + 3 * i..])).collect())
                            };
                        }
                    }
                    _ => {}
                }
            }
            ENDPOINT if len >= 7 => {
                let Some(a) = cur.as_mut() else { continue };
                let (addr, attr) = (d[2], d[3]);
                if attr & 0b11 != 1 {
                    continue;
                }
                let usage = (attr >> 4) & 0b11;
                if addr & 0x80 == 0 && usage == 0 {
                    a.ep = addr;
                    let w = le16(&d[4..6]) as u32;
                    a.max_packet = (w & 0x7ff) * (1 + ((w >> 11) & 0b11));
                    a.interval = d[6].max(1);
                    a.sync = match (attr >> 2) & 0b11 {
                        1 => Sync::Async,
                        2 => Sync::Adaptive,
                        _ => Sync::Synchronous,
                    };
                } else if addr & 0x80 != 0 && usage == 1 {
                    a.feedback = Some((addr, d[6].max(1)));
                }
            }
            // the class-specific endpoint descriptor: UAC1's sampling frequency control
            0x25 if len >= 4 && d[2] == 0x01 && !dev.uac2 => {
                if let Some(a) = cur.as_mut() {
                    a.freq_control = d[3] & 1 != 0;
                }
            }
            _ => {}
        }
    }
    flush(&mut cur, pcm, &mut dev);
    if !control_found || dev.alts.is_empty() {
        return Err("no USB audio playback interface".into());
    }
    // a UAC2 setting's terminal link becomes the clock source its rate is set on (through selectors and multipliers)
    for a in &mut dev.alts {
        if let Rates::Clock(link) = a.rates {
            let mut id = terminal_clock.iter().find(|(t, _)| *t == link).map(|(_, c)| *c).unwrap_or(0);
            for _ in 0..8 {
                match clock_from.iter().find(|(c, _)| *c == id) {
                    Some((_, from)) => id = *from,
                    None => break,
                }
            }
            a.rates = Rates::Clock(id);
        }
    }
    dev.volume = units.first().copied();
    Ok(dev)
}

/// The stereo formats a device plays, as (rate, format), given the rates its UAC2 clock reports (`clock`) and the bus
/// speed it is on.
pub fn formats(dev: &Device, clock: &[u32], high_speed: bool) -> Vec<(u32, SFmt)> {
    const RATES: [u32; 10] = [44_100, 48_000, 88_200, 96_000, 176_400, 192_000, 352_800, 384_000, 705_600, 768_000];
    let mut out = Vec::new();
    for a in dev.alts.iter().filter(|a| a.ch == 2) {
        let Some(f) = a.format() else { continue };
        for &r in RATES.iter().filter(|&&r| a.takes(r, clock)) {
            // (a packet must hold a (micro)frame's worth with room for the feedback to ask a little more)
            if packet_bytes_max(r, a, high_speed) <= a.max_packet && !out.contains(&(r, f)) {
                out.push((r, f));
            }
        }
    }
    out
}

/// The alternate setting to play `rate` in `fmt`, stereo.
pub fn pick<'a>(dev: &'a Device, rate: u32, fmt: SFmt, clock: &[u32], high_speed: bool) -> Option<&'a Alt> {
    dev.alts.iter().find(|a| {
        a.ch == 2 && a.format() == Some(fmt) && a.takes(rate, clock) && packet_bytes_max(rate, a, high_speed) <= a.max_packet
    })
}

/// (Micro)frames per second of the bus: 1000 at full speed, 8000 at high speed.
pub fn frames_per_second(high_speed: bool) -> u32 {
    if high_speed { 8000 } else { 1000 }
}

/// Bus (micro)frames between an endpoint's packets: 1 at full speed, 2^(bInterval-1) at high speed.
pub fn bus_frames_per_packet(a: &Alt, high_speed: bool) -> u32 {
    if high_speed { 1 << (a.interval.clamp(1, 4) - 1) } else { 1 }
}

/// Packets per second an endpoint takes.
pub fn packets_per_second(a: &Alt, high_speed: bool) -> u32 {
    frames_per_second(high_speed) / bus_frames_per_packet(a, high_speed)
}

/// The most bytes a stereo packet of `rate` can need: a frame more than the nominal share, for the feedback to ask for.
fn packet_bytes_max(rate: u32, a: &Alt, high_speed: bool) -> u32 {
    (rate.div_ceil(packets_per_second(a, high_speed)) + 1) * 2 * a.subslot as u32
}

/// How many frames each packet carries: the nominal rate, or the rate the device's feedback asks for, spread so the
/// fraction is carried from packet to packet. Frames per packet are `num / den`: the nominal rate exactly (rate over
/// packets per second — an adaptive device follows the host, so no frame may be lost to rounding over an hour), the
/// feedback in its own 16.16.
pub struct Pacer {
    num: u64,
    den: u64,
    /// the nominal rate, 16.16 frames per packet (for reading feedback against)
    nominal: u64,
    acc: u64,
    /// the feedback's shift, found from its first value (devices send 10.14 or 16.16 whatever the bus speed says)
    shift: Option<i32>,
    /// the most a packet may carry
    most: u32,
}

impl Pacer {
    pub fn new(rate: u32, packets_per_second: u32, most_frames: u32) -> Pacer {
        let nominal = ((rate as u64) << 16) / packets_per_second as u64;
        Pacer { num: rate as u64, den: packets_per_second as u64, nominal, acc: 0, shift: None, most: most_frames }
    }
    /// The frames for the next packet.
    pub fn next(&mut self) -> u32 {
        self.acc += self.num;
        let n = self.acc / self.den;
        self.acc -= n * self.den;
        (n as u32).min(self.most)
    }
    /// A feedback packet (little-endian, 3 or 4 bytes): the rate the device asks for, in frames per bus (micro)frame;
    /// a packet spans `bus_frames` of them. Values far from the nominal one are taken as a misread and dropped.
    pub fn feedback(&mut self, data: &[u8], bus_frames: u32) {
        if data.len() < 3 {
            return;
        }
        let mut f = if data.len() >= 4 { le32(data) as u64 } else { le24(data) as u64 };
        if f == 0 {
            return;
        }
        // the nominal rate per bus frame, 16.16
        let nominal = self.nominal / bus_frames.max(1) as u64;
        let near = |g: u64| g + nominal / 8 >= nominal && g <= nominal + nominal / 8;
        let shifted = |g: u64, s: i32| if s >= 0 { g << s } else { g >> -s };
        let shift = match self.shift {
            Some(s) => s,
            None => {
                // the first value finds the format: the shift that brings it near the nominal rate (Linux does the
                // same); one that lands nowhere near is a misread, and the next value tries again
                let Some(s) = (-8..=8).find(|&s| near(shifted(f, s))) else { return };
                self.shift = Some(s);
                s
            }
        };
        f = shifted(f, shift);
        // (within ±12.5 % of the nominal rate, as Linux accepts)
        if !near(f) {
            return;
        }
        // (the carried fraction kept, in the new denominator)
        self.acc = self.acc * 65536 / self.den;
        self.num = f * bus_frames as u64;
        self.den = 65536;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A UAC2 high-speed asynchronous DAC: 16/24/32-bit stereo settings, a clock source, a feature unit.
    fn uac2_dac() -> Vec<u8> {
        let mut d = Vec::new();
        // device and configuration headers (not read beyond their lengths)
        d.extend_from_slice(&[18, 1, 0, 2, 0xef, 2, 1, 64, 0, 0, 0, 0, 0, 1, 1, 2, 3, 1]);
        d.extend_from_slice(&[9, 2, 0, 0, 2, 1, 0, 0x80, 50]);
        // AudioControl interface 0, UAC2
        d.extend_from_slice(&[9, INTERFACE, 0, 0, 0, AUDIO, CONTROL, IP_2, 0]);
        d.extend_from_slice(&[9, CS_INTERFACE, 0x01, 0, 2, 8, 0, 0, 0]);
        // clock source 41 behind selector 40; input terminal 2 (USB streaming) on selector 40
        d.extend_from_slice(&[8, CS_INTERFACE, 0x0a, 41, 3, 7, 0, 0]);
        d.extend_from_slice(&[8, CS_INTERFACE, 0x0b, 40, 1, 41, 0, 0]);
        d.extend_from_slice(&[17, CS_INTERFACE, 0x02, 2, 0x01, 0x01, 0, 40, 2, 3, 0, 0, 0, 0, 0, 0, 0]);
        // feature unit 10: master volume read/write (bits 2-3)
        let mut fu = vec![0u8, CS_INTERFACE, 0x06, 10, 1];
        fu.extend_from_slice(&0b1100u32.to_le_bytes());
        fu.extend_from_slice(&0u32.to_le_bytes());
        fu.extend_from_slice(&0u32.to_le_bytes());
        fu.push(0);
        fu[0] = fu.len() as u8;
        d.extend_from_slice(&fu);
        // AudioStreaming interface 1: alt 0 empty, alts 1-3 at 16/24/32 bits
        d.extend_from_slice(&[9, INTERFACE, 1, 0, 0, AUDIO, STREAMING, IP_2, 0]);
        for (alt, (slot, bits)) in [(2u8, 16u8), (4, 24), (4, 32)].iter().enumerate() {
            d.extend_from_slice(&[9, INTERFACE, 1, alt as u8 + 1, 2, AUDIO, STREAMING, IP_2, 0]);
            let mut g = vec![16u8, CS_INTERFACE, 0x01, 2, 0, 1];
            g.extend_from_slice(&1u32.to_le_bytes());
            g.extend_from_slice(&[2, 3, 0, 0, 0, 0]);
            d.extend_from_slice(&g);
            d.extend_from_slice(&[6, CS_INTERFACE, 0x02, 1, *slot, *bits]);
            // OUT 0x01, iso async, 1024 bytes, every microframe; feedback IN 0x81
            d.extend_from_slice(&[7, ENDPOINT, 0x01, 0b0000_0101, 0x00, 0x04, 1]);
            d.extend_from_slice(&[8, 0x25, 0x01, 0, 0, 0, 0, 0]);
            d.extend_from_slice(&[7, ENDPOINT, 0x81, 0b0001_0001, 4, 0, 4]);
        }
        d
    }

    /// A UAC1 full-speed adaptive DAC: 16-bit stereo at 44.1 and 48 kHz.
    fn uac1_dac() -> Vec<u8> {
        let mut d = Vec::new();
        d.extend_from_slice(&[18, 1, 0x10, 1, 0, 0, 0, 8, 0, 0, 0, 0, 0, 1, 1, 2, 0, 1]);
        d.extend_from_slice(&[9, 2, 0, 0, 2, 1, 0, 0x80, 50]);
        d.extend_from_slice(&[9, INTERFACE, 0, 0, 0, AUDIO, CONTROL, 0, 0]);
        d.extend_from_slice(&[9, CS_INTERFACE, 0x01, 0, 1, 30, 0, 1, 1]);
        // feature unit 2: master volume (bmaControls[0] bit 1)
        d.extend_from_slice(&[9, CS_INTERFACE, 0x06, 2, 1, 1, 0b10, 0, 0]);
        d.extend_from_slice(&[9, INTERFACE, 1, 0, 0, AUDIO, STREAMING, 0, 0]);
        d.extend_from_slice(&[9, INTERFACE, 1, 1, 1, AUDIO, STREAMING, 0, 0]);
        d.extend_from_slice(&[7, CS_INTERFACE, 0x01, 1, 1, 1, 0]);
        let mut ft = vec![14u8, CS_INTERFACE, 0x02, 1, 2, 2, 16, 2];
        ft.extend_from_slice(&[0x44, 0xac, 0x00, 0x80, 0xbb, 0x00]);
        d.extend_from_slice(&ft);
        // OUT 0x02, iso adaptive, 196 bytes, every frame (UAC1's 9-byte endpoint)
        d.extend_from_slice(&[9, ENDPOINT, 0x02, 0b0000_1001, 196, 0, 1, 0, 0]);
        d.extend_from_slice(&[7, 0x25, 0x01, 1, 0, 0, 0]);
        d
    }

    #[test]
    fn a_uac2_dac_reads_with_its_settings_clock_and_volume() {
        let dev = parse(&uac2_dac()).unwrap();
        assert!(dev.uac2);
        assert_eq!(dev.control, 0);
        assert_eq!(dev.volume, Some(10));
        assert_eq!(dev.alts.len(), 3);
        let a = &dev.alts[1];
        assert_eq!((a.iface, a.alt, a.ch, a.subslot, a.bits), (1, 2, 2, 4, 24));
        assert_eq!(a.format(), Some(SFmt::I32v24));
        assert_eq!((a.ep, a.max_packet, a.interval, a.sync, a.feedback), (0x01, 1024, 1, Sync::Async, Some((0x81, 4))));
        // its rate is set on clock source 41, found through the terminal and the selector
        assert_eq!(a.rates, Rates::Clock(41));
        let clock = [44_100, 48_000, 96_000, 192_000, 384_000];
        let f = formats(&dev, &clock, true);
        assert!(f.contains(&(384_000, SFmt::I32)));
        assert!(f.contains(&(44_100, SFmt::I16)));
        assert!(!f.contains(&(88_200, SFmt::I16)));
        assert_eq!(pick(&dev, 96_000, SFmt::I32v24, &clock, true).map(|a| a.alt), Some(2));
    }

    #[test]
    fn a_uac1_dac_reads_with_its_rates_and_frequency_control() {
        let dev = parse(&uac1_dac()).unwrap();
        assert!(!dev.uac2);
        assert_eq!(dev.volume, Some(2));
        let a = &dev.alts[0];
        assert_eq!(a.rates, Rates::List(vec![44_100, 48_000]));
        assert_eq!((a.sync, a.freq_control, a.max_packet), (Sync::Adaptive, true, 196));
        assert_eq!(formats(&dev, &[], false), vec![(44_100, SFmt::I16), (48_000, SFmt::I16)]);
    }

    #[test]
    fn packets_carry_the_rate_to_the_frame() {
        // 44.1 kHz at full speed: 44 frames, every tenth packet 45
        let mut p = Pacer::new(44_100, 1000, 64);
        let n: Vec<u32> = (0..1000).map(|_| p.next()).collect();
        assert_eq!(n.iter().sum::<u32>(), 44_100);
        assert!(n.iter().all(|&k| k == 44 || k == 45));
        // 44.1 kHz on high speed every microframe: 5.5125 per packet, 44100 a second
        let mut p = Pacer::new(44_100, 8000, 8);
        assert_eq!((0..8000).map(|_| p.next()).sum::<u32>(), 44_100);
    }

    #[test]
    fn feedback_in_either_format_sets_the_rate() {
        // a high-speed device asking for 48.024 kHz, in 16.16 frames per microframe
        let mut p = Pacer::new(48_000, 8000, 8);
        let f = ((48_024.0 / 8000.0) * 65536.0) as u32;
        p.feedback(&f.to_le_bytes(), 1);
        // (to the device's own precision: 16.16 of a microframe)
        let got: u32 = (0..8000).map(|_| p.next()).sum();
        assert!((got as i32 - 48_024).abs() <= 1, "{got}");
        // a full-speed device in 10.14 (3 bytes) asking for 44.09 kHz
        let mut p = Pacer::new(44_100, 1000, 64);
        let f = ((44_090.0 / 1000.0) * 16384.0) as u32;
        p.feedback(&f.to_le_bytes()[..3], 1);
        let got: u32 = (0..1000).map(|_| p.next()).sum();
        assert!((got as i32 - 44_090).abs() <= 1, "{got}");
        // nonsense is ignored
        let mut p = Pacer::new(48_000, 1000, 64);
        p.feedback(&[1, 0, 0, 0], 1);
        // (a valid value after it is still read in its own format)
        p.feedback(&(((48_000u32 << 16) / 1000)).to_le_bytes(), 1);
        assert_eq!(p.shift, Some(0));
        p.feedback(&[1, 0, 0, 0], 1);
        p.feedback(&((30_000u32 << 16) / 1000).to_le_bytes(), 1);
        assert_eq!((0..1000).map(|_| p.next()).sum::<u32>(), 48_000);
    }
}
