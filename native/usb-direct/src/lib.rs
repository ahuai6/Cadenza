// The app's own USB audio driver for Android (docs/records/USB-DIRECT.md): Media3 keeps decoding, timing and the media
// session; its audio output (UsbDirect.kt, an AudioOutput) hands the PCM here, and this sends it to the DAC over
// usbdevfs on the file descriptor the app opened with the listener's permission.
pub mod bus;
pub mod engine;
pub mod uac;
#[cfg(target_os = "android")]
mod jni_api;
