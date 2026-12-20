mod bgremove;
mod downloader;
mod eyedropper;
mod selection;
mod tools;

use rdev::{listen, Button, EventType, Key};
use selection::FileInfo;
use serde::Serialize;
use std::path::Path;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, WebviewUrl, WebviewWindowBuilder};

// Must match src/components/RadialMenu.tsx (RING_W/H, disc centre, R, HUB, SUB_R).
const RING_W: f64 = 420.0;
const RING_H: f64 = 420.0;
const RING_CX: f64 = 210.0;
const RING_CY: f64 = 210.0;
const RING_R: f64 = 122.0;
const RING_HUB: f64 = 38.0;
const SUB_R: f64 = 166.0;

#[derive(Serialize, Clone)]
struct RingPayload {
    kind: String,
    files: Vec<FileInfo>,
}

#[derive(Serialize, Clone, PartialEq, Eq, Default)]
struct HoverState {
    slot: Option<usize>,
    parent: Option<usize>,
    sub: Option<usize>,
}

#[derive(Serialize, Clone)]
struct EditorPayload {
    mode: String,
    path: String,
}

#[derive(Serialize, Clone)]
struct ToolResult {
    ok: bool,
    tool: String,
    message: String,
    can_undo: bool,
}

#[derive(Default)]
struct Input {
    x: f64,
    y: f64,
    alt: bool,
    ctrl: bool,
    meta: bool,
    mouse_down: bool,
    open: bool,
    origin_x: f64,
    origin_y: f64,
    scale: f64,
    hover: HoverState,
    kind: String,
    files: Vec<FileInfo>,
}

fn classify_files(files: &[FileInfo]) -> &'static str {
    let Some(first) = files.first() else {
        return "photo";
    };
    let ext = Path::new(&first.path)
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "jpg" | "jpeg" | "png" | "webp" | "gif" | "bmp" | "tif" | "tiff" | "heic" | "heif"
        | "avif" => "photo",
        "mp4" | "mov" | "mkv" | "avi" | "webm" | "m4v" => "video",
        "mp3" | "wav" | "m4a" | "flac" | "aiff" | "ogg" | "aac" => "audio",
        "pdf" => "pdf",
        _ => "file",
    }
}

/// Slot order must match src/lib/rings.ts (0 = just right of 12 o'clock, clockwise).
fn tool_id_for(kind: &str, slot: usize) -> Option<&'static str> {
    let list: &[&str] = match kind {
        "photo" => &[
            "img.convert",
            "img.compress",
            "img.bg",
            "img.crop",
            "img.annotate",
            "img.file",
            "img.share",
            "more",
        ],
        "video" => &[
            "vid.convert",
            "vid.compress",
            "vid.trim",
            "vid.speed",
            "vid.crop",
            "vid.split",
            "vid.join",
            "vid.file",
        ],
        "audio" => &[
            "aud.convert",
            "aud.compress",
            "aud.trim",
            "aud.speed",
            "aud.crop",
            "aud.split",
            "aud.join",
            "aud.file",
        ],
        "pdf" => &[
            "pdf.merge",
            "pdf.sign",
            "pdf.lock",
            "pdf.split",
            "pdf.compress",
            "pdf.organize",
            "pdf.ocr",
            "pdf.more",
        ],
        "file" => &[
            "file.pdf",
            "file.float",
            "file.share",
            "file.move",
            "file.copyto",
            "file.terminal",
            "file.path",
            "file.more",
        ],
        "quick" => &[
            "q.clip",
            "q.shot",
            "q.focus",
            "q.awake",
            "q.windows",
            "q.dark",
            "q.music",
            "q.utils",
        ],
        "download" => &[
            "dl.video",
            "dl.audio",
            "dl.studio",
            "dl.subs",
            "dl.thumb",
            "dl.gif",
            "dl.copy",
            "dl.saveto",
        ],
        _ => return None,
    };
    list.get(slot).copied()
}

/// Sub-ring options for a given (ring kind, slot). Must match src/lib/rings.ts.
fn sub_tools_for(kind: &str, slot: usize) -> &'static [&'static str] {
    match (kind, slot) {
        ("photo", 0) => &[
            "img.convert.png",
            "img.convert.jpg",
            "img.convert.pdf",
            "img.convert.webp",
        ],
        ("photo", 2) => &["img.bg.remove", "img.bg.add"],
        ("photo", 7) => &["img.resize50", "img.rotate", "img.grayscale", "file.info"],
        ("video", 0) => &[
            "vid.convert.mp4",
            "vid.convert.mov",
            "vid.gif",
            "vid.audio",
            "vid.audio.wav",
        ],
        ("video", 3) => &["vid.speed.05", "vid.speed.15", "vid.speed.20", "vid.mute"],
        ("video", 4) => &["vid.crop.1x1", "vid.crop.16x9", "vid.crop.9x16", "vid.crop.4x3"],
        ("video", 7) => &["vid.frames", "file.zip", "file.copy", "img.file"],
        ("audio", 0) => &[
            "aud.convert.m4a",
            "aud.convert.mp3",
            "aud.convert.wav",
            "aud.convert.flac",
            "aud.convert.aiff",
        ],
        ("audio", 3) => &["aud.speed.05", "aud.speed.125", "aud.speed.15", "aud.speed.20"],
        ("audio", 7) => &["file.info", "file.zip", "file.copy", "img.file"],
        ("pdf", 7) => &["pdf.numbers", "pdf.totxt", "file.zip", "file.info"],
        ("file", 6) => &["file.path.full", "file.path.name"],
        ("file", 7) => &["file.zip", "file.copy", "file.info", "file.undo"],
        ("quick", 1) => &["q.shot.area", "q.shot.full"],
        ("quick", 3) => &["q.awake.toggle", "q.awake.1h", "q.awake.3h", "q.awake.8h"],
        ("quick", 6) => &["q.music.play", "q.music.next", "q.music.prev", "q.mute"],
        ("quick", 7) => &["q.color", "q.lock", "q.clean", "q.mute"],
        ("download", 0) => &["dl.video.2160", "dl.video.1080", "dl.video.720", "dl.video.480"],
        ("download", 1) => &["dl.audio.mp3", "dl.audio.m4a", "dl.audio.wav", "dl.audio.flac"],
        ("download", 3) => &["dl.subs.srt", "dl.subs.vtt"],
        _ => &[],
    }
}

