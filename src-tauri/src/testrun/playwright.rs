use std::path::PathBuf;

use serde::Deserialize;
use tauri::AppHandle;

use super::{Job, TestFolder, TestRunError};

#[derive(Debug, Deserialize)]
pub struct PlaywrightSpec {}

pub async fn inspect(_path: PathBuf) -> Result<TestFolder, TestRunError> {
    Err(TestRunError::Refused(
        "Playwright runs aren't available yet".into(),
    ))
}

pub async fn prepare(_app: &AppHandle, _spec: PlaywrightSpec) -> Result<Vec<Job>, TestRunError> {
    Err(TestRunError::Refused(
        "Playwright runs aren't available yet".into(),
    ))
}
