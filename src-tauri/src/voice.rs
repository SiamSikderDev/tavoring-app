use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::Command;
use tauri::{AppHandle, Manager, PhysicalPosition};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct StoredTrack {
    pub id: String,
    pub title: String,
    pub artist: String,
    pub filename: String,
    pub stored_path: String,
    pub size_text: String,
    pub ext: String,
}

fn ring_data_dir() -> PathBuf {
    #[cfg(target_os = "windows")]
    let base = std::env::var("APPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("."));
    #[cfg(not(target_os = "windows"))]
    let base = std::env::var("HOME")
        .map(|h| PathBuf::from(h).join(".config"))
        .unwrap_or_else(|_| PathBuf::from("."));
    let dir = base.join("Ring");
    let _ = std::fs::create_dir_all(&dir);
    dir
}

fn music_dir() -> PathBuf {
    let dir = ring_data_dir().join("music");
    let _ = std::fs::create_dir_all(&dir);
    dir
}

fn music_library_path() -> PathBuf {
    ring_data_dir().join("music_library.json")
}

pub fn list_music_tracks() -> Vec<StoredTrack> {
    let p = music_library_path();
    let Ok(raw) = std::fs::read_to_string(&p) else {
        return vec![];
    };
    let Ok(list) = serde_json::from_str::<Vec<StoredTrack>>(&raw) else {
        return vec![];
    };
    list.into_iter()
        .filter(|t| Path::new(&t.stored_path).exists())
        .collect()
}

fn save_music_tracks(list: &[StoredTrack]) {
    if let Ok(json) = serde_json::to_string_pretty(list) {
        let _ = std::fs::write(music_library_path(), json);
    }
}

fn parse_track_title_artist(stem: &str) -> (String, String) {
    if let Some((left, right)) = stem.split_once(" - ") {
        let a = left.trim();
        let t = right.trim();
        if !a.is_empty() && !t.is_empty() {
            return (t.to_string(), a.to_string());
        }
    }
    (stem.trim().to_string(), "Stored Track".to_string())
}

pub fn add_music_tracks(paths: Vec<String>) -> Vec<StoredTrack> {
    let mut list = list_music_tracks();
    let dir = music_dir();
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);

    for (idx, raw_path) in paths.into_iter().enumerate() {
        let src = PathBuf::from(&raw_path);
        if !src.is_file() {
            continue;
        }
        let ext = src
            .extension()
            .map(|e| e.to_string_lossy().to_lowercase())
            .unwrap_or_default();
        if !matches!(
            ext.as_str(),
            "mp3" | "wav" | "m4a" | "flac" | "ogg" | "aac" | "opus" | "webm" | "aiff" | "aif"
        ) {
            continue;
        }
        let Some(fname_os) = src.file_name() else {
            continue;
        };
        let filename = fname_os.to_string_lossy().to_string();
        if list.iter().any(|t| t.filename.eq_ignore_ascii_case(&filename)) {
            continue;
        }
        let dest = dir.join(&filename);
        if src != dest {
            if std::fs::copy(&src, &dest).is_err() {
                continue;
            }
        }
        let size = std::fs::metadata(&dest).map(|m| m.len()).unwrap_or(0);
        let size_text = if size >= 1_048_576 {
            format!("{:.1} MB", size as f64 / 1_048_576.0)
        } else {
            format!("{:.0} KB", (size as f64 / 1024.0).max(1.0))
        };
        let stem = dest
            .file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| filename.clone());
        let (title, artist) = parse_track_title_artist(&stem);
        list.push(StoredTrack {
            id: format!("trk_{now}_{idx}"),
            title,
            artist,
            filename,
            stored_path: dest.to_string_lossy().to_string(),
            size_text,
            ext: ext.to_uppercase(),
        });
    }

    save_music_tracks(&list);
    list
}

pub fn remove_music_track(id: &str) -> Vec<StoredTrack> {
    let mut list = list_music_tracks();
    if let Some(pos) = list.iter().position(|t| t.id == id) {
        let removed = list.remove(pos);
        let _ = std::fs::remove_file(&removed.stored_path);
    }
    save_music_tracks(&list);
    list
}

