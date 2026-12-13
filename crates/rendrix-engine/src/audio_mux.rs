use anyhow::{Context, Result, ensure};
use rendrix_engine::audio_pcm::{
    CompositionClock, MAX_TRACKS, SAMPLE_RATE, StereoPcm, Track, TrackSource,
};
use rendrix_engine::audio_wav::{StreamingWav, decode_stereo_pcm16_wav, open_streaming_wav};
use rendrix_engine::tool_probe::{capture, executable};
use std::{
    collections::{HashMap, HashSet, VecDeque, hash_map::Entry},
    ffi::OsStr,
    io::{self, BufWriter, Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::Arc,
    time::Duration,
};

/// Both AAC containers carry the same codec, but only M4A stores trim metadata.
#[derive(Clone, Copy, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum AudioFormat {
    Wav,
    Mp3,
    Aac,
    M4a,
}

impl AudioFormat {
    pub(crate) fn encoder(self) -> &'static str {
        match self {
            Self::Wav => "pcm_s16le",
            Self::Mp3 => "libmp3lame",
            Self::Aac | Self::M4a => "aac",
        }
    }

    pub(crate) fn compressed(self) -> bool {
        !matches!(self, Self::Wav)
    }

    pub(crate) fn needs_final_encode(self, sample_rate: u32) -> bool {
        self.compressed() || sample_rate != SAMPLE_RATE
    }

    pub(crate) fn encode(
        self,
        source_wav: &Path,
        output: &Path,
        samples: u64,
        bitrate: Option<u32>,
        sample_rate: u32,
    ) -> Result<serde_json::Value> {
        let (muxer, codec) = match self {
            Self::Mp3 => ("mp3", "mp3"),
            Self::Aac => ("adts", "aac"),
            Self::M4a => ("ipod", "aac"),
            Self::Wav => ("wav", "pcm_s16le"),
        };
        let mut command = Command::new(executable("ffmpeg"));
        command
            .args(["-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-i"])
            .arg(source_wav)
            .args([
                "-map",
                "0:a:0",
                "-map_metadata",
                "-1",
                "-c:a",
                self.encoder(),
            ]);
        let output_samples = (samples * u64::from(sample_rate)).div_ceil(u64::from(SAMPLE_RATE));
        if self.compressed() {
            command
                .arg("-b:a")
                .arg(bitrate.map_or_else(|| "192k".to_owned(), |bps| bps.to_string()));
            if sample_rate != SAMPLE_RATE {
                command.args(["-ar", &sample_rate.to_string()]);
            }
        } else {
            // Resample the complete mixed timeline, never individual frame chunks.
            // A final sample can differ by backend rounding; make WAV's length exact.
            command.args([
                "-af",
                &format!(
                    "aresample={sample_rate},apad=whole_len={output_samples},atrim=end_sample={output_samples}"
                ),
            ]);
        }
        if matches!(self, Self::M4a) {
            command.args(["-movflags", "+faststart"]);
        }
        let status = command
            .args(["-f", muxer])
            .arg(output)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::inherit())
            .status()
            .context("Could not start FFmpeg audio encoder")?;
        ensure!(status.success(), "FFmpeg {codec} audio encoding failed");

        let probe = rendrix_engine::tool_probe::short_probe(
            Command::new(executable("ffprobe"))
                .args([
                    "-v",
                    "error",
                    "-show_entries",
                    if matches!(self, Self::Wav) {
                        "stream=codec_name,codec_type,sample_rate,channels,duration_ts,time_base"
                    } else {
                        "stream=codec_name,codec_type,sample_rate,channels,duration"
                    },
                    "-of",
                    "json",
                ])
                .arg(output),
        )?;
        ensure!(
            probe.status.success(),
            "ffprobe could not verify {codec} output"
        );
        let metadata: serde_json::Value = serde_json::from_slice(&probe.stdout)?;
        let streams = metadata["streams"]
            .as_array()
            .context("No audio output streams")?;
        ensure!(streams.len() == 1, "Expected one audio-only stream");
        let stream = &streams[0];
        ensure!(
            stream["codec_type"] == "audio"
                && stream["codec_name"] == codec
                && stream["sample_rate"]
                    .as_str()
                    .and_then(|s| s.parse::<u32>().ok())
                    == Some(sample_rate)
                && stream["channels"] == 2,
            "Unexpected audio format: {metadata}"
        );
        // ADTS has no container duration; ffprobe estimates it from the bit rate.
        // Other containers report a duration including at most a little priming/padding.
        if matches!(self, Self::Wav) {
            ensure!(
                stream["time_base"].as_str() == Some(format!("1/{sample_rate}").as_str())
                    && stream["duration_ts"].as_u64() == Some(output_samples),
                "Incorrect resampled WAV length: expected {output_samples} samples"
            );
        } else if !matches!(self, Self::Aac) {
            let expected = samples as f64 / f64::from(SAMPLE_RATE);
            let duration = stream["duration"]
                .as_str()
                .context("Missing audio duration")?
                .parse::<f64>()?;
            ensure!(
                (duration - expected).abs() <= 0.1,
                "Incorrect audio duration: {duration} vs {expected}"
            );
        }
        Ok(metadata)
    }
}

