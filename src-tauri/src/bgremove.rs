use serde::{Deserialize, Serialize};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::{Mutex, OnceLock};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

const ISNET_URL: &str =
    "https://github.com/danielgatis/rembg/releases/download/v0.0.0/isnet-general-use.onnx";

/// Lean, zero-bloat ONNX Runtime + IS-Net (1024x1024 DIS5K) worker.
/// Imports ONLY onnxruntime, numpy, PIL (~0.4s startup, no numba/scipy/rembg overhead).
const WORKER_SCRIPT: &str = r#"import json, sys, os
import numpy as np
import onnxruntime as ort
from PIL import Image, ImageOps, ImageFilter

MODEL_PATH = sys.argv[1]
opts = ort.SessionOptions()
opts.intra_op_num_threads = max(2, min(8, os.cpu_count() or 4))
opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL

providers = ort.get_available_providers()
chosen = [p for p in ("DmlExecutionProvider", "CUDAExecutionProvider", "CoreMLExecutionProvider", "CPUExecutionProvider") if p in providers] or ["CPUExecutionProvider"]
sess = ort.InferenceSession(MODEL_PATH, sess_options=opts, providers=chosen)
in_name = sess.get_inputs()[0].name

def remove_bg(src, dst):
    with Image.open(src) as orig:
        im = ImageOps.exif_transpose(orig).convert("RGBA")
        w, h = im.size
        rgb = im.convert("RGB").resize((1024, 1024), Image.Resampling.BILINEAR)
        arr = np.asarray(rgb, dtype=np.float32) / 255.0
        arr = (arr - 0.5) / 1.0
        inp = np.transpose(arr, (2, 0, 1))[None, :, :, :]

        out = sess.run(None, {in_name: inp})[0]
        pred = out[0, 0, :, :]
        pmin, pmax = float(pred.min()), float(pred.max())
        if pmax > pmin:
            pred = (pred - pmin) / (pmax - pmin)
        else:
            pred = np.zeros_like(pred)

        # Clean alpha ramp: removes faint fog while keeping smooth anti-aliased hair/edges
        alpha = np.clip((pred - 0.04) / 0.92, 0.0, 1.0)
        mask = Image.fromarray((alpha * 255.0).astype(np.uint8), mode="L")
        mask = mask.resize((w, h), Image.Resampling.LANCZOS)
        # Subtle 0.6px edge polish to eliminate jaggedness
        mask = mask.filter(ImageFilter.GaussianBlur(radius=0.6))

        # Fast RGB color decontamination on semi-transparent edge pixels
        rgba = np.asarray(im, dtype=np.uint8).copy()
        a_u8 = np.asarray(mask, dtype=np.uint8)
        rgba[:, :, 3] = a_u8
        # Zero out fully transparent pixels for smaller crisp PNGs
        rgba[a_u8 == 0, :3] = 0
        Image.fromarray(rgba, mode="RGBA").save(dst, "PNG", optimize=True)

sys.stdout.write(json.dumps({"ready": True, "providers": chosen}) + "\n")
sys.stdout.flush()

for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    try:
        req = json.loads(line)
        if req.get("ping"):
            sys.stdout.write(json.dumps({"ok": True}) + "\n")
            sys.stdout.flush()
            continue
        remove_bg(req["src"], req["dst"])
        sys.stdout.write(json.dumps({"ok": True}) + "\n")
    except Exception as e:
        sys.stdout.write(json.dumps({"ok": False, "err": str(e)}) + "\n")
    sys.stdout.flush()
"#;

#[derive(Serialize)]
struct BgReq<'a> {
    src: &'a str,
    dst: &'a str,
}

#[derive(Deserialize)]
struct BgResp {
    ok: Option<bool>,
    err: Option<String>,
}

struct BgWorker {
    _child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
}

static WORKER: OnceLock<Mutex<Option<BgWorker>>> = OnceLock::new();

fn worker_slot() -> &'static Mutex<Option<BgWorker>> {
    WORKER.get_or_init(|| Mutex::new(None))
}

fn ring_data_dir() -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        if let Ok(appdata) = std::env::var("APPDATA") {
            return PathBuf::from(appdata).join("Ring");
        }
    }
    let home = std::env::var("HOME")
        .or_else(|_| std::env::var("USERPROFILE"))
        .unwrap_or_else(|_| ".".into());
    PathBuf::from(home).join(".ring")
}

fn venv_python() -> PathBuf {
    let dir = ring_data_dir().join("bg-venv");
    #[cfg(target_os = "windows")]
    {
        dir.join("Scripts").join("python.exe")
    }
    #[cfg(not(target_os = "windows"))]
    {
        dir.join("bin").join("python")
    }
}

fn model_path() -> PathBuf {
    ring_data_dir().join("models").join("isnet-general-use.onnx")
}

