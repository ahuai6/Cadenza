//! The installer's progress bar, moved smoothly (build/installer.nsh, the copying page).
//!
//! The installer's own work is a few long steps that each hold its thread — the old version's removal, unpacking,
//! copying — and its own bar jumps with them, and back (the unpacking fills it, then the copying sets it to where the
//! installer's steps are). This little program, started beside the installer with the bar the page shows, moves that
//! bar on its own: forward only, easing towards the end as time goes and as far as the installer's own (hidden) bar has
//! been, never reaching it — until the installer writes "done" into the shown bar's text, when it fills it and ends.
//! It ends too as soon as the bar is gone (the page left, the installer closed).
//!
//! Arguments: the shown bar's window handle, then the installer's own bar's (both decimal).
#![windows_subsystem = "windows"]

use std::time::{Duration, Instant};

type Hwnd = isize;

#[link(name = "user32")]
extern "system" {
    fn IsWindow(hwnd: Hwnd) -> i32;
    fn SendMessageW(hwnd: Hwnd, msg: u32, wparam: usize, lparam: isize) -> isize;
    fn GetWindowTextW(hwnd: Hwnd, text: *mut u16, max: i32) -> i32;
}

const WM_USER: u32 = 0x0400;
const PBM_SETPOS: u32 = WM_USER + 2;
const PBM_GETPOS: u32 = WM_USER + 8;
const PBM_GETRANGE: u32 = WM_USER + 7;

/// the shown bar's range (installer.nsh sets it): positions 0..=SCALE
const SCALE: f64 = 1000.0;
/// how far the bar goes while the installer works: it waits near here for the word that the work is done
const HOLD: f64 = 0.94;
/// the time-driven part's pace (s): it takes about two thirds of what is left in this long
const TAU_S: f64 = 14.0;
/// how much of the whole the installer's own bar stands for when full: it fills with the unpacking alone, and the
/// copying comes after (the bar then creeps on with time, never standing still)
const REAL_SHARE: f64 = 0.65;
/// how quickly the bar follows where it is going (per second: the share of the way covered)
const FOLLOW: f64 = 6.0;
/// the filling at the end (s)
const FILL_S: f64 = 0.35;
const STEP: Duration = Duration::from_millis(16);

fn done(bar: Hwnd) -> bool {
    let mut text = [0u16; 8];
    let n = unsafe { GetWindowTextW(bar, text.as_mut_ptr(), text.len() as i32) };
    n == 4 && String::from_utf16_lossy(&text[..4]) == "done"
}

/// how far the installer's own bar is (0..1), or 0 when it cannot be read
fn real(own: Hwnd) -> f64 {
    if own == 0 || unsafe { IsWindow(own) } == 0 {
        return 0.0;
    }
    let pos = unsafe { SendMessageW(own, PBM_GETPOS, 0, 0) } as f64;
    // PBM_GETRANGE(FALSE): the high end
    let high = unsafe { SendMessageW(own, PBM_GETRANGE, 0, 0) } as f64;
    if high > 0.0 {
        (pos / high).clamp(0.0, 1.0)
    } else {
        0.0
    }
}

fn main() {
    let mut args = std::env::args().skip(1);
    let bar: Hwnd = args.next().and_then(|a| a.parse().ok()).unwrap_or(0);
    let own: Hwnd = args.next().and_then(|a| a.parse().ok()).unwrap_or(0);
    if bar == 0 {
        return;
    }
    let start = Instant::now();
    let mut last = start;
    let mut shown = 0.0_f64;
    let mut furthest = 0.0_f64;
    let mut ending: Option<(Instant, f64)> = None;
    loop {
        if unsafe { IsWindow(bar) } == 0 {
            return;
        }
        let now = Instant::now();
        let dt = now.duration_since(last).as_secs_f64();
        last = now;
        if ending.is_none() && done(bar) {
            ending = Some((now, shown));
        }
        if let Some((at, from)) = ending {
            let k = (now.duration_since(at).as_secs_f64() / FILL_S).min(1.0);
            let eased = 1.0 - (1.0 - k).powi(3);
            shown = from + (1.0 - from) * eased;
            unsafe { SendMessageW(bar, PBM_SETPOS, (shown * SCALE).round() as usize, 0) };
            if k >= 1.0 {
                return;
            }
        } else {
            // where it is going: what the installer's own bar has done and what time has, each taking its share of what
            // is left — so neither stands it still while the other waits — short of the end
            furthest = furthest.max(real(own) * REAL_SHARE);
            let t = now.duration_since(start).as_secs_f64();
            let by_time = 1.0 - (-t / TAU_S).exp();
            let target = HOLD * (1.0 - (1.0 - furthest) * (1.0 - by_time));
            let next = shown + (target - shown) * (1.0 - (-FOLLOW * dt).exp());
            shown = shown.max(next);
            unsafe { SendMessageW(bar, PBM_SETPOS, (shown * SCALE).round() as usize, 0) };
        }
        std::thread::sleep(STEP);
    }
}
