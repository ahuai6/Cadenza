// The USB device as the engine uses it: control requests, an interface's alternate setting, isochronous transfers
// submitted and reaped. On Android (and Linux) it is usbdevfs on the file descriptor the app opened through its USB host
// permission (linux/usbdevice_fs.h); tests use a simulated device that consumes packets in bus time.
use std::io;

/// One isochronous transfer: packets of `lens` bytes laid end to end in `data`. `raw` is the kernel's view of it
/// (struct usbdevfs_urb and its packet descriptors), kept alive and unmoved while the transfer is in flight.
pub struct Iso {
    pub ep: u8,
    pub data: Vec<u8>,
    pub lens: Vec<u32>,
    pub actual: Vec<u32>,
    pub status: i32,
    raw: Vec<u64>,
}

// struct usbdevfs_urb on a 64-bit kernel (aarch64, x86_64): its size and field offsets; then 12 bytes per packet
const URB: usize = 56;
const DESC: usize = 12;
const O_TYPE: usize = 0;
const O_EP: usize = 1;
const O_STATUS: usize = 4;
const O_FLAGS: usize = 8;
const O_BUFFER: usize = 16;
const O_LENGTH: usize = 24;
const O_PACKETS: usize = 36;
const O_CONTEXT: usize = 48;
const TYPE_ISO: u8 = 0;
const ISO_ASAP: u32 = 0x02;

#[cfg(not(target_pointer_width = "64"))]
compile_error!("usbdevfs layouts here are for 64-bit kernels");

impl Iso {
    pub fn new(ep: u8, packets: usize, max_packet: usize) -> Iso {
        Iso {
            ep,
            data: vec![0; packets * max_packet],
            lens: vec![0; packets],
            actual: vec![0; packets],
            status: 0,
            raw: vec![0; (URB + DESC * packets).div_ceil(8)],
        }
    }
    fn bytes(&mut self) -> &mut [u8] {
        let n = self.raw.len() * 8;
        // (u64 storage for the kernel's 8-byte alignment, read and written as bytes)
        unsafe { std::slice::from_raw_parts_mut(self.raw.as_mut_ptr() as *mut u8, n) }
    }
    /// Lay the transfer out for the kernel, tagged with `id`; its address, for SUBMITURB and DISCARDURB.
    pub fn layout(&mut self, id: usize) -> *mut u8 {
        let total: u32 = self.lens.iter().sum();
        let (ep, packets, buffer) = (self.ep, self.lens.len(), self.data.as_mut_ptr() as u64);
        let lens = self.lens.clone();
        let b = self.bytes();
        b.fill(0);
        b[O_TYPE] = TYPE_ISO;
        b[O_EP] = ep;
        b[O_FLAGS..O_FLAGS + 4].copy_from_slice(&ISO_ASAP.to_ne_bytes());
        b[O_BUFFER..O_BUFFER + 8].copy_from_slice(&buffer.to_ne_bytes());
        b[O_LENGTH..O_LENGTH + 4].copy_from_slice(&(total as i32).to_ne_bytes());
        b[O_PACKETS..O_PACKETS + 4].copy_from_slice(&(packets as i32).to_ne_bytes());
        b[O_CONTEXT..O_CONTEXT + 8].copy_from_slice(&(id as u64).to_ne_bytes());
        for (i, len) in lens.iter().enumerate() {
            let at = URB + i * DESC;
            b[at..at + 4].copy_from_slice(&len.to_ne_bytes());
        }
        self.raw.as_mut_ptr() as *mut u8
    }
    /// The kernel's view as it stands (for DISCARDURB: the transfer in flight is not laid out again).
    pub fn raw(&mut self) -> *mut u8 {
        self.raw.as_mut_ptr() as *mut u8
    }
    /// Read back what the kernel wrote: the transfer's status and each packet's actual length.
    pub fn read_back(&mut self) {
        let packets = self.lens.len();
        let b = self.bytes();
        let status = i32::from_ne_bytes(b[O_STATUS..O_STATUS + 4].try_into().unwrap());
        let actual: Vec<u32> = (0..packets)
            .map(|i| u32::from_ne_bytes(b[URB + i * DESC + 4..URB + i * DESC + 8].try_into().unwrap()))
            .collect();
        self.status = status;
        self.actual = actual;
    }
    /// The id a completed transfer was submitted with, from the kernel's view of it.
    pub fn id_at(raw: *const u8) -> usize {
        let mut v = [0u8; 8];
        unsafe { std::ptr::copy_nonoverlapping(raw.add(O_CONTEXT), v.as_mut_ptr(), 8) };
        u64::from_ne_bytes(v) as usize
    }
    /// Write a completion into the kernel's view (the simulated device does what the kernel would).
    #[cfg(test)]
    pub fn complete(raw: *mut u8, status: i32, actual: &[u32]) {
        unsafe {
            std::ptr::copy_nonoverlapping(status.to_ne_bytes().as_ptr(), raw.add(O_STATUS), 4);
            for (i, a) in actual.iter().enumerate() {
                std::ptr::copy_nonoverlapping(a.to_ne_bytes().as_ptr(), raw.add(URB + i * DESC + 4), 4);
            }
        }
    }
    /// The packet lengths and endpoint as the kernel would read them.
    #[cfg(test)]
    pub fn read_layout(raw: *const u8) -> (u8, Vec<u32>, *const u8) {
        unsafe {
            let ep = *raw.add(O_EP);
            let mut n = [0u8; 4];
            std::ptr::copy_nonoverlapping(raw.add(O_PACKETS), n.as_mut_ptr(), 4);
            let n = i32::from_ne_bytes(n) as usize;
            let lens = (0..n)
                .map(|i| {
                    let mut v = [0u8; 4];
                    std::ptr::copy_nonoverlapping(raw.add(URB + i * DESC), v.as_mut_ptr(), 4);
                    u32::from_ne_bytes(v)
                })
                .collect();
            let mut p = [0u8; 8];
            std::ptr::copy_nonoverlapping(raw.add(O_BUFFER), p.as_mut_ptr(), 8);
            (ep, lens, u64::from_ne_bytes(p) as *const u8)
        }
    }
}