#[derive(Clone, Copy, Eq, Hash, PartialEq)]
pub(crate) struct Tempo {
    rate_bits: u64,
    varispeed: bool,
    pitch_bits: u64,
    start: u32,
    end: Option<u32>,
}

impl Tempo {
    pub(crate) fn new(
        rate: f64,
        start: u32,
        end: Option<u32>,
        varispeed: bool,
        pitch: f64,
    ) -> Result<Self> {
        ensure!(
            (0.5..=2.0).contains(&rate),
            "Audio playback rate must be 0.5..=2"
        );
        ensure!(
            end.is_none_or(|end| end > start),
            "Audio tempo trim end must follow the start"
        );
        ensure!(
            (0.5..=2.0).contains(&pitch),
            "Audio pitch multiplier must be 0.5..=2"
        );
        Ok(Self {
            pitch_bits: pitch.to_bits(),
            rate_bits: rate.to_bits(),
            varispeed,
            start,
            end,
        })
    }
}

#[derive(Clone, Copy, Eq, Hash, PartialEq)]
enum Decode {
    Wav,
    Normalized(u32, Option<Tempo>),
    Video(u32, i64, Option<Tempo>),
}

/// A render-scoped snapshot keyed by canonical source and decoding options.
#[derive(Default)]
pub(crate) struct DecodedSources {
    entries: HashMap<(PathBuf, Decode), Arc<StereoPcm>>,
    decoded_bytes: usize,
    normalized_lengths: HashMap<(PathBuf, u32), u32>,
    silent_videos: HashSet<PathBuf>,
}

impl DecodedSources {
    pub(crate) fn load(
        &mut self,
        canonical_path: PathBuf,
        normalize: bool,
    ) -> Result<Arc<StereoPcm>> {
        if normalize {
            self.load_normalized(canonical_path, 0, None)
        } else {
            self.load_with(canonical_path, Decode::Wav, decode_stereo_pcm16_wav)
        }
    }

    pub(crate) fn load_normalized(
        &mut self,
        path: PathBuf,
        stream: u32,
        tempo: Option<Tempo>,
    ) -> Result<Arc<StereoPcm>> {
        self.load_with(path, Decode::Normalized(stream, tempo), |path| {
            decode_with_ffmpeg(path, stream, tempo, None)
        })
    }

    pub(crate) fn normalized_sample_count(&mut self, path: &Path, stream: u32) -> Result<u32> {
        if let Some(source) = self
            .entries
            .get(&(path.to_path_buf(), Decode::Normalized(stream, None)))
        {
            return Ok(source.sample_count());
        }
        let key = (path.to_path_buf(), stream);
        if let Some(&count) = self.normalized_lengths.get(&key) {
            return Ok(count);
        }
        ensure!(
            self.normalized_lengths.len() < 16,
            "Audio export exceeds 16 source lengths"
        );
        // Keep only the length, not a duplicate unmodified PCM buffer.
        let count = decode_with_ffmpeg(path, stream, None, None)?.sample_count();
        self.normalized_lengths.insert(key, count);
        Ok(count)
    }

    pub(crate) fn load_video(
        &mut self,
        path: PathBuf,
        origin: i64,
        selection: Option<u32>,
        tempo: Option<Tempo>,
    ) -> Result<Option<Arc<StereoPcm>>> {
        if selection.is_none() && self.silent_videos.contains(&path) {
            return Ok(None);
        }
        let stream = selection.unwrap_or_default();
        let key = Decode::Video(stream, origin, tempo);
        if let Some(source) = self.entries.get(&(path.clone(), key)) {
            return Ok(Some(Arc::clone(source)));
        }
        let mut probe = Command::new(executable("ffprobe"));
        probe
            .args([
                "-v",
                "error",
                "-protocol_whitelist",
                "file,pipe",
                "-select_streams",
                &format!("a:{stream}"),
                "-show_entries",
                "stream=index",
                "-of",
                "csv=p=0",
            ])
            .arg(&path);
        let output = capture(&mut probe, Duration::from_secs(30), 4096)?;
        ensure!(
            output.status.success(),
            "Could not probe video audio {}: {}",
            path.display(),
            String::from_utf8_lossy(&output.stderr)
        );
        if output.stdout.iter().all(u8::is_ascii_whitespace) {
            ensure!(
                selection.is_none(),
                "Audio stream {stream} not found in {}",
                path.display()
            );
            self.silent_videos.insert(path);
            return Ok(None);
        }
        self.load_with(path, key, |path| {
            decode_with_ffmpeg(path, stream, tempo, Some(origin))
        })
        .map(Some)
    }

