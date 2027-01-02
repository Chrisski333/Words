// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// Recording audio from the microphone (Insert → Audio → Record audio, as in Pages).
//
// Desktop only (cpal: WASAPI, Core Audio, ALSA/PulseAudio/PipeWire); on Android and iOS the page
// records with the web view (MediaRecorder). The stream lives on its own thread (cpal streams are
// not Send everywhere); the samples are mixed down to mono, reduced to about 22–24 kHz and returned
// as a WAV file (16 bit) when the recording stops.

use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::Instant;

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{SampleFormat, SizedSample};

/// At most this many seconds (the file stays below the 40 MB of a media file).
const MAX_SECONDS: u64 = 13 * 60;

struct Shared {
    samples: Mutex<Vec<i16>>,
    /// The loudest sample since the level was last read (f32 bits).
    peak: AtomicU32,
    full: AtomicBool,
}

struct Running {
    stop: Sender<()>,
    thread: JoinHandle<()>,
    shared: Arc<Shared>,
    rate: u32,
    started: Instant,
}

#[derive(Default)]
pub struct Recorder {
    running: Mutex<Option<Running>>,
}

#[derive(serde::Serialize)]
pub struct Level {
    /// 0 … 1
    pub level: f32,
    pub seconds: f64,
    pub recording: bool,
    /// the maximum length was reached
    pub full: bool,
}

impl Recorder {
    pub fn start(&self) -> Result<(), String> {
        let mut running = self.running.lock().unwrap();
        if running.is_some() {
            return Ok(());
        }
        let shared = Arc::new(Shared { samples: Mutex::new(Vec::new()), peak: AtomicU32::new(0), full: AtomicBool::new(false) });
        let (stop_tx, stop_rx) = mpsc::channel::<()>();
        let (ready_tx, ready_rx) = mpsc::channel::<Result<u32, String>>();
        let s = shared.clone();
        let thread = std::thread::spawn(move || {
            let stream = match open_stream(s) {
                Ok((stream, rate)) => {
                    let _ = ready_tx.send(Ok(rate));
                    stream
                }
                Err(e) => {
                    let _ = ready_tx.send(Err(e));
                    return;
                }
            };
            // until stopped (or the page is gone)
            let _ = stop_rx.recv();
            drop(stream);
        });
        let rate = match ready_rx.recv() {
            Ok(Ok(rate)) => rate,
            Ok(Err(e)) => {
                let _ = thread.join();
                return Err(e);
            }
            Err(_) => return Err("no microphone".into()),
        };
        *running = Some(Running { stop: stop_tx, thread, shared, rate, started: Instant::now() });
        Ok(())
    }

    pub fn level(&self) -> Level {
        let running = self.running.lock().unwrap();
        match running.as_ref() {
            Some(r) => Level {
                level: f32::from_bits(r.shared.peak.swap(0, Ordering::Relaxed)).min(1.0),
                seconds: r.started.elapsed().as_secs_f64(),
                recording: true,
                full: r.shared.full.load(Ordering::Relaxed),
            },
            None => Level { level: 0.0, seconds: 0.0, recording: false, full: false },
        }
    }

    /// Stops the recording and returns it as a WAV file (empty when nothing was recorded).
    pub fn stop(&self) -> Vec<u8> {
        let Some(r) = self.running.lock().unwrap().take() else {
            return Vec::new();
        };
        let _ = r.stop.send(());
        let _ = r.thread.join();
        let samples = std::mem::take(&mut *r.shared.samples.lock().unwrap());
        if samples.is_empty() {
            return Vec::new();
        }
        wav(&samples, r.rate)
    }
}

// The input stream of the default microphone; returns the stream and the rate of the samples kept.
fn open_stream(shared: Arc<Shared>) -> Result<(cpal::Stream, u32), String> {
    let host = cpal::default_host();
    let device = host.default_input_device().ok_or("no microphone")?;
    let supported = device.default_input_config().map_err(|e| e.to_string())?;
    let format = supported.sample_format();
    let config: cpal::StreamConfig = supported.into();
    let channels = config.channels.max(1) as usize;
    let rate = config.sample_rate.0.max(1);
    // keep every n-th (averaged) frame: 44.1/48 kHz → 22.05/24 kHz
    let step = ((rate as f32 / 22_050.0).round() as usize).max(1);
    let kept_rate = rate / step as u32;
    let limit = (kept_rate as u64 * MAX_SECONDS) as usize;
    let mixer = Mixer { shared, channels, step, limit, sum: 0.0, count: 0 };
    let stream = match format {
        SampleFormat::F32 => build::<f32>(&device, &config, mixer),
        SampleFormat::I16 => build::<i16>(&device, &config, mixer),
        SampleFormat::U16 => build::<u16>(&device, &config, mixer),
        SampleFormat::I32 => build::<i32>(&device, &config, mixer),
        SampleFormat::U8 => build::<u8>(&device, &config, mixer),
        SampleFormat::F64 => build::<f64>(&device, &config, mixer),
        other => return Err(format!("unsupported sample format {other}")),
    }?;
    stream.play().map_err(|e| e.to_string())?;
    Ok((stream, kept_rate))
}