/// Angles (degrees, standard math with 0 = right, -90 = top) for sub-ring items.
/// Must match src/components/RadialMenu.tsx.
fn sub_button_xy(slot: usize, count: usize, sub_idx: usize) -> (f64, f64) {
    let mid_deg = -90.0 + 22.5 + (slot as f64) * 45.0;
    let step = if count <= 2 {
        26.0
    } else if count >= 5 {
        21.0
    } else {
        24.0
    };
    let start = mid_deg - step * ((count as f64 - 1.0) / 2.0);
    let rad = (start + (sub_idx as f64) * step).to_radians();
    (SUB_R * rad.cos(), SUB_R * rad.sin())
}

fn compute_hover(kind: &str, prev_parent: Option<usize>, dx: f64, dy: f64) -> HoverState {
    let dist = (dx * dx + dy * dy).sqrt();
    if dist < RING_HUB {
        return HoverState::default();
    }
    if dist <= RING_R + 6.0 {
        let mut deg = dy.atan2(dx).to_degrees() + 90.0;
        if deg < 0.0 {
            deg += 360.0;
        }
        let slot = ((deg / 45.0).floor() as usize) % 8;
        let has_subs = !sub_tools_for(kind, slot).is_empty();
        return HoverState {
            slot: Some(slot),
            parent: if has_subs { Some(slot) } else { None },
            sub: None,
        };
    }
    // Outer band: check sub-ring buttons of the currently latched parent wedge.
    if dist <= RING_R + 92.0 {
        if let Some(parent) = prev_parent {
            let subs = sub_tools_for(kind, parent);
            if !subs.is_empty() {
                let mut best: Option<(usize, f64)> = None;
                for i in 0..subs.len() {
                    let (bx, by) = sub_button_xy(parent, subs.len(), i);
                    let d = ((dx - bx).powi(2) + (dy - by).powi(2)).sqrt();
                    if d <= 36.0 && best.map_or(true, |(_, bd)| d < bd) {
                        best = Some((i, d));
                    }
                }
                return HoverState {
                    slot: Some(parent),
                    parent: Some(parent),
                    sub: best.map(|(i, _)| i),
                };
            }
        }
    }
    HoverState::default()
}

fn show_ring(app: &AppHandle, payload: RingPayload, x: f64, y: f64) -> f64 {
    if let Some(w) = app.get_webview_window("ring") {
        let s = w.scale_factor().unwrap_or(1.0);
        let _ = w.set_position(PhysicalPosition::new(
            (x - RING_CX * s) as i32,
            (y - RING_CY * s) as i32,
        ));
        RING_OPEN_GEN.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        let _ = w.show();
        let _ = w.set_always_on_top(true);
        let _ = app.emit("ring:open", payload);
        return s;
    }
    1.0
}

static RING_OPEN_GEN: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

fn hide_ring(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("ring") {
        let _ = app.emit("ring:close", ());
        let _ = w.hide();
    }
}

fn open_editor(app: &AppHandle, mode: &str, path: String) {
    if let Some(w) = app.get_webview_window("editor") {
        let _ = w.center();
        let _ = w.show();
        let _ = w.set_focus();
        let _ = w.emit(
            "editor:open",
            EditorPayload {
                mode: mode.to_string(),
                path,
            },
        );
    }
}

fn open_eyedropper(app: &AppHandle) {
    let app_done = app.clone();
    eyedropper::start(app.clone(), move |hex| {
        let res = tools::copy_clip_item(&hex);
        let payload = match res {
            Ok(_) => ToolResult {
                ok: true,
                tool: "q.color".into(),
                message: format!("Copied {hex}"),
                can_undo: false,
            },
            Err(err) => ToolResult {
                ok: false,
                tool: "q.color".into(),
                message: err,
                can_undo: false,
            },
        };
        show_toast(&app_done, payload);
    });
}

fn open_float(app: &AppHandle, path: String) {
    if let Some(w) = app.get_webview_window("float") {
        let _ = w.show();
        let _ = w.set_always_on_top(true);
        let _ = w.set_focus();
        let _ = w.emit("float:open", path);
    }
}

