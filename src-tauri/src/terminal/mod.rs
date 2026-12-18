mod device;
mod host;
mod project;
mod shell;

use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use bytes::Bytes;
use portable_pty::MasterPty;
use serde::{Deserialize, Serialize};
use tauri::State;
use thiserror::Error;
use tokio::sync::mpsc;
use tokio_util::sync::{CancellationToken, WaitForCancellationFuture};

use project::ProjectKind;
use shell::ShellInfo;

const SCROLLBACK_BYTES: usize = 1024 * 1024;
const VIEWER_QUEUE: usize = 1024;
const DEFAULT_SIZE: (u16, u16) = (24, 100);
const EXIT_GRACE: Duration = Duration::from_secs(3);

#[derive(Debug, Error)]
pub enum TerminalError {
    #[error("not a valid device serial: {0}")]
    BadSerial(String),
    #[error("{0} is not a folder")]
    NotAFolder(String),
    #[error("can't read package.json: {0}")]
    Manifest(String),
    #[error("can't start the terminal: {0}")]
    Spawn(String),
}

#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum TerminalSpec {
    Device,
    Project {
        path: String,
        run: bool,
        shell: Option<String>,
    },
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum TerminalKind {
    Device,
    Project,
    Run,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalStarted {
    pub id: String,
    pub serial: Option<String>,
    pub title: String,
    pub kind: TerminalKind,
    pub project: Option<ProjectKind>,
    pub command: Option<String>,
    pub cwd: Option<String>,
    pub shell: Option<String>,
}

pub struct RunCommand {
    pub title: String,
    pub program: PathBuf,
    pub args: Vec<String>,
    pub cwd: PathBuf,
    pub env: Vec<(String, String)>,
    pub serial: Option<String>,
    pub sdk_adb: bool,
    pub kill_tree: bool,
    // Shown and logged in place of `args`, which may carry secrets.
    pub shown_args: Option<Vec<String>>,
}

impl RunCommand {
    fn display(&self) -> String {
        let name = self
            .program
            .file_name()
            .map(|n| n.to_string_lossy().into_owned());
        let args = self.shown_args.as_ref().unwrap_or(&self.args);
        std::iter::once(name.unwrap_or_default())
            .chain(args.iter().cloned())
            .collect::<Vec<_>>()
            .join(" ")
    }
}

pub enum Input {
    Data(Vec<u8>),
    Resize { rows: u16, cols: u16 },
    Close,
}

pub enum Output {
    Data(Bytes),
    Exit(Option<u32>),
}

struct Viewer {
    id: u64,
    tx: mpsc::Sender<Output>,
}

struct Shared {
    scrollback: VecDeque<u8>,
    viewer: Option<Viewer>,
    exit: Option<Option<u32>>,
    size: (u16, u16),
}

pub struct Session {
    pub id: String,
    serial: Option<String>,
    input: mpsc::UnboundedSender<Input>,
    ended: CancellationToken,
    tree_pid: Mutex<Option<u32>>,
    pty: Mutex<Option<Box<dyn MasterPty + Send>>>,
    shared: Mutex<Shared>,
}

impl Session {
    fn new(id: String, serial: Option<String>, input: mpsc::UnboundedSender<Input>) -> Self {
        Self {
            id,
            serial,
            input,
            ended: CancellationToken::new(),
            tree_pid: Mutex::new(None),
            pty: Mutex::new(None),
            shared: Mutex::new(Shared {
                scrollback: VecDeque::new(),
                viewer: None,
                exit: None,
                size: DEFAULT_SIZE,
            }),
        }
    }

    fn shared(&self) -> MutexGuard<'_, Shared> {
        lock(&self.shared)
    }

    pub fn write(&self, bytes: Vec<u8>) {
        if self.input.send(Input::Data(bytes)).is_err() {
            tracing::debug!(id = %self.id, "input after the terminal closed");
        }
    }

    pub fn resize(&self, rows: u16, cols: u16) {
        if rows == 0 || cols == 0 {
            return;
        }
        self.shared().size = (rows, cols);
        if self.input.send(Input::Resize { rows, cols }).is_err() {
            tracing::debug!(id = %self.id, "resize after the terminal closed");
        }
    }

    /// The previous viewer, if any, is dropped: one WebSocket per session.
    pub fn attach(&self) -> (u64, Vec<u8>, mpsc::Receiver<Output>) {
        let (tx, rx) = mpsc::channel(VIEWER_QUEUE);
        let id = rand::random::<u64>();
        let mut shared = self.shared();
        let snapshot = shared.scrollback.iter().copied().collect();
        if let Some(code) = shared.exit
            && tx.try_send(Output::Exit(code)).is_err()
        {
            tracing::debug!(id = %self.id, "exit not queued for the new viewer");
        }
        shared.viewer = Some(Viewer { id, tx });
        (id, snapshot, rx)
    }

    pub fn detach(&self, viewer: u64) {
        let mut shared = self.shared();
        if shared.viewer.as_ref().is_some_and(|v| v.id == viewer) {
            shared.viewer = None;
        }
    }

    fn size(&self) -> (u16, u16) {
        self.shared().size
    }

    fn push(&self, chunk: &[u8]) {
        let mut shared = self.shared();
        shared.scrollback.extend(chunk);
        let excess = shared.scrollback.len().saturating_sub(SCROLLBACK_BYTES);
        shared.scrollback.drain(..excess);
        let sent = shared
            .viewer
            .as_ref()
            .map(|v| v.tx.try_send(Output::Data(Bytes::copy_from_slice(chunk))));
        if let Some(Err(e)) = sent {
            // The viewer reattaches and gets the scrollback again.
            tracing::debug!(id = %self.id, "terminal viewer dropped: {e}");
            shared.viewer = None;
        }
    }

    fn finish(&self, code: Option<u32>) {
        let mut shared = self.shared();
        if shared.exit.is_some() {
            return;
        }
        shared.exit = Some(code);
        if let Some(viewer) = &shared.viewer
            && viewer.tx.try_send(Output::Exit(code)).is_err()
        {
            tracing::debug!(id = %self.id, "exit not delivered to the viewer");
        }
        drop(shared);
        self.ended.cancel();
        tracing::info!(id = %self.id, serial = ?self.serial, code = ?code, "terminal exited");
    }

    fn ended(&self) -> WaitForCancellationFuture<'_> {
        self.ended.cancelled()
    }

    pub async fn exited(&self) -> Option<u32> {
        self.ended().await;
        self.shared().exit.flatten()
    }

    fn running(&self) -> bool {
        self.shared().exit.is_none()
    }

    fn take_tree_pid(&self) -> Option<u32> {
        lock(&self.tree_pid).take()
    }

    // ClosePseudoConsole blocks until conhost exits, and conhost ends the processes still attached.
    fn close_pty(&self) {
        let pty = lock(&self.pty).take();
        drop(pty);
    }

    pub(crate) fn close(&self) {
        if self.input.send(Input::Close).is_err() {
            tracing::debug!(id = %self.id, "terminal already closed");
        }
    }
}

