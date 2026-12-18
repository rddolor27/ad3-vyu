use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::adb::executable;

const MAESTRO_SCRIPT: &str = if cfg!(windows) {
    "maestro.bat"
} else {
    "maestro"
};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TestTools {
    pub maestro: Option<String>,
    pub node: Option<String>,
    pub uv: Option<String>,
    pub java_home: Option<String>,
}

pub fn detect() -> TestTools {
    let show = |path: Option<PathBuf>| path.map(|p| p.display().to_string());
    TestTools {
        maestro: show(maestro()),
        node: show(node()),
        uv: show(uv()),
        java_home: show(java_home()),
    }
}

fn which(name: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path)
        .map(|dir| dir.join(name))
        .find(|candidate| candidate.is_file())
}

fn home_dir() -> Option<PathBuf> {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from)
}

fn in_home(parts: &[&str]) -> Option<PathBuf> {
    let mut path = home_dir()?;
    path.extend(parts);
    path.is_file().then_some(path)
}

pub fn maestro() -> Option<PathBuf> {
    which(MAESTRO_SCRIPT).or_else(|| in_home(&[".maestro", "bin", MAESTRO_SCRIPT]))
}

pub fn node() -> Option<PathBuf> {
    which(&executable("node"))
}

pub fn uv() -> Option<PathBuf> {
    let uv = executable("uv");
    which(&uv).or_else(|| in_home(&[".local", "bin", &uv]))
}

#[cfg(windows)]
fn studio_jbr_dirs() -> Vec<PathBuf> {
    vec![PathBuf::from(
        r"C:\Program Files\Android\Android Studio\jbr",
    )]
}

#[cfg(target_os = "macos")]
fn studio_jbr_dirs() -> Vec<PathBuf> {
    std::iter::once(PathBuf::from("/Applications"))
        .chain(home_dir().map(|home| home.join("Applications")))
        .map(|apps| apps.join("Android Studio.app/Contents/jbr/Contents/Home"))
        .collect()
}

#[cfg(not(any(windows, target_os = "macos")))]
fn studio_jbr_dirs() -> Vec<PathBuf> {
    [
        Some(PathBuf::from("/opt/android-studio/jbr")),
        home_dir().map(|home| home.join("android-studio/jbr")),
        Some(PathBuf::from("/snap/android-studio/current/jbr")),
        Some(PathBuf::from(
            "/snap/android-studio/current/android-studio/jbr",
        )),
    ]
    .into_iter()
    .flatten()
    .collect()
}

pub fn java_home() -> Option<PathBuf> {
    let java = executable("java");
    std::env::var_os("JAVA_HOME")
        .map(PathBuf::from)
        .into_iter()
        .chain(studio_jbr_dirs())
        .find(|home| home.join("bin").join(&java).is_file())
}

pub fn is_batch(program: &Path) -> bool {
    program
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("bat") || e.eq_ignore_ascii_case("cmd"))
}

// cmd.exe parses a batch file's arguments again: these characters would escape the quoting.
pub fn cmd_safe(arg: &str) -> bool {
    !arg.is_empty()
        && !arg
            .chars()
            .any(|c| c.is_control() || matches!(c, '"' | '%' | '^' | '&' | '|' | '<' | '>' | '!'))
}