/// What the engine asks of the device. Calls may come from two threads (the stream's and the app's for volume): the
/// kernel serialises them per file.
pub trait Bus: Send + Sync {
    /// A control transfer; the bytes moved. `data` is read from (OUT) or written to (IN, bit 7 of `request_type`).
    fn control(&self, request_type: u8, request: u8, value: u16, index: u16, data: &mut [u8]) -> io::Result<usize>;
    fn set_interface(&self, iface: u8, alt: u8) -> io::Result<()>;
    /// Submit a transfer laid out by Iso::layout.
    fn submit(&self, raw: *mut u8) -> io::Result<()>;
    /// The next completed transfer (its kernel view), waiting for one.
    fn reap(&self) -> io::Result<*mut u8>;
    /// Take back a transfer in flight (it then completes with an error status and is reaped).
    fn discard(&self, raw: *mut u8);
    fn high_speed(&self) -> bool;
    /// Give the interfaces back to the system's own audio driver.
    fn reattach(&self, ifaces: &[u8]);
}

#[cfg(any(target_os = "android", target_os = "linux"))]
pub mod usbfs {
    use super::*;
    #[cfg(not(target_os = "android"))]
    use std::os::raw::c_ulong;
    use std::os::raw::{c_int, c_void};

    const fn ioc(dir: u32, nr: u32, size: u32) -> u32 {
        (dir << 30) | (size << 16) | (0x55 << 8) | nr
    }
    const NONE: u32 = 0;
    const WRITE: u32 = 1;
    const READ: u32 = 2;
    const CONTROL: u32 = ioc(READ | WRITE, 0, 24);
    const SETINTERFACE: u32 = ioc(READ, 4, 8);
    const SUBMITURB: u32 = ioc(READ, 10, URB as u32);
    const DISCARDURB: u32 = ioc(NONE, 11, 0);
    const REAPURB: u32 = ioc(WRITE, 12, 8);
    const IOCTL: u32 = ioc(READ | WRITE, 18, 16);
    const CONNECT: u32 = ioc(NONE, 23, 0);
    const GET_SPEED: u32 = ioc(NONE, 31, 0);

