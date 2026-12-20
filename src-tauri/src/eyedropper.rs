//! Live native Colour Picker — ZERO fullscreen screenshot, ZERO screen freeze.
//! On Windows: uses Win32 `GetDC(NULL)` + `GetPixel` for microsecond live sampling,
//! `SetSystemCursor` (restored via `SPI_SETCURSORS`), `WH_MOUSE_LL` / `WH_KEYBOARD_LL`
//! to swallow the pick click or cancel on Esc/Right-Click, and moves a tiny 148x44
//! click-through `#HEX` badge beside the cursor.

use tauri::{AppHandle, Emitter, Manager, PhysicalPosition};

#[cfg(target_os = "windows")]
mod win {
    use super::*;
    use std::ffi::c_void;
    use std::ptr::null_mut;
    use std::sync::atomic::{AtomicBool, AtomicI32, AtomicU32, Ordering};

    type HWND = *mut c_void;
    type HDC = *mut c_void;
    type HHOOK = *mut c_void;
    type HINSTANCE = *mut c_void;
    type HICON = *mut c_void;
    type LRESULT = isize;
    type WPARAM = usize;
    type LPARAM = isize;
    type BOOL = i32;

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct POINT {
        x: i32,
        y: i32,
    }

    #[repr(C)]
    struct MSLLHOOKSTRUCT {
        pt: POINT,
        mouse_data: u32,
        flags: u32,
        time: u32,
        extra: usize,
    }

    #[repr(C)]
    struct KBDLLHOOKSTRUCT {
        vk_code: u32,
        scan_code: u32,
        flags: u32,
        time: u32,
        extra: usize,
    }

    #[repr(C)]
    struct MSG {
        hwnd: HWND,
        message: u32,
        w_param: WPARAM,
        l_param: LPARAM,
        time: u32,
        pt: POINT,
    }

    #[link(name = "user32")]
    unsafe extern "system" {
        fn GetDC(hwnd: HWND) -> HDC;
        fn ReleaseDC(hwnd: HWND, hdc: HDC) -> i32;
        fn GetCursorPos(lp_point: *mut POINT) -> BOOL;
        fn SetWindowsHookExW(
            id_hook: i32,
            lpfn: unsafe extern "system" fn(i32, WPARAM, LPARAM) -> LRESULT,
            hmod: HINSTANCE,
            thread_id: u32,
        ) -> HHOOK;
        fn UnhookWindowsHookEx(hhk: HHOOK) -> BOOL;
        fn CallNextHookEx(hhk: HHOOK, code: i32, w_param: WPARAM, l_param: LPARAM) -> LRESULT;
        fn GetMessageW(msg: *mut MSG, hwnd: HWND, min: u32, max: u32) -> BOOL;
        fn PostThreadMessageW(thread_id: u32, msg: u32, w: WPARAM, l: LPARAM) -> BOOL;
        fn LoadCursorW(hinst: HINSTANCE, name: *const u16) -> HICON;
        fn CopyIcon(hicon: HICON) -> HICON;
        fn SetSystemCursor(hcur: HICON, id: u32) -> BOOL;
        fn SystemParametersInfoW(action: u32, up: u32, pv: *mut c_void, win_ini: u32) -> BOOL;
    }

    #[link(name = "gdi32")]
    unsafe extern "system" {
        fn GetPixel(hdc: HDC, x: i32, y: i32) -> u32;
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetCurrentThreadId() -> u32;
    }

    const WH_MOUSE_LL: i32 = 14;
    const WH_KEYBOARD_LL: i32 = 13;
    const WM_MOUSEMOVE: usize = 0x0200;
    const WM_LBUTTONDOWN: usize = 0x0201;
    const WM_RBUTTONDOWN: usize = 0x0204;
    const WM_KEYDOWN: usize = 0x0100;
    const WM_QUIT: u32 = 0x0012;
    const VK_ESCAPE: u32 = 0x1B;
    const IDC_CROSS: usize = 32515;
    const OCR_NORMAL: u32 = 32512;
    const OCR_IBEAM: u32 = 32513;
    const OCR_HAND: u32 = 32649;
    const SPI_SETCURSORS: u32 = 0x0057;

