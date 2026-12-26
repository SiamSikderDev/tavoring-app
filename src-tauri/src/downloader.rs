use serde::{Deserialize, Serialize};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Emitter};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

static ACTIVE_DL_PID: OnceLock<Mutex<Option<u32>>> = OnceLock::new();

fn pid_slot() -> &'static Mutex<Option<u32>> {
    ACTIVE_DL_PID.get_or_init(|| Mutex::new(None))
}

#[derive(Clone, Debug, Serialize)]
pub struct WebFormatOption {
    pub id: String,
    pub label: String,
    pub height: u32,
    pub size_text: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct WebVideoMeta {
    pub url: String,
    pub title: String,
    pub uploader: String,
    pub platform: String,
    pub duration: f64,
    pub duration_text: String,
    pub thumbnail: String,
    pub formats: Vec<WebFormatOption>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct DownloadRequest {
    pub url: String,
    pub mode: String,            // "video" | "audio" | "gif" | "subs" | "thumb"
    pub format: String,          // "mp4" | "mkv" | "webm" | "mov" | "mp3" | "m4a" | "wav" | "flac" | "srt" | "vtt"
    pub quality: String,         // "2160" | "1440" | "1080" | "720" | "480" | "best"
    pub trim_start: Option<String>,
    pub trim_end: Option<String>,
    pub subs: Option<String>,    // "off" | "embed" | "srt"
    pub cookies: Option<String>, // "none" | "chrome" | "edge" | "firefox" | "brave"
    pub output_dir: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
pub struct DownloadProgress {
    pub percent: f64,
    pub speed: String,
    pub eta: String,
    pub status: String,
}

pub fn platform_label(url: &str) -> &'static str {
    let low = url.to_lowercase();
    if low.contains("youtube.com") || low.contains("youtu.be") {
        "YouTube"
    } else if low.contains("tiktok.com") {
        "TikTok"
    } else if low.contains("instagram.com") {
        "Instagram"
    } else if low.contains("facebook.com") || low.contains("fb.watch") {
        "Facebook"
    } else if low.contains("pinterest.") || low.contains("pin.it") {
        "Pinterest"
    } else if low.contains("x.com") || low.contains("twitter.com") {
        "X / Twitter"
    } else if low.contains("vimeo.com") {
        "Vimeo"
    } else if low.contains("reddit.com") || low.contains("redd.it") {
        "Reddit"
    } else if low.contains("twitch.tv") {
        "Twitch"
    } else {
        "Web Video"
    }
}

pub fn clean_url(raw: &str) -> String {
    let s = raw.trim();
    if !s.starts_with("http://") && !s.starts_with("https://") {
        if s.contains('.') && !s.contains(' ') {
            return format!("https://{s}");
        }
        return s.to_string();
    }
    // Strip common tracking query params while preserving essential ones like v=
    if let Some((base, query)) = s.split_once('?') {
        let kept: Vec<&str> = query
            .split('&')
            .filter(|kv| {
                let k = kv.split('=').next().unwrap_or("").to_lowercase();
                !matches!(
                    k.as_str(),
                    "si" | "fbclid" | "igsh" | "igshid" | "utm_source" | "utm_medium"
                        | "utm_campaign" | "utm_term" | "utm_content" | "feature" | "pp"
                        | "s" | "t"
                )
            })
            .collect();
        if kept.is_empty() {
            return base.to_string();
        }
        return format!("{base}?{}", kept.join("&"));
    }
    s.to_string()
}

pub fn default_download_dir() -> PathBuf {
    let base = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("."));
    let dir = base.join("Downloads");
    let _ = std::fs::create_dir_all(&dir);
    dir
}

pub fn ytdlp_bin_path() -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        if let Ok(appdata) = std::env::var("APPDATA") {
            let p = PathBuf::from(appdata).join("Ring").join("bin").join("yt-dlp.exe");
            if p.exists() {
                return p;
            }
        }
        PathBuf::from("yt-dlp.exe")
    }
    #[cfg(not(target_os = "windows"))]
    {
        PathBuf::from("yt-dlp")
    }
}