    fn load_with(
        &mut self,
        canonical_path: PathBuf,
        options: Decode,
        decode: impl FnOnce(&Path) -> Result<StereoPcm>,
    ) -> Result<Arc<StereoPcm>> {
        let count = self.entries.len();
        match self.entries.entry((canonical_path, options)) {
            Entry::Occupied(entry) => Ok(Arc::clone(entry.get())),
            Entry::Vacant(entry) => {
                ensure!(count < 16, "Audio export exceeds 16 decoded sources");
                let source = Arc::new(decode(&entry.key().0)?);
                let bytes = self.decoded_bytes + source.decoded_bytes();
                ensure!(
                    bytes <= 128 * 1024 * 1024,
                    "Audio export exceeds 128 MiB of decoded PCM"
                );
                self.decoded_bytes = bytes;
                Ok(Arc::clone(entry.insert(source)))
            }
        }
    }
}

fn append_tempo_filters(filters: &mut Vec<String>, mut ratio: f64) {
    // The supported combined ratios are 0.25..=4. Keep each filter in
    // 0.5..=2; higher rates can skip samples rather than time-stretch them.
    if ratio < 0.5 {
        filters.push("atempo=0.5".into());
        ratio *= 2.0;
    } else if ratio > 2.0 {
        filters.push("atempo=2".into());
        ratio /= 2.0;
    }
    if (ratio - 1.0).abs() > 1.0e-12 {
        filters.push(format!("atempo={ratio}"));
    }
}

fn decode_with_ffmpeg(
    path: &Path,
    stream: u32,
    tempo: Option<Tempo>,
    video_origin: Option<i64>,
) -> Result<StereoPcm> {
    ensure!(
        path.metadata()?.is_file(),
        "Audio input must be a regular file"
    );
    let mut command = Command::new(executable("ffmpeg"));
    if video_origin.is_some() {
        command.arg("-copyts");
    }
    command
        .args([
            "-v",
            "error",
            "-xerror",
            "-nostdin",
            "-threads",
            "1",
            "-protocol_whitelist",
            "file,pipe",
            "-i",
        ])
        .arg(path);
    let mut filters = Vec::new();
    if let Some(origin) = video_origin {
        filters.push(format!(
            "aresample={SAMPLE_RATE},asettb=1/{SAMPLE_RATE},asetpts=PTS-({origin}),aresample={SAMPLE_RATE}:async=1:first_pts=0"
        ));
    }
    if let Some(tempo) = tempo {
        if video_origin.is_none() {
            filters.push(format!("aresample={SAMPLE_RATE}"));
        }
        let mut trim = format!("atrim=start_sample={}", tempo.start);
        if let Some(end) = tempo.end {
            trim.push_str(&format!(":end_sample={end}"));
        }
        filters.push(trim);
        filters.push("asetpts=N/SR/TB".to_owned());
        let rate = f64::from_bits(tempo.rate_bits);
        let pitch = f64::from_bits(tempo.pitch_bits);
        if tempo.varispeed || pitch != 1.0 {
            // Reinterpret the source samples to move the pitch, then restore the
            // requested speed with pitch-preserving tempo adjustment if needed.
            let mix_rate = f64::from(SAMPLE_RATE);
            let combined_pitch = pitch * if tempo.varispeed { rate } else { 1.0 };
            let playback_hz = (mix_rate * combined_pitch).round() as u32;
            if playback_hz != SAMPLE_RATE {
                filters.push(format!("asetrate={playback_hz},aresample={SAMPLE_RATE}"));
            }
            // With no independent pitch adjustment, retain the original varispeed path.
            if pitch != 1.0 {
                append_tempo_filters(&mut filters, rate * mix_rate / f64::from(playback_hz));
            }
        } else {
            filters.push(format!("atempo={rate}"));
        }
    }
    if !filters.is_empty() {
        command.args(["-af", &filters.join(",")]);
    }
    command.args([
        "-map",
        &format!("0:a:{stream}"),
        "-vn",
        "-sn",
        "-dn",
        "-ac",
        "2",
        "-ar",
        "48000",
        "-c:a",
        "pcm_f32le",
        "-f",
        "f32le",
        "pipe:1",
    ]);
    let output =
        capture(&mut command, Duration::from_secs(30), 64 * 1024 * 1024).with_context(|| {
            format!(
                "Could not decode audio stream {stream} from {}",
                path.display()
            )
        })?;
    ensure!(
        output.status.success(),
        "Could not decode audio stream {stream} from {}: {}",
        path.display(),
        String::from_utf8_lossy(&output.stderr)
    );
    let (frames, remainder) = output.stdout.as_chunks::<8>();
    ensure!(
        remainder.is_empty(),
        "Audio decoder returned incomplete stereo PCM"
    );
    if video_origin.is_some() && tempo.is_some() && frames.is_empty() {
        // The selected interval can contain no audio even when the input has an audio stream.
        return StereoPcm::new(vec![[0.0; 2]]);
    }
    let samples = frames
        .iter()
        .map(|&[a, b, c, d, e, f, g, h]| {
            [
                f32::from_le_bytes([a, b, c, d]),
                f32::from_le_bytes([e, f, g, h]),
            ]
        })
        .collect();
    StereoPcm::new(samples)
}

