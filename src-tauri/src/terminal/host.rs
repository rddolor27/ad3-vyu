use std::io::{Read, Write};
use std::path::Path;
use std::process::{Command, ExitStatus, Stdio};
use std::sync::Arc;

use portable_pty::{CommandBuilder, PtySize, native_pty_system};
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender};

use crate::adb;

use super::{Input, RunCommand, Session, TerminalError, device, lock, shell};

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const READ_CHUNK: usize = 16 * 1024;
const CURSOR_QUERY: &[u8] = b"\x1b[6n";
const CURSOR_AT_ORIGIN: &[u8] = b"\x1b[1;1R";

pub fn spawn(
    session: Arc<Session>,
    input: UnboundedReceiver<Input>,
    close: UnboundedSender<Input>,
    cwd: &Path,
    shell_id: Option<&str>,
    command: Option<&str>,
) -> Result<&'static str, TerminalError> {
    let shell = shell::resolve(shell_id)?;
    let mut cmd = shell.command(command)?;
    cmd.cwd(cwd);
    link_to_device(&mut cmd, session.serial.as_deref());
    spawn_pty(session, input, close, cmd, false)?;
    Ok(shell.id)
}

pub fn spawn_program(
    session: Arc<Session>,
    input: UnboundedReceiver<Input>,
    close: UnboundedSender<Input>,
    run: &RunCommand,
) -> Result<(), TerminalError> {
    let mut cmd = CommandBuilder::new(&run.program);
    cmd.args(&run.args);
    cmd.cwd(&run.cwd);
    for (key, value) in &run.env {
        cmd.env(key, value);
    }
    if run.sdk_adb {
        link_to_device(&mut cmd, run.serial.as_deref());
    }
    spawn_pty(session, input, close, cmd, run.kill_tree)
}

fn spawn_pty(
    session: Arc<Session>,
    mut input: UnboundedReceiver<Input>,
    close: UnboundedSender<Input>,
    mut cmd: CommandBuilder,
    whole_tree: bool,
) -> Result<(), TerminalError> {
    // A Dock or desktop launch has no TERM, which leaves shells and CLIs in dumb mode.
    if !cfg!(windows) && cmd.get_env("TERM").is_none() {
        cmd.env("TERM", device::TERM);
    }
    let (rows, cols) = session.size();
    let pair = native_pty_system()
        .openpty(pty_size(rows, cols))
        .map_err(spawn_error)?;
    let mut child = pair.slave.spawn_command(cmd).map_err(spawn_error)?;
    drop(pair.slave);
    *lock(&session.tree_pid) = child.process_id().filter(|_| whole_tree);
    let mut reader = pair.master.try_clone_reader().map_err(spawn_error)?;
    let mut writer = pair.master.take_writer().map_err(spawn_error)?;
    *lock(&session.pty) = Some(pair.master);
    let mut killer = child.clone_killer();

    let output = Arc::clone(&session);
    // ConPTY (INHERIT_CURSOR) holds all output until the cursor is reported; a query left in the scrollback is answered again on reattach.
    let mut query_pending = cfg!(windows);
    thread("terminal-read", move || {
        let mut buf = vec![0u8; READ_CHUNK];
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    let chunk = &buf[..n];
                    if query_pending && let Some(rest) = without_cursor_query(chunk) {
                        query_pending = false;
                        output.write(CURSOR_AT_ORIGIN.to_vec());
                        if !rest.is_empty() {
                            output.push(&rest);
                        }
                    } else {
                        output.push(chunk);
                    }
                }
            }
        }
    })?;

    let waiter = Arc::clone(&session);
    thread("terminal-wait", move || {
        let code = child.wait().ok().map(|status| status.exit_code());
        waiter.finish(code);
        // ConPTY keeps the reader blocked until the pseudo-console is closed.
        if close.send(Input::Close).is_err() {
            tracing::debug!(id = %waiter.id, "terminal writer already gone");
        }
    })?;

    thread("terminal-write", move || {
        let id = session.id.clone();
        while let Some(msg) = input.blocking_recv() {
            match msg {
                Input::Data(bytes) => {
                    if let Err(e) = writer.write_all(&bytes).and_then(|()| writer.flush()) {
                        tracing::debug!(id, "terminal write failed: {e}");
                        break;
                    }
                }
                Input::Resize { rows, cols } => {
                    if let Some(pty) = lock(&session.pty).as_ref()
                        && let Err(e) = pty.resize(pty_size(rows, cols))
                    {
                        tracing::debug!(id, "terminal resize failed: {e}");
                    }
                }
                Input::Close => break,
            }
        }
        // The killer's process handle keeps the PID from being reused until after this.
        if let Some(pid) = session.take_tree_pid()
            && session.running()
        {
            kill_tree(pid);
        }
        if let Err(e) = killer.kill() {
            tracing::debug!(id, "terminal kill: {e}");
        }
        drop(writer);
        session.close_pty();
    })?;
    Ok(())
}

