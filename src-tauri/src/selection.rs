use serde::Serialize;
use std::path::Path;

#[derive(Serialize, Clone, Debug)]
pub struct FileInfo {
    pub path: String,
    pub name: String,
    pub size: u64,
}

pub fn info(path: &str) -> Option<FileInfo> {
    let p = Path::new(path);
    let meta = std::fs::metadata(p).ok()?;
    if !meta.is_file() {
        return None;
    }
    Some(FileInfo {
        path: path.to_string(),
        name: p.file_name()?.to_string_lossy().to_string(),
        size: meta.len(),
    })
}

/// Persistent PowerShell worker on Windows so Shell.Application & Win32 P/Invoke
/// are initialized ONCE at startup (instead of ~1.5s Add-Type per Ctrl+Alt),
/// and supports BOTH File Explorer windows AND the Windows Desktop (Progman/WorkerW)
/// plus .lnk shortcut resolution.
#[cfg(target_os = "windows")]
mod win_worker {
    use super::{info, FileInfo};
    use std::io::{BufRead, BufReader, Write};
    use std::os::windows::process::CommandExt;
    use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
    use std::sync::{Mutex, OnceLock};

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    struct Worker {
        _child: Child,
        stdin: ChildStdin,
        stdout: BufReader<ChildStdout>,
    }

    static WORKER: OnceLock<Mutex<Option<Worker>>> = OnceLock::new();

    fn spawn_worker() -> Option<Worker> {
        let script = r#"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type 'using System;using System.Text;using System.Runtime.InteropServices;public class FW{[DllImport("user32.dll")]public static extern IntPtr GetForegroundWindow();[DllImport("user32.dll",CharSet=CharSet.Auto)]public static extern int GetClassName(IntPtr h,StringBuilder s,int m);}'
$sh = New-Object -ComObject Shell.Application
$ws = New-Object -ComObject WScript.Shell
function Resolve-Item([string]$p) {
  if ($p -like '*.lnk') {
    try { $t = $ws.CreateShortcut($p).TargetPath; if ($t -and (Test-Path $t)) { return $t } } catch {}
  }
  return $p
}
function Get-Desk {
  try {
    $h = 0
    $d = $sh.Windows().FindWindowSW(0, 0, 8, [ref]$h, 1)
    if ($d -and $d.Document) { return @($d.Document.SelectedItems() | ForEach-Object { Resolve-Item $_.Path }) }
  } catch {}
  return @()
}
function Get-Exp([int64]$fg) {
  $best = @(); $any = @()
  try {
    foreach ($w in $sh.Windows()) {
      try {
        $items = @($w.Document.SelectedItems() | ForEach-Object { Resolve-Item $_.Path })
        if ($items.Count -gt 0) {
          if ([int64]$w.HWND -eq $fg) { $best = $items }
          elseif ($any.Count -eq 0) { $any = $items }
        }
      } catch {}
    }
  } catch {}
  if ($best.Count -gt 0) { return $best }
  return $any
}
Write-Output 'READY'
[Console]::Out.Flush()
while ($null -ne ($line = [Console]::In.ReadLine())) {
  $fg = [FW]::GetForegroundWindow()
  $sb = New-Object System.Text.StringBuilder 64
  [void][FW]::GetClassName($fg, $sb, 64)
  $cls = $sb.ToString()
  $res = @()
  if ($cls -eq 'Progman' -or $cls -eq 'WorkerW') {
    $res = Get-Desk
    if ($res.Count -eq 0) { $res = Get-Exp([int64]$fg) }
  } elseif ($cls -eq 'CabinetWClass' -or $cls -eq 'ExploreWClass') {
    $res = Get-Exp([int64]$fg)
    if ($res.Count -eq 0) { $res = Get-Desk }
  } else {
    $res = Get-Desk
    if ($res.Count -eq 0) { $res = Get-Exp([int64]$fg) }
  }
  foreach ($p in $res) { if ($p) { Write-Output $p } }
  Write-Output '---END---'
  [Console]::Out.Flush()
}
"#;
        let mut child = Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", script])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .ok()?;

        let stdin = child.stdin.take()?;
        let mut stdout = BufReader::new(child.stdout.take()?);
        let mut ready = String::new();
        while stdout.read_line(&mut ready).ok()? > 0 {
            if ready.trim() == "READY" {
                break;
            }
            ready.clear();
        }
        Some(Worker {
            _child: child,
            stdin,
            stdout,
        })
    }

    pub fn warmup() {
        std::thread::spawn(|| {
            let lock = WORKER.get_or_init(|| Mutex::new(None));
            let mut guard = lock.lock().unwrap();
            if guard.is_none() {
                *guard = spawn_worker();
            }
        });
    }

    pub fn query() -> Vec<FileInfo> {
        let lock = WORKER.get_or_init(|| Mutex::new(None));
        let mut guard = lock.lock().unwrap();
        if guard.is_none() {
            *guard = spawn_worker();
        }
        let Some(w) = guard.as_mut() else {
            return vec![];
        };
        if writeln!(w.stdin, "Q").is_err() || w.stdin.flush().is_err() {
            *guard = spawn_worker();
            return vec![];
        }
        let mut files = Vec::new();
        let mut line = String::new();
        loop {
            line.clear();
            match w.stdout.read_line(&mut line) {
                Ok(0) | Err(_) => {
                    *guard = None;
                    break;
                }
                Ok(_) => {
                    let t = line.trim();
                    if t == "---END---" {
                        break;
                    }
                    if !t.is_empty() {
                        if let Some(fi) = info(t) {
                            files.push(fi);
                        }
                    }
                }
            }
        }
        files
    }
}

pub fn warmup() {
    #[cfg(target_os = "windows")]
    win_worker::warmup();
}

/// Files currently selected on the Desktop or in the frontmost file manager window.
#[cfg(target_os = "windows")]
pub fn selected_files() -> Vec<FileInfo> {
    win_worker::query()
}

#[cfg(target_os = "macos")]
pub fn selected_files() -> Vec<FileInfo> {
    let script = r#"tell application "Finder"
set out to ""
repeat with f in (selection as alias list)
set out to out & POSIX path of f & linefeed
end repeat
return out
end tell"#;
    match std::process::Command::new("osascript")
        .args(["-e", script])
        .output()
    {
        Ok(o) => String::from_utf8_lossy(&o.stdout)
            .lines()
            .map(|l| l.trim())
            .filter(|l| !l.is_empty())
            .filter_map(info)
            .collect(),
        Err(_) => vec![],
    }
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
pub fn selected_files() -> Vec<FileInfo> {
    vec![]
}