    #[repr(C)]
    struct CtrlTransfer {
        request_type: u8,
        request: u8,
        value: u16,
        index: u16,
        length: u16,
        timeout: u32,
        data: *mut c_void,
    }
    #[repr(C)]
    struct SetInterface {
        iface: u32,
        alt: u32,
    }
    #[repr(C)]
    struct Ioctl {
        ifno: c_int,
        code: c_int,
        data: *mut c_void,
    }

    /// usbdevfs on a file descriptor the app owns (it opened the device and claimed its audio interfaces).
    pub struct UsbFs {
        pub fd: c_int,
    }

    fn call(fd: c_int, request: u32, arg: *mut c_void) -> io::Result<c_int> {
        // (bionic declares ioctl's request as int, glibc as unsigned long)
        #[cfg(target_os = "android")]
        let r = unsafe { libc::ioctl(fd, request as c_int, arg) };
        #[cfg(not(target_os = "android"))]
        let r = unsafe { libc::ioctl(fd, request as c_ulong, arg) };
        if r < 0 { Err(io::Error::last_os_error()) } else { Ok(r) }
    }

    impl Bus for UsbFs {
        fn control(&self, request_type: u8, request: u8, value: u16, index: u16, data: &mut [u8]) -> io::Result<usize> {
            let mut t = CtrlTransfer {
                request_type,
                request,
                value,
                index,
                length: data.len() as u16,
                timeout: 1000,
                data: data.as_mut_ptr() as *mut c_void,
            };
            call(self.fd, CONTROL, &mut t as *mut _ as *mut c_void).map(|n| n as usize)
        }
        fn set_interface(&self, iface: u8, alt: u8) -> io::Result<()> {
            let mut s = SetInterface { iface: iface as u32, alt: alt as u32 };
            call(self.fd, SETINTERFACE, &mut s as *mut _ as *mut c_void).map(|_| ())
        }
        fn submit(&self, raw: *mut u8) -> io::Result<()> {
            call(self.fd, SUBMITURB, raw as *mut c_void).map(|_| ())
        }
        fn reap(&self) -> io::Result<*mut u8> {
            loop {
                let mut out: *mut c_void = std::ptr::null_mut();
                match call(self.fd, REAPURB, &mut out as *mut _ as *mut c_void) {
                    Ok(_) => return Ok(out as *mut u8),
                    Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                    Err(e) => return Err(e),
                }
            }
        }
        fn discard(&self, raw: *mut u8) {
            let _ = call(self.fd, DISCARDURB, raw as *mut c_void);
        }
        fn high_speed(&self) -> bool {
            // (USB_SPEED_HIGH is 3; super speed and above take high-speed audio endpoints too)
            call(self.fd, GET_SPEED, std::ptr::null_mut()).map(|s| s >= 3).unwrap_or(false)
        }
        fn reattach(&self, ifaces: &[u8]) {
            for &i in ifaces {
                let mut c = Ioctl { ifno: i as c_int, code: CONNECT as c_int, data: std::ptr::null_mut() };
                let _ = call(self.fd, IOCTL, &mut c as *mut _ as *mut c_void);
            }
        }
    }
}

/// A simulated device for tests: it consumes OUT packets as a real one would (a transfer completes once the bus time
/// its packets span has passed), answers feedback with a set rate, and records every byte and request.
#[cfg(test)]
pub mod fake {
    use super::*;
    use std::collections::VecDeque;
    use std::sync::{Condvar, Mutex};
    use std::time::{Duration, Instant};

    #[derive(Default)]
    pub struct State {
        pub controls: Vec<(u8, u8, u16, u16, Vec<u8>)>,
        pub interfaces: Vec<(u8, u8)>,
        pub received: Vec<u8>,
        pub packet_frames: Vec<u32>,
        pub reattached: Vec<u8>,
        /// transfers in flight, oldest first, each with when it completes
        flight: VecDeque<(usize, Instant)>,
        discarded: Vec<usize>,
        /// the feedback to answer with (bytes), and the clock rates a UAC2 clock reports
        pub feedback: Vec<u8>,
        pub clock: Vec<u32>,
    }