fn show_toast(app: &AppHandle, payload: ToolResult) {
    if let Some(w) = app.get_webview_window("toast") {
        if let Ok(Some(mon)) = w.primary_monitor() {
            let s = mon.scale_factor();
            let size = mon.size();
            let pos = mon.position();
            let tw = (360.0 * s) as i32;
            let th = (76.0 * s) as i32;
            let pad = (24.0 * s) as i32;
            let _ = w.set_position(PhysicalPosition::new(
                pos.x + size.width as i32 - tw - pad,
                pos.y + size.height as i32 - th - pad - (48.0 * s) as i32,
            ));
        }
        let _ = w.show();
        let _ = w.set_always_on_top(true);
    }
    let _ = app.emit("tool:result", payload);
}

fn dispatch_tool(app: AppHandle, tool_id: String, paths: Vec<String>) {
    // Interactive Colour Picker eyedropper
    if tool_id == "q.color" || tool_id == "q.utils" {
        open_eyedropper(&app);
        return;
    }

    // Quick Tools interactive overlays (no file needed)
    if tool_id == "q.clip" || tool_id == "q.clean" {
        let mode = if tool_id == "q.clip" { "quick-clip" } else { "quick-clean" };
        open_editor(&app, mode, String::new());
        return;
    }

    // Web Video Download Ring actions (Alt + Right-Click in browser)
    if tool_id.starts_with("dl.") {
        std::thread::spawn(move || {
            let url = paths
                .first()
                .cloned()
                .filter(|u| u.starts_with("http://") || u.starts_with("https://"))
                .or_else(downloader::detect_browser_url)
                .unwrap_or_default();

            if tool_id == "dl.studio" || tool_id == "dl.gif" {
                let mode = if tool_id == "dl.gif" {
                    "web-download-gif"
                } else {
                    "web-download"
                };
                open_editor(&app, mode, url);
                return;
            }

            if url.is_empty() {
                show_toast(
                    &app,
                    ToolResult {
                        ok: false,
                        tool: tool_id,
                        message: "No video URL detected — open a video tab or copy its link".into(),
                        can_undo: false,
                    },
                );
                return;
            }

            if tool_id == "dl.copy" {
                let clean = downloader::clean_url(&url);
                let res = tools::copy_clip_item(&clean);
                show_toast(
                    &app,
                    ToolResult {
                        ok: res.is_ok(),
                        tool: "dl.copy".into(),
                        message: if res.is_ok() {
                            format!("Copied {clean}")
                        } else {
                            "Failed to copy URL".into()
                        },
                        can_undo: false,
                    },
                );
                return;
            }

            let output_dir = if tool_id == "dl.saveto" {
                match downloader::pick_download_folder() {
                    Some(dir) => Some(dir),
                    None => return,
                }
            } else {
                None
            };

            let (mode, format, quality) = match tool_id.as_str() {
                "dl.video.2160" => ("video", "mp4", "2160"),
                "dl.video.720" => ("video", "mp4", "720"),
                "dl.video.480" => ("video", "mp4", "480"),
                "dl.audio" | "dl.audio.mp3" => ("audio", "mp3", "best"),
                "dl.audio.m4a" => ("audio", "m4a", "best"),
                "dl.audio.wav" => ("audio", "wav", "best"),
                "dl.audio.flac" => ("audio", "flac", "best"),
                "dl.subs" | "dl.subs.srt" => ("subs", "srt", "best"),
                "dl.subs.vtt" => ("subs", "vtt", "best"),
                "dl.thumb" => ("thumb", "jpg", "best"),
                _ => ("video", "mp4", "1080"),
            };

            let platform = downloader::platform_label(&url);
            show_toast(
                &app,
                ToolResult {
                    ok: true,
                    tool: tool_id.clone(),
                    message: format!("Downloading from {platform} ({format} / {quality})…"),
                    can_undo: false,
                },
            );

            let req = downloader::DownloadRequest {
                url,
                mode: mode.into(),
                format: format.into(),
                quality: quality.into(),
                trim_start: None,
                trim_end: None,
                subs: Some("off".into()),
                cookies: Some("none".into()),
                output_dir,
            };

            match downloader::download_web_video(&app, &req) {
                Ok(msg) => show_toast(
                    &app,
                    ToolResult {
                        ok: true,
                        tool: tool_id,
                        message: msg,
                        can_undo: false,
                    },
                ),
                Err(err) => show_toast(
                    &app,
                    ToolResult {
                        ok: false,
                        tool: tool_id,
                        message: err,
                        can_undo: false,
                    },
                ),
            }
        });
        return;
    }

    let is_quick = tool_id.starts_with("q.");
    std::thread::spawn(move || {
        // If the user flicked & released before the async selection query finished,
        // grab the selection right here so it never races.
        let paths = if paths.is_empty() && !is_quick {
            selection::selected_files()
                .into_iter()
                .map(|f| f.path)
                .collect()
        } else {
            paths
        };

        // Float on screen (pin document/image/table above every window)
        if tool_id == "file.float" {
            if let Some(first) = paths.first() {
                open_float(&app, first.clone());
            } else {
                show_toast(
                    &app,
                    ToolResult {
                        ok: false,
                        tool: tool_id,
                        message: "No file selected — select a file on Desktop or Explorer".into(),
                        can_undo: false,
                    },
                );
            }
            return;
        }

        // Interactive editors (Photo, Video, Audio, PDF)
        if matches!(
            tool_id.as_str(),
            "img.crop"
                | "img.annotate"
                | "img.bg.add"
                | "img.bg"
                | "vid.compress"
                | "vid.trim"
                | "vid.split"
                | "aud.compress"
                | "aud.trim"
                | "aud.split"
                | "aud.crop"
                | "pdf.sign"
                | "pdf.organize"
                | "pdf.lock"
        ) {
            if let Some(first) = paths.first() {
                let mode = match tool_id.as_str() {
                    "img.crop" => "crop",
                    "img.annotate" => "annotate",
                    "vid.compress" => "vid-compress",
                    "vid.trim" | "vid.split" => "vid-trim",
                    "aud.compress" => "aud-compress",
                    "aud.trim" | "aud.split" | "aud.crop" => "aud-trim",
                    "pdf.sign" => "pdf-sign",
                    "pdf.organize" => "pdf-organize",
                    "pdf.lock" => "pdf-lock",
                    _ => "add-bg",
                };
                open_editor(&app, mode, first.clone());
            } else {
                show_toast(
                    &app,
                    ToolResult {
                        ok: false,
                        tool: tool_id,
                        message: "No file selected — select an image on Desktop or Explorer".into(),
                        can_undo: false,
                    },
                );
            }
            return;
        }

        if tool_id == "img.bg.remove" && !paths.is_empty() {
            show_toast(
                &app,
                ToolResult {
                    ok: true,
                    tool: tool_id.clone(),
                    message: "Removing background (IS-Net AI)…".into(),
                    can_undo: false,
                },
            );
        }

        let undoable = tool_id == "file.move" || tool_id == "file.copyto";
        let res = tools::run(&tool_id, &paths);
        let payload = match res {
            Ok(msg) => ToolResult {
                ok: true,
                tool: tool_id,
                message: msg,
                can_undo: undoable,
            },
            Err(err) => ToolResult {
                ok: false,
                tool: tool_id,
                message: err,
                can_undo: false,
            },
        };
        show_toast(&app, payload);
    });
}

