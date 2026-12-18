use std::sync::Arc;

use tokio::sync::mpsc::UnboundedReceiver;

use crate::adb::{self, AdbServer, DeviceSel, ShellEvent};

use super::{Input, Session};

pub(super) const TERM: &str = "xterm-256color";

pub async fn run_device_shell(
    session: Arc<Session>,
    serial: String,
    mut input: UnboundedReceiver<Input>,
) {
    let server = AdbServer::default();
    let sel = DeviceSel::Serial(serial.clone());
    let (mut reader, mut writer) = match adb::shell_pty(&server, &sel, TERM).await {
        Ok(halves) => halves,
        Err(e) => {
            tracing::warn!(id = %session.id, serial, "device shell failed: {e}");
            session.push(format!("\r\nCan't open a shell on {serial}: {e}\r\n").as_bytes());
            session.finish(None);
            return;
        }
    };
    let (rows, cols) = session.size();
    if let Err(e) = writer.resize(rows, cols).await {
        tracing::debug!(id = %session.id, "initial resize failed: {e}");
    }

    let output = Arc::clone(&session);
    let reader_task = tauri::async_runtime::spawn(async move {
        let code = loop {
            match reader.next_event().await {
                Ok(Some(ShellEvent::Stdout(chunk) | ShellEvent::Stderr(chunk))) => {
                    output.push(&chunk)
                }
                Ok(Some(ShellEvent::Exit(code))) => break Some(u32::from(code)),
                Ok(None) => break None,
                Err(e) => {
                    tracing::debug!(id = %output.id, "device shell read failed: {e}");
                    break None;
                }
            }
        };
        output.finish(code);
    });

    loop {
        let msg = tokio::select! {
            msg = input.recv() => msg,
            () = session.ended() => None,
        };
        let written = match msg {
            Some(Input::Data(bytes)) => writer.write_stdin(&bytes).await,
            Some(Input::Resize { rows, cols }) => writer.resize(rows, cols).await,
            Some(Input::Close) | None => break,
        };
        if let Err(e) = written {
            tracing::debug!(id = %session.id, "device shell write failed: {e}");
            break;
        }
    }
    reader_task.abort();
    session.finish(None);
}
