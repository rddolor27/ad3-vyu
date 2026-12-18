use std::ffi::OsString;
use std::io::{BufRead, BufReader, IsTerminal, Read};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use thiserror::Error;

const TIMEOUT: Duration = Duration::from_secs(5);
const MAX_OUTPUT_BYTES: u64 = 1024 * 1024;
const IMPORT_IF_UNSET: [&str; 3] = ["ANDROID_HOME", "ANDROID_SDK_ROOT", "JAVA_HOME"];
const DEFAULT_SHELL: &str = if cfg!(target_os = "macos") {
    "/bin/zsh"
} else {
    "/bin/bash"
};

#[derive(Debug, Error)]
pub enum ShellEnvError {
    #[error("can't start {shell}: {source}")]
    Spawn {
        shell: String,
        source: std::io::Error,
    },
    #[error("{shell} printed no environment within {} s", TIMEOUT.as_secs())]
    Timeout { shell: String },
    #[error("{shell} exited without printing a PATH")]
    NoPath { shell: String },
}

pub enum ShellEnv {
    Skipped(&'static str),
    Imported {
        shell: String,
        variables: Vec<&'static str>,
        elapsed: Duration,
    },
    Failed(ShellEnvError),
}

impl ShellEnv {
    pub fn log_outcome(&self) {
        match self {
            Self::Skipped(reason) => {
                tracing::debug!("login shell environment not imported: {reason}");
            }
            Self::Imported {
                shell,
                variables,
                elapsed,
            } => tracing::info!(
                shell,
                imported = ?variables,
                elapsed_ms = elapsed.as_millis(),
                "login shell environment imported"
            ),
            Self::Failed(error) => {
                tracing::warn!("login shell environment not imported: {error}");
            }
        }
    }
}

// Dock, Finder and desktop launches skip the shell profile; this writes the process environment, so no thread may exist yet.
pub fn import_login_env() -> ShellEnv {
    if cfg!(windows) {
        return ShellEnv::Skipped("Windows starts apps with the full environment");
    }
    // An interactive child would take the terminal's foreground group from the app.
    if has_terminal() {
        return ShellEnv::Skipped(
            "started from a terminal, which already has the shell's environment",
        );
    }
    let started = Instant::now();
    let shell = login_shell();
    let name = shell.display().to_string();
    let imported = read_login_env(&shell).and_then(|lines| {
        apply_login_env(&lines).ok_or_else(|| ShellEnvError::NoPath {
            shell: name.clone(),
        })
    });
    match imported {
        Ok(variables) => ShellEnv::Imported {
            shell: name,
            variables,
            elapsed: started.elapsed(),
        },
        Err(error) => ShellEnv::Failed(error),
    }
}

fn has_terminal() -> bool {
    std::io::stdin().is_terminal()
        || std::io::stdout().is_terminal()
        || std::io::stderr().is_terminal()
}

fn login_shell() -> PathBuf {
    std::env::var_os("SHELL")
        .filter(|shell| !shell.is_empty())
        .map_or_else(|| PathBuf::from(DEFAULT_SHELL), PathBuf::from)
}

fn read_login_env(shell: &Path) -> Result<Vec<String>, ShellEnvError> {
    let name = || shell.display().to_string();
    let tag = format!("AD3_VYU_ENV_{:016x}", rand::random::<u64>());
    let (begin, end) = (format!("{tag}_BEGIN"), format!("{tag}_END"));
    let mut child = Command::new(shell)
        .args(["-i", "-l", "-c"])
        .arg(format!("echo {begin}; /usr/bin/env; echo {end}"))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|source| ShellEnvError::Spawn {
            shell: name(),
            source,
        })?;
    let Some(stdout) = child.stdout.take() else {
        reap_shell(&mut child);
        return Err(ShellEnvError::NoPath { shell: name() });
    };
    let (sender, receiver) = mpsc::channel();
    let reader = std::thread::Builder::new()
        .name("shell-env".to_owned())
        .spawn(move || {
            let block = read_env_block(stdout.take(MAX_OUTPUT_BYTES), &begin, &end);
            let _ = sender.send(block);
        });
    let reader = match reader {
        Ok(reader) => reader,
        Err(source) => {
            reap_shell(&mut child);
            return Err(ShellEnvError::Spawn {
                shell: name(),
                source,
            });
        }
    };
    let block = receiver.recv_timeout(TIMEOUT);
    reap_shell(&mut child);
    // A failed read leaves the reader behind: a profile's background job can hold the pipe open after the shell is gone.
    match block {
        Ok(Some(lines)) => {
            // The reader ends right after sending; joining it leaves the process single-threaded for set_var.
            let _ = reader.join();
            Ok(lines)
        }
        Ok(None) | Err(mpsc::RecvTimeoutError::Disconnected) => {
            Err(ShellEnvError::NoPath { shell: name() })
        }
        Err(mpsc::RecvTimeoutError::Timeout) => Err(ShellEnvError::Timeout { shell: name() }),
    }
}

fn reap_shell(child: &mut Child) {
    let _ = child.kill();
    let _ = child.wait();
}

fn read_env_block(stream: impl Read, begin: &str, end: &str) -> Option<Vec<String>> {
    let mut reader = BufReader::new(stream);
    let mut raw = Vec::new();
    let mut lines = Vec::new();
    let mut inside = false;
    loop {
        raw.clear();
        if reader.read_until(b'\n', &mut raw).ok()? == 0 {
            return None;
        }
        let Ok(line) = std::str::from_utf8(&raw) else {
            continue;
        };
        let line = line.trim_end_matches(['\n', '\r']);
        if !inside {
            inside = line.contains(begin);
        } else if line.contains(end) {
            return Some(lines);
        } else {
            lines.push(line.to_owned());
        }
    }
}

fn apply_login_env(lines: &[String]) -> Option<Vec<&'static str>> {
    let value_of = |key: &str| {
        lines
            .iter()
            .find_map(|line| line.strip_prefix(key)?.strip_prefix('='))
            .filter(|value| !value.is_empty() && !value.contains('\0'))
    };
    let mut changes: Vec<(&'static str, OsString)> =
        vec![("PATH", merged_path(value_of("PATH")?)?)];
    for key in IMPORT_IF_UNSET {
        let is_set = std::env::var_os(key).is_some_and(|value| !value.is_empty());
        if !is_set && let Some(value) = value_of(key) {
            changes.push((key, value.into()));
        }
    }
    for (key, value) in &changes {
        // SAFETY: import_login_env runs first in run_app, before any other thread exists to read the environment.
        unsafe { std::env::set_var(key, value) };
    }
    Some(changes.into_iter().map(|(key, _)| key).collect())
}

// Login-shell directories first; directories only the launcher added (an AppImage's, say) stay at the end.
fn merged_path(login_path: &str) -> Option<OsString> {
    let inherited = std::env::var_os("PATH").unwrap_or_default();
    let mut dirs: Vec<PathBuf> = Vec::new();
    for dir in std::env::split_paths(login_path).chain(std::env::split_paths(&inherited)) {
        if !dir.as_os_str().is_empty() && !dirs.contains(&dir) {
            dirs.push(dir);
        }
    }
    std::env::join_paths(dirs).ok()
}