#[cfg(target_os = "windows")]
mod win_keys {
    #[link(name = "user32")]
    unsafe extern "system" {
        fn GetAsyncKeyState(v_key: i32) -> i16;
    }

    pub fn is_down(vk: i32) -> bool {
        unsafe { (GetAsyncKeyState(vk) as u16 & 0x8000) != 0 }
    }

    pub fn live_mods() -> (bool, bool, bool, bool) {
        let alt = is_down(0x12); // VK_MENU
        let ctrl = is_down(0x11); // VK_CONTROL
        let win = is_down(0x5B) || is_down(0x5C); // VK_LWIN | VK_RWIN
        let mouse = is_down(0x01); // VK_LBUTTON
        (alt, ctrl, win, mouse)
    }
}

fn close_and_trigger(app: &AppHandle, s: &mut Input) {
    s.open = false;
    s.meta = false;
    s.ctrl = false;
    let hover = std::mem::take(&mut s.hover);
    let kind = s.kind.clone();
    let paths: Vec<String> = s.files.iter().map(|f| f.path.clone()).collect();

    let chosen: Option<&'static str> = if let (Some(parent), Some(sub)) = (hover.parent, hover.sub) {
        sub_tools_for(&kind, parent).get(sub).copied()
    } else if let Some(slot) = hover.slot {
        tool_id_for(&kind, slot)
    } else {
        None
    };

    if let Some(tool_id) = chosen {
        let needs_instant_hide = matches!(tool_id, "q.shot" | "q.color" | "q.utils");
        if needs_instant_hide {
            hide_ring(app);
        } else {
            let (px, py) = if let (Some(parent), Some(sub)) = (hover.parent, hover.sub) {
                let count = sub_tools_for(&kind, parent).len();
                let mid = -90.0 + 22.5 + parent as f64 * 45.0;
                let step = if count <= 2 { 26.0 } else if count >= 5 { 21.0 } else { 24.0 };
                let start = mid - step * ((count.saturating_sub(1)) as f64 / 2.0);
                let rad = (start + sub as f64 * step).to_radians();
                (RING_CX + 166.0 * rad.cos(), RING_CY + 166.0 * rad.sin())
            } else if let Some(slot) = hover.slot {
                let rad = (-90.0 + 22.5 + slot as f64 * 45.0).to_radians();
                (RING_CX + 85.0 * rad.cos(), RING_CY + 85.0 * rad.sin())
            } else {
                (RING_CX, RING_CY)
            };

            if let Some(w) = app.get_webview_window("ring") {
                let _ = w.emit("ring:pulse", serde_json::json!({ "x": px, "y": py }));
            }
            let open_gen = RING_OPEN_GEN.load(std::sync::atomic::Ordering::SeqCst);
            let app_hide = app.clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(420));
                if RING_OPEN_GEN.load(std::sync::atomic::Ordering::SeqCst) == open_gen {
                    hide_ring(&app_hide);
                }
            });
        }
        dispatch_tool(app.clone(), tool_id.to_string(), paths);
    } else {
        hide_ring(app);
    }
}

