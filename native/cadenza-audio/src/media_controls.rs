// The system media controls (Windows' SMTC): the media flyout, the lock screen, and the buttons other devices send.
// The app's own output is a Web Audio graph or this program's Hi-Fi process, neither of which Chromium reports to the
// system, so the app tells this mode what is playing and it keeps a MediaPlayer's controls in step.
//
// Requests arrive as JSON lines on stdin; the buttons pressed and the seeks asked for leave as JSON lines on stdout.
// When the app goes away, stdin closes and the controls go with this process.
#[cfg(windows)]
mod imp {
    use serde::Deserialize;
    use std::io::{BufRead, Write};
    use std::sync::Mutex;
    use windows::core::HSTRING;
    use windows::Foundation::{TimeSpan, TypedEventHandler};
    use windows::Media::Playback::MediaPlayer;
    use windows::Media::{
        MediaPlaybackStatus, MediaPlaybackType, PlaybackPositionChangeRequestedEventArgs,
        SystemMediaTransportControls, SystemMediaTransportControlsButton,
        SystemMediaTransportControlsButtonPressedEventArgs, SystemMediaTransportControlsTimelineProperties,
    };
    use windows::Storage::Streams::{DataWriter, InMemoryRandomAccessStream, RandomAccessStreamReference};
    use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};
    use windows::Win32::UI::Shell::SetCurrentProcessExplicitAppUserModelID;

    /// The covers the app hands over are list thumbnails; anything far larger is not a picture meant for this.
    const COVER_MAX_BYTES: u64 = 8 << 20;
    /// TimeSpan counts 100-nanosecond ticks.
    const TICKS_PER_SECOND: f64 = 10_000_000.0;

    #[derive(Deserialize)]
    #[serde(tag = "op", rename_all = "lowercase")]
    enum Req {
        /// The song shown: its words and its cover (a picture file the app wrote or keeps).
        Song {
            #[serde(default)]
            title: String,
            #[serde(default)]
            artist: String,
            #[serde(default)]
            album: String,
            cover: Option<String>,
        },
        /// Where playback is: its status ("playing", "paused", "stopped", "closed") and the song's time, in seconds.
        State {
            status: String,
            #[serde(default)]
            position: f64,
            #[serde(default)]
            duration: f64,
            #[serde(default)]
            prev: bool,
            #[serde(default)]
            next: bool,
        },
    }

    static OUT: Mutex<()> = Mutex::new(());
    fn emit(v: serde_json::Value) {
        let _held = OUT.lock();
        let mut out = std::io::stdout().lock();
        let _ = writeln!(out, "{v}").and_then(|_| out.flush());
    }

    fn ticks(seconds: f64) -> TimeSpan {
        TimeSpan { Duration: (seconds.max(0.0) * TICKS_PER_SECOND) as i64 }
    }

    fn picture(path: &str) -> windows::core::Result<Option<RandomAccessStreamReference>> {
        let Ok(meta) = std::fs::metadata(path) else { return Ok(None) };
        if !meta.is_file() || meta.len() == 0 || meta.len() > COVER_MAX_BYTES {
            return Ok(None);
        }
        let Ok(bytes) = std::fs::read(path) else { return Ok(None) };
        let stream = InMemoryRandomAccessStream::new()?;
        let writer = DataWriter::CreateDataWriter(&stream)?;
        writer.WriteBytes(&bytes)?;
        writer.StoreAsync()?.join()?;
        writer.FlushAsync()?.join()?;
        // (the stream stays the reference's; the writer lets go of it)
        writer.DetachStream()?;
        stream.Seek(0)?;
        Ok(Some(RandomAccessStreamReference::CreateFromStream(&stream)?))
    }

    fn show(c: &SystemMediaTransportControls, title: &str, artist: &str, album: &str, cover: Option<&str>) -> windows::core::Result<()> {
        let d = c.DisplayUpdater()?;
        d.ClearAll()?;
        d.SetType(MediaPlaybackType::Music)?;
        let m = d.MusicProperties()?;
        m.SetTitle(&HSTRING::from(title))?;
        m.SetArtist(&HSTRING::from(artist))?;
        m.SetAlbumTitle(&HSTRING::from(album))?;
        // (a cover that cannot be read leaves the song shown without one rather than without words)
        if let Some(p) = cover.map(picture).transpose().ok().flatten().flatten() {
            d.SetThumbnail(&p)?;
        }
        d.Update()
    }

    fn state(c: &SystemMediaTransportControls, status: &str, position: f64, duration: f64, prev: bool, next: bool) -> windows::core::Result<()> {
        let s = match status {
            "playing" => MediaPlaybackStatus::Playing,
            "paused" => MediaPlaybackStatus::Paused,
            "stopped" => MediaPlaybackStatus::Stopped,
            _ => MediaPlaybackStatus::Closed,
        };
        // (nothing selected: the controls leave the system's flyout until a song is)
        if s == MediaPlaybackStatus::Closed {
            c.SetPlaybackStatus(s)?;
            c.DisplayUpdater()?.ClearAll()?;
            return c.SetIsEnabled(false);
        }
        c.SetIsEnabled(true)?;
        c.SetPlaybackStatus(s)?;
        c.SetIsPreviousEnabled(prev)?;
        c.SetIsNextEnabled(next)?;
        let t = SystemMediaTransportControlsTimelineProperties::new()?;
        let end = duration.max(0.0);
        t.SetStartTime(ticks(0.0))?;
        t.SetEndTime(ticks(end))?;
        t.SetMinSeekTime(ticks(0.0))?;
        t.SetMaxSeekTime(ticks(end))?;
        t.SetPosition(ticks(position.min(end)))?;
        c.UpdateTimelineProperties(&t)
    }

    pub fn run(app_id: Option<&str>) -> Result<(), String> {
        let fail = |e: windows::core::Error| format!("media controls: {e}");
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            // (the installed app's identity: the system shows its name and icon from the Start menu's shortcut)
            if let Some(id) = app_id {
                let _ = SetCurrentProcessExplicitAppUserModelID(&HSTRING::from(id));
            }
        }
        // A MediaPlayer that never plays: only its controls are used, driven by hand.
        let player = MediaPlayer::new().map_err(fail)?;
        player.CommandManager().and_then(|m| m.SetIsEnabled(false)).map_err(fail)?;
        let c = player.SystemMediaTransportControls().map_err(fail)?;
        c.SetIsEnabled(false).map_err(fail)?;
        c.SetIsPlayEnabled(true).map_err(fail)?;
        c.SetIsPauseEnabled(true).map_err(fail)?;
        c.SetIsStopEnabled(false).map_err(fail)?;
        c.SetPlaybackStatus(MediaPlaybackStatus::Closed).map_err(fail)?;
        c.ButtonPressed(&TypedEventHandler::<SystemMediaTransportControls, SystemMediaTransportControlsButtonPressedEventArgs>::new(
            |_, args| {
                let name = match args.ok()?.Button()? {
                    SystemMediaTransportControlsButton::Play => "play",
                    SystemMediaTransportControlsButton::Pause => "pause",
                    SystemMediaTransportControlsButton::Next => "next",
                    SystemMediaTransportControlsButton::Previous => "prev",
                    SystemMediaTransportControlsButton::Stop => "pause",
                    _ => return Ok(()),
                };
                emit(serde_json::json!({ "button": name }));
                Ok(())
            },
        ))
        .map_err(fail)?;
        c.PlaybackPositionChangeRequested(&TypedEventHandler::<SystemMediaTransportControls, PlaybackPositionChangeRequestedEventArgs>::new(
            |_, args| {
                let at = args.ok()?.RequestedPlaybackPosition()?.Duration as f64 / TICKS_PER_SECOND;
                emit(serde_json::json!({ "seek": at }));
                Ok(())
            },
        ))
        .map_err(fail)?;
        emit(serde_json::json!({ "ready": true }));
        for line in std::io::stdin().lock().lines() {
            let Ok(line) = line else { break };
            if line.trim().is_empty() {
                continue;
            }
            let done = match serde_json::from_str::<Req>(&line) {
                Ok(Req::Song { title, artist, album, cover }) => show(&c, &title, &artist, &album, cover.as_deref()),
                Ok(Req::State { status, position, duration, prev, next }) => state(&c, &status, position, duration, prev, next),
                Err(e) => {
                    emit(serde_json::json!({ "error": e.to_string() }));
                    Ok(())
                }
            };
            if let Err(e) = done {
                emit(serde_json::json!({ "error": e.to_string() }));
            }
        }
        let _ = c.SetPlaybackStatus(MediaPlaybackStatus::Closed);
        let _ = c.DisplayUpdater().and_then(|d| d.ClearAll());
        Ok(())
    }
}

#[cfg(windows)]
pub use imp::run;

#[cfg(not(windows))]
pub fn run(_app_id: Option<&str>) -> Result<(), String> {
    Err("media controls are only kept on Windows".into())
}