pub fn ensure_ytdlp() -> Result<PathBuf, String> {
    let candidate = ytdlp_bin_path();
    let check = {
        let mut cmd = Command::new(&candidate);
        cmd.arg("--version").stdout(Stdio::null()).stderr(Stdio::null());
        #[cfg(target_os = "windows")]
        cmd.creation_flags(CREATE_NO_WINDOW);
        cmd.status().map(|s| s.success()).unwrap_or(false)
    };
    if check {
        return Ok(candidate);
    }

    #[cfg(target_os = "windows")]
    {
        let appdata = std::env::var("APPDATA").map_err(|_| "APPDATA not set".to_string())?;
        let bin_dir = PathBuf::from(appdata).join("Ring").join("bin");
        std::fs::create_dir_all(&bin_dir).map_err(|e| e.to_string())?;
        let dst = bin_dir.join("yt-dlp.exe");
        let dst_str = dst.to_string_lossy().replace('\'', "''");
        let script = format!(
            "Invoke-WebRequest -Uri 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe' -OutFile '{dst_str}'"
        );
        let status = Command::new("powershell")
            .args(["-NoProfile", "-WindowStyle", "Hidden", "-Command", &script])
            .creation_flags(CREATE_NO_WINDOW)
            .status()
            .map_err(|e| format!("Failed to download yt-dlp: {e}"))?;
        if status.success() && dst.exists() {
            return Ok(dst);
        }
        return Err("Could not auto-install yt-dlp. Please check your internet connection.".into());
    }

    #[cfg(not(target_os = "windows"))]
    Err("yt-dlp not found on PATH — install via `brew install yt-dlp`.".into())
}

#[cfg(target_os = "windows")]
pub fn is_foreground_browser() -> bool {
    #[link(name = "user32")]
    unsafe extern "system" {
        fn GetForegroundWindow() -> *mut std::ffi::c_void;
        fn GetWindowThreadProcessId(hwnd: *mut std::ffi::c_void, pid: *mut u32) -> u32;
    }
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn OpenProcess(access: u32, inherit: i32, pid: u32) -> *mut std::ffi::c_void;
        fn QueryFullProcessImageNameW(
            hproc: *mut std::ffi::c_void,
            flags: u32,
            name: *mut u16,
            size: *mut u32,
        ) -> i32;
        fn CloseHandle(h: *mut std::ffi::c_void) -> i32;
    }

    unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd.is_null() {
            return false;
        }
        let mut pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, &mut pid);
        if pid == 0 {
            return false;
        }
        // PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
        let hproc = OpenProcess(0x1000, 0, pid);
        if hproc.is_null() {
            return false;
        }
        let mut buf = [0u16; 512];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(hproc, 0, buf.as_mut_ptr(), &mut len);
        CloseHandle(hproc);
        if ok == 0 {
            return false;
        }
        let exe = String::from_utf16_lossy(&buf[..len as usize]).to_lowercase();
        let file = Path::new(&exe)
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("");
        matches!(
            file,
            "chrome.exe"
                | "msedge.exe"
                | "brave.exe"
                | "firefox.exe"
                | "opera.exe"
                | "opera_gx.exe"
                | "arc.exe"
                | "vivaldi.exe"
                | "zen.exe"
                | "waterfox.exe"
        )
    }
}

#[cfg(not(target_os = "windows"))]
pub fn is_foreground_browser() -> bool {
    true
}

/// Reads the active browser tab URL — or, on feed/timeline pages (X/Twitter `x.com/home`, profiles,
/// explore, YouTube home, Instagram, Facebook, TikTok), automatically grabs the exact video/post URL
/// under `(click_x, click_y)` via X's "Copy video address" menu item or Chromium UIA hyperlink proximity.
/// Also cleanly dismisses the browser's native right-click menu after reading.
pub fn detect_browser_url_at(click_x: Option<f64>, click_y: Option<f64>) -> Option<String> {
    detect_browser_url_internal(click_x, click_y, true)
}

/// Same as `detect_browser_url_at` but never clicks context-menu items or sends Escape.
/// Used when the native browser context menu has already been suppressed by `WH_MOUSE_LL`.
pub fn detect_browser_url_no_menu(click_x: Option<f64>, click_y: Option<f64>) -> Option<String> {
    detect_browser_url_internal(click_x, click_y, false)
}

