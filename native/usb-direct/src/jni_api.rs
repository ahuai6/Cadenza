// The calls UsbDirect.kt makes. A handle is a boxed, locked Dac; the app closes each one once. No panic crosses into
// the JVM: each call answers its "failed" value instead.
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::{Arc, Mutex};

use jni::objects::{JByteArray, JByteBuffer, JClass};
use jni::sys::{jboolean, jint, jlong, jstring, JNI_TRUE};
use jni::JNIEnv;

use crate::bus::usbfs::UsbFs;
use crate::engine::{Dac, Enc};

type Handle = Mutex<Dac>;

/// why the last open failed
static LAST: Mutex<String> = Mutex::new(String::new());

fn guard<T>(failed: T, f: impl FnOnce() -> T) -> T {
    catch_unwind(AssertUnwindSafe(f)).unwrap_or(failed)
}

fn with<T>(h: jlong, failed: T, f: impl FnOnce(&mut Dac) -> T) -> T {
    if h == 0 {
        return failed;
    }
    // (the handle came from nOpen and lives until nClose)
    let handle = unsafe { &*(h as *const Handle) };
    guard(failed, || match handle.lock() {
        Ok(mut d) => f(&mut d),
        Err(_) => panic!("poisoned"),
    })
}

fn string(env: &mut JNIEnv, s: &str) -> jstring {
    env.new_string(s).map(|j| j.into_raw()).unwrap_or(std::ptr::null_mut())
}

#[no_mangle]
pub extern "system" fn Java_app_cadenza_UsbDirect_nOpen<'l>(env: JNIEnv<'l>, _: JClass<'l>, fd: jint, desc: JByteArray<'l>) -> jlong {
    let Ok(raw) = env.convert_byte_array(&desc) else { return 0 };
    guard(0, || match Dac::open(Arc::new(UsbFs { fd }), &raw) {
        Ok(d) => Box::into_raw(Box::new(Mutex::new(d))) as jlong,
        Err(e) => {
            *LAST.lock().unwrap() = e;
            0
        }
    })
}

#[no_mangle]
pub extern "system" fn Java_app_cadenza_UsbDirect_nLastError<'l>(mut env: JNIEnv<'l>, _: JClass<'l>) -> jstring {
    let e = LAST.lock().map(|e| e.clone()).unwrap_or_default();
    string(&mut env, &e)
}

/// What the device plays, as JSON: {"high":bool,"formats":[[rate,bits,bytes],…]}.
#[no_mangle]
pub extern "system" fn Java_app_cadenza_UsbDirect_nFormats<'l>(mut env: JNIEnv<'l>, _: JClass<'l>, h: jlong) -> jstring {
    let json = with(h, String::new(), |d| {
        let f: Vec<String> = d.formats().iter().map(|(r, f)| format!("[{r},{},{}]", f.valid(), f.bytes())).collect();
        format!("{{\"high\":{},\"formats\":[{}]}}", d.high, f.join(","))
    });
    string(&mut env, &json)
}

/// What a stream for input at `rate` in `enc` would get, as JSON: [device rate, bits that count, bytes a sample], or "".
#[no_mangle]
pub extern "system" fn Java_app_cadenza_UsbDirect_nChoose<'l>(mut env: JNIEnv<'l>, _: JClass<'l>, h: jlong, rate: jint, enc: jint) -> jstring {
    let json = with(h, String::new(), |d| {
        Enc::from_code(enc)
            .and_then(|e| d.choose(rate.max(1) as u32, e))
            .map(|(r, f)| format!("[{r},{},{}]", f.valid(), f.bytes()))
            .unwrap_or_default()
    });
    string(&mut env, &json)
}

/// Play out what is held back for the end of a stream (the resampler's last part): true once it is all in the ring.
#[no_mangle]
pub extern "system" fn Java_app_cadenza_UsbDirect_nDrain<'l>(_: JNIEnv<'l>, _: JClass<'l>, h: jlong) -> jboolean {
    with(h, 1, |d| d.drain() as jboolean)
}

/// Start a stream for input at `rate`, `ch` channels, encoding `enc` (16, 24, 32 or 0x46 for float): the device's rate,
/// 0 when it cannot (the reason in nError).
#[no_mangle]
pub extern "system" fn Java_app_cadenza_UsbDirect_nStart<'l>(_: JNIEnv<'l>, _: JClass<'l>, h: jlong, rate: jint, ch: jint, enc: jint) -> jint {
    with(h, 0, |d| {
        let Some(enc) = Enc::from_code(enc) else {
            d.set_error(format!("encoding {enc}"));
            return 0;
        };
        match d.start(rate.max(1) as u32, ch.max(1) as usize, enc) {
            Ok(r) => r as jint,
            Err(e) => {
                d.set_error(e);
                0
            }
        }
    })
}

