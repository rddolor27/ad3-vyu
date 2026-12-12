mod tools;

use tools::TestTools;

#[tauri::command]
pub async fn get_test_tools() -> Result<TestTools, String> {
    tauri::async_runtime::spawn_blocking(tools::detect)
        .await
        .map_err(|e| e.to_string())
}