/// Global input hook.
/// - Hold Left Click + Alt (drag) or Ctrl + Alt (selection) -> ring for selected file(s)
/// - Win + Alt -> Quick Tools ring
/// - Moving the cursor highlights wedges & sub-ring options; releasing runs the hovered tool
fn spawn_hook(app: AppHandle) {
    let state = Arc::new(Mutex::new(Input::default()));
    std::thread::spawn(move || {
        let res = listen(move |ev| {
            let mut s = state.lock().unwrap();
            match ev.event_type {
                EventType::MouseMove { x, y } => {
                    s.x = x;
                    s.y = y;
                    if s.open {
                        let scale = if s.scale > 0.0 { s.scale } else { 1.0 };
                        let next = compute_hover(
                            &s.kind,
                            s.hover.parent,
                            (x - s.origin_x) / scale,
                            (y - s.origin_y) / scale,
                        );
                        if next != s.hover {
                            s.hover = next.clone();
                            if let Some(w) = app.get_webview_window("ring") {
                                let _ = w.emit("ring:hover", next);
                            }
                        }
                    }
                }
                EventType::ButtonPress(Button::Left) => {
                    s.mouse_down = true;
                    if s.open && s.kind == "download" {
                        close_and_trigger(&app, &mut s);
                    }
                }
                EventType::ButtonRelease(Button::Left) => {
                    s.mouse_down = false;
                    if s.open && s.kind != "quick" && s.kind != "download" {
                        close_and_trigger(&app, &mut s);
                    }
                }
                EventType::ButtonPress(Button::Right) => {
                    #[cfg(target_os = "windows")]
                    let alt_down = {
                        let (a, c, w, m) = win_keys::live_mods();
                        s.alt = a;
                        s.ctrl = c;
                        s.meta = w;
                        s.mouse_down = m;
                        a
                    };
                    #[cfg(not(target_os = "windows"))]
                    let alt_down = s.alt;

                    if alt_down && !s.open && downloader::is_foreground_browser() {
                        // Detect exact video URL BEFORE showing the ring overlay so:
                        // 1) TavoRing never blocks X's "Copy video address" right-click menu from being clicked
                        // 2) The ring opens with the exact /status/<id> URL already populated (zero race condition)
                        let app_bg = app.clone();
                        let state_bg = Arc::clone(&state);
                        let click_x = s.x;
                        let click_y = s.y;
                        std::thread::spawn(move || {
                            let detected = downloader::detect_browser_url_at(Some(click_x), Some(click_y));
                            let files = if let Some(url) = detected {
                                let label = downloader::platform_label(&url).to_string();
                                vec![FileInfo {
                                    path: url,
                                    name: label,
                                    size: 0,
                                }]
                            } else {
                                vec![FileInfo {
                                    path: String::new(),
                                    name: "Web Video".into(),
                                    size: 0,
                                }]
                            };
                            let mut s = state_bg.lock().unwrap();
                            if !s.open {
                                s.open = true;
                                s.origin_x = click_x;
                                s.origin_y = click_y;
                                s.hover = HoverState::default();
                                s.kind = "download".into();
                                s.files = files.clone();
                                let payload = RingPayload {
                                    kind: "download".into(),
                                    files,
                                };
                                s.scale = show_ring(&app_bg, payload, click_x, click_y);
                            }
                        });
                    }
                }
                EventType::ButtonRelease(Button::Right) => {
                    // Download ring stays open on Alt + Right-Click; left-click picks a petal or closes it.
                }
                EventType::KeyPress(k) => {
                    match k {
                        Key::Alt | Key::AltGr => s.alt = true,
                        Key::ControlLeft | Key::ControlRight => s.ctrl = true,
                        Key::MetaLeft | Key::MetaRight => s.meta = true,
                        _ => {}
                    }
                    // On Windows, read live hardware key states via GetAsyncKeyState so a missed
                    // Win/Ctrl KeyRelease (e.g. Start Menu intercept) can NEVER get stuck.
                    #[cfg(target_os = "windows")]
                    let (alt_down, ctrl_down, meta_down, mouse_down) = {
                        let (a, c, w, m) = win_keys::live_mods();
                        let a = a || matches!(k, Key::Alt | Key::AltGr);
                        let c = c || matches!(k, Key::ControlLeft | Key::ControlRight);
                        let w = w || matches!(k, Key::MetaLeft | Key::MetaRight);
                        s.alt = a;
                        s.ctrl = c;
                        s.meta = w;
                        s.mouse_down = m;
                        (a, c, w, m)
                    };
                    #[cfg(not(target_os = "windows"))]
                    let (alt_down, ctrl_down, meta_down, mouse_down) =
                        (s.alt, s.ctrl, s.meta, s.mouse_down);

                    if alt_down && !s.open {
                        // Ctrl+Alt or Drag+Alt takes priority for files; Win+Alt (without Ctrl) opens Quick Tools.
                        if meta_down && !ctrl_down {
                            s.open = true;
                            s.origin_x = s.x;
                            s.origin_y = s.y;
                            s.hover = HoverState::default();
                            s.kind = "quick".into();
                            s.files.clear();
                            let payload = RingPayload {
                                kind: "quick".into(),
                                files: vec![],
                            };
                            s.scale = show_ring(&app, payload, s.x, s.y);
                        } else if mouse_down || ctrl_down {
                            s.open = true;
                            s.origin_x = s.x;
                            s.origin_y = s.y;
                            s.hover = HoverState::default();
                            s.kind = "photo".into();
                            s.files.clear();
                            let payload = RingPayload {
                                kind: "photo".into(),
                                files: vec![],
                            };
                            s.scale = show_ring(&app, payload, s.x, s.y);

                            let app_bg = app.clone();
                            let state_bg = Arc::clone(&state);
                            std::thread::spawn(move || {
                                let files = selection::selected_files();
                                let kind = classify_files(&files).to_string();
                                let mut s = state_bg.lock().unwrap();
                                if s.open {
                                    s.kind = kind.clone();
                                    s.files = files.clone();
                                    if let Some(w) = app_bg.get_webview_window("ring") {
                                        let _ = w.emit("ring:update", RingPayload { kind, files });
                                    }
                                }
                            });
                        }
                    }
                }
                EventType::KeyRelease(k) => {
                    match k {
                        Key::Alt | Key::AltGr => s.alt = false,
                        Key::ControlLeft | Key::ControlRight => s.ctrl = false,
                        Key::MetaLeft | Key::MetaRight => s.meta = false,
                        _ => {}
                    }
                    #[cfg(target_os = "windows")]
                    {
                        let (a, c, w, m) = win_keys::live_mods();
                        s.alt = a && !matches!(k, Key::Alt | Key::AltGr);
                        s.ctrl = c && !matches!(k, Key::ControlLeft | Key::ControlRight);
                        s.meta = w && !matches!(k, Key::MetaLeft | Key::MetaRight);
                        s.mouse_down = m;
                    }
                    if s.open && !s.alt && s.kind != "download" {
                        close_and_trigger(&app, &mut s);
                    }
                }
                _ => {}
            }
        });
        if let Err(e) = res {
            log::error!("global input hook failed: {:?}", e);
        }
    });
}