pub(crate) struct SoundTrack {
    pub source: SoundSource,
    pub start_frame: u32,
    pub duration_frames: u32,
    pub gain: f32,
    pub trim_samples: u32,
    pub fade_in_frames: u32,
    pub fade_out_frames: u32,
}

pub(crate) enum SoundSource {
    Decoded(Arc<StereoPcm>),
    Streaming { path: PathBuf, length: u32 },
}

impl SoundSource {
    pub fn validate_trim(&self, trim: u32) -> Result<()> {
        let sample_count = match self {
            Self::Decoded(pcm) => pcm.sample_count(),
            Self::Streaming { length, .. } => *length,
        };
        ensure!(trim < sample_count, "Audio trim is past the source");
        Ok(())
    }
}

pub(crate) const MAX_SCHEDULED_AUDIO_CUES: usize = 2048;
const MAX_OPEN_WAVS: usize = 16;

#[derive(Default)]
struct WavReaders(VecDeque<(PathBuf, StreamingWav)>);

impl WavReaders {
    fn read(
        &mut self,
        path: &Path,
        length: u32,
        start: u64,
        count: u64,
    ) -> Result<Option<StereoPcm>> {
        if start >= u64::from(length) {
            return Ok(None);
        }
        let reader = self
            .0
            .iter()
            .position(|(key, _)| key == path)
            .and_then(|index| self.0.remove(index));
        let (key, mut wav) = match reader {
            Some(reader) => reader,
            None => {
                if self.0.len() >= MAX_OPEN_WAVS {
                    self.0.pop_front();
                }
                let wav = open_streaming_wav(path)?.with_context(|| {
                    format!("Soundtrack WAV format changed: {}", path.display())
                })?;
                ensure!(
                    wav.sample_count() == length,
                    "Soundtrack WAV length changed: {}",
                    path.display()
                );
                (path.to_path_buf(), wav)
            }
        };
        let window = wav.read_window(start, count)?;
        self.0.push_back((key, wav));
        Ok(window)
    }
}

#[derive(Default)]
pub(crate) struct Soundtracks {
    pub tracks: Vec<SoundTrack>,
    checked_wavs: HashMap<PathBuf, Option<u32>>,
    readers: WavReaders,
}

impl Soundtracks {
    pub fn is_empty(&self) -> bool {
        self.tracks.is_empty()
    }

    pub fn load_source(
        &mut self,
        path: PathBuf,
        normalize: bool,
        decoded_sources: &mut DecodedSources,
    ) -> Result<SoundSource> {
        if !normalize {
            let count = match self.checked_wavs.entry(path.clone()) {
                Entry::Occupied(entry) => *entry.get(),
                Entry::Vacant(entry) => {
                    let decoded = open_streaming_wav(entry.key())?;
                    *entry.insert(decoded.as_ref().map(StreamingWav::sample_count))
                }
            };
            if let Some(length) = count {
                return Ok(SoundSource::Streaming { path, length });
            }
        }
        decoded_sources
            .load(path, normalize)
            .map(SoundSource::Decoded)
    }