#[derive(Default)]
pub struct TerminalHub {
    sessions: Mutex<HashMap<String, Arc<Session>>>,
}

impl TerminalHub {
    pub fn session(&self, id: &str) -> Option<Arc<Session>> {
        lock(&self.sessions).get(id).cloned()
    }

    // Runs on the exit path: blocking is fine, and the write threads may not run again before the process exits.
    pub fn stop_all(&self) {
        let sessions: Vec<Arc<Session>> = lock(&self.sessions).drain().map(|(_, s)| s).collect();
        if sessions.is_empty() {
            return;
        }
        tracing::info!(count = sessions.len(), "closing terminals at exit");
        for session in &sessions {
            // An exited program's PID may already belong to another process.
            if let Some(pid) = session.take_tree_pid()
                && session.running()
            {
                host::kill_tree(pid);
            }
        }
        let (done, closed) = std::sync::mpsc::channel();
        let closer = std::thread::Builder::new()
            .name("terminal-exit".to_owned())
            .spawn(move || {
                for session in &sessions {
                    session.close_pty();
                    session.close();
                }
                let _ = done.send(());
            });
        match closer {
            Ok(_) => {
                if closed.recv_timeout(EXIT_GRACE).is_err() {
                    tracing::warn!("terminals still closing at exit");
                }
            }
            Err(e) => tracing::warn!("can't close the terminals at exit: {e}"),
        }
    }

