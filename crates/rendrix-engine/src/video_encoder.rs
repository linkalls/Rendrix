//! Streaming video encoder process and bounded failure diagnostics.
use anyhow::{Context, Result};
use std::{
    collections::VecDeque,
    io::{self, Read, Write},
    process::{Child, Command, ExitStatus, Stdio},
    sync::mpsc::{self, Receiver},
    thread,
    time::{Duration, Instant},
};

const STDERR_LIMIT: usize = 16 * 1024;
const FATAL_FRAME_GRACE: Duration = Duration::from_millis(250);
const STDERR_GRACE: Duration = Duration::from_millis(250);

pub(crate) struct VideoEncoder {
    child: Child,
    name: String,
    diagnostics: Receiver<Vec<u8>>,
}

impl VideoEncoder {
    pub fn start(command: &mut Command, name: &str) -> Result<Self> {
        let mut child = command
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .with_context(|| format!("Could not start FFmpeg video encoder {name}"))?;
        let stderr = child.stderr.take().expect("requested piped stderr");
        let (send, diagnostics) = mpsc::sync_channel(1);
        if let Err(error) = thread::Builder::new()
            .name("rendrix-encoder-stderr".into())
            .spawn(move || {
                let _ = send.send(read_stderr_tail(stderr));
            })
        {
            let _ = child.kill();
            let _ = child.wait();
            return Err(error).context("Could not start FFmpeg diagnostics reader");
        }
        Ok(Self {
            child,
            name: name.into(),
            diagnostics,
        })
    }

    pub fn write_frame(&mut self, pixels: &[u8], frame: u32) -> Result<()> {
        let result = self
            .child
            .stdin
            .as_mut()
            .context("FFmpeg stdin unavailable")?
            .write_all(pixels);
        if let Err(error) = result {
            // A closed input may precede the final FFmpeg error line. Give
            // the process a bounded opportunity to report its own status.
            drop(self.child.stdin.take());
            let since = Instant::now();
            let status = loop {
                match self.child.try_wait() {
                    Ok(Some(status)) => break Some(status),
                    Ok(None) if since.elapsed() < FATAL_FRAME_GRACE => {
                        thread::sleep(Duration::from_millis(5))
                    }
                    _ => {
                        let _ = self.child.kill();
                        break self.child.wait().ok();
                    }
                }
            };
            return Err(error).with_context(|| {
                self.failure(
                    &format!("FFmpeg stopped accepting output frame {frame}"),
                    status,
                )
            });
        }
        Ok(())
    }

    pub fn finish(&mut self) -> Result<()> {
        drop(self.child.stdin.take());
        let status = self
            .child
            .wait()
            .with_context(|| format!("Could not wait for FFmpeg video encoder {}", self.name))?;
        if !status.success() {
            anyhow::bail!(
                "{}",
                self.failure("FFmpeg encoding failed after the last frame", Some(status))
            );
        }
        Ok(())
    }

    fn failure(&self, stage: &str, status: Option<ExitStatus>) -> String {
        let status = status.map_or_else(
            || "exit status unavailable".into(),
            |status| {
                status
                    .code()
                    .map_or_else(|| status.to_string(), |code| format!("exit code {code}"))
            },
        );
        // Never join a reader indefinitely: wrappers could leave stderr open
        // in a descendant after their own process exits.
        let tail = self
            .diagnostics
            .recv_timeout(STDERR_GRACE)
            .unwrap_or_default();
        let text: String = String::from_utf8_lossy(&tail)
            .chars()
            .filter(|c| !c.is_control() || matches!(c, '\n' | '\r' | '\t'))
            .collect();
        let text = text.trim();
        if text.is_empty() {
            format!(
                "{stage} ({}, {status}); FFmpeg supplied no diagnostic output",
                self.name
            )
        } else {
            format!("{stage} ({}, {status})\nFFmpeg stderr:\n{text}", self.name)
        }
    }
}

impl Drop for VideoEncoder {
    fn drop(&mut self) {
        drop(self.child.stdin.take());
        if !matches!(self.child.try_wait(), Ok(Some(_))) {
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }
}

fn read_stderr_tail(mut pipe: impl Read) -> Vec<u8> {
    let mut buffer = [0; 4096];
    let mut tail = VecDeque::with_capacity(STDERR_LIMIT);
    loop {
        match pipe.read(&mut buffer) {
            Ok(0) => break,
            Ok(count) => {
                let excess = (tail.len() + count).saturating_sub(STDERR_LIMIT);
                tail.drain(..excess);
                tail.extend(&buffer[..count]);
            }
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(_) => break,
        }
    }
    Vec::from(tail)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn child(mode: &str) -> Command {
        let mut command = Command::new(std::env::current_exe().unwrap());
        command
            .args([
                "--exact",
                "video_encoder::tests::child_fixture",
                "--nocapture",
            ])
            .env("RENDRIX_ENCODER_TEST_FIXTURE", mode);
        command
    }

    #[test]
    fn child_fixture() {
        match std::env::var("RENDRIX_ENCODER_TEST_FIXTURE").as_deref() {
            Ok("early") => {
                eprintln!("bad encoder preset fixture");
                std::process::exit(37);
            }
            Ok("late") => {
                io::copy(&mut io::stdin(), &mut io::sink()).unwrap();
                eprintln!("diagnostic head that must not survive");
                eprint!("{}", "x".repeat(STDERR_LIMIT * 4));
                eprintln!("\nFFmpeg could not write trailer fixture");
                std::process::exit(43);
            }
            _ => {}
        }
    }

    #[test]
    fn closed_input_reports_output_frame_codec_and_stderr() -> Result<()> {
        let mut encoder = VideoEncoder::start(&mut child("early"), "libaom-av1")?;
        let error = encoder
            .write_frame(&vec![0; 1024 * 1024], 12)
            .expect_err("child cannot consume a whole frame");
        let reason = format!("{error:#}");
        assert!(reason.contains("output frame 12"), "{reason}");
        assert!(reason.contains("libaom-av1"), "{reason}");
        assert!(reason.contains("37"), "{reason}");
        assert!(reason.contains("bad encoder preset fixture"), "{reason}");
        Ok(())
    }

    #[test]
    fn late_failure_drains_noisy_stderr_without_hiding_its_last_line() -> Result<()> {
        let mut encoder = VideoEncoder::start(&mut child("late"), "libx264")?;
        encoder.write_frame(&[0; 64], 0)?;
        let reason = encoder.finish().expect_err("trailer must fail").to_string();
        assert!(reason.contains("after the last frame"), "{reason}");
        assert!(reason.contains("43"), "{reason}");
        assert!(reason.contains("could not write trailer fixture"));
        assert!(!reason.contains("diagnostic head"));
        assert!(reason.len() <= STDERR_LIMIT + 256);
        Ok(())
    }
}