    pub fn validate_overlaps(&self) -> Result<()> {
        let mut timeline = Vec::with_capacity(self.tracks.len() * 2);
        for track in &self.tracks {
            timeline.push((track.start_frame, true));
            timeline.push((track.start_frame + track.duration_frames, false));
        }
        // End events sort first at a shared boundary: spans are half-open.
        timeline.sort_unstable();
        let mut active = 0;
        for (_, starts) in timeline {
            if starts {
                active += 1;
                ensure!(
                    active <= MAX_TRACKS,
                    "At most {MAX_TRACKS} external audio cues may overlap"
                );
            } else {
                active -= 1;
            }
        }
        Ok(())
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum VideoFormat {
    Mp4,
    MatroskaAvc,
    MatroskaHevc,
    MatroskaAv1,
    Hevc,
    Av1Mp4,
    ProRes,
    WebmVp8,
    WebmVp9,
    WebmAv1,
}

impl VideoFormat {
    pub fn is_webm(self) -> bool {
        matches!(self, Self::WebmVp8 | Self::WebmVp9 | Self::WebmAv1)
    }

    pub fn is_matroska(self) -> bool {
        self.is_webm()
            || matches!(
                self,
                Self::MatroskaAvc | Self::MatroskaHevc | Self::MatroskaAv1
            )
    }

    pub fn is_hevc(self) -> bool {
        matches!(self, Self::Hevc | Self::MatroskaHevc)
    }

    pub fn is_av1(self) -> bool {
        matches!(self, Self::Av1Mp4 | Self::MatroskaAv1 | Self::WebmAv1)
    }

    pub fn extension(self) -> &'static str {
        match self {
            Self::Mp4 | Self::Hevc | Self::Av1Mp4 => "mp4",
            Self::MatroskaAvc | Self::MatroskaHevc | Self::MatroskaAv1 => "mkv",
            Self::ProRes => "mov",
            Self::WebmVp8 | Self::WebmVp9 | Self::WebmAv1 => "webm",
        }
    }

    pub fn video_codec(self) -> &'static str {
        match self {
            Self::Mp4 | Self::MatroskaAvc => "h264",
            Self::Hevc | Self::MatroskaHevc => "hevc",
            Self::Av1Mp4 | Self::MatroskaAv1 | Self::WebmAv1 => "av1",
            Self::ProRes => "prores",
            Self::WebmVp8 => "vp8",
            Self::WebmVp9 => "vp9",
        }
    }

    pub(crate) fn default_audio_codec(self) -> VideoAudioCodec {
        match self {
            Self::Mp4 | Self::Hevc | Self::Av1Mp4 => VideoAudioCodec::Aac,
            Self::ProRes | Self::MatroskaAvc | Self::MatroskaHevc | Self::MatroskaAv1 => {
                VideoAudioCodec::Pcm16
            }
            Self::WebmVp8 | Self::WebmVp9 | Self::WebmAv1 => VideoAudioCodec::Opus,
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum VideoAudioCodec {
    Aac,
    Mp3,
    Opus,
    #[serde(rename = "pcm-16")]
    Pcm16,
}

impl VideoAudioCodec {
    fn name(self) -> &'static str {
        match self {
            Self::Aac => "aac",
            Self::Mp3 => "mp3",
            Self::Opus => "opus",
            Self::Pcm16 => "pcm_s16le",
        }
    }

    fn encoder(self) -> &'static str {
        match self {
            Self::Mp3 => "libmp3lame",
            Self::Opus => "libopus",
            _ => self.name(),
        }
    }
}

pub(crate) fn validate_bitrate(
    bps: u32,
    kind: Option<AudioFormat>,
    codec: VideoAudioCodec,
    gif: bool,
) -> Result<()> {
    let (pcm, mp3) = match kind {
        Some(format) => (
            matches!(format, AudioFormat::Wav),
            matches!(format, AudioFormat::Mp3),
        ),
        None => (
            codec == VideoAudioCodec::Pcm16,
            codec == VideoAudioCodec::Mp3,
        ),
    };
    ensure!(
        !gif && !pcm,
        "audio_bitrate requires compressed audio, not GIF or PCM"
    );
    ensure!(
        (8000..=512000).contains(&bps),
        "audio_bitrate must be 8000..512000 bits per second"
    );
    if mp3 {
        ensure!(
            bps.is_multiple_of(1000)
                && [
                    32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320
                ]
                .contains(&(bps / 1000)),
            "MP3 requires a standard 32k–320k bitrate at 48 kHz"
        );
    }
    Ok(())
}

#[derive(Clone, Copy)]
pub(crate) struct MuxAudio {
    format: VideoFormat,
    codec: VideoAudioCodec,
    bitrate: Option<u32>,
    preserve_metadata: bool,
    sample_rate: u32,
}

impl MuxAudio {
    pub(crate) fn new(
        format: VideoFormat,
        audio_only: Option<AudioFormat>,
        requested: Option<VideoAudioCodec>,
        bitrate: Option<u32>,
        gif: bool,
        preserve_metadata: bool,
        sample_rate: u32,
    ) -> Result<Self> {
        let default = format.default_audio_codec();
        let codec = requested.unwrap_or(default);
        ensure!(
            requested.is_none()
                || (!gif
                    && audio_only.is_none()
                    && (codec == default
                        || (format.is_matroska() && codec == VideoAudioCodec::Opus)
                        || (format == VideoFormat::ProRes && codec == VideoAudioCodec::Aac)
                        || (format == VideoFormat::Mp4 && codec == VideoAudioCodec::Mp3)
                        || (matches!(format, VideoFormat::Mp4 | VideoFormat::Hevc)
                            && codec == VideoAudioCodec::Pcm16))),
            "audio_codec is not supported for this output"
        );
        if let Some(bps) = bitrate {
            validate_bitrate(bps, audio_only, codec, gif)?;
        }
        Ok(Self {
            format,
            codec,
            bitrate,
            preserve_metadata,
            sample_rate,
        })
    }
}

/// Source-clock frames with a dense, zero-origin destination clock for cut exports.
#[derive(Clone, Copy)]
pub(crate) struct AudioTimeline<'a> {
    pub(crate) ranges: &'a [std::ops::Range<u32>],
    pub(crate) dense: bool,
}

