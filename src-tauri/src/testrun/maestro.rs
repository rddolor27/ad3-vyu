use std::collections::HashSet;
use std::path::{Path, PathBuf};

use serde::Deserialize;
use tauri::{AppHandle, Manager};

use super::{EnvVar, Job, RunKind, TestFolder, TestRunError, tools};
use crate::terminal::{RunCommand, is_valid_serial};

const DEBUG_DIR: &str = "debug";
const SHOT_LEVELS: usize = 3;
const MAX_SHOTS: usize = 100;
const MASK: &str = "•••";

#[derive(Debug, Deserialize)]
pub struct MaestroSpec {
    pub serials: Vec<String>,
    pub folder: String,
    pub flows: Vec<String>,
    pub env: Vec<EnvVar>,
}

pub async fn inspect(path: PathBuf) -> Result<TestFolder, TestRunError> {
    tauri::async_runtime::spawn_blocking(move || {
        let nested = path.join(".maestro");
        let folder = if nested.is_dir() { nested } else { path };
        if !folder.is_dir() {
            return Err(TestRunError::NotAFolder(folder.display().to_string()));
        }
        let flows = list_flows(&folder)?;
        if flows.is_empty() {
            return Err(TestRunError::NotTestFolder(
                "no Maestro flows (YAML with appId:) in this folder".into(),
            ));
        }
        Ok(TestFolder {
            name: folder_name(&folder),
            path: folder.display().to_string(),
            kind: RunKind::Maestro,
            flows,
            projects: Vec::new(),
            files: Vec::new(),
        })
    })
    .await
    .map_err(|e| TestRunError::Refused(e.to_string()))?
}

fn folder_name(folder: &Path) -> String {
    let named = if folder.file_name().is_some_and(|n| n == ".maestro") {
        folder.parent()
    } else {
        Some(folder)
    };
    named
        .and_then(Path::file_name)
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default()
}

fn list_flows(folder: &Path) -> Result<Vec<String>, TestRunError> {
    let entries = std::fs::read_dir(folder).map_err(|e| {
        TestRunError::NotTestFolder(format!("can't read {}: {e}", folder.display()))
    })?;
    let mut flows = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        let yaml = path
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("yaml") || e.eq_ignore_ascii_case("yml"));
        let config = path
            .file_stem()
            .is_some_and(|s| s.eq_ignore_ascii_case("config"));
        if !yaml || config || !path.is_file() {
            continue;
        }
        match std::fs::read_to_string(&path) {
            Ok(text) if text.lines().any(|l| l.trim_start().starts_with("appId:")) => {
                flows.push(name.to_owned());
            }
            Ok(_) => {}
            Err(e) => {
                tracing::debug!(path = %path.display(), "skipping an unreadable YAML file: {e}");
            }
        }
    }
    flows.sort();
    Ok(flows)
}

fn scan(flow: &str) -> Vec<String> {
    let app_id = flow
        .lines()
        .find_map(|l| l.trim().strip_prefix("appId:"))
        .map(|v| v.trim().trim_matches(['"', '\'']).to_owned());
    let mut warnings = Vec::new();
    for (n, raw) in flow.lines().enumerate() {
        let line = raw.trim().trim_start_matches('-').trim();
        let lower = line.to_ascii_lowercase();
        let key = lower.starts_with("presskey:");
        let why = if key && lower.contains("wake") {
            Some("sends WAKEUP, which puts the Gemini to sleep")
        } else if key && (lower.contains("power") || lower.contains("lock")) {
            Some("presses POWER without checking whether the screen is on")
        } else if lower.starts_with("setairplanemode") || lower.starts_with("toggleairplanemode") {
            Some("changes airplane mode, a device setting")
        } else if lower.starts_with("setorientation") {
            Some("changes the rotation setting")
        } else if lower.starts_with("setlocation") || lower.starts_with("travel") {
            Some("mocks the device location")
        } else if let Some(pkg) = line
            .strip_prefix("clearState:")
            .map(|v| v.trim().trim_matches(['"', '\'']))
            && !matches!(pkg, "" | "true" | "false")
            && app_id.as_deref() != Some(pkg)
        {
            Some("clears another app's data")
        } else {
            None
        };
        if let Some(why) = why {
            warnings.push(format!("line {}: `{line}` {why}", n + 1));
        }
    }
    warnings
}

fn plain_key(key: &str) -> bool {
    !key.is_empty()
        && !key.starts_with(|c: char| c.is_ascii_digit())
        && key.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
}

async fn find_tools() -> Result<(PathBuf, Option<PathBuf>), TestRunError> {
    let (tool, java) =
        tauri::async_runtime::spawn_blocking(|| (tools::maestro(), tools::java_home()))
            .await
            .map_err(|e| TestRunError::Refused(e.to_string()))?;
    Ok((tool.ok_or(TestRunError::ToolMissing("Maestro"))?, java))
}