#[tauri::command]
fn close_ring(app: AppHandle) {
    hide_ring(&app);
}

#[tauri::command]
fn close_editor(app: AppHandle) {
    if let Some(w) = app.get_webview_window("editor") {
        let _ = w.hide();
    }
}

#[tauri::command]
fn run_tool(app: AppHandle, tool_id: String, paths: Vec<String>) {
    dispatch_tool(app, tool_id, paths);
}

#[tauri::command]
fn detect_selection() -> Vec<FileInfo> {
    selection::selected_files()
}

#[tauri::command]
fn read_image_data_url(path: String) -> Result<String, String> {
    tools::read_image_data_url(&path)
}

#[tauri::command]
fn read_media_data_url(path: String) -> Result<String, String> {
    tools::read_media_data_url(&path)
}

#[tauri::command]
fn close_eyedropper(app: AppHandle) {
    if let Some(w) = app.get_webview_window("eyedropper") {
        let _ = w.hide();
    }
}

#[tauri::command]
fn pick_eyedropper_color(app: AppHandle, hex: String) {
    if let Some(w) = app.get_webview_window("eyedropper") {
        let _ = w.hide();
    }
    let res = tools::copy_clip_item(&hex);
    let payload = match res {
        Ok(_) => ToolResult {
            ok: true,
            tool: "q.color".into(),
            message: format!("Copied {hex}"),
            can_undo: false,
        },
        Err(err) => ToolResult {
            ok: false,
            tool: "q.color".into(),
            message: err,
            can_undo: false,
        },
    };
    show_toast(&app, payload);
}

#[tauri::command]
fn close_float(app: AppHandle) {
    if let Some(w) = app.get_webview_window("float") {
        let _ = w.hide();
    }
}

#[tauri::command]
fn read_float_preview(path: String) -> Result<tools::FloatPreview, String> {
    tools::read_float_preview(&path)
}

#[tauri::command]
fn rename_file(app: AppHandle, path: String, new_name: String) -> Result<String, String> {
    let msg = tools::rename_file(&path, &new_name)?;
    show_toast(
        &app,
        ToolResult {
            ok: true,
            tool: "file.rename".into(),
            message: msg.clone(),
            can_undo: false,
        },
    );
    Ok(msg)
}

#[tauri::command]
fn undo_file_op(app: AppHandle) {
    let res = tools::undo_last_file_op();
    let payload = match res {
        Ok(msg) => ToolResult {
            ok: true,
            tool: "file.undo".into(),
            message: msg,
            can_undo: false,
        },
        Err(err) => ToolResult {
            ok: false,
            tool: "file.undo".into(),
            message: err,
            can_undo: false,
        },
    };
    show_toast(&app, payload);
}

#[tauri::command]
fn hide_toast(app: AppHandle) {
    if let Some(w) = app.get_webview_window("toast") {
        let _ = w.hide();
    }
}