impl AudioTimeline<'_> {
    pub(crate) fn samples(&self, clock: &CompositionClock) -> u64 {
        if self.dense {
            clock.sample_offset(
                self.ranges
                    .iter()
                    .map(|range| range.end - range.start)
                    .sum(),
            )
        } else {
            let range = &self.ranges[0];
            clock.sample_offset(range.end) - clock.sample_offset(range.start)
        }
    }

    pub(crate) fn frames<'a>(
        self,
        clock: &'a CompositionClock,
    ) -> impl Iterator<Item = (u32, i64)> + 'a
    where
        Self: 'a,
    {
        let mut output_start = 0;
        self.ranges
            .iter()
            .cloned()
            .enumerate()
            .filter_map(move |(index, mut range)| {
                // Coalesce physically adjacent ranges so only actual cuts can alter PCM.
                if index > 0 && self.ranges[index - 1].end == range.start {
                    return None;
                }
                for next in &self.ranges[index + 1..] {
                    if next.start != range.end {
                        break;
                    }
                    range.end = next.end;
                }
                let output_end = output_start + (range.end - range.start);
                let delta = if self.dense {
                    let output_samples =
                        clock.sample_offset(output_end) - clock.sample_offset(output_start);
                    let source_samples =
                        clock.sample_offset(range.end) - clock.sample_offset(range.start);
                    output_samples as i64 - source_samples as i64
                } else {
                    0
                };
                output_start = output_end;
                Some((range, delta))
            })
            .flat_map(|(range, delta)| {
                let end = range.end;
                range.map(move |frame| (frame, if frame + 1 == end { delta } else { 0 }))
            })
    }
}

/// Write an exact-length soundtrack alongside pre-encoded video, using a
/// separate staged file. The caller validates and publishes that file.
pub(crate) fn mux(
    ffmpeg: &OsStr,
    video: &Path,
    output: &Path,
    sources: &mut Soundtracks,
    fps: u32,
    timeline: AudioTimeline<'_>,
    settings: MuxAudio,
) -> Result<()> {
    let clock = CompositionClock::new(fps)?;
    mux_pcm(ffmpeg, video, output, settings, |pipe| {
        if sources.is_empty() {
            // A forced track without sources uses the same absolute sample
            // boundaries as the mixer, but needs no scratch file or per-frame allocation.
            let samples = timeline.samples(&clock);
            io::copy(&mut io::repeat(0).take(samples * 8), pipe)?;
            return Ok(());
        }
        for (frame, correction) in timeline.frames(&clock) {
            write_frame(pipe, &clock, frame, sources, &[], false, correction)?;
        }
        Ok(())
    })
}