#[derive(Clone, Debug, Serialize)]
pub struct BrowseEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size_text: String,
    pub ext: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct QuickDir {
    pub label: String,
    pub path: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct BrowseResult {
    pub current_dir: String,
    pub parent_dir: Option<String>,
    pub quick_dirs: Vec<QuickDir>,
    pub entries: Vec<BrowseEntry>,
}

fn is_audio_ext(ext: &str) -> bool {
    matches!(
        ext,
        "mp3" | "wav" | "m4a" | "flac" | "ogg" | "aac" | "opus" | "webm" | "aiff" | "aif"
    )
}

fn format_size(size: u64) -> String {
    if size >= 1_048_576 {
        format!("{:.1} MB", size as f64 / 1_048_576.0)
    } else {
        format!("{:.0} KB", (size as f64 / 1024.0).max(1.0))
    }
}

pub fn browse_music_dir(dir: Option<String>, query: Option<String>) -> BrowseResult {
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("."));

    let candidates = [
        ("Music", home.join("Music")),
        ("Downloads", home.join("Downloads")),
        ("Desktop", home.join("Desktop")),
        ("Documents", home.join("Documents")),
    ];

    let mut quick_dirs: Vec<QuickDir> = vec![];
    for (label, p) in &candidates {
        if p.exists() && p.is_dir() {
            quick_dirs.push(QuickDir {
                label: (*label).to_string(),
                path: p.to_string_lossy().to_string(),
            });
        }
    }

    let q = query.unwrap_or_default().trim().to_lowercase();
    if !q.is_empty() {
        let mut found: Vec<BrowseEntry> = vec![];
        fn walk_audio(dir: &Path, depth: usize, q: &str, out: &mut Vec<BrowseEntry>) {
            if depth > 3 || out.len() >= 60 {
                return;
            }
            let Ok(rd) = std::fs::read_dir(dir) else {
                return;
            };
            for entry in rd.flatten() {
                let p = entry.path();
                let name = entry.file_name().to_string_lossy().to_string();
                if name.starts_with('.') || name == "node_modules" || name == "target" {
                    continue;
                }
                if p.is_dir() {
                    walk_audio(&p, depth + 1, q, out);
                } else if p.is_file() {
                    let ext = p
                        .extension()
                        .map(|e| e.to_string_lossy().to_lowercase())
                        .unwrap_or_default();
                    if is_audio_ext(&ext) && name.to_lowercase().contains(q) {
                        let size = std::fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
                        out.push(BrowseEntry {
                            name,
                            path: p.to_string_lossy().to_string(),
                            is_dir: false,
                            size_text: format_size(size),
                            ext: ext.to_uppercase(),
                        });
                    }
                }
            }
        }
        for qd in &quick_dirs {
            walk_audio(Path::new(&qd.path), 0, &q, &mut found);
        }
        found.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
        return BrowseResult {
            current_dir: format!("Search: {q}"),
            parent_dir: None,
            quick_dirs,
            entries: found,
        };
    }

    let target = dir
        .filter(|d| !d.trim().is_empty() && Path::new(d).is_dir())
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            // Default to Music if it has audio files, else Downloads, else first quick dir
            let music_p = home.join("Music");
            let has_audio_in_music = std::fs::read_dir(&music_p)
                .ok()
                .map(|rd| {
                    rd.flatten().any(|e| {
                        e.path()
                            .extension()
                            .map(|x| is_audio_ext(&x.to_string_lossy().to_lowercase()))
                            .unwrap_or(false)
                    })
                })
                .unwrap_or(false);
            if has_audio_in_music {
                music_p
            } else if home.join("Downloads").is_dir() {
                home.join("Downloads")
            } else {
                quick_dirs
                    .first()
                    .map(|q| PathBuf::from(&q.path))
                    .unwrap_or(home)
            }
        });

    let mut dirs: Vec<BrowseEntry> = vec![];
    let mut files: Vec<BrowseEntry> = vec![];

    if let Ok(rd) = std::fs::read_dir(&target) {
        for entry in rd.flatten() {
            let p = entry.path();
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with('.') || name.eq_ignore_ascii_case("desktop.ini") {
                continue;
            }
            if p.is_dir() {
                dirs.push(BrowseEntry {
                    name,
                    path: p.to_string_lossy().to_string(),
                    is_dir: true,
                    size_text: "Folder".into(),
                    ext: "DIR".into(),
                });
            } else if p.is_file() {
                let ext = p
                    .extension()
                    .map(|e| e.to_string_lossy().to_lowercase())
                    .unwrap_or_default();
                if is_audio_ext(&ext) {
                    let size = std::fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
                    files.push(BrowseEntry {
                        name,
                        path: p.to_string_lossy().to_string(),
                        is_dir: false,
                        size_text: format_size(size),
                        ext: ext.to_uppercase(),
                    });
                }
            }
        }
    }

    dirs.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    files.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    dirs.extend(files);

    let parent_dir = target.parent().map(|p| p.to_string_lossy().to_string());
    BrowseResult {
        current_dir: target.to_string_lossy().to_string(),
        parent_dir,
        quick_dirs,
        entries: dirs,
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct FoundFile {
    pub name: String,
    pub path: String,
    pub folder: String,
    pub size_text: String,
    pub modified_text: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct NowPlayingInfo {
    pub has_media: bool,
    pub title: String,
    pub artist: String,
    pub is_playing: bool,
    pub thumbnail: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
pub struct BatteryInfo {
    pub percent: u8,
    pub charging: bool,
}

pub fn show_voice_island(app: &AppHandle, interactive: bool) {
    if let Some(w) = app.get_webview_window("voice") {
        let s = w.scale_factor().unwrap_or(1.0);
        let win_w = 780.0 * s;
        if let Ok(Some(mon)) = w.primary_monitor() {
            let size = mon.size();
            let pos = mon.position();
            let x = pos.x + ((size.width as f64 - win_w) / 2.0) as i32;
            let y = pos.y;
            let _ = w.set_position(PhysicalPosition::new(x, y));
        }
        let _ = w.set_ignore_cursor_events(!interactive);
        let _ = w.show();
        let _ = w.set_always_on_top(true);
    }
}

pub fn hide_voice_island(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("voice") {
        let _ = w.set_ignore_cursor_events(true);
        let _ = w.hide();
    }
}

pub fn search_local_files(query: &str) -> (Vec<FoundFile>, Option<String>, Option<String>) {
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("."));

    let roots = [
        home.join("Desktop"),
        home.join("OneDrive").join("Desktop"),
        home.join("Documents"),
        home.join("OneDrive").join("Documents"),
        home.join("Downloads"),
        home.join("Pictures"),
        home.join("Videos"),
    ];

    let tokens: Vec<String> = query
        .to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| w.len() >= 1)
        .map(|s| s.to_string())
        .collect();

    let mut matches: Vec<(i32, FoundFile, PathBuf)> = vec![];

    fn walk(
        dir: &Path,
        depth: usize,
        tokens: &[String],
        out: &mut Vec<(i32, FoundFile, PathBuf)>,
    ) {
        if depth > 3 || out.len() >= 120 {
            return;
        }
        let Ok(rd) = std::fs::read_dir(dir) else {
            return;
        };
        for entry in rd.flatten() {
            let p = entry.path();
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with('.') || name == "node_modules" || name == "target" {
                continue;
            }
            if p.is_dir() {
                let folder_low = name.to_lowercase();
                let folder_hits = tokens.iter().filter(|t| folder_low.contains(t.as_str())).count();
                if folder_hits > 0 {
                    if let Ok(sub_rd) = std::fs::read_dir(&p) {
                        for sub in sub_rd.flatten() {
                            let sp = sub.path();
                            if sp.is_file() {
                                if let Some(ff) = make_found_file(&sp) {
                                    out.push(((folder_hits as i32) * 10 + 5, ff, p.clone()));
                                }
                            }
                        }
                    }
                }
                walk(&p, depth + 1, tokens, out);
            } else if p.is_file() {
                let low = p.to_string_lossy().to_lowercase();
                let name_low = name.to_lowercase();
                let mut score = 0i32;
                for t in tokens {
                    if name_low.contains(t.as_str()) {
                        score += 10;
                    } else if low.contains(t.as_str()) {
                        score += 4;
                    }
                }
                if tokens.is_empty() || score > 0 {
                    if let Some(ff) = make_found_file(&p) {
                        let parent = p.parent().unwrap_or(dir).to_path_buf();
                        out.push((score, ff, parent));
                    }
                }
            }
        }
    }

    for r in &roots {
        if r.exists() {
            walk(r, 0, &tokens, &mut matches);
        }
    }

    matches.sort_by(|a, b| b.0.cmp(&a.0));
    let mut seen = std::collections::HashSet::new();
    let mut files: Vec<FoundFile> = vec![];
    let mut top_folder: Option<PathBuf> = None;

    for (_, ff, parent) in matches {
        if seen.insert(ff.path.clone()) {
            if top_folder.is_none() {
                top_folder = Some(parent);
            }
            files.push(ff);
            if files.len() >= 18 {
                break;
            }
        }
    }

    let folder_title = top_folder
        .as_ref()
        .and_then(|p| p.file_name())
        .map(|s| s.to_string_lossy().to_string());
    let folder_path = top_folder.map(|p| p.to_string_lossy().to_string());
    (files, folder_title, folder_path)
}

fn make_found_file(p: &Path) -> Option<FoundFile> {
    let meta = std::fs::metadata(p).ok()?;
    let size = meta.len();
    let size_text = if size >= 1_048_576 {
        format!("{:.1} MB", size as f64 / 1_048_576.0)
    } else {
        format!("{:.1} KB", (size as f64 / 1024.0).max(0.1))
    };
    let mod_secs = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let mins = (mod_secs / 60) % 60;
    let hrs24 = (mod_secs / 3600) % 24;
    let ampm = if hrs24 >= 12 { "PM" } else { "AM" };
    let hrs12 = match hrs24 % 12 {
        0 => 12,
        h => h,
    };
    let name = p.file_name()?.to_string_lossy().to_string();
    let folder = p
        .parent()
        .and_then(|d| d.file_name())
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    Some(FoundFile {
        name,
        path: p.to_string_lossy().to_string(),
        folder,
        size_text,
        modified_text: format!("{hrs12}:{mins:02} {ampm}"),
    })
}

pub fn open_path_in_os(path: &str) {
    #[cfg(target_os = "windows")]
    {
        let mut cmd = Command::new("cmd");
        cmd.args(["/C", "start", "", path])
            .creation_flags(CREATE_NO_WINDOW);
        let _ = cmd.spawn();
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = Command::new("open").arg(path).spawn();
    }
}

pub fn reveal_path_in_os(path: &str) {
    #[cfg(target_os = "windows")]
    {
        let mut cmd = Command::new("explorer.exe");
        cmd.arg(format!("/select,{path}"))
            .creation_flags(CREATE_NO_WINDOW);
        let _ = cmd.spawn();
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = Command::new("open").args(["-R", path]).spawn();
    }
}

#[cfg(target_os = "windows")]
pub fn get_battery_info() -> BatteryInfo {
    #[repr(C)]
    struct SystemPowerStatus {
        ac_line_status: u8,
        battery_flag: u8,
        battery_life_percent: u8,
        system_status_flag: u8,
        battery_life_time: u32,
        battery_full_life_time: u32,
    }
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetSystemPowerStatus(lp_system_power_status: *mut SystemPowerStatus) -> i32;
    }
    let mut sps = SystemPowerStatus {
        ac_line_status: 1,
        battery_flag: 0,
        battery_life_percent: 100,
        system_status_flag: 0,
        battery_life_time: 0,
        battery_full_life_time: 0,
    };
    let ok = unsafe { GetSystemPowerStatus(&mut sps) };
    if ok != 0 {
        let pct = if sps.battery_life_percent <= 100 {
            sps.battery_life_percent
        } else {
            100
        };
        BatteryInfo {
            percent: pct,
            charging: sps.ac_line_status == 1,
        }
    } else {
        BatteryInfo {
            percent: 100,
            charging: true,
        }
    }
}

