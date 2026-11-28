use anyhow::{Context, Result, ensure};
use std::{
    io::{self, Read},
    process::{Command, ExitStatus, Stdio},
    thread,
    time::{Duration, Instant},
};

pub(crate) const SHORT_PROBE_TIMEOUT: Duration = Duration::from_secs(30);
const STDOUT_LIMIT: usize = 1024 * 1024;
pub fn executable(name: &str) -> std::ffi::OsString {
    std::env::var_os(format!("RENDRIX_{}", name.to_uppercase())).unwrap_or_else(|| name.into())
}

const STDERR_LIMIT: usize = 16 * 1024;

pub struct ProbeOutput {
    pub status: ExitStatus,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
}

// Continue draining after the retained byte limit so a loud tool cannot block
// on a full pipe while the parent waits for it to exit.
fn drain(mut pipe: impl Read, limit: usize) -> io::Result<(Vec<u8>, bool)> {
    let mut buffer = [0; 8192];
    let mut kept = Vec::new();
    let mut overflow = false;
    loop {
        let count = pipe.read(&mut buffer)?;
        if count == 0 {
            return Ok((kept, overflow));
        }
        let retain = count.min(limit - kept.len());
        kept.extend_from_slice(&buffer[..retain]);
        overflow |= retain < count;
    }
}

pub fn short_probe(command: &mut Command) -> Result<ProbeOutput> {
    capture(command, SHORT_PROBE_TIMEOUT, STDOUT_LIMIT)
}

pub(crate) fn capture(
    command: &mut Command,
    timeout: Duration,
    stdout_limit: usize,
) -> Result<ProbeOutput> {
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .context("start media tool probe")?;
    let stdout = child.stdout.take().expect("spawn requested piped stdout");
    let stderr = child.stderr.take().expect("spawn requested piped stderr");
    let output = thread::spawn(move || drain(stdout, stdout_limit));
    let diagnostics = thread::spawn(move || drain(stderr, STDERR_LIMIT));
    let start = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Ok(Some(status)),
            Ok(None) if start.elapsed() < timeout => thread::sleep(Duration::from_millis(5)),
            Ok(None) => break Ok(None),
            Err(error) => break Err(error),
        }
    };
    if !matches!(&status, Ok(Some(_))) {
        let _ = child.kill();
        let _ = child.wait();
    }
    let (stdout, overflow) = output
        .join()
        .map_err(|_| anyhow::anyhow!("media probe stdout reader panicked"))??;
    let (stderr, _) = diagnostics
        .join()
        .map_err(|_| anyhow::anyhow!("media probe stderr reader panicked"))??;
    let status = status?.with_context(|| {
        format!(
            "media tool probe timed out after {} seconds",
            timeout.as_secs_f64()
        )
    })?;
    ensure!(
        !overflow,
        "media tool probe output exceeded {stdout_limit} bytes"
    );
    Ok(ProbeOutput {
        status,
        stdout,
        stderr,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn probe_child(mode: &str) -> Command {
        let mut command = Command::new(std::env::current_exe().unwrap());
        command
            .args(["--exact", "tool_probe::tests::child_fixture", "--nocapture"])
            .env("RENDRIX_INTERNAL_PROBE_FIXTURE", mode);
        command
    }

    #[test]
    fn child_fixture() {
        match std::env::var("RENDRIX_INTERNAL_PROBE_FIXTURE").as_deref() {
            Ok("normal") => println!("rendrix-probe-marker"),
            Ok("noisy") => {
                print!("{}", "out!".repeat(40_000));
                eprint!("{}", "err!".repeat(40_000));
            }
            Ok("slow") => thread::sleep(Duration::from_secs(5)),
            _ => {}
        }
    }

    #[test]
    fn collects_a_successful_probe() {
        let output = short_probe(&mut probe_child("normal")).unwrap();
        assert!(output.status.success());
        assert!(String::from_utf8_lossy(&output.stdout).contains("rendrix-probe-marker"));
    }

    #[test]
    fn rejects_oversized_probe_output() {
        let error = capture(&mut probe_child("noisy"), Duration::from_secs(3), 512)
            .err()
            .expect("overflow must be rejected");
        assert!(error.to_string().contains("exceeded 512 bytes"));
    }

    #[test]
    fn reaps_a_probe_after_the_deadline() {
        let error = capture(&mut probe_child("slow"), Duration::from_millis(50), 4096)
            .err()
            .expect("the slow probe must time out");
        assert!(error.to_string().contains("timed out"));
    }
}