#[cfg(windows)]
pub(crate) fn kill_tree(pid: u32) {
    use std::os::windows::process::CommandExt;

    let taskkill =
        shell::system32().map_or_else(|| "taskkill.exe".into(), |dir| dir.join("taskkill.exe"));
    let status = Command::new(taskkill)
        .args(["/T", "/F", "/PID", &pid.to_string()])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .status();
    log_tree_kill(pid, "taskkill", status);
}

// The PTY child is a session leader, so its PID is also its process group's ID and `-PID` reaches every process it started.
#[cfg(not(windows))]
pub(crate) fn kill_tree(pid: u32) {
    let status = Command::new("kill")
        .args(["-s", "KILL", "--", &format!("-{pid}")])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
    log_tree_kill(pid, "kill", status);
}

fn log_tree_kill(pid: u32, tool: &str, status: std::io::Result<ExitStatus>) {
    match status {
        Ok(status) if status.success() => tracing::debug!(pid, "process tree killed"),
        Ok(status) => tracing::warn!(pid, code = ?status.code(), "{tool} failed"),
        Err(e) => tracing::warn!(pid, "can't run {tool}: {e}"),
    }
}

fn without_cursor_query(chunk: &[u8]) -> Option<Vec<u8>> {
    let at = chunk
        .windows(CURSOR_QUERY.len())
        .position(|w| w == CURSOR_QUERY)?;
    Some([&chunk[..at], &chunk[at + CURSOR_QUERY.len()..]].concat())
}

fn pty_size(rows: u16, cols: u16) -> PtySize {
    PtySize {
        rows,
        cols,
        pixel_width: 0,
        pixel_height: 0,
    }
}

fn spawn_error(e: impl std::fmt::Display) -> TerminalError {
    TerminalError::Spawn(e.to_string())
}

fn thread(name: &str, body: impl FnOnce() + Send + 'static) -> Result<(), TerminalError> {
    std::thread::Builder::new()
        .name(name.to_owned())
        .spawn(body)
        .map(drop)
        .map_err(spawn_error)
}

/// `adb` must be the SDK's: another version restarts the shared server and drops every device.
fn link_to_device(cmd: &mut CommandBuilder, serial: Option<&str>) {
    if let Some(serial) = serial {
        cmd.env("ANDROID_SERIAL", serial);
    }
    let Some(adb_exe) = adb::find_adb() else {
        tracing::warn!("no SDK adb found; the terminal uses whatever adb is on PATH");
        return;
    };
    let Some(tools) = adb_exe.parent() else {
        return;
    };
    if let Some(sdk) = tools.parent() {
        for key in ["ANDROID_HOME", "ANDROID_SDK_ROOT"] {
            if cmd.get_env(key).is_none() {
                cmd.env(key, sdk);
            }
        }
    }
    let base = cmd
        .get_env("PATH")
        .map(ToOwned::to_owned)
        .unwrap_or_default();
    let dirs = std::iter::once(tools.to_path_buf()).chain(std::env::split_paths(&base));
    match std::env::join_paths(dirs) {
        Ok(path) => cmd.env("PATH", path),
        Err(e) => tracing::warn!("can't put the SDK adb first on PATH: {e}"),
    }
}