fn detect_browser_url_internal(click_x: Option<f64>, click_y: Option<f64>, use_menu: bool) -> Option<String> {
    #[cfg(target_os = "windows")]
    {
        let cx = click_x.unwrap_or(-1.0).round() as i32;
        let cy = click_y.unwrap_or(-1.0).round() as i32;
        let use_menu_ps = if use_menu { "$true" } else { "$false" };
        let ps = format!(
            r#"
$clickX = {cx}
$clickY = {cy}
$useMenu = {use_menu_ps}
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class FgWin {{
  [StructLayout(LayoutKind.Sequential)] public struct POINT {{ public int X; public int Y; }}
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT lpPoint);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, UIntPtr dwExtraInfo);
}}
"@

function Dismiss-Menu {{
  [FgWin]::keybd_event(0x1B, 0, 0, [UIntPtr]::Zero)
  [FgWin]::keybd_event(0x1B, 0, 2, [UIntPtr]::Zero)
}}

function Click-RectCenter($rect) {{
  $pt = New-Object FgWin+POINT
  [void][FgWin]::GetCursorPos([ref]$pt)
  $tx = [int][math]::Round($rect.Left + $rect.Width * 0.5)
  $ty = [int][math]::Round($rect.Top + $rect.Height * 0.5)
  [void][FgWin]::SetCursorPos($tx, $ty)
  Start-Sleep -Milliseconds 20
  [FgWin]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero) # LEFTDOWN
  [FgWin]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero) # LEFTUP
  Start-Sleep -Milliseconds 25
  [void][FgWin]::SetCursorPos($pt.X, $pt.Y)
}}

function Is-DirectVideoUrl([string]$u) {{
  if (-not $u) {{ return $false }}
  return ($u -match '(?i)(x\.com|twitter\.com)/[^/]+/status/\d+|youtube\.com/(watch\?v=|shorts/)|youtu\.be/[^/?]+|tiktok\.com/@[^/]+/video/\d+|instagram\.com/(reel|reels|p)/[^/?]+|facebook\.com/.*/(videos|reel|watch)|fb\.watch/|pinterest\.[^/]+/pin/\d+|vimeo\.com/\d+|reddit\.com/r/[^/]+/comments/')
}}

$hwnd = [FgWin]::GetForegroundWindow()
$addrUrl = $null