pub(crate) fn write_frame(
    output: &mut impl Write,
    clock: &CompositionClock,
    frame: u32,
    sources: &mut Soundtracks,
    clips: &[Track<'_>],
    pcm16: bool,
    cut_correction: i64,
) -> Result<()> {
    let start = clock.sample_offset(frame);
    let count = clock.sample_offset(frame + 1) - start;
    let mut windows = Vec::new();
    for cue in &sources.tracks {
        let Some(in_clip) = frame
            .checked_sub(cue.start_frame)
            .filter(|&f| f < cue.duration_frames)
        else {
            continue;
        };
        ensure!(
            windows.len() + clips.len() < MAX_TRACKS,
            "Too many simultaneous audio tracks"
        );
        let offset = start - clock.sample_offset(cue.start_frame) + u64::from(cue.trim_samples);
        let window = match &cue.source {
            SoundSource::Decoded(_) => None,
            SoundSource::Streaming { path, length } => {
                sources.readers.read(path, *length, offset, count)?
            }
        };
        windows.push((cue, in_clip, offset, window));
    }
    let mut tracks = Vec::with_capacity(windows.len() + clips.len());
    // Preserve the original cue order when levels overlap and sum in float.
    for (cue, frame_in_clip, first_sample, window) in &windows {
        let source = match (&cue.source, window) {
            (SoundSource::Decoded(pcm), _) => TrackSource::Decoded(pcm),
            (SoundSource::Streaming { .. }, Some(pcm)) => TrackSource::Window {
                pcm,
                first_sample: *first_sample,
            },
            (SoundSource::Streaming { .. }, None) => continue,
        };
        tracks.push(Track {
            source,
            frame_in_clip: *frame_in_clip,
            duration_frames: cue.duration_frames,
            trim_samples: cue.trim_samples,
            repeat_end: None,
            repeat_frames: None,
            gain: cue.gain,
            fade_in_frames: cue.fade_in_frames,
            fade_out_frames: cue.fade_out_frames,
        });
    }
    tracks.extend_from_slice(clips);
    let mut block = clock.mix_frame(frame, &tracks)?;
    // Keep all interior source samples. At a cut, source and output floor
    // quantization can differ by one sample, corrected at the outgoing edge.
    match cut_correction {
        -1 => {
            block.samples.pop();
        }
        0 => {}
        1 => block
            .samples
            .push(*block.samples.last().context("Empty audio frame at cut")?),
        _ => anyhow::bail!("Invalid audio cut sample correction"),
    }
    let mut bytes = Vec::with_capacity(block.samples.len() * if pcm16 { 4 } else { 8 });
    for [left, right] in block.samples {
        for sample in [left, right] {
            if pcm16 {
                let value = (sample * 32768.0).round() as i16;
                bytes.extend_from_slice(&value.to_le_bytes());
            } else {
                bytes.extend_from_slice(&sample.to_le_bytes());
            }
        }
    }
    output.write_all(&bytes)?;
    Ok(())
}

pub(crate) fn write_wav_header(output: &mut impl Write, samples: u64) -> Result<()> {
    let data_bytes = samples
        .checked_mul(4)
        .and_then(|bytes| u32::try_from(bytes).ok())
        .filter(|bytes| *bytes <= u32::MAX - 36)
        .context("WAV export exceeds the RIFF size limit")?;
    output.write_all(b"RIFF")?;
    output.write_all(&(36 + data_bytes).to_le_bytes())?;
    output.write_all(b"WAVEfmt ")?;
    output.write_all(&16_u32.to_le_bytes())?;
    output.write_all(&1_u16.to_le_bytes())?;
    output.write_all(&2_u16.to_le_bytes())?;
    output.write_all(&SAMPLE_RATE.to_le_bytes())?;
    output.write_all(&(SAMPLE_RATE * 4).to_le_bytes())?;
    output.write_all(&4_u16.to_le_bytes())?;
    output.write_all(&16_u16.to_le_bytes())?;
    output.write_all(b"data")?;
    output.write_all(&data_bytes.to_le_bytes())?;
    Ok(())
}

pub(crate) fn mux_pcm(
    ffmpeg: &OsStr,
    video: &Path,
    output: &Path,
    settings: MuxAudio,
    feed: impl FnOnce(&mut BufWriter<std::process::ChildStdin>) -> Result<()>,
) -> Result<()> {
    let MuxAudio {
        format,
        codec,
        bitrate,
        preserve_metadata,
        sample_rate,
    } = settings;
    let mut command = Command::new(ffmpeg);
    command
        .args(["-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-i"])
        .arg(video)
        .args([
            "-f",
            "f32le",
            "-ar",
            "48000",
            "-ac",
            "2",
            "-i",
            "pipe:0",
            "-map",
            "0:v:0",
            "-map",
            "1:a:0",
            "-c:v",
            "copy",
            "-c:a",
            codec.encoder(),
        ]);
    if sample_rate != SAMPLE_RATE {
        command.args(["-ar", &sample_rate.to_string()]);
    }
    if codec != VideoAudioCodec::Pcm16 {
        command.arg("-b:a").arg(bitrate.map_or_else(
            || {
                if codec == VideoAudioCodec::Opus {
                    "128k"
                } else {
                    "192k"
                }
                .to_owned()
            },
            |bps| bps.to_string(),
        ));
    }
    if format == VideoFormat::Hevc {
        command.args(["-tag:v", "hvc1"]);
    }
    if format == VideoFormat::ProRes {
        command.args(["-movie_timescale", "48000"]);
    }
    if preserve_metadata {
        command.args(["-map_metadata", "0:g"]);
    }
    if !format.is_matroska() {
        command.args([
            "-movflags",
            if preserve_metadata {
                "+faststart+use_metadata_tags"
            } else {
                "+faststart"
            },
        ]);
    }
    let mut child = command
        .arg(output)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::inherit())
        .spawn()
        .context("Could not start FFmpeg audio mux")?;
    let write = (|| -> Result<()> {
        let mut pipe = BufWriter::new(
            child
                .stdin
                .take()
                .context("FFmpeg audio stdin unavailable")?,
        );
        feed(&mut pipe)?;
        pipe.flush()?;
        Ok(())
    })();
    if write.is_err() {
        let _ = child.kill();
    }
    let status = child.wait();
    write.context("Could not feed soundtrack samples to FFmpeg")?;
    ensure!(status?.success(), "FFmpeg audio mux failed");
    Ok(())
}

