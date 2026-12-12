use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use serde::Deserialize;
use serde_json::Value;
use tauri::AppHandle;

use super::{Job, RunKind, TestFolder, TestRunError, tools};
use crate::terminal::RunCommand;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const LIST_TIMEOUT: Duration = Duration::from_secs(60);
const ERROR_LINES: usize = 20;
const HTML_DIR: &str = "html";
const REPORT_HOST: &str = "127.0.0.1";
const CODEGEN_BROWSERS: [&str; 3] = ["chromium", "firefox", "webkit"];
const URL_MAX: usize = 2048;
const CONFIG_NAMES: [&str; 6] = [
    "playwright.config.ts",
    "playwright.config.js",
    "playwright.config.mts",
    "playwright.config.mjs",
    "playwright.config.cts",
    "playwright.config.cjs",
];

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum BrowserTarget {
    Project { name: String },
}

#[derive(Debug, Deserialize)]
pub struct PlaywrightSpec {
    pub folder: String,
    pub targets: Vec<BrowserTarget>,
    pub files: Vec<String>,
    pub grep: Option<String>,
    pub headed: bool,
}

pub struct Cli {
    pub node: PathBuf,
    pub script: PathBuf,
}

fn cli(folder: &Path) -> Result<Cli, TestRunError> {
    if !folder.is_dir() {
        return Err(TestRunError::NotAFolder(folder.display().to_string()));
    }
    if !CONFIG_NAMES.iter().any(|name| folder.join(name).is_file()) {
        return Err(TestRunError::NotTestFolder(
            "no playwright.config in this folder".into(),
        ));
    }
    let script = folder
        .join("node_modules")
        .join("@playwright")
        .join("test")
        .join("cli.js");
    if !script.is_file() {
        return Err(TestRunError::NotTestFolder(
            "no node_modules/@playwright/test here: run pnpm install first".into(),
        ));
    }
    let node = tools::node().ok_or(TestRunError::ToolMissing("Node"))?;
    Ok(Cli { node, script })
}

async fn locate(folder: PathBuf) -> Result<Cli, TestRunError> {
    tauri::async_runtime::spawn_blocking(move || cli(&folder))
        .await
        .map_err(|e| TestRunError::Refused(e.to_string()))?
}

pub async fn inspect(path: PathBuf) -> Result<TestFolder, TestRunError> {
    let cli = locate(path.clone()).await?;
    let listing =
        std::env::temp_dir().join(format!("ad3-vyu-pw-{:08x}.json", rand::random::<u32>()));
    let mut command = tokio::process::Command::new(&cli.node);
    command
        .arg(&cli.script)
        .args(["test", "--list", "--reporter=json"])
        .current_dir(&path)
        .env("PLAYWRIGHT_JSON_OUTPUT_FILE", &listing)
        .env("PLAYWRIGHT_JSON_OUTPUT_NAME", &listing)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(CREATE_NO_WINDOW);
    let output = tokio::time::timeout(LIST_TIMEOUT, command.output())
        .await
        .map_err(|_| TestRunError::Refused("listing the tests took over 60 s".into()))??;
    let json = tokio::fs::read_to_string(&listing).await;
    if let Err(e) = tokio::fs::remove_file(&listing).await
        && e.kind() != std::io::ErrorKind::NotFound
    {
        tracing::debug!(path = %listing.display(), "can't remove the test listing: {e}");
    }
    let parsed = json
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok());
    let Some(report) = parsed else {
        return Err(TestRunError::Refused(format!(
            "Playwright couldn't list the tests (exit {}): {}",
            output
                .status
                .code()
                .map_or_else(|| "?".to_owned(), |c| c.to_string()),
            tail(&output.stderr, &output.stdout),
        )));
    };
    let projects: Vec<String> = report["config"]["projects"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|p| p["name"].as_str().map(str::to_owned))
        .collect();
    let files: BTreeSet<String> = report["suites"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|s| s["file"].as_str().map(str::to_owned))
        .collect();
    let first_error = report["errors"]
        .as_array()
        .and_then(|errors| errors.first())
        .and_then(|e| e["message"].as_str())
        .map(|m| m.lines().next().unwrap_or_default().to_owned());
    if let Some(message) = first_error.filter(|_| projects.is_empty() || files.is_empty()) {
        return Err(TestRunError::Refused(format!(
            "Playwright couldn't list the tests: {message}"
        )));
    }
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    Ok(TestFolder {
        path: path.display().to_string(),
        name,
        kind: RunKind::Playwright,
        flows: Vec::new(),
        projects,
        files: files.into_iter().collect(),
    })
}

fn tail(stderr: &[u8], stdout: &[u8]) -> String {
    let text = if stderr.iter().any(|b| !b.is_ascii_whitespace()) {
        stderr
    } else {
        stdout
    };
    let text = String::from_utf8_lossy(text);
    let lines: Vec<&str> = text.lines().filter(|l| !l.trim().is_empty()).collect();
    lines[lines.len().saturating_sub(ERROR_LINES)..].join("\n")
}

fn plain_name(name: &str) -> bool {
    (1..=64).contains(&name.len())
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, ' ' | '_' | '.' | '-'))
}

fn plain_filter(filter: &str) -> bool {
    !filter.is_empty() && !filter.starts_with('-') && !filter.chars().any(char::is_control)
}

