// The voice brief as one MP3: mono, 64 kbit/s, about 2.4 MB for five
// minutes, which a phone plays from a Discord message. The WAV Kokoro makes
// would be 14 MB.
//
// On Windows it is made by Windows itself (Media Foundation's MP3 encoder,
// there since Windows 8): nothing to download or install. Elsewhere, or if
// that fails, by an ffmpeg found on the PATH. Without either there is no
// audio, and the brief goes as text (mod.rs).

use std::path::{Path, PathBuf};
use std::time::Duration;

pub const KBPS: u32 = 64;

fn pcm16(samples: &[f32]) -> Vec<i16> {
    samples.iter().map(|s| (s.clamp(-1.0, 1.0) * 32767.0) as i16).collect()
}

/// Twice the rate, each new sample halfway between its neighbours: for an
/// encoder that only takes 48 kHz (Windows' own).
#[cfg_attr(not(windows), allow(dead_code))]
fn doubled(samples: &[i16]) -> Vec<i16> {
    let mut out = Vec::with_capacity(samples.len() * 2);
    for (i, s) in samples.iter().enumerate() {
        out.push(*s);
        let next = samples.get(i + 1).copied().unwrap_or(*s);
        out.push(((*s as i32 + next as i32) / 2) as i16);
    }
    out
}

/// `samples` at `rate` written to `path` as an MP3; what made it.
pub fn mp3(samples: &[f32], rate: u32, path: &Path) -> Result<&'static str, String> {
    let pcm = pcm16(samples);
    let mut why = Vec::new();
    #[cfg(windows)]
    {
        let (pcm, path_owned) = (pcm.clone(), path.to_path_buf());
        // Its own thread: COM is set up there, and nothing else's apartment is touched.
        let made = std::thread::spawn(move || {
            mf::encode(&pcm, rate, &path_owned).or_else(|first| {
                let twice = doubled(&pcm);
                mf::encode(&twice, rate * 2, &path_owned).map_err(|second| format!("{first}; at {} Hz: {second}", rate * 2))
            })
        })
        .join()
        .unwrap_or_else(|_| Err("the encoder stopped".into()));
        match made {
            Ok(()) if path.metadata().is_ok_and(|m| m.len() > 0) => return Ok("Windows"),
            Ok(()) => why.push("Windows wrote nothing".to_string()),
            Err(e) => why.push(format!("Windows: {e}")),
        }
    }
    match ffmpeg(&pcm, rate, path) {
        Ok(()) => Ok("ffmpeg"),
        Err(e) => {
            why.push(format!("ffmpeg: {e}"));
            Err(why.join("; "))
        }
    }
}

fn ffmpeg_path() -> Option<PathBuf> {
    let name = if cfg!(windows) { "ffmpeg.exe" } else { "ffmpeg" };
    std::env::var_os("PATH").and_then(|p| std::env::split_paths(&p).map(|d| d.join(name)).find(|p| p.is_file()))
}

fn ffmpeg(pcm: &[i16], rate: u32, path: &Path) -> Result<(), String> {
    let exe = ffmpeg_path().ok_or("not found")?;
    let wav = path.with_extension("tmp.wav");
    let samples: Vec<f32> = pcm.iter().map(|s| *s as f32 / 32767.0).collect();
    std::fs::write(&wav, crate::voice::pack::wav(&samples, rate)).map_err(|e| e.to_string())?;
    let mut cmd = std::process::Command::new(exe);
    crate::platform::no_console(&mut cmd);
    cmd.args(["-hide_banner", "-loglevel", "error", "-y", "-i"])
        .arg(&wav)
        .args(["-ac", "1", "-c:a", "libmp3lame", "-b:a", &format!("{KBPS}k")])
        .arg(path)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    let result = match cmd.spawn() {
        Ok(mut child) => {
            let started = std::time::Instant::now();
            loop {
                match child.try_wait() {
                    Ok(Some(status)) if status.success() => break Ok(()),
                    Ok(Some(status)) => break Err(format!("exit {}", status.code().unwrap_or(-1))),
                    Ok(None) if started.elapsed() > Duration::from_secs(180) => {
                        let _ = child.kill();
                        break Err("took too long".into());
                    }
                    Ok(None) => std::thread::sleep(Duration::from_millis(200)),
                    Err(e) => break Err(e.to_string()),
                }
            }
        }
        Err(e) => Err(e.to_string()),
    };
    let _ = std::fs::remove_file(&wav);
    result
}

/// How long an MP3 lasts, from its size at the rate it was made at.
#[cfg(test)]
fn seconds(bytes: u64) -> f64 {
    bytes as f64 * 8.0 / (KBPS as f64 * 1000.0)
}

#[cfg(windows)]
mod mf {
    use std::path::Path;