#[no_mangle]
pub extern "system" fn Java_app_cadenza_UsbDirect_nError<'l>(mut env: JNIEnv<'l>, _: JClass<'l>, h: jlong) -> jstring {
    let e = with(h, String::new(), |d| d.failure().unwrap_or_else(|| d.error().to_string()));
    string(&mut env, &e)
}

/// Bytes `[off, off + len)` of a direct buffer into the ring: the bytes taken.
#[no_mangle]
pub extern "system" fn Java_app_cadenza_UsbDirect_nWrite<'l>(env: JNIEnv<'l>, _: JClass<'l>, h: jlong, buf: JByteBuffer<'l>, off: jint, len: jint) -> jint {
    let (Ok(addr), Ok(cap)) = (env.get_direct_buffer_address(&buf), env.get_direct_buffer_capacity(&buf)) else { return 0 };
    let (off, len) = (off.max(0) as usize, len.max(0) as usize);
    if off + len > cap {
        return 0;
    }
    // (the buffer outlives the call; only this range is read)
    let data = unsafe { std::slice::from_raw_parts(addr.add(off), len) };
    with(h, 0, |d| d.write(data) as jint)
}

#[no_mangle]
pub extern "system" fn Java_app_cadenza_UsbDirect_nPlay<'l>(_: JNIEnv<'l>, _: JClass<'l>, h: jlong, on: jboolean) {
    with(h, (), |d| d.set_playing(on == JNI_TRUE));
}

#[no_mangle]
pub extern "system" fn Java_app_cadenza_UsbDirect_nMute<'l>(_: JNIEnv<'l>, _: JClass<'l>, h: jlong, on: jboolean) {
    with(h, (), |d| d.set_muted(on == JNI_TRUE));
}

/// The volume (linear 0..1): true when the device's own volume control took it (the samples untouched).
#[no_mangle]
pub extern "system" fn Java_app_cadenza_UsbDirect_nVolume<'l>(_: JNIEnv<'l>, _: JClass<'l>, h: jlong, gain: jni::sys::jfloat) -> jboolean {
    with(h, 0, |d| d.set_volume(gain as f64) as jboolean)
}

#[no_mangle]
pub extern "system" fn Java_app_cadenza_UsbDirect_nFlush<'l>(_: JNIEnv<'l>, _: JClass<'l>, h: jlong) {
    with(h, (), |d| d.flush());
}

#[no_mangle]
pub extern "system" fn Java_app_cadenza_UsbDirect_nHalt<'l>(_: JNIEnv<'l>, _: JClass<'l>, h: jlong) {
    with(h, (), |d| d.halt());
}

/// Microseconds the device has been sent since the stream started (or its last flush).
#[no_mangle]
pub extern "system" fn Java_app_cadenza_UsbDirect_nPlayedUs<'l>(_: JNIEnv<'l>, _: JClass<'l>, h: jlong) -> jlong {
    with(h, 0, |d| {
        let (frames, rate) = d.played();
        if rate == 0 { 0 } else { (frames as u128 * 1_000_000 / rate as u128) as jlong }
    })
}

#[no_mangle]
pub extern "system" fn Java_app_cadenza_UsbDirect_nQueued<'l>(_: JNIEnv<'l>, _: JClass<'l>, h: jlong) -> jint {
    with(h, 0, |d| d.queued_frames() as jint)
}

#[no_mangle]
pub extern "system" fn Java_app_cadenza_UsbDirect_nCapacity<'l>(_: JNIEnv<'l>, _: JClass<'l>, h: jlong) -> jint {
    with(h, 0, |d| d.capacity_frames() as jint)
}

#[no_mangle]
pub extern "system" fn Java_app_cadenza_UsbDirect_nUnderruns<'l>(_: JNIEnv<'l>, _: JClass<'l>, h: jlong) -> jint {
    with(h, 0, |d| d.underruns() as jint)
}

#[no_mangle]
pub extern "system" fn Java_app_cadenza_UsbDirect_nFailed<'l>(_: JNIEnv<'l>, _: JClass<'l>, h: jlong) -> jboolean {
    with(h, 0, |d| d.failure().is_some() as jboolean)
}

/// Stop everything and give the device back to the system's audio driver; the handle is gone.
#[no_mangle]
pub extern "system" fn Java_app_cadenza_UsbDirect_nClose<'l>(_: JNIEnv<'l>, _: JClass<'l>, h: jlong) {
    if h == 0 {
        return;
    }
    let handle = unsafe { Box::from_raw(h as *mut Handle) };
    guard((), || {
        if let Ok(d) = handle.into_inner() {
            d.close();
        }
    });
}