struct Mixer {
    shared: Arc<Shared>,
    channels: usize,
    step: usize,
    limit: usize,
    sum: f32,
    count: usize,
}

impl Mixer {
    fn push(&mut self, frames: impl Iterator<Item = f32>) {
        let mut out = self.shared.samples.lock().unwrap();
        let mut peak = f32::from_bits(self.shared.peak.load(Ordering::Relaxed));
        for v in frames {
            peak = peak.max(v.abs());
            self.sum += v;
            self.count += 1;
            if self.count == self.step {
                if out.len() < self.limit {
                    let mono = (self.sum / self.step as f32).clamp(-1.0, 1.0);
                    out.push((mono * i16::MAX as f32) as i16);
                } else {
                    self.shared.full.store(true, Ordering::Relaxed);
                }
                self.sum = 0.0;
                self.count = 0;
            }
        }
        self.shared.peak.store(peak.to_bits(), Ordering::Relaxed);
    }
}

fn build<T>(device: &cpal::Device, config: &cpal::StreamConfig, mut mixer: Mixer) -> Result<cpal::Stream, String>
where
    T: SizedSample + Send + 'static,
    f32: cpal::FromSample<T>,
{
    let channels = mixer.channels;
    device
        .build_input_stream(
            config,
            move |data: &[T], _: &cpal::InputCallbackInfo| {
                // one value per frame: the mean of its channels
                mixer.push(data.chunks(channels).map(|frame| {
                    frame.iter().map(|s| s.to_sample::<f32>()).sum::<f32>() / frame.len() as f32
                }));
            },
            |_| {},
            None,
        )
        .map_err(|e| e.to_string())
}

/// A mono WAV file with 16-bit samples.
pub fn wav(samples: &[i16], rate: u32) -> Vec<u8> {
    let data_len = (samples.len() * 2) as u32;
    let mut out = Vec::with_capacity(44 + data_len as usize);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + data_len).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes()); // PCM
    out.extend_from_slice(&1u16.to_le_bytes()); // mono
    out.extend_from_slice(&rate.to_le_bytes());
    out.extend_from_slice(&(rate * 2).to_le_bytes());
    out.extend_from_slice(&2u16.to_le_bytes());
    out.extend_from_slice(&16u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_len.to_le_bytes());
    for s in samples {
        out.extend_from_slice(&s.to_le_bytes());
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wav_header() {
        let w = wav(&[0, 1000, -1000], 24_000);
        assert_eq!(&w[0..4], b"RIFF");
        assert_eq!(u32::from_le_bytes(w[4..8].try_into().unwrap()), 36 + 6);
        assert_eq!(u32::from_le_bytes(w[24..28].try_into().unwrap()), 24_000);
        assert_eq!(w.len(), 44 + 6);
        assert_eq!(i16::from_le_bytes(w[46..48].try_into().unwrap()), 1000);
    }

    #[test]
    fn mixer_averages_and_limits() {
        let shared = Arc::new(Shared { samples: Mutex::new(Vec::new()), peak: AtomicU32::new(0), full: AtomicBool::new(false) });
        let mut m = Mixer { shared: shared.clone(), channels: 1, step: 2, limit: 2, sum: 0.0, count: 0 };
        m.push([0.5f32, 0.5, -0.5, -0.5, 1.0, 1.0].into_iter());
        let s = shared.samples.lock().unwrap().clone();
        assert_eq!(s.len(), 2);
        assert!((s[0] as f32 / i16::MAX as f32 - 0.5).abs() < 0.001);
        assert!(shared.full.load(Ordering::Relaxed));
        assert_eq!(f32::from_bits(shared.peak.load(Ordering::Relaxed)), 1.0);
    }
}