    use windows::core::HSTRING;
    use windows::Win32::Media::MediaFoundation::*;
    use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_MULTITHREADED};

    /// 16-bit mono PCM at `rate` to an MP3 file, through a sink writer.
    pub fn encode(pcm: &[i16], rate: u32, path: &Path) -> Result<(), String> {
        unsafe {
            let com = CoInitializeEx(None, COINIT_MULTITHREADED).is_ok();
            let result = match MFStartup((MF_SDK_VERSION << 16) | MF_API_VERSION, MFSTARTUP_NOSOCKET) {
                Ok(()) => {
                    let written = write(pcm, rate, path);
                    let _ = MFShutdown();
                    written
                }
                Err(e) => Err(e),
            };
            if com {
                CoUninitialize();
            }
            result.map_err(|e| format!("{:#010x} {}", e.code().0, e.message()))
        }
    }

    unsafe fn write(pcm: &[i16], rate: u32, path: &Path) -> windows::core::Result<()> {
        let _ = std::fs::remove_file(path);
        let out: IMFMediaType = MFCreateMediaType()?;
        out.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Audio)?;
        out.SetGUID(&MF_MT_SUBTYPE, &MFAudioFormat_MP3)?;
        out.SetUINT32(&MF_MT_AUDIO_NUM_CHANNELS, 1)?;
        out.SetUINT32(&MF_MT_AUDIO_SAMPLES_PER_SECOND, rate)?;
        out.SetUINT32(&MF_MT_AUDIO_AVG_BYTES_PER_SECOND, super::KBPS * 1000 / 8)?;
        out.SetUINT32(&MF_MT_AUDIO_BLOCK_ALIGNMENT, 1)?;
        let input: IMFMediaType = MFCreateMediaType()?;
        input.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Audio)?;
        input.SetGUID(&MF_MT_SUBTYPE, &MFAudioFormat_PCM)?;
        input.SetUINT32(&MF_MT_AUDIO_NUM_CHANNELS, 1)?;
        input.SetUINT32(&MF_MT_AUDIO_SAMPLES_PER_SECOND, rate)?;
        input.SetUINT32(&MF_MT_AUDIO_BITS_PER_SAMPLE, 16)?;
        input.SetUINT32(&MF_MT_AUDIO_BLOCK_ALIGNMENT, 2)?;
        input.SetUINT32(&MF_MT_AUDIO_AVG_BYTES_PER_SECOND, rate * 2)?;
        input.SetUINT32(&MF_MT_ALL_SAMPLES_INDEPENDENT, 1)?;
        let url = HSTRING::from(path.as_os_str());
        let writer = MFCreateSinkWriterFromURL(&url, None::<&IMFByteStream>, None::<&IMFAttributes>)?;
        let stream = writer.AddStream(&out)?;
        writer.SetInputMediaType(stream, &input, None::<&IMFAttributes>)?;
        writer.BeginWriting()?;
        // A second of sound per sample.
        let mut time: i64 = 0;
        for chunk in pcm.chunks(rate as usize) {
            let bytes = chunk.len() * 2;
            let buffer = MFCreateMemoryBuffer(bytes as u32)?;
            let mut data: *mut u8 = std::ptr::null_mut();
            buffer.Lock(&mut data, None, None)?;
            std::ptr::copy_nonoverlapping(chunk.as_ptr() as *const u8, data, bytes);
            buffer.Unlock()?;
            buffer.SetCurrentLength(bytes as u32)?;
            let sample = MFCreateSample()?;
            sample.AddBuffer(&buffer)?;
            // In 100 ns units.
            let duration = chunk.len() as i64 * 10_000_000 / rate as i64;
            sample.SetSampleTime(time)?;
            sample.SetSampleDuration(duration)?;
            writer.WriteSample(stream, &sample)?;
            time += duration;
        }
        writer.Finalize()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn samples_are_doubled_halfway_and_the_length_follows_the_rate() {
        assert_eq!(doubled(&[0, 100, -100]), [0, 50, 100, 0, -100, -100]);
        assert_eq!(pcm16(&[0.0, 1.0, -2.0]), [0, 32767, -32767]);
        // Five minutes at 64 kbit/s: 2.4 MB, well under Discord's 8 MB.
        assert_eq!(seconds(2_400_000), 300.0);
    }

    /// CIEL_TEST_MP3=1: a tone made into an MP3 on this computer.
    #[test]
    #[ignore]
    fn a_tone_becomes_an_mp3() {
        let rate = 24_000;
        let tone: Vec<f32> = (0..rate * 3).map(|i| (i as f32 * 440.0 * std::f32::consts::TAU / rate as f32).sin() * 0.3).collect();
        let dir = std::env::temp_dir().join("ciel-mp3-test");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("tone.mp3");
        let by = mp3(&tone, rate as u32, &path).expect("an encoder");
        let size = std::fs::metadata(&path).unwrap().len();
        println!("{by}: {size} bytes, {}", path.display());
        assert!(size > 10_000 && size < 40_000, "{size}");
    }
}