if ($hwnd -ne [IntPtr]::Zero) {{
  $el = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)

  # 1. Read browser address bar
  $editCond = New-Object System.Windows.Automation.PropertyCondition(
    [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
    [System.Windows.Automation.ControlType]::Edit
  )
  $edits = $el.FindAll([System.Windows.Automation.TreeScope]::Descendants, $editCond)
  foreach ($e in $edits) {{
    $name = $e.Current.Name
    if ($name -match 'Address|Search|URL|Location') {{
      $vp = $null
      if ($e.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)) {{
        $val = $vp.Current.Value
        if ($val -and $val -match '\.') {{
          $addrUrl = $val.Trim()
          break
        }}
      }}
    }}
  }}

  # If address bar is already a direct video/post URL, dismiss menu (only if opened) & return immediately
  if (Is-DirectVideoUrl $addrUrl) {{
    if ($useMenu -and $clickX -ge 0) {{ Dismiss-Menu }}
    Write-Output $addrUrl
    exit 0
  }}

  # 2. Feed / timeline page (e.g. x.com/, x.com/home, profile, explore, YouTube home, Instagram feed):
  #    Find X's "Copy video address" (MenuItem or inner Text) and click it cleanly (only when menu is open)
  if ($useMenu -and $clickX -ge 0) {{
    Start-Sleep -Milliseconds 120
    $condMenu = New-Object System.Windows.Automation.PropertyCondition(
      [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
      [System.Windows.Automation.ControlType]::MenuItem
    )
    $condText = New-Object System.Windows.Automation.PropertyCondition(
      [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
      [System.Windows.Automation.ControlType]::Text
    )
    $orCond = New-Object System.Windows.Automation.OrCondition($condMenu, $condText)
    $items = $el.FindAll([System.Windows.Automation.TreeScope]::Descendants, $orCond)
    $copyItem = $null
    foreach ($it in $items) {{
      $n = $it.Current.Name
      if ($n -match '(?i)^(Copy video address|Copy video URL|Copy video link|Copy link to post|Copy link address)$') {{
        $rect = $it.Current.BoundingRectangle
        if (-not $rect.IsEmpty -and $rect.Width -gt 10 -and $rect.Height -gt 8) {{
          $copyItem = $it
          if ($n -match '(?i)video') {{ break }}
        }}
      }}
    }}
    if ($copyItem -ne $null) {{
      $prevClip = Get-Clipboard -Raw -ErrorAction SilentlyContinue
      try {{
        # Release Alt key momentarily so browser/React click handler fires cleanly
        [FgWin]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
        Click-RectCenter $copyItem.Current.BoundingRectangle
        Start-Sleep -Milliseconds 130
        $newClip = Get-Clipboard -Raw -ErrorAction SilentlyContinue
        if ($newClip -and $newClip.Trim() -match '^https?://') {{
          $picked = $newClip.Trim()
          if ($prevClip -ne $null -and $prevClip -ne $newClip) {{
            Set-Clipboard -Value $prevClip -ErrorAction SilentlyContinue
          }}
          Write-Output $picked
          exit 0
        }}
      }} catch {{}}
    }}
  }}

  # 3. Fallback: walk Chromium UIA Hyperlinks inside the browser window and pick the direct post/video link
  #    whose bounding box is closest to ($clickX, $clickY)
  if ($clickX -ge 0) {{
    $linkCond = New-Object System.Windows.Automation.PropertyCondition(
      [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
      [System.Windows.Automation.ControlType]::Hyperlink
    )
    $links = $el.FindAll([System.Windows.Automation.TreeScope]::Descendants, $linkCond)
    $bestUrl = $null
    $bestDist = [double]::PositiveInfinity
    foreach ($lk in $links) {{
      $vp = $null
      if ($lk.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)) {{
        $u = $vp.Current.Value
        if (Is-DirectVideoUrl $u) {{
          $rect = $lk.Current.BoundingRectangle
          if (-not $rect.IsEmpty -and $rect.Width -gt 0 -and $rect.Height -gt 0) {{
            $lx = $rect.Left + $rect.Width * 0.5
            $ly = $rect.Top + $rect.Height * 0.5
            $dx = ($lx - $clickX) * 1.6
            $dy = ($ly - $clickY)
            if ($dy -gt 120) {{ $dy = $dy * 2.2 }}
            $d = [math]::Sqrt($dx * $dx + $dy * $dy)
            if ($d -lt $bestDist -and $d -lt 900) {{
              $bestDist = $d
              $bestUrl = $u.Trim()
            }}
          }}
        }}
      }}
    }}
    if ($useMenu) {{ Dismiss-Menu }}
    if ($bestUrl) {{
      Write-Output $bestUrl
      exit 0
    }}
  }}
}}

# 4. If clipboard already holds a direct video URL, prefer it over a generic feed URL
$clip = Get-Clipboard -Raw -ErrorAction SilentlyContinue
if ($clip -and (Is-DirectVideoUrl $clip.Trim())) {{
  Write-Output $clip.Trim()
  exit 0
}}

if ($addrUrl) {{
  Write-Output $addrUrl
  exit 0
}}

if ($clip -and $clip.Trim() -match '^https?://') {{
  Write-Output $clip.Trim()
}}
"#
        );
        if let Ok(out) = Command::new("powershell")
            .args(["-NoProfile", "-WindowStyle", "Hidden", "-Command", &ps])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
        {
            let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if !s.is_empty() {
                return Some(clean_url(&s));
            }
        }
        None
    }

    #[cfg(target_os = "macos")]
    {
        let _ = (click_x, click_y);
        let script = r#"
tell application "System Events"
  set frontApp to name of first application process whose frontmost is true
end tell
if frontApp is "Google Chrome" then
  tell application "Google Chrome" to return URL of active tab of front window
else if frontApp is "Safari" then
  tell application "Safari" to return URL of current tab of front window
else if frontApp is "Arc" then
  tell application "Arc" to return URL of active tab of front window
end if
"#;
        if let Ok(out) = Command::new("osascript").args(["-e", script]).output() {
            let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if !s.is_empty() {
                return Some(clean_url(&s));
            }
        }
        None
    }

    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        let _ = (click_x, click_y);
        None
    }
}

