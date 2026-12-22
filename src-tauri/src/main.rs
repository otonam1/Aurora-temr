#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use std::{collections::HashMap, io::{Read, Write}, sync::Mutex, thread};
use tauri::{ipc::Channel, State};

struct Session {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    killer: Box<dyn ChildKiller + Send + Sync>,
}

#[derive(Default)]
struct Sessions(Mutex<HashMap<u32, Session>>);

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize { cols, rows, pixel_width: 0, pixel_height: 0 }
}

fn default_shell() -> &'static str {
    let has_pwsh = std::env::var_os("PATH")
        .map(|p| std::env::split_paths(&p).any(|d| d.join("pwsh.exe").exists()))
        .unwrap_or(false);
    if has_pwsh { "pwsh.exe" } else { "powershell.exe" }
}

#[tauri::command]
fn spawn(state: State<Sessions>, id: u32, cols: u16, rows: u16, on_output: Channel<Vec<u8>>) -> Result<(), String> {
    let pair = native_pty_system().openpty(size(cols, rows)).map_err(|e| e.to_string())?;
    let mut cmd = CommandBuilder::new(default_shell());
    cmd.arg("-NoLogo");
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    if let Ok(home) = std::env::var("USERPROFILE") {
        cmd.cwd(home);
    }
    let mut child = pair.slave.spawn_command(cmd).map_err(|e| e.to_string())?;
    let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let writer = pair.master.take_writer().map_err(|e| e.to_string())?;
    let killer = child.clone_killer();
    state.0.lock().unwrap().insert(id, Session { master: pair.master, writer, killer });

    let output = on_output.clone();
    thread::spawn(move || {
        let mut buf = [0u8; 16384];
        while let Ok(n) = reader.read(&mut buf) {
            if n == 0 || output.send(buf[..n].to_vec()).is_err() {
                break;
            }
        }
    });
    // Пустое сообщение означает, что оболочка завершилась
    thread::spawn(move || {
        let _ = child.wait();
        let _ = on_output.send(Vec::new());
    });
    Ok(())
}

#[tauri::command]
fn write(state: State<Sessions>, id: u32, data: String) {
    if let Some(s) = state.0.lock().unwrap().get_mut(&id) {
        let _ = s.writer.write_all(data.as_bytes());
    }
}

#[tauri::command]
fn resize(state: State<Sessions>, id: u32, cols: u16, rows: u16) {
    if let Some(s) = state.0.lock().unwrap().get(&id) {
        let _ = s.master.resize(size(cols, rows));
    }
}

#[tauri::command]
fn kill(state: State<Sessions>, id: u32) {
    let session = state.0.lock().unwrap().remove(&id);
    if let Some(mut s) = session {
        let _ = s.killer.kill();
    }
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_clipboard_manager::init())
        .manage(Sessions::default())
        .invoke_handler(tauri::generate_handler![spawn, write, resize, kill])
        .run(tauri::generate_context!())
        .expect("failed to start Aurora");
}
