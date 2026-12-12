use std::path::{Path, PathBuf};

use serde::Serialize;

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

fn in_home(parts: &[&str]) -> Option<PathBuf> {
    let mut path = PathBuf::from(std::env::var_os("USERPROFILE")?);
    path.extend(parts);
    path.is_file().then_some(path)
}

pub fn maestro() -> Option<PathBuf> {
    which("maestro.bat").or_else(|| in_home(&[".maestro", "bin", "maestro.bat"]))
}

pub fn node() -> Option<PathBuf> {
    which("node.exe")
}

pub fn uv() -> Option<PathBuf> {
    which("uv.exe").or_else(|| in_home(&[".local", "bin", "uv.exe"]))
}

pub fn java_home() -> Option<PathBuf> {
    let usable = |home: PathBuf| home.join("bin").join("java.exe").is_file().then_some(home);
    std::env::var_os("JAVA_HOME")
        .map(PathBuf::from)
        .and_then(usable)
        .or_else(|| {
            usable(PathBuf::from(
                r"C:\Program Files\Android\Android Studio\jbr",
            ))
        })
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