pub fn detect_browser_url() -> Option<String> {
    detect_browser_url_at(None, None)
}

fn fmt_duration(sec: f64) -> String {
    let total = sec.max(0.0).round() as u64;
    let h = total / 3600;
    let m = (total % 3600) / 60;
    let s = total % 60;
    if h > 0 {
        format!("{h}:{m:02}:{s:02}")
    } else {
        format!("{m:02}:{s:02}")
    }
}

fn fmt_size(bytes: u64) -> String {
    if bytes == 0 {
        return "Auto".into();
    }
    if bytes >= 1_073_741_824 {
        format!("{:.1} GB", bytes as f64 / 1_073_741_824.0)
    } else if bytes >= 1_048_576 {
        format!("{:.0} MB", bytes as f64 / 1_048_576.0)
    } else {
        format!("{} KB", (bytes / 1024).max(1))
    }
}

pub fn probe_web_video(url: &str, cookies: Option<&str>) -> Result<WebVideoMeta, String> {
    let bin = ensure_ytdlp()?;
    let clean = clean_url(url);
    let mut cmd = Command::new(&bin);
    cmd.args(["--dump-single-json", "--no-playlist", "--no-warnings", "--no-colors"]);
    cmd.stdin(Stdio::null())
        .env("PYTHONUTF8", "1")
        .env("PYTHONIOENCODING", "utf-8:replace");
    if let Some(browser) = cookies {
        if !browser.is_empty() && browser != "none" {
            cmd.args(["--cookies-from-browser", browser]);
        }
    }
    cmd.arg(&clean);
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let out = cmd.output().map_err(|e| format!("yt-dlp failed: {e}"))?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        let first_line = err.lines().find(|l| !l.trim().is_empty()).unwrap_or("Failed to inspect video URL");
        return Err(first_line.to_string());
    }

    let v: serde_json::Value =
        serde_json::from_slice(&out.stdout).map_err(|e| format!("Invalid metadata JSON: {e}"))?;

    let title = v["title"].as_str().unwrap_or("Untitled Video").to_string();
    let uploader = v["uploader"]
        .as_str()
        .or_else(|| v["channel"].as_str())
        .unwrap_or("Unknown")
        .to_string();
    let duration = v["duration"].as_f64().unwrap_or(0.0);
    let thumbnail = v["thumbnail"].as_str().unwrap_or("").to_string();
    let platform = platform_label(&clean).to_string();

    // Collect best estimated size per standard resolution bucket
    let mut best_by_h: std::collections::BTreeMap<u32, u64> = std::collections::BTreeMap::new();
    let mut best_audio_bytes: u64 = 0;
    if let Some(arr) = v["formats"].as_array() {
        for f in arr {
            let sz = f["filesize"]
                .as_u64()
                .or_else(|| f["filesize_approx"].as_u64())
                .unwrap_or(0);
            let vcodec = f["vcodec"].as_str().unwrap_or("none");
            let acodec = f["acodec"].as_str().unwrap_or("none");
            if vcodec == "none" && acodec != "none" {
                best_audio_bytes = best_audio_bytes.max(sz);
                continue;
            }
            if let Some(h) = f["height"].as_u64() {
                let bucket = if h >= 2000 {
                    2160
                } else if h >= 1350 {
                    1440
                } else if h >= 1000 {
                    1080
                } else if h >= 680 {
                    720
                } else if h >= 440 {
                    480
                } else {
                    continue;
                };
                let entry = best_by_h.entry(bucket).or_insert(0);
                if sz > *entry {
                    *entry = sz;
                }
            }
        }
    }

    let mut formats: Vec<WebFormatOption> = best_by_h
        .into_iter()
        .rev()
        .map(|(h, sz)| {
            let label = match h {
                2160 => "2160p 4K".to_string(),
                1440 => "1440p 2K".to_string(),
                1080 => "1080p HD".to_string(),
                720 => "720p HD".to_string(),
                _ => "480p SD".to_string(),
            };
            let total = if sz > 0 { sz + best_audio_bytes } else { 0 };
            WebFormatOption {
                id: h.to_string(),
                label,
                height: h,
                size_text: fmt_size(total),
            }
        })
        .collect();

    if formats.is_empty() {
        formats = vec![
            WebFormatOption { id: "1080".into(), label: "1080p HD".into(), height: 1080, size_text: "Best".into() },
            WebFormatOption { id: "720".into(), label: "720p HD".into(), height: 720, size_text: "Auto".into() },
            WebFormatOption { id: "480".into(), label: "480p SD".into(), height: 480, size_text: "Auto".into() },
        ];
    }

    Ok(WebVideoMeta {
        url: clean,
        title,
        uploader,
        platform,
        duration,
        duration_text: fmt_duration(duration),
        thumbnail,
        formats,
    })
}

