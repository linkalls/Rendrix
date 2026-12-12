use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use serde_json::Value;
use std::io::Write;

pub(crate) const PROBE_ENTRIES: &str =
    "stream=codec_tag_string:chapter=start_time,end_time:chapter_tags=title";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Chapter {
    start_frame: u32,
    title: String,
}

pub(crate) fn validate(chapters: &[Chapter], frames: u32) -> Result<()> {
    ensure!(chapters.len() <= 64, "MP4 accepts at most 64 chapters");
    for (i, chapter) in chapters.iter().enumerate() {
        ensure!(
            chapter.start_frame < frames
                && if i == 0 {
                    chapter.start_frame == 0
                } else {
                    chapter.start_frame > chapters[i - 1].start_frame
                },
            "MP4 chapter frames must start at zero and increase within the output"
        );
        ensure!(
            !chapter.title.trim().is_empty()
                && chapter.title.len() <= 255
                && !chapter.title.ends_with('\\')
                && !chapter.title.bytes().any(|b| b.is_ascii_control()),
            "Invalid MP4 chapter title"
        );
    }
    Ok(())
}

fn end_frame(chapters: &[Chapter], i: usize, frames: u32) -> u32 {
    chapters.get(i + 1).map_or(frames, |next| next.start_frame)
}

pub(crate) fn write(
    out: &mut impl Write,
    chapters: &[Chapter],
    fps: u32,
    frames: u32,
) -> Result<()> {
    writeln!(out, ";FFMETADATA1")?;
    for (i, chapter) in chapters.iter().enumerate() {
        writeln!(
            out,
            "[CHAPTER]\nTIMEBASE=1/{fps}\nSTART={}\nEND={}",
            chapter.start_frame,
            end_frame(chapters, i, frames)
        )?;
        write!(out, "title=")?;
        for ch in chapter.title.chars() {
            if matches!(ch, '\\' | '#' | ';' | '=') {
                write!(out, "\\")?;
            }
            write!(out, "{ch}")?;
        }
        writeln!(out)?;
    }
    Ok(())
}

pub(crate) fn is_chapter_track(track: &Value) -> bool {
    track["codec_type"] == "data" && track["codec_tag_string"] == "text"
}

pub(crate) fn verify(written: &Value, chapters: &[Chapter], fps: u32, frames: u32) -> Result<()> {
    let actual = written.as_array().context("MP4 has no chapter list")?;
    ensure!(actual.len() == chapters.len(), "MP4 chapter count changed");
    for (i, (chapter, entry)) in chapters.iter().zip(actual).enumerate() {
        let time_matches = |field: &str, frame: u32| {
            entry[field]
                .as_str()
                .and_then(|value| value.parse::<f64>().ok())
                .is_some_and(|seconds| {
                    (seconds - f64::from(frame) / f64::from(fps)).abs() < 0.001001
                })
        };
        ensure!(
            entry["tags"]["title"] == chapter.title
                && time_matches("start_time", chapter.start_frame)
                && time_matches("end_time", end_frame(chapters, i, frames)),
            "MP4 chapter {} title or timing changed",
            i + 1
        );
    }
    Ok(())
}