    static ACTIVE: AtomicBool = AtomicBool::new(false);
    static PICKED: AtomicBool = AtomicBool::new(false);
    static CUR_X: AtomicI32 = AtomicI32::new(0);
    static CUR_Y: AtomicI32 = AtomicI32::new(0);
    static PICKED_RGB: AtomicU32 = AtomicU32::new(0);
    static HOOK_TID: AtomicU32 = AtomicU32::new(0);

    fn sample_rgb(x: i32, y: i32) -> u32 {
        unsafe {
            let hdc = GetDC(null_mut());
            if hdc.is_null() {
                return 0;
            }
            let c = GetPixel(hdc, x, y);
            ReleaseDC(null_mut(), hdc);
            c
        }
    }

    fn rgb_to_hex(colorref: u32) -> String {
        let r = colorref & 0xFF;
        let g = (colorref >> 8) & 0xFF;
        let b = (colorref >> 16) & 0xFF;
        format!("#{r:02X}{g:02X}{b:02X}")
    }

    fn set_crosshair_cursor() {
        unsafe {
            let base = LoadCursorW(null_mut(), IDC_CROSS as *const u16);
            if !base.is_null() {
                for id in [OCR_NORMAL, OCR_IBEAM, OCR_HAND] {
                    let copy = CopyIcon(base);
                    if !copy.is_null() {
                        SetSystemCursor(copy, id);
                    }
                }
            }
        }
    }

    fn restore_system_cursors() {
        unsafe {
            SystemParametersInfoW(SPI_SETCURSORS, 0, null_mut(), 0);
        }
    }

    unsafe extern "system" fn mouse_proc(code: i32, w_param: WPARAM, l_param: LPARAM) -> LRESULT {
        if code >= 0 && ACTIVE.load(Ordering::SeqCst) {
            let info = unsafe { &*(l_param as *const MSLLHOOKSTRUCT) };
            match w_param {
                WM_MOUSEMOVE => {
                    CUR_X.store(info.pt.x, Ordering::Relaxed);
                    CUR_Y.store(info.pt.y, Ordering::Relaxed);
                }
                WM_LBUTTONDOWN => {
                    let rgb = sample_rgb(info.pt.x, info.pt.y);
                    PICKED_RGB.store(rgb, Ordering::SeqCst);
                    PICKED.store(true, Ordering::SeqCst);
                    ACTIVE.store(false, Ordering::SeqCst);
                    let tid = HOOK_TID.load(Ordering::SeqCst);
                    if tid != 0 {
                        unsafe { PostThreadMessageW(tid, WM_QUIT, 0, 0) };
                    }
                    return 1; // Swallow click so nothing underneath activates
                }
                WM_RBUTTONDOWN => {
                    PICKED.store(false, Ordering::SeqCst);
                    ACTIVE.store(false, Ordering::SeqCst);
                    let tid = HOOK_TID.load(Ordering::SeqCst);
                    if tid != 0 {
                        unsafe { PostThreadMessageW(tid, WM_QUIT, 0, 0) };
                    }
                    return 1; // Swallow right-click
                }
                _ => {}
            }
        }
        unsafe { CallNextHookEx(null_mut(), code, w_param, l_param) }
    }

    unsafe extern "system" fn key_proc(code: i32, w_param: WPARAM, l_param: LPARAM) -> LRESULT {
        if code >= 0 && ACTIVE.load(Ordering::SeqCst) && w_param == WM_KEYDOWN {
            let info = unsafe { &*(l_param as *const KBDLLHOOKSTRUCT) };
            if info.vk_code == VK_ESCAPE {
                PICKED.store(false, Ordering::SeqCst);
                ACTIVE.store(false, Ordering::SeqCst);
                let tid = HOOK_TID.load(Ordering::SeqCst);
                if tid != 0 {
                    unsafe { PostThreadMessageW(tid, WM_QUIT, 0, 0) };
                }
                return 1;
            }
        }
        unsafe { CallNextHookEx(null_mut(), code, w_param, l_param) }
    }