pub async fn prepare(app: &AppHandle, spec: PlaywrightSpec) -> Result<Vec<Job>, TestRunError> {
    if spec.targets.is_empty() {
        return Err(TestRunError::Refused("pick a browser".into()));
    }
    let projects: Vec<&str> = spec
        .targets
        .iter()
        .map(|target| match target {
            BrowserTarget::Project { name } => name.as_str(),
        })
        .collect();
    if let Some(bad) = projects.iter().find(|name| !plain_name(name)) {
        return Err(TestRunError::Refused(format!("bad project name: {bad:?}")));
    }
    if let Some(bad) = spec.files.iter().find(|file| !plain_filter(file)) {
        return Err(TestRunError::Refused(format!("bad file filter: {bad:?}")));
    }
    if spec
        .grep
        .as_deref()
        .is_some_and(|grep| grep.chars().any(char::is_control))
    {
        return Err(TestRunError::Refused(
            "the grep filter has control characters".into(),
        ));
    }
    let folder = PathBuf::from(&spec.folder);
    let cli = locate(folder.clone()).await?;
    let mut jobs = Vec::with_capacity(projects.len());
    for project in projects {
        let dir = super::run_dir(app, RunKind::Playwright).await?;
        jobs.push(Job {
            kind: RunKind::Playwright,
            serials: Vec::new(),
            folder: folder.clone(),
            target: project.to_owned(),
            command: command(&cli, &folder, &dir, project, &spec),
            dir,
            warnings: Vec::new(),
        });
    }
    Ok(jobs)
}

fn command(
    cli: &Cli,
    folder: &Path,
    dir: &Path,
    project: &str,
    spec: &PlaywrightSpec,
) -> RunCommand {
    let report = dir.join(super::REPORT_FILE).display().to_string();
    let html = dir.join(HTML_DIR).display().to_string();
    let mut args = vec![
        "test".to_owned(),
        "--reporter=line,junit,html".to_owned(),
        "--output".to_owned(),
        dir.join("test-results").display().to_string(),
        "--project".to_owned(),
        project.to_owned(),
    ];
    if spec.headed {
        args.push("--headed".to_owned());
    }
    if let Some(grep) = spec.grep.as_deref().filter(|g| !g.is_empty()) {
        args.push(format!("--grep={grep}"));
    }
    args.extend(spec.files.iter().cloned());
    RunCommand {
        env: vec![
            ("PLAYWRIGHT_JUNIT_OUTPUT_FILE".to_owned(), report.clone()),
            ("PLAYWRIGHT_JUNIT_OUTPUT_NAME".to_owned(), report),
            ("PLAYWRIGHT_HTML_OUTPUT_DIR".to_owned(), html.clone()),
            ("PLAYWRIGHT_HTML_REPORT".to_owned(), html),
            ("PLAYWRIGHT_HTML_OPEN".to_owned(), "never".to_owned()),
        ],
        ..node_command(cli, folder, format!("Playwright · {project}"), args)
    }
}

fn node_command(cli: &Cli, folder: &Path, title: String, args: Vec<String>) -> RunCommand {
    RunCommand {
        title,
        program: cli.node.clone(),
        args: std::iter::once(cli.script.display().to_string())
            .chain(args)
            .collect(),
        cwd: folder.to_path_buf(),
        env: Vec::new(),
        serial: None,
        sdk_adb: false,
        kill_tree: true,
        shown_args: None,
    }
}

pub async fn report(folder: PathBuf, dir: &Path, target: &str) -> Result<RunCommand, TestRunError> {
    let html = dir.join(HTML_DIR);
    let index = tokio::fs::metadata(html.join("index.html")).await;
    if !index.is_ok_and(|meta| meta.is_file()) {
        return Err(TestRunError::Refused("this run has no HTML report".into()));
    }
    let cli = locate(folder.clone()).await?;
    let args = vec![
        "show-report".to_owned(),
        html.display().to_string(),
        "--host".to_owned(),
        REPORT_HOST.to_owned(),
    ];
    Ok(RunCommand {
        // show-report starts the default browser inside its own process tree: killing the tree would close it.
        kill_tree: false,
        ..node_command(&cli, &folder, format!("Report · {target}"), args)
    })
}

pub async fn codegen(
    folder: PathBuf,
    browser: &str,
    url: &str,
) -> Result<RunCommand, TestRunError> {
    if !CODEGEN_BROWSERS.contains(&browser) {
        return Err(TestRunError::Refused(format!(
            "can't record in {browser:?}"
        )));
    }
    if !plain_url(url) {
        return Err(TestRunError::Refused(
            "the address must start with http:// or https:// and have no spaces".into(),
        ));
    }
    let cli = locate(folder.clone()).await?;
    let args = vec![
        "codegen".to_owned(),
        "--browser".to_owned(),
        browser.to_owned(),
        url.to_owned(),
    ];
    Ok(node_command(
        &cli,
        &folder,
        format!("Record · {browser}"),
        args,
    ))
}

pub async fn ui_mode(folder: PathBuf) -> Result<RunCommand, TestRunError> {
    let cli = locate(folder.clone()).await?;
    let name = folder
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let args = vec!["test".to_owned(), "--ui".to_owned()];
    Ok(node_command(
        &cli,
        &folder,
        format!("Playwright UI · {name}"),
        args,
    ))
}

fn plain_url(url: &str) -> bool {
    let rest = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"));
    rest.is_some_and(|rest| !rest.is_empty())
        && url.len() <= URL_MAX
        && !url.chars().any(|c| c.is_whitespace() || c.is_control())
}