#[cfg(not(target_os = "windows"))]
pub fn get_battery_info() -> BatteryInfo {
    BatteryInfo {
        percent: 100,
        charging: true,
    }
}

#[cfg(target_os = "windows")]
pub fn get_now_playing_media() -> NowPlayingInfo {
    let script = r#"
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
function Await($WinRtTask, $ResultType) {
  $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
  $netTask = $asTask.Invoke($null, @($WinRtTask))
  $netTask.Wait(1500) | Out-Null
  $netTask.Result
}
[Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager,Windows.Media.Control,ContentType=WindowsRuntime] | Out-Null
$mgr = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
$sess = $mgr.GetCurrentSession()
if ($null -eq $sess) {
  Write-Output '{"has_media":false,"title":"","artist":"","is_playing":false,"thumbnail":null}'
  exit 0
}
$props = Await ($sess.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
$pb = $sess.GetPlaybackInfo()
$playing = ($pb.PlaybackStatus -eq 'Playing')
$thumbB64 = $null
if ($null -ne $props.Thumbnail) {
  try {
    $stream = Await ($props.Thumbnail.OpenReadAsync()) ([Windows.Storage.Streams.IRandomAccessStreamWithContentType])
    $reader = New-Object Windows.Storage.Streams.DataReader($stream.GetInputStreamAt(0))
    $size = [uint32]$stream.Size
    if ($size -gt 0 -and $size -lt 2000000) {
      Await ($reader.LoadAsync($size)) ([uint32]) | Out-Null
      $bytes = New-Object byte[] $size
      $reader.ReadBytes($bytes)
      $ct = if ($stream.ContentType) { $stream.ContentType } else { 'image/jpeg' }
      $thumbB64 = "data:$ct;base64," + [Convert]::ToBase64String($bytes)
    }
  } catch {}
}
$obj = [PSCustomObject]@{
  has_media = ($null -ne $props -and -not [string]::IsNullOrWhiteSpace($props.Title))
  title = if ($props.Title) { $props.Title } else { '' }
  artist = if ($props.Artist) { $props.Artist } else { '' }
  is_playing = [bool]$playing
  thumbnail = $thumbB64
}
$obj | ConvertTo-Json -Compress
"#;

    let mut cmd = Command::new("powershell");
    cmd.args(["-NoProfile", "-WindowStyle", "Hidden", "-Command", script])
        .creation_flags(CREATE_NO_WINDOW);
    if let Ok(out) = cmd.output() {
        let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&s) {
            return NowPlayingInfo {
                has_media: v.get("has_media").and_then(|x| x.as_bool()).unwrap_or(false),
                title: v.get("title").and_then(|x| x.as_str()).unwrap_or("").to_string(),
                artist: v.get("artist").and_then(|x| x.as_str()).unwrap_or("").to_string(),
                is_playing: v.get("is_playing").and_then(|x| x.as_bool()).unwrap_or(false),
                thumbnail: v.get("thumbnail").and_then(|x| x.as_str()).map(|s| s.to_string()),
            };
        }
    }
    NowPlayingInfo {
        has_media: false,
        title: String::new(),
        artist: String::new(),
        is_playing: false,
        thumbnail: None,
    }
}

#[cfg(not(target_os = "windows"))]
pub fn get_now_playing_media() -> NowPlayingInfo {
    NowPlayingInfo {
        has_media: false,
        title: String::new(),
        artist: String::new(),
        is_playing: false,
        thumbnail: None,
    }
}
