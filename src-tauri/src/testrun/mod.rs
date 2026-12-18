mod junit;
mod maestro;
mod playwright;
mod tools;

use std::collections::{HashMap, HashSet, VecDeque};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};
use thiserror::Error;
use tokio_util::sync::CancellationToken;

use crate::logcat::LogcatState;
use crate::mirror::InputLocks;
use crate::terminal::{RunCommand, TerminalError, TerminalHub, TerminalStarted};
use tools::TestTools;

const RUNS_KEPT: usize = 20;
const RUNS_EVENT: &str = "test-runs-changed";
const REPORT_FILE: &str = "report.xml";

#[derive(Debug, Error)]
pub enum TestRunError {
    #[error("{0} is not a folder")]
    NotAFolder(String),
    #[error("{0}")]
    NotTestFolder(String),
    #[error("{0} was not found: install it or put it on PATH")]
    ToolMissing(&'static str),
    #[error("refused: {0}")]
    Refused(String),
    #[error("not a valid device serial: {0}")]
    BadSerial(String),
    #[error("{0} already has a Maestro run")]
    Busy(String),
    #[error("no such run: {0}")]
    UnknownRun(String),
    #[error("can't save the run files: {0}")]
    Io(#[from] std::io::Error),
    #[error("{0}")]
    Terminal(#[from] TerminalError),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RunKind {
    Maestro,
    Playwright,
}

impl RunKind {
    fn slug(self) -> &'static str {
        match self {
            Self::Maestro => "maestro",
            Self::Playwright => "playwright",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum RunStatus {
    Queued,
    Running,
    Passed,
    Failed,
    Stopped,
    Error,
}

impl RunStatus {
    fn is_final(self) -> bool {
        !matches!(self, Self::Queued | Self::Running)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Outcome {
    Passed,
    Failed,
    Skipped,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaseResult {
    pub suite: String,
    pub name: String,
    pub outcome: Outcome,
    pub duration_ms: u64,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TestRun {
    pub id: String,
    pub batch: String,
    pub kind: RunKind,
    pub serials: Vec<String>,
    pub folder: String,
    pub target: String,
    pub status: RunStatus,
    pub terminal_id: Option<String>,
    pub started_at_ms: Option<u64>,
    pub ended_at_ms: Option<u64>,
    pub exit_code: Option<u32>,
    pub results: Vec<CaseResult>,
    pub artifacts: String,
    pub screenshots: Vec<String>,
    pub warnings: Vec<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TestFolder {
    pub path: String,
    pub name: String,
    pub kind: RunKind,
    pub flows: Vec<String>,
    pub projects: Vec<String>,
    pub files: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct EnvVar {
    pub key: String,
    pub value: String,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum RunSpec {
    Maestro(maestro::MaestroSpec),
    Playwright(playwright::PlaywrightSpec),
}

pub struct Job {
    pub kind: RunKind,
    pub serials: Vec<String>,
    pub folder: PathBuf,
    pub target: String,
    pub dir: PathBuf,
    pub warnings: Vec<String>,
    pub command: RunCommand,
}

enum Ended {
    NotStarted,
    Failed(String),
    Exited { code: Option<u32>, stopped: bool },
}

pub struct TestHub {
    app: AppHandle,
    locks: Arc<InputLocks>,
    runs: Mutex<VecDeque<TestRun>>,
    batches: Mutex<HashMap<String, CancellationToken>>,
    busy: Mutex<HashSet<String>>,
}

impl TestHub {
    pub fn new(app: AppHandle, locks: Arc<InputLocks>) -> Self {
        Self {
            app,
            locks,
            runs: Mutex::new(VecDeque::new()),
            batches: Mutex::new(HashMap::new()),
            busy: Mutex::new(HashSet::new()),
        }
    }

    pub fn snapshot(&self) -> Vec<TestRun> {
        lock(&self.runs).iter().cloned().collect()
    }

    fn emit(&self) {
        if let Err(e) = self.app.emit(RUNS_EVENT, self.snapshot()) {
            tracing::warn!("can't send {RUNS_EVENT}: {e}");
        }
    }

    fn update_run(&self, id: &str, change: impl FnOnce(&mut TestRun)) {
        let found = lock(&self.runs)
            .iter_mut()
            .find(|run| run.id == id)
            .map(change)
            .is_some();
        if found {
            self.emit();
        }
    }

    fn admit(&self, new: Vec<TestRun>) {
        let mut dropped = Vec::new();
        {
            let mut runs = lock(&self.runs);
            runs.extend(new);
            while runs.len() > RUNS_KEPT {
                let Some(oldest) = runs.iter().position(|run| run.status.is_final()) else {
                    break;
                };
                dropped.extend(runs.remove(oldest).and_then(|run| run.terminal_id));
            }
        }
        if let Some(terminals) = self.app.try_state::<TerminalHub>() {
            for id in dropped {
                terminals.stop_terminal_session(&id);
            }
        }
        self.emit();
    }

    fn reserve(&self, serials: &[String]) -> Result<(), TestRunError> {
        let mut busy = lock(&self.busy);
        if let Some(taken) = serials.iter().find(|serial| busy.contains(*serial)) {
            return Err(TestRunError::Busy(taken.clone()));
        }
        busy.extend(serials.iter().cloned());
        Ok(())
    }

    fn release(&self, serials: &[String]) {
        lock(&self.busy).retain(|serial| !serials.contains(serial));
    }

    pub fn stop_run(&self, id: &str) -> Result<(), TestRunError> {
        let batch = lock(&self.runs)
            .iter()
            .find(|run| run.id == id)
            .map(|run| run.batch.clone())
            .ok_or_else(|| TestRunError::UnknownRun(id.to_owned()))?;
        if let Some(token) = lock(&self.batches).get(&batch) {
            tracing::info!(id, batch, "test run stop requested");
            token.cancel();
        }
        Ok(())
    }

    pub fn stop_all(&self) {
        for token in lock(&self.batches).values() {
            token.cancel();
        }
    }

    async fn report(&self, id: &str) -> Result<RunCommand, TestRunError> {
        let (folder, dir, target) = {
            let runs = lock(&self.runs);
            let run = runs
                .iter()
                .find(|run| run.id == id)
                .ok_or_else(|| TestRunError::UnknownRun(id.to_owned()))?;
            if run.kind != RunKind::Playwright {
                return Err(TestRunError::Refused(
                    "only Playwright runs have an HTML report".into(),
                ));
            }
            (
                PathBuf::from(&run.folder),
                PathBuf::from(&run.artifacts),
                run.target.clone(),
            )
        };
        playwright::report(folder, &dir, &target).await
    }

    pub async fn start_runs(self: &Arc<Self>, spec: RunSpec) -> Result<Vec<TestRun>, TestRunError> {
        let jobs = match spec {
            RunSpec::Maestro(spec) => {
                let serials = spec.serials.clone();
                self.reserve(&serials)?;
                match maestro::prepare(&self.app, spec).await {
                    Ok(job) => vec![job],
                    Err(e) => {
                        self.release(&serials);
                        return Err(e);
                    }
                }
            }
            RunSpec::Playwright(spec) => playwright::prepare(&self.app, spec).await?,
        };
        let batch = format!("batch-{:012x}", rand::random::<u64>() >> 16);
        let runs: Vec<TestRun> = jobs
            .iter()
            .map(|job| TestRun {
                id: format!("run-{:012x}", rand::random::<u64>() >> 16),
                batch: batch.clone(),
                kind: job.kind,
                serials: job.serials.clone(),
                folder: job.folder.display().to_string(),
                target: job.target.clone(),
                status: RunStatus::Queued,
                terminal_id: None,
                started_at_ms: None,
                ended_at_ms: None,
                exit_code: None,
                results: Vec::new(),
                artifacts: job.dir.display().to_string(),
                screenshots: Vec::new(),
                warnings: job.warnings.clone(),
                error: None,
            })
            .collect();
        let token = CancellationToken::new();
        lock(&self.batches).insert(batch.clone(), token.clone());
        self.admit(runs.clone());
        tracing::info!(batch, runs = runs.len(), "test runs queued");
        let hub = Arc::clone(self);
        let ids: Vec<String> = runs.iter().map(|run| run.id.clone()).collect();
        tauri::async_runtime::spawn(async move {
            for (id, job) in ids.iter().zip(jobs) {
                hub.execute_job(id, job, &token).await;
            }
            lock(&hub.batches).remove(&batch);
        });
        Ok(runs)
    }

    async fn execute_job(&self, id: &str, job: Job, token: &CancellationToken) {
        let Job {
            kind,
            serials,
            dir,
            command,
            ..
        } = job;
        let drives = kind == RunKind::Maestro;
        if drives {
            for serial in &serials {
                self.locks.lock(serial);
            }
            self.mark(&serials, "▶ Maestro run started");
        }
        let ended = self.run_program(id, command, token).await;
        let (status, error, exit_code, results) = match ended {
            Ended::NotStarted => (RunStatus::Stopped, None, None, Vec::new()),
            Ended::Failed(e) => (RunStatus::Error, Some(e), None, Vec::new()),
            Ended::Exited { code, stopped } => {
                let report = read_report(&dir).await;
                let (status, error) = final_status(code, stopped, &report);
                (status, error, code, report.unwrap_or_default())
            }
        };
        if drives {
            for serial in &serials {
                self.locks.unlock(serial);
            }
            self.release(&serials);
            self.mark(&serials, &format!("■ Maestro run ended: {status:?}"));
        }
        let screenshots = if drives {
            maestro::screenshots(&dir).await
        } else {
            Vec::new()
        };
        self.update_run(id, |run| {
            run.status = status;
            run.error = error;
            run.exit_code = exit_code;
            run.results = results;
            run.screenshots = screenshots;
            run.ended_at_ms = Some(now_ms());
        });
        tracing::info!(id, ?status, ?exit_code, "test run ended");
    }

    fn mark(&self, serials: &[String], msg: &str) {
        if let Some(logcat) = self.app.try_state::<LogcatState>() {
            for serial in serials {
                logcat.mark(serial, msg.to_owned());
            }
        }
    }

    async fn run_program(&self, id: &str, command: RunCommand, token: &CancellationToken) -> Ended {
        if token.is_cancelled() {
            return Ended::NotStarted;
        }
        let Some(terminals) = self.app.try_state::<TerminalHub>() else {
            return Ended::Failed("the terminal hub isn't running".into());
        };
        let (started, session) = match terminals.start_program(command).await {
            Ok(pair) => pair,
            Err(e) => {
                tracing::warn!(id, "test run didn't start: {e}");
                return Ended::Failed(e.to_string());
            }
        };
        tracing::info!(id, terminal = %started.id, "test run started");
        self.update_run(id, |run| {
            run.status = RunStatus::Running;
            run.terminal_id = Some(started.id);
            run.started_at_ms = Some(now_ms());
        });
        let (code, stopped) = tokio::select! {
            code = session.exited() => (code, false),
            () = token.cancelled() => {
                session.close();
                (session.exited().await, true)
            }
        };
        Ended::Exited { code, stopped }
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

// Under Downloads\ad3-vyu, so `reveal_file` already shows the run folders.
pub(crate) async fn run_dir(app: &AppHandle, kind: RunKind) -> Result<PathBuf, TestRunError> {
    let root = crate::files::downloads_root(app)
        .map_err(|e| TestRunError::Refused(e.to_string()))?
        .join("runs");
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let dir = root.join(format!(
        "{}-{secs}-{:04x}",
        kind.slug(),
        rand::random::<u16>()
    ));
    tokio::fs::create_dir_all(&dir).await?;
    Ok(dir)
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
        .unwrap_or(0)
}

async fn read_report(dir: &Path) -> Result<Vec<CaseResult>, String> {
    let xml = tokio::fs::read_to_string(dir.join(REPORT_FILE))
        .await
        .map_err(|e| match e.kind() {
            ErrorKind::NotFound => format!("no {REPORT_FILE} was written"),
            _ => format!("can't read {REPORT_FILE}: {e}"),
        })?;
    junit::parse(&xml).map_err(|e| e.to_string())
}

fn final_status(
    code: Option<u32>,
    stopped: bool,
    report: &Result<Vec<CaseResult>, String>,
) -> (RunStatus, Option<String>) {
    if stopped {
        return (RunStatus::Stopped, None);
    }
    match report {
        Ok(cases) if code == Some(0) && cases.iter().all(|c| c.outcome != Outcome::Failed) => {
            (RunStatus::Passed, None)
        }
        Ok(_) => (RunStatus::Failed, None),
        Err(e) if code == Some(0) => (RunStatus::Error, Some(format!("no usable report: {e}"))),
        Err(e) => (RunStatus::Failed, Some(format!("no usable report: {e}"))),
    }
}

#[tauri::command]
pub async fn get_test_tools() -> Result<TestTools, String> {
    tauri::async_runtime::spawn_blocking(tools::detect)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn list_test_runs(hub: State<'_, Arc<TestHub>>) -> Vec<TestRun> {
    hub.snapshot()
}

#[tauri::command]
pub fn stop_test_run(hub: State<'_, Arc<TestHub>>, id: String) -> Result<(), String> {
    hub.stop_run(&id).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn start_test_run(
    hub: State<'_, Arc<TestHub>>,
    spec: RunSpec,
) -> Result<Vec<TestRun>, String> {
    hub.inner()
        .start_runs(spec)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn inspect_test_folder(path: String, kind: RunKind) -> Result<TestFolder, String> {
    let path = PathBuf::from(path);
    match kind {
        RunKind::Maestro => maestro::inspect(path).await,
        RunKind::Playwright => playwright::inspect(path).await,
    }
    .map_err(|e| e.to_string())
}

async fn open_terminal(
    terminals: &TerminalHub,
    command: Result<RunCommand, TestRunError>,
) -> Result<TerminalStarted, String> {
    let started = match command {
        Ok(command) => terminals.start_program(command).await.map_err(Into::into),
        Err(e) => Err(e),
    };
    started
        .map(|(started, _)| started)
        .map_err(|e: TestRunError| e.to_string())
}

#[tauri::command]
pub async fn show_test_report(
    hub: State<'_, Arc<TestHub>>,
    terminals: State<'_, TerminalHub>,
    id: String,
) -> Result<TerminalStarted, String> {
    open_terminal(&terminals, hub.report(&id).await).await
}

#[tauri::command]
pub async fn start_codegen(
    terminals: State<'_, TerminalHub>,
    folder: String,
    browser: String,
    url: String,
) -> Result<TerminalStarted, String> {
    let command = playwright::codegen(PathBuf::from(folder), &browser, &url).await;
    open_terminal(&terminals, command).await
}

#[tauri::command]
pub async fn start_maestro_studio(
    app: AppHandle,
    terminals: State<'_, TerminalHub>,
    serial: String,
) -> Result<TerminalStarted, String> {
    open_terminal(&terminals, maestro::studio(&app, serial).await).await
}

#[tauri::command]
pub async fn start_ui_mode(
    terminals: State<'_, TerminalHub>,
    folder: String,
) -> Result<TerminalStarted, String> {
    open_terminal(&terminals, playwright::ui_mode(PathBuf::from(folder)).await).await
}