pub fn cancel_web_download() {
    if let Ok(mut guard) = pid_slot().lock() {
        if let Some(pid) = guard.take() {
            #[cfg(target_os = "windows")]
            {
                let _ = Command::new("taskkill")
                    .args(["/PID", &pid.to_string(), "/T", "/F"])
                    .creation_flags(CREATE_NO_WINDOW)
                    .status();
            }
            #[cfg(not(target_os = "windows"))]
            {
                let _ = Command::new("kill").args(["-9", &pid.to_string()]).status();
            }
        }
    }
}

pub fn download_web_video(app: &AppHandle, req: &DownloadRequest) -> Result<String, String> {
    let bin = ensure_ytdlp()?;
    let url = clean_url(&req.url);
    if url.is_empty() {
        return Err("No video URL provided".into());
    }

    let out_dir = req
        .output_dir
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(default_download_dir);
    std::fs::create_dir_all(&out_dir).map_err(|e| e.to_string())?;
    let template = out_dir.join("%(title).80s [%(id)s].%(ext)s");

    let mut cmd = Command::new(&bin);
    cmd.args([
        "--newline",
        "--no-playlist",
        "--no-warnings",
        "--no-colors",
        "--windows-filenames",
        "--restrict-filenames",
        "--trim-filenames",
        "120",
        "--progress-template",
        "RINGDL|%(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s",
        "-o",
        &template.to_string_lossy(),
    ]);
    cmd.stdin(Stdio::null())
        .env("PYTHONUTF8", "1")
        .env("PYTHONIOENCODING", "utf-8:replace");

    if let Some(browser) = req.cookies.as_deref() {
        if !browser.is_empty() && browser != "none" {
            cmd.args(["--cookies-from-browser", browser]);
        }
    }

    // Optional trim range
    if let (Some(ts), Some(te)) = (req.trim_start.as_deref(), req.trim_end.as_deref()) {
        if !ts.trim().is_empty() && !te.trim().is_empty() && (ts.trim() != "00:00" || !te.trim().is_empty()) {
            cmd.args(["--download-sections", &format!("*{}-{}", ts.trim(), te.trim())]);
        }
    }

    match req.mode.as_str() {
        "audio" => {
            let fmt = match req.format.as_str() {
                "mp3" | "m4a" | "wav" | "flac" => req.format.as_str(),
                _ => "mp3",
            };
            cmd.args(["-x", "--audio-format", fmt, "--audio-quality", "0"]);
        }
        "subs" => {
            let sub_fmt = match req.format.as_str() {
                "vtt" => "vtt",
                _ => "srt",
            };
            cmd.args([
                "--skip-download",
                "--write-subs",
                "--write-auto-subs",
                "--sub-langs",
                "en.*,en",
                "--sub-format",
                sub_fmt,
            ]);
        }
        "thumb" => {
            cmd.args(["--skip-download", "--write-thumbnail", "--convert-thumbnails", "jpg"]);
        }
        "gif" => {
            cmd.args([
                "-f",
                "bestvideo[height<=720]+bestaudio/best[height<=720]/best",
                "--recode-video",
                "gif",
            ]);
        }
        _ => {
            let h = req.quality.parse::<u32>().unwrap_or(1080);
            let f_expr = if req.quality == "best" || h == 0 {
                "bestvideo+bestaudio/best".to_string()
            } else {
                format!("bestvideo[height<={h}]+bestaudio/best[height<={h}]/best")
            };
            let container = match req.format.as_str() {
                "mkv" | "webm" | "mov" => req.format.as_str(),
                _ => "mp4",
            };
            cmd.args(["-f", &f_expr, "--merge-output-format", container]);
            if container == "mp4" {
                cmd.args(["-S", "ext:mp4:m4a,vcodec:h264"]);
            }
            if let Some(subs) = req.subs.as_deref() {
                if subs == "embed" {
                    cmd.args(["--write-subs", "--write-auto-subs", "--sub-langs", "en.*,en", "--embed-subs"]);
                } else if subs == "srt" {
                    cmd.args(["--write-subs", "--write-auto-subs", "--sub-langs", "en.*,en", "--sub-format", "srt"]);
                }
            }
        }
    }

    cmd.arg(&url);
    cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let _ = app.emit(
        "download:progress",
        DownloadProgress {
            percent: 2.0,
            speed: "Starting…".into(),
            eta: "…".into(),
            status: "downloading".into(),
        },
    );

    let mut child = cmd.spawn().map_err(|e| format!("Failed to start yt-dlp: {e}"))?;
    if let Ok(mut guard) = pid_slot().lock() {
        *guard = Some(child.id());
    }

    let stderr_handle = child.stderr.take().map(|err| {
        std::thread::spawn(move || {
            let mut buf = String::new();
            let mut r = BufReader::new(err);
            let _ = std::io::Read::read_to_string(&mut r, &mut buf);
            buf
        })
    });

    if let Some(stdout) = child.stdout.take() {
        let reader = BufReader::new(stdout);
        for line in reader.lines().map_while(Result::ok) {
            if let Some(rest) = line.strip_prefix("RINGDL|") {
                let parts: Vec<&str> = rest.split('|').collect();
                let pct = parts
                    .first()
                    .and_then(|s| s.trim().trim_end_matches('%').parse::<f64>().ok())
                    .unwrap_or(0.0);
                let speed = parts.get(1).map(|s| s.trim().to_string()).unwrap_or_default();
                let eta = parts.get(2).map(|s| s.trim().to_string()).unwrap_or_default();
                let _ = app.emit(
                    "download:progress",
                    DownloadProgress {
                        percent: pct.clamp(0.0, 99.0),
                        speed,
                        eta,
                        status: "downloading".into(),
                    },
                );
            }
        }
    }

    let status = child.wait().map_err(|e| e.to_string())?;
    let stderr = stderr_handle
        .and_then(|h| h.join().ok())
        .unwrap_or_default();
    if let Ok(mut guard) = pid_slot().lock() {
        *guard = None;
    }

    if !status.success() {
        let msg = stderr
            .lines()
            .rev()
            .find(|l| !l.trim().is_empty())
            .unwrap_or("Download cancelled or failed");
        let _ = app.emit(
            "download:progress",
            DownloadProgress {
                percent: 0.0,
                speed: "".into(),
                eta: "".into(),
                status: "error".into(),
            },
        );
        return Err(msg.to_string());
    }

    let _ = app.emit(
        "download:progress",
        DownloadProgress {
            percent: 100.0,
            speed: "Done".into(),
            eta: "0s".into(),
            status: "done".into(),
        },
    );

    Ok(format!("Saved to {}", out_dir.display()))
}

pub fn pick_download_folder() -> Option<String> {
    #[cfg(target_os = "windows")]
    {
        let ps = r#"
Add-Type -AssemblyName System.Windows.Forms
$dlg = New-Object System.Windows.Forms.FolderBrowserDialog
$dlg.Description = 'Choose download folder'
if ($dlg.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
  Write-Output $dlg.SelectedPath
}
"#;
        let out = Command::new("powershell")
            .args(["-NoProfile", "-STA", "-WindowStyle", "Hidden", "-Command", ps])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .ok()?;
        let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if s.is_empty() { None } else { Some(s) }
    }
    #[cfg(not(target_os = "windows"))]
    None
}