fn ensure_model() -> Result<PathBuf, String> {
    let dst = model_path();
    if dst.exists() && std::fs::metadata(&dst).map(|m| m.len() > 50_000_000).unwrap_or(false) {
        return Ok(dst);
    }
    if let Some(parent) = dst.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let mut cmd = Command::new(if cfg!(target_os = "windows") { "curl.exe" } else { "curl" });
    cmd.args(["-L", "--fail", "--silent", "--show-error", "-o"])
        .arg(&dst)
        .arg(ISNET_URL);
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let st = cmd
        .status()
        .map_err(|e| format!("Failed to download IS-Net ONNX model: {e}"))?;
    if st.success() && dst.exists() {
        Ok(dst)
    } else {
        Err("Failed to download AI background model (isnet-general-use.onnx)".into())
    }
}

fn ensure_venv_python() -> Result<PathBuf, String> {
    let py = venv_python();
    if py.exists() {
        return Ok(py);
    }
    let venv_dir = ring_data_dir().join("bg-venv");
    let _ = std::fs::create_dir_all(ring_data_dir());
    let base_py = if cfg!(target_os = "windows") { "python" } else { "python3" };

    let mut mk = Command::new(base_py);
    mk.args(["-m", "venv", &venv_dir.to_string_lossy()]);
    #[cfg(target_os = "windows")]
    mk.creation_flags(CREATE_NO_WINDOW);
    let st = mk.status().map_err(|e| format!("Python not found: {e}"))?;
    if !st.success() {
        return Err("Failed to create AI background remover venv".into());
    }

    let pip = if cfg!(target_os = "windows") {
        venv_dir.join("Scripts").join("pip.exe")
    } else {
        venv_dir.join("bin").join("pip")
    };
    let mut inst = Command::new(&pip);
    inst.args(["install", "onnxruntime", "pillow", "numpy"]);
    #[cfg(target_os = "windows")]
    inst.creation_flags(CREATE_NO_WINDOW);
    let st2 = inst.status().map_err(|e| format!("Failed to install onnxruntime: {e}"))?;
    if !st2.success() || !py.exists() {
        return Err("Failed to install onnxruntime + pillow + numpy".into());
    }
    Ok(py)
}

fn spawn_worker() -> Result<BgWorker, String> {
    let py = ensure_venv_python()?;
    let model = ensure_model()?;
    let script_path = ring_data_dir().join("bg-worker-onnx.py");
    let _ = std::fs::create_dir_all(ring_data_dir());
    std::fs::write(&script_path, WORKER_SCRIPT).map_err(|e| e.to_string())?;

    let mut cmd = Command::new(&py);
    cmd.arg(&script_path)
        .arg(&model)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let mut child = cmd.spawn().map_err(|e| format!("Failed to start AI BG worker: {e}"))?;
    let stdin = child.stdin.take().ok_or("Failed to open worker stdin")?;
    let mut stdout = BufReader::new(child.stdout.take().ok_or("Failed to open worker stdout")?);

    let mut line = String::new();
    stdout
        .read_line(&mut line)
        .map_err(|e| format!("AI BG worker failed to initialize: {e}"))?;
    if !line.contains("ready") {
        return Err("AI BG worker exited unexpectedly during startup".into());
    }

    Ok(BgWorker {
        _child: child,
        stdin,
        stdout,
    })
}

/// Pre-warms the ONNX Runtime IS-Net worker in the background on app launch.
pub fn warmup() {
    std::thread::spawn(|| {
        if venv_python().exists() && model_path().exists() {
            if let Ok(mut guard) = worker_slot().lock() {
                if guard.is_none() {
                    if let Ok(w) = spawn_worker() {
                        *guard = Some(w);
                    }
                }
            }
        }
    });
}

/// Runs IS-Net (1024x1024 DIS5K) via the warm pure-ONNX Runtime worker.
pub fn remove_background_ai(src: &Path, dst: &Path) -> Result<(), String> {
    let mut guard = worker_slot()
        .lock()
        .map_err(|_| "BG worker lock poisoned".to_string())?;

    let req = serde_json::to_string(&BgReq {
        src: &src.to_string_lossy(),
        dst: &dst.to_string_lossy(),
    })
    .map_err(|e| e.to_string())?;

    for attempt in 0..2 {
        if guard.is_none() {
            *guard = Some(spawn_worker()?);
        }
        let w = guard.as_mut().unwrap();
        let write_ok = writeln!(w.stdin, "{req}").and_then(|_| w.stdin.flush()).is_ok();
        let mut resp_line = String::new();
        let read_ok = write_ok && w.stdout.read_line(&mut resp_line).map(|n| n > 0).unwrap_or(false);

        if !read_ok {
            *guard = None;
            if attempt == 0 {
                continue;
            }
            return Err("AI background remover worker crashed".into());
        }

        let resp: BgResp = serde_json::from_str(resp_line.trim())
            .map_err(|e| format!("Invalid AI BG worker response: {e}"))?;
        if resp.ok == Some(true) {
            return Ok(());
        }
        return Err(resp.err.unwrap_or_else(|| "AI background removal failed".into()));
    }

    Err("AI background removal failed".into())
}