pub async fn prepare(app: &AppHandle, spec: MaestroSpec) -> Result<Job, TestRunError> {
    if spec.serials.is_empty() {
        return Err(TestRunError::Refused("pick a device".into()));
    }
    if let Some(bad) = spec.serials.iter().find(|s| !is_valid_serial(s)) {
        return Err(TestRunError::BadSerial(bad.clone()));
    }
    if spec.serials.iter().collect::<HashSet<_>>().len() != spec.serials.len() {
        return Err(TestRunError::Refused("a device is picked twice".into()));
    }
    let listed = inspect(PathBuf::from(&spec.folder)).await?;
    let folder = PathBuf::from(&listed.path);
    if let Some(flow) = spec.flows.iter().find(|f| !listed.flows.contains(f)) {
        return Err(TestRunError::Refused(format!(
            "{flow} is not a flow in this folder"
        )));
    }
    if let Some(var) = spec.env.iter().find(|v| !plain_key(&v.key)) {
        return Err(TestRunError::Refused(format!(
            "bad variable name: {:?}",
            var.key
        )));
    }
    let (tool, java) = find_tools().await?;
    let chosen = if spec.flows.is_empty() {
        &listed.flows
    } else {
        &spec.flows
    };
    let mut warnings = Vec::new();
    for flow in chosen {
        let text = tokio::fs::read_to_string(folder.join(flow))
            .await
            .map_err(|e| TestRunError::Refused(format!("can't read {flow}: {e}")))?;
        warnings.extend(scan(&text).into_iter().map(|w| format!("{flow} {w}")));
    }
    let dir = super::run_dir(app, RunKind::Maestro).await?;
    let command = match command(&tool, java.as_deref(), &folder, &spec, &dir) {
        Ok(command) => command,
        Err(e) => {
            let _ = tokio::fs::remove_dir(&dir).await;
            return Err(e);
        }
    };
    let target = if spec.flows.is_empty() {
        "All flows".to_owned()
    } else {
        spec.flows.join(", ")
    };
    Ok(Job {
        kind: RunKind::Maestro,
        serials: spec.serials,
        folder,
        target,
        dir,
        warnings,
        command,
    })
}

// `--device` is a root option, so it goes before the subcommand.
fn command(
    tool: &Path,
    java: Option<&Path>,
    folder: &Path,
    spec: &MaestroSpec,
    dir: &Path,
) -> Result<RunCommand, TestRunError> {
    let mut args = vec![
        "--device".to_owned(),
        spec.serials.join(","),
        "test".to_owned(),
    ];
    if spec.serials.len() > 1 {
        args.extend(["--shard-all".to_owned(), spec.serials.len().to_string()]);
    }
    args.extend(["--format", "junit", "--output"].map(str::to_owned));
    args.push(dir.join(super::REPORT_FILE).display().to_string());
    args.push("--debug-output".to_owned());
    args.push(dir.join(DEBUG_DIR).display().to_string());
    let mut shown = args.clone();
    for var in &spec.env {
        args.extend(["-e".to_owned(), format!("{}={}", var.key, var.value)]);
        shown.extend(["-e".to_owned(), format!("{}={MASK}", var.key)]);
    }
    let flows: Vec<String> = if spec.flows.is_empty() {
        vec![folder.display().to_string()]
    } else {
        spec.flows
            .iter()
            .map(|f| folder.join(f).display().to_string())
            .collect()
    };
    args.extend(flows.iter().cloned());
    shown.extend(flows);
    if tools::is_batch(tool) {
        if let Some(var) = spec
            .env
            .iter()
            .find(|v| !tools::cmd_safe(&format!("{}={}", v.key, v.value)))
        {
            return Err(TestRunError::Refused(format!(
                "the value of {} has a character that cmd.exe would interpret",
                var.key
            )));
        }
        if let Some(bad) = shown.iter().find(|a| !tools::cmd_safe(a)) {
            return Err(TestRunError::Refused(format!(
                "`{bad}` has a character that cmd.exe would interpret"
            )));
        }
    }
    let serial = match spec.serials.as_slice() {
        [only] => Some(only.clone()),
        _ => None,
    };
    Ok(RunCommand {
        title: "Maestro".to_owned(),
        program: tool.to_path_buf(),
        args,
        cwd: folder.to_path_buf(),
        env: java_env(java),
        serial,
        sdk_adb: true,
        kill_tree: true,
        shown_args: Some(shown),
    })
}

fn java_env(java: Option<&Path>) -> Vec<(String, String)> {
    java.map(|home| vec![("JAVA_HOME".to_owned(), home.display().to_string())])
        .unwrap_or_default()
}

pub async fn studio(app: &AppHandle, serial: String) -> Result<RunCommand, TestRunError> {
    if !is_valid_serial(&serial) {
        return Err(TestRunError::BadSerial(serial));
    }
    let (tool, java) = find_tools().await?;
    let cwd = app
        .path()
        .home_dir()
        .map_err(|e| TestRunError::Refused(e.to_string()))?;
    let args = vec!["--device".to_owned(), serial.clone(), "studio".to_owned()];
    if tools::is_batch(&tool)
        && let Some(bad) = args.iter().find(|a| !tools::cmd_safe(a))
    {
        return Err(TestRunError::Refused(format!(
            "`{bad}` has a character that cmd.exe would interpret"
        )));
    }
    Ok(RunCommand {
        title: "Maestro Studio".to_owned(),
        program: tool,
        args,
        cwd,
        env: java_env(java.as_deref()),
        serial: Some(serial),
        sdk_adb: true,
        // Studio opens the default browser from its own process tree: killing the tree could close it.
        kill_tree: false,
        shown_args: None,
    })
}

pub async fn screenshots(dir: &Path) -> Vec<String> {
    let debug = dir.join(DEBUG_DIR);
    let found = tauri::async_runtime::spawn_blocking(move || {
        let mut found = Vec::new();
        collect_pngs(&debug, SHOT_LEVELS, &mut found);
        found.sort();
        found
    })
    .await;
    found.unwrap_or_else(|e| {
        tracing::debug!("can't list the run's screenshots: {e}");
        Vec::new()
    })
}

fn collect_pngs(dir: &Path, levels: usize, found: &mut Vec<String>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        if found.len() >= MAX_SHOTS {
            return;
        }
        let path = entry.path();
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        if kind.is_dir() && levels > 1 {
            collect_pngs(&path, levels - 1, found);
        } else if kind.is_file()
            && path
                .extension()
                .is_some_and(|e| e.eq_ignore_ascii_case("png"))
        {
            found.push(path.display().to_string());
        }
    }
}