    /// Runs the live picker session on a background thread; calls `on_pick(hex)` if user clicked.
    pub fn start<F>(app: AppHandle, on_pick: F)
    where
        F: FnOnce(String) + Send + 'static,
    {
        if ACTIVE.swap(true, Ordering::SeqCst) {
            return; // Already picking
        }
        PICKED.store(false, Ordering::SeqCst);

        // Seed initial cursor position
        let mut pt = POINT { x: 0, y: 0 };
        unsafe {
            GetCursorPos(&mut pt);
        }
        CUR_X.store(pt.x, Ordering::Relaxed);
        CUR_Y.store(pt.y, Ordering::Relaxed);

        // Show tiny click-through floating #HEX badge
        if let Some(w) = app.get_webview_window("eyedropper") {
            let _ = w.set_ignore_cursor_events(true);
            let _ = w.set_position(PhysicalPosition::new(pt.x + 22, pt.y + 22));
            let _ = w.show();
            let _ = w.set_always_on_top(true);
        }

        // 60fps badge follower & live pixel sampler thread
        let app_follow = app.clone();
        std::thread::spawn(move || {
            let mut last_hex = String::new();
            let mut last_x = i32::MIN;
            let mut last_y = i32::MIN;
            while ACTIVE.load(Ordering::SeqCst) {
                let x = CUR_X.load(Ordering::Relaxed);
                let y = CUR_Y.load(Ordering::Relaxed);
                let hex = rgb_to_hex(sample_rgb(x, y));
                if let Some(w) = app_follow.get_webview_window("eyedropper") {
                    if x != last_x || y != last_y {
                        last_x = x;
                        last_y = y;
                        let _ = w.set_position(PhysicalPosition::new(x + 22, y + 22));
                    }
                    if hex != last_hex {
                        last_hex = hex.clone();
                        let _ = w.emit("eyedropper:color", hex);
                    }
                }
                std::thread::sleep(std::time::Duration::from_millis(16));
            }
            if let Some(w) = app_follow.get_webview_window("eyedropper") {
                let _ = w.hide();
            }
        });

        // Hook thread: swaps cursor, intercepts click / Esc, restores cursor cleanly
        std::thread::spawn(move || {
            let tid = unsafe { GetCurrentThreadId() };
            HOOK_TID.store(tid, Ordering::SeqCst);
            set_crosshair_cursor();

            let h_mouse = unsafe { SetWindowsHookExW(WH_MOUSE_LL, mouse_proc, null_mut(), 0) };
            let h_key = unsafe { SetWindowsHookExW(WH_KEYBOARD_LL, key_proc, null_mut(), 0) };

            let mut msg = MSG {
                hwnd: null_mut(),
                message: 0,
                w_param: 0,
                l_param: 0,
                time: 0,
                pt: POINT { x: 0, y: 0 },
            };
            while ACTIVE.load(Ordering::SeqCst) {
                let r = unsafe { GetMessageW(&mut msg, null_mut(), 0, 0) };
                if r <= 0 {
                    break;
                }
            }

            if !h_mouse.is_null() {
                unsafe { UnhookWindowsHookEx(h_mouse) };
            }
            if !h_key.is_null() {
                unsafe { UnhookWindowsHookEx(h_key) };
            }
            restore_system_cursors();
            HOOK_TID.store(0, Ordering::SeqCst);
            ACTIVE.store(false, Ordering::SeqCst);

            if PICKED.load(Ordering::SeqCst) {
                let hex = rgb_to_hex(PICKED_RGB.load(Ordering::SeqCst));
                on_pick(hex);
            }
        });
    }
}

pub fn start<F>(app: AppHandle, on_pick: F)
where
    F: FnOnce(String) + Send + 'static,
{
    #[cfg(target_os = "windows")]
    win::start(app, on_pick);

    #[cfg(not(target_os = "windows"))]
    {
        let _ = (app, on_pick);
    }
}