/// FFmpeg writes a per-stream DURATION tag for Matroska/WebM instead of stream.duration.
pub(crate) fn matroska_duration(stream: &serde_json::Value) -> Result<f64> {
    let value = stream["tags"]["DURATION"]
        .as_str()
        .context("Missing Matroska stream duration")?;
    let mut parts = value.split(':');
    let hours = parts
        .next()
        .context("Missing Matroska duration hours")?
        .parse::<u32>()?;
    let minutes = parts
        .next()
        .context("Missing Matroska duration minutes")?
        .parse::<u32>()?;
    let seconds = parts
        .next()
        .context("Missing Matroska duration seconds")?
        .parse::<f64>()?;
    ensure!(
        parts.next().is_none() && minutes < 60 && (0.0..60.0).contains(&seconds),
        "Invalid Matroska duration: {value}"
    );
    Ok(f64::from(hours) * 3600.0 + f64::from(minutes) * 60.0 + seconds)
}

pub(crate) fn verify(
    stream: &serde_json::Value,
    expected_seconds: f64,
    settings: MuxAudio,
) -> Result<()> {
    let MuxAudio {
        format,
        codec,
        sample_rate,
        ..
    } = settings;
    ensure!(
        stream["codec_type"] == "audio"
            && stream["codec_name"] == codec.name()
            && stream["sample_rate"]
                .as_str()
                .and_then(|s| s.parse::<u32>().ok())
                == Some(sample_rate)
            && stream["channels"] == 2,
        "Expected stereo {sample_rate} Hz {}: {stream}",
        codec.name()
    );
    let duration = if format.is_matroska() {
        matroska_duration(stream)?
    } else {
        stream["duration"]
            .as_str()
            .context("Missing audio duration")?
            .parse::<f64>()?
    };
    let start = stream["start_time"]
        .as_str()
        .context("Missing audio start time")?
        .parse::<f64>()?;
    // Opus packet timestamps start before the presentation timeline because of codec delay.
    let (duration_margin, start_margin) = match codec {
        VideoAudioCodec::Aac => (1024.0 / f64::from(sample_rate), 0.001),
        VideoAudioCodec::Mp3 => (1152.0 / f64::from(sample_rate), 0.001),
        VideoAudioCodec::Pcm16 if format.is_matroska() => {
            (0.001 + 2.0 / f64::from(sample_rate), 0.001)
        }
        VideoAudioCodec::Pcm16 => (2.0 / f64::from(sample_rate), 0.001),
        VideoAudioCodec::Opus => (0.025, 0.008),
    };
    ensure!(
        duration.is_finite()
            && (duration - expected_seconds).abs() <= duration_margin
            && start.is_finite()
            && start.abs() < start_margin,
        "Incorrect soundtrack timing: start {start}, duration {duration}, expected {expected_seconds}"
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shared_wav_is_decoded_once_per_canonical_path_and_render() {
        let mut first_render = DecodedSources::default();
        let file = PathBuf::from("sound.wav");
        let a = first_render
            .load_with(file.clone(), Decode::Wav, |_| {
                StereoPcm::new(vec![[0.2, 0.2]; 8])
            })
            .unwrap();
        let b = first_render
            .load_with(file.clone(), Decode::Wav, |_| {
                panic!("shared path must not decode again")
            })
            .unwrap();
        let c = first_render
            .load_with(PathBuf::from("different.wav"), Decode::Wav, |_| {
                StereoPcm::new(vec![[0.2, 0.2]; 8])
            })
            .unwrap();
        assert!(Arc::ptr_eq(&a, &b));
        assert!(!Arc::ptr_eq(&a, &c));
        assert!(b.validate_trim(8).is_err());

        let mut next_render = DecodedSources::default();
        let changed = next_render
            .load_with(file, Decode::Wav, |_| StereoPcm::new(vec![[0.4, 0.4]; 2]))
            .unwrap();
        assert!(!Arc::ptr_eq(&a, &changed));
        assert!(changed.validate_trim(2).is_err());
    }
}