    pub struct Fake {
        pub state: Mutex<State>,
        cv: Condvar,
        pub high: bool,
        /// bytes per frame of the stream, for counting frames
        pub frame_bytes: usize,
        /// time per packet
        pub packet_time: Duration,
    }

    impl Fake {
        pub fn new(high: bool, frame_bytes: usize) -> Fake {
            Fake {
                state: Mutex::new(State::default()),
                cv: Condvar::new(),
                high,
                frame_bytes,
                packet_time: Duration::from_micros(if high { 125 } else { 1000 }),
            }
        }
    }

    impl Bus for Fake {
        fn control(&self, request_type: u8, request: u8, value: u16, index: u16, data: &mut [u8]) -> io::Result<usize> {
            let mut s = self.state.lock().unwrap();
            // a UAC2 RANGE request on a clock: its rates as discrete sub-ranges
            if request_type == 0xa1 && request == 0x02 && value == 0x0100 {
                let mut r = (s.clock.len() as u16).to_le_bytes().to_vec();
                for &c in &s.clock {
                    for v in [c, c, 0] {
                        r.extend_from_slice(&v.to_le_bytes());
                    }
                }
                let n = r.len().min(data.len());
                data[..n].copy_from_slice(&r[..n]);
                return Ok(n);
            }
            s.controls.push((request_type, request, value, index, data.to_vec()));
            Ok(data.len())
        }
        fn set_interface(&self, iface: u8, alt: u8) -> io::Result<()> {
            self.state.lock().unwrap().interfaces.push((iface, alt));
            Ok(())
        }
        fn submit(&self, raw: *mut u8) -> io::Result<()> {
            let (ep, lens, buffer) = Iso::read_layout(raw);
            let mut s = self.state.lock().unwrap();
            let start = s.flight.back().map(|(_, t)| *t).unwrap_or_else(Instant::now).max(Instant::now());
            let mut at = 0usize;
            if ep & 0x80 == 0 {
                for &l in &lens {
                    let bytes = unsafe { std::slice::from_raw_parts(buffer.add(at), l as usize) };
                    s.received.extend_from_slice(bytes);
                    s.packet_frames.push(l / self.frame_bytes as u32);
                    at += l as usize;
                }
                Iso::complete(raw, 0, &lens);
            } else {
                let fb = s.feedback.clone();
                let n = fb.len().min(lens[0] as usize);
                unsafe { std::ptr::copy_nonoverlapping(fb.as_ptr(), buffer as *mut u8, n) };
                Iso::complete(raw, 0, &[n as u32]);
            }
            let done = start + self.packet_time * lens.len() as u32;
            s.flight.push_back((raw as usize, done));
            self.cv.notify_all();
            Ok(())
        }
        fn reap(&self) -> io::Result<*mut u8> {
            let mut s = self.state.lock().unwrap();
            loop {
                if let Some(i) = s.discarded.pop() {
                    s.flight.retain(|(r, _)| *r != i);
                    Iso::complete(i as *mut u8, -2, &[]);
                    return Ok(i as *mut u8);
                }
                match s.flight.front().copied() {
                    Some((raw, done)) if done <= Instant::now() => {
                        s.flight.pop_front();
                        return Ok(raw as *mut u8);
                    }
                    Some((_, done)) => {
                        let wait = done.saturating_duration_since(Instant::now());
                        s = self.cv.wait_timeout(s, wait).unwrap().0;
                    }
                    None => s = self.cv.wait(s).unwrap(),
                }
            }
        }
        fn discard(&self, raw: *mut u8) {
            let mut s = self.state.lock().unwrap();
            if s.flight.iter().any(|(r, _)| *r == raw as usize) {
                s.discarded.push(raw as usize);
            }
            self.cv.notify_all();
        }
        fn high_speed(&self) -> bool {
            self.high
        }
        fn reattach(&self, ifaces: &[u8]) {
            self.state.lock().unwrap().reattached.extend_from_slice(ifaces);
        }
    }
}