#[tauri::command]
fn pick_files() -> Vec<FileInfo> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let script = r#"
Add-Type -AssemblyName System.Windows.Forms
$d = New-Object System.Windows.Forms.OpenFileDialog
$d.Multiselect = $true
$d.Title = 'Select file(s) for Ring'
if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { $d.FileNames }
"#;
        let out = std::process::Command::new("powershell")
            .args(["-NoProfile", "-STA", "-Command", script])
            .creation_flags(0x0800_0000)
            .output();
        return match out {
            Ok(o) => String::from_utf8_lossy(&o.stdout)
                .lines()
                .map(|l| l.trim())
                .filter(|l| !l.is_empty())
                .filter_map(selection::info)
                .collect(),
            Err(_) => vec![],
        };
    }
    #[cfg(target_os = "macos")]
    {
        let script = r#"set fs to choose file with multiple selections allowed
set out to ""
repeat with f in fs
set out to out & POSIX path of f & linefeed
end repeat
return out"#;
        return match std::process::Command::new("osascript")
            .args(["-e", script])
            .output()
        {
            Ok(o) => String::from_utf8_lossy(&o.stdout)
                .lines()
                .map(|l| l.trim())
                .filter(|l| !l.is_empty())
                .filter_map(selection::info)
                .collect(),
            Err(_) => vec![],
        };
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    vec![]
}

#[tauri::command]
fn probe_video(path: String) -> Result<tools::VideoMeta, String> {
    tools::probe_video(&path)
}

#[tauri::command]
fn run_video_compress(
    app: AppHandle,
    path: String,
    max_height: u32,
    crf: u8,
    hevc: bool,
) -> Result<String, String> {
    let msg = tools::compress_video_custom(&path, max_height, crf, hevc)?;
    show_toast(
        &app,
        ToolResult {
            ok: true,
            tool: "vid.compress".into(),
            message: msg.clone(),
            can_undo: false,
        },
    );
    Ok(msg)
}

#[tauri::command]
fn run_video_trim(
    app: AppHandle,
    path: String,
    start_sec: f64,
    end_sec: f64,
) -> Result<String, String> {
    let msg = tools::trim_video_range(&path, start_sec, end_sec)?;
    show_toast(
        &app,
        ToolResult {
            ok: true,
            tool: "vid.trim".into(),
            message: msg.clone(),
            can_undo: false,
        },
    );
    Ok(msg)
}

#[tauri::command]
fn run_video_split(app: AppHandle, path: String, split_sec: f64) -> Result<String, String> {
    let msg = tools::split_video_at(&path, split_sec)?;
    show_toast(
        &app,
        ToolResult {
            ok: true,
            tool: "vid.split".into(),
            message: msg.clone(),
            can_undo: false,
        },
    );
    Ok(msg)
}

#[tauri::command]
fn probe_audio(path: String) -> Result<tools::AudioMeta, String> {
    tools::probe_audio(&path)
}

#[tauri::command]
fn run_audio_compress(app: AppHandle, path: String, kbps: u32) -> Result<String, String> {
    let msg = tools::compress_audio_bitrate(&path, kbps)?;
    show_toast(
        &app,
        ToolResult {
            ok: true,
            tool: "aud.compress".into(),
            message: msg.clone(),
            can_undo: false,
        },
    );
    Ok(msg)
}

#[tauri::command]
fn run_audio_trim(
    app: AppHandle,
    path: String,
    start_sec: f64,
    end_sec: f64,
) -> Result<String, String> {
    let msg = tools::trim_audio_range(&path, start_sec, end_sec)?;
    show_toast(
        &app,
        ToolResult {
            ok: true,
            tool: "aud.trim".into(),
            message: msg.clone(),
            can_undo: false,
        },
    );
    Ok(msg)
}

#[tauri::command]
fn run_audio_split(app: AppHandle, path: String, split_sec: f64) -> Result<String, String> {
    let msg = tools::split_audio_at(&path, split_sec)?;
    show_toast(
        &app,
        ToolResult {
            ok: true,
            tool: "aud.split".into(),
            message: msg.clone(),
            can_undo: false,
        },
    );
    Ok(msg)
}

#[tauri::command]
fn get_clipboard_state() -> tools::ClipState {
    tools::get_clipboard_state()
}

#[tauri::command]
fn copy_clip_item(app: AppHandle, text: String) -> Result<String, String> {
    let msg = tools::copy_clip_item(&text)?;
    show_toast(
        &app,
        ToolResult {
            ok: true,
            tool: "q.clip".into(),
            message: msg.clone(),
            can_undo: false,
        },
    );
    Ok(msg)
}

#[tauri::command]
fn toggle_clip_star(id: u64) -> tools::ClipState {
    tools::toggle_clip_star(id)
}

#[tauri::command]
fn toggle_clip_pause() -> tools::ClipState {
    tools::toggle_clip_pause()
}

#[tauri::command]
fn clear_clip_history() -> tools::ClipState {
    tools::clear_clip_history()
}

#[tauri::command]
fn probe_pdf(path: String) -> Result<tools::PdfMeta, String> {
    tools::probe_pdf(&path)
}

#[tauri::command]
fn run_pdf_sign(
    app: AppHandle,
    path: String,
    page_num: u32,
    corner: String,
    base64_jpeg: String,
) -> Result<String, String> {
    let msg = tools::sign_pdf_with_image(&path, page_num, &corner, &base64_jpeg)?;
    show_toast(
        &app,
        ToolResult {
            ok: true,
            tool: "pdf.sign".into(),
            message: msg.clone(),
            can_undo: false,
        },
    );
    Ok(msg)
}