    async fn start_terminal_session(
        &self,
        serial: String,
        spec: TerminalSpec,
    ) -> Result<TerminalStarted, TerminalError> {
        if !is_valid_serial(&serial) {
            return Err(TerminalError::BadSerial(serial));
        }
        let id = format!("term-{:016x}", rand::random::<u64>());
        let (tx, rx) = mpsc::unbounded_channel();
        let session = Arc::new(Session::new(id.clone(), Some(serial.clone()), tx));
        let started = match spec {
            TerminalSpec::Device => {
                tauri::async_runtime::spawn(device::run_device_shell(
                    Arc::clone(&session),
                    serial.clone(),
                    rx,
                ));
                TerminalStarted {
                    id,
                    serial: Some(serial),
                    title: "Device shell".to_owned(),
                    kind: TerminalKind::Device,
                    project: None,
                    command: None,
                    cwd: None,
                    shell: None,
                }
            }
            TerminalSpec::Project { path, run, shell } => {
                let project = project::inspect(PathBuf::from(path)).await?;
                let command = run
                    .then(|| project::run_command(project.kind, &serial))
                    .flatten();
                let cwd = project.path.display().to_string();
                let spawned = Arc::clone(&session);
                let spawn_command = command.clone();
                let close = session.input.clone();
                let used = tauri::async_runtime::spawn_blocking(move || {
                    host::spawn(
                        spawned,
                        rx,
                        close,
                        &project.path,
                        shell.as_deref(),
                        spawn_command.as_deref(),
                    )
                })
                .await
                .map_err(|e| TerminalError::Spawn(e.to_string()))??;
                TerminalStarted {
                    id,
                    serial: Some(serial),
                    title: project.name,
                    kind: TerminalKind::Project,
                    project: Some(project.kind),
                    command,
                    cwd: Some(cwd),
                    shell: Some(used.to_owned()),
                }
            }
        };
        tracing::info!(id = %started.id, serial = ?started.serial, kind = ?started.kind, shell = ?started.shell, "terminal started");
        lock(&self.sessions).insert(started.id.clone(), session);
        Ok(started)
    }

    pub async fn start_program(
        &self,
        run: RunCommand,
    ) -> Result<(TerminalStarted, Arc<Session>), TerminalError> {
        if let Some(serial) = run.serial.as_deref()
            && !is_valid_serial(serial)
        {
            return Err(TerminalError::BadSerial(serial.to_owned()));
        }
        let id = format!("term-{:016x}", rand::random::<u64>());
        let (tx, rx) = mpsc::unbounded_channel();
        let session = Arc::new(Session::new(id.clone(), run.serial.clone(), tx));
        let started = TerminalStarted {
            id,
            serial: run.serial.clone(),
            title: run.title.clone(),
            kind: TerminalKind::Run,
            project: None,
            command: Some(run.display()),
            cwd: Some(run.cwd.display().to_string()),
            shell: None,
        };
        let spawned = Arc::clone(&session);
        let close = session.input.clone();
        tauri::async_runtime::spawn_blocking(move || host::spawn_program(spawned, rx, close, &run))
            .await
            .map_err(|e| TerminalError::Spawn(e.to_string()))??;
        tracing::info!(id = %started.id, serial = ?started.serial, command = ?started.command, "run terminal started");
        lock(&self.sessions).insert(started.id.clone(), Arc::clone(&session));
        Ok((started, session))
    }

    pub(crate) fn stop_terminal_session(&self, id: &str) {
        if let Some(session) = lock(&self.sessions).remove(id) {
            session.close();
        }
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Serials end up in a shell command line, so only plain characters pass.
pub(crate) fn is_valid_serial(serial: &str) -> bool {
    !serial.is_empty()
        && serial.len() <= 128
        && serial
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | ':' | '-'))
}

#[tauri::command]
pub async fn start_terminal(
    hub: State<'_, TerminalHub>,
    serial: String,
    spec: TerminalSpec,
) -> Result<TerminalStarted, String> {
    hub.start_terminal_session(serial, spec)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn list_terminal_shells() -> Result<Vec<ShellInfo>, String> {
    tauri::async_runtime::spawn_blocking(shell::list)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn stop_terminal(hub: State<'_, TerminalHub>, id: String) {
    hub.stop_terminal_session(&id);
}