#[tauri::command]
fn run_pdf_organize(app: AppHandle, path: String, specs: Vec<(u32, i64)>) -> Result<String, String> {
    let msg = tools::organize_pdf_pages(&path, &specs)?;
    show_toast(
        &app,
        ToolResult {
            ok: true,
            tool: "pdf.organize".into(),
            message: msg.clone(),
            can_undo: false,
        },
    );
    Ok(msg)
}

#[tauri::command]
fn run_pdf_protect(app: AppHandle, path: String, secret: String) -> Result<String, String> {
    let msg = tools::protect_or_watermark_pdf(&path, &secret)?;
    show_toast(
        &app,
        ToolResult {
            ok: true,
            tool: "pdf.lock".into(),
            message: msg.clone(),
            can_undo: false,
        },
    );
    Ok(msg)
}

#[tauri::command]
fn save_image_base64(
    app: AppHandle,
    source_path: String,
    suffix: String,
    ext: String,
    base64_data: String,
) -> Result<String, String> {
    let msg = tools::save_image_base64(&source_path, &suffix, &ext, &base64_data)?;
    show_toast(
        &app,
        ToolResult {
            ok: true,
            tool: format!("editor{suffix}"),
            message: msg.clone(),
            can_undo: false,
        },
    );
    Ok(msg)
}

#[tauri::command]
fn probe_web_video(
    url: String,
    cookies: Option<String>,
) -> Result<downloader::WebVideoMeta, String> {
    downloader::probe_web_video(&url, cookies.as_deref())
}

#[tauri::command]
fn download_web_video(
    app: AppHandle,
    req: downloader::DownloadRequest,
) -> Result<String, String> {
    let msg = downloader::download_web_video(&app, &req)?;
    show_toast(
        &app,
        ToolResult {
            ok: true,
            tool: format!("dl.{}", req.mode),
            message: msg.clone(),
            can_undo: false,
        },
    );
    Ok(msg)
}

#[tauri::command]
fn cancel_web_download() {
    downloader::cancel_web_download();
}

#[tauri::command]
fn pick_download_folder() -> Option<String> {
    downloader::pick_download_folder()
}

#[tauri::command]
fn get_default_download_dir() -> String {
    downloader::default_download_dir().to_string_lossy().to_string()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            close_ring,
            close_editor,
            close_float,
            close_eyedropper,
            pick_eyedropper_color,
            hide_toast,
            run_tool,
            detect_selection,
            pick_files,
            read_image_data_url,
            read_media_data_url,
            read_float_preview,
            rename_file,
            undo_file_op,
            save_image_base64,
            probe_video,
            run_video_compress,
            run_video_trim,
            run_video_split,
            probe_audio,
            run_audio_compress,
            run_audio_trim,
            run_audio_split,
            probe_pdf,
            run_pdf_sign,
            run_pdf_organize,
            run_pdf_protect,
            get_clipboard_state,
            copy_clip_item,
            toggle_clip_star,
            toggle_clip_pause,
            clear_clip_history,
            probe_web_video,
            download_web_video,
            cancel_web_download,
            pick_download_folder,
            get_default_download_dir
        ])
        .setup(|app| {
            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }
            WebviewWindowBuilder::new(app, "ring", WebviewUrl::App("index.html?window=ring".into()))
                .title("TavoRing")
                .inner_size(RING_W, RING_H)
                .decorations(false)
                .transparent(true)
                .always_on_top(true)
                .skip_taskbar(true)
                .resizable(false)
                .shadow(false)
                .visible(false)
                .focused(false)
                .build()?;

            WebviewWindowBuilder::new(
                app,
                "editor",
                WebviewUrl::App("index.html?window=editor".into()),
            )
            .title("TavoRing Editor")
            .inner_size(960.0, 660.0)
            .min_inner_size(760.0, 520.0)
            .decorations(false)
            .resizable(true)
            .visible(false)
            .build()?;

            WebviewWindowBuilder::new(
                app,
                "toast",
                WebviewUrl::App("index.html?window=toast".into()),
            )
            .title("TavoRing Toast")
            .inner_size(390.0, 76.0)
            .decorations(false)
            .transparent(true)
            .always_on_top(true)
            .skip_taskbar(true)
            .resizable(false)
            .shadow(false)
            .visible(false)
            .focused(false)
            .build()?;

            WebviewWindowBuilder::new(
                app,
                "float",
                WebviewUrl::App("index.html?window=float".into()),
            )
            .title("Pinned File")
            .inner_size(440.0, 380.0)
            .min_inner_size(280.0, 220.0)
            .decorations(false)
            .transparent(true)
            .always_on_top(true)
            .resizable(true)
            .visible(false)
            .build()?;

            WebviewWindowBuilder::new(
                app,
                "eyedropper",
                WebviewUrl::App("index.html?window=eyedropper".into()),
            )
            .title("Colour Picker")
            .inner_size(156.0, 48.0)
            .decorations(false)
            .transparent(true)
            .always_on_top(true)
            .skip_taskbar(true)
            .resizable(false)
            .shadow(false)
            .visible(false)
            .focused(false)
            .build()?;

            selection::warmup();
            bgremove::warmup();
            tools::start_clipboard_monitor();
            spawn_hook(app.handle().clone());
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while building tauri application");
}
