use base64::{engine::general_purpose::STANDARD as B64, Engine};
use image::codecs::jpeg::JpegEncoder;
use lopdf::{dictionary, Document, Object, ObjectId, Stream};
use serde::Serialize;
use std::collections::BTreeMap;
use std::fs::File;
use std::io::{BufWriter, Cursor, Read, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use zip::write::SimpleFileOptions;
use zip::{ZipArchive, ZipWriter};

static KEEP_AWAKE: AtomicBool = AtomicBool::new(false);

struct FileOp {
    is_move: bool,
    pairs: Vec<(PathBuf, PathBuf)>,
}

static UNDO_STACK: OnceLock<Mutex<Vec<FileOp>>> = OnceLock::new();

fn undo_stack() -> &'static Mutex<Vec<FileOp>> {
    UNDO_STACK.get_or_init(|| Mutex::new(Vec::new()))
}

fn human(n: u64) -> String {
    let n = n as f64;
    if n >= 1_048_576.0 {
        format!("{:.1} MB", n / 1_048_576.0)
    } else {
        format!("{:.0} KB", (n / 1024.0).max(1.0))
    }
}

/// `dir/stem suffix.ext`, adding " 2", " 3"... if it already exists. Never overwrites.
pub fn out_path(src: &Path, suffix: &str, ext: &str) -> PathBuf {
    let dir = src.parent().unwrap_or_else(|| Path::new("."));
    let stem = src
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "file".into());
    let mut p = dir.join(format!("{stem}{suffix}.{ext}"));
    let mut n = 2;
    while p.exists() {
        p = dir.join(format!("{stem}{suffix} {n}.{ext}"));
        n += 1;
    }
    p
}

fn ext_of(p: &Path) -> String {
    p.extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default()
}

fn hidden_cmd(program: &str) -> Command {
    let mut cmd = Command::new(program);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    cmd
}

fn run_ffmpeg(args: &[&str]) -> Result<(), String> {
    let out = hidden_cmd("ffmpeg")
        .arg("-y")
        .args(args)
        .output()
        .map_err(|_| "ffmpeg not found on PATH — install ffmpeg to process video/audio".to_string())?;
    if out.status.success() {
        Ok(())
    } else {
        let err = String::from_utf8_lossy(&out.stderr);
        let tail = err.lines().rev().take(2).collect::<Vec<_>>().join(" ");
        Err(format!("ffmpeg failed: {tail}"))
    }
}

// ---------------------------------------------------------------------------
// PHOTO TOOLS
// ---------------------------------------------------------------------------

fn open_image(p: &Path) -> Result<image::DynamicImage, String> {
    let e = ext_of(p);
    if e == "heic" || e == "heif" {
        return Err("HEIC isn't supported yet on Windows — try PNG, JPG or WebP".into());
    }
    image::open(p).map_err(|e| format!("Couldn't read {}: {e}", p.display()))
}

fn compress_image(path: &str, quality: u8) -> Result<String, String> {
    let src = Path::new(path);
    let before = std::fs::metadata(src).map_err(|e| e.to_string())?.len();
    let img = open_image(src)?.to_rgb8();
    let out = out_path(src, " compressed", "jpg");
    let file = File::create(&out).map_err(|e| e.to_string())?;
    JpegEncoder::new_with_quality(BufWriter::new(file), quality)
        .encode_image(&img)
        .map_err(|e| e.to_string())?;
    let after = std::fs::metadata(&out).map_err(|e| e.to_string())?.len();
    Ok(format!(
        "{} → {} ({})",
        human(before),
        human(after),
        out.file_name().unwrap_or_default().to_string_lossy()
    ))
}

fn convert_image_to(path: &str, target: &str) -> Result<String, String> {
    let src = Path::new(path);
    let target = if target.is_empty() {
        match ext_of(src).as_str() {
            "png" => "jpg",
            "jpg" | "jpeg" => "png",
            _ => "jpg",
        }
    } else {
        target
    };
    if target == "pdf" {
        return image_to_pdf(path);
    }
    let img = open_image(src)?;
    let out = out_path(src, "", target);
    if target == "jpg" {
        let file = File::create(&out).map_err(|e| e.to_string())?;
        JpegEncoder::new_with_quality(BufWriter::new(file), 92)
            .encode_image(&img.to_rgb8())
            .map_err(|e| e.to_string())?;
    } else {
        img.save(&out).map_err(|e| e.to_string())?;
    }
    Ok(format!(
        "Saved {}",
        out.file_name().unwrap_or_default().to_string_lossy()
    ))
}

/// Offline SOTA AI background removal using BiRefNet (`birefnet-general-lite`) + alpha matting
/// via a warm local ONNX Runtime worker (handles hair, products, people, and complex scenes).
fn remove_bg_image(path: &str) -> Result<String, String> {
    let src = Path::new(path);
    if !src.exists() {
        return Err("Source image not found".into());
    }
    let out = out_path(src, " nobg", "png");
    crate::bgremove::remove_background_ai(src, &out)?;
    Ok(format!(
        "Removed background → {}",
        out.file_name().unwrap_or_default().to_string_lossy()
    ))
}

/// Share Safely: re-encodes image without EXIF/GPS/camera metadata.
fn share_safely_image(path: &str) -> Result<String, String> {
    let src = Path::new(path);
    let img = open_image(src)?;
    let is_png = ext_of(src) == "png";
    let ext = if is_png { "png" } else { "jpg" };
    let out = out_path(src, " safe", ext);
    if is_png {
        img.save(&out).map_err(|e| e.to_string())?;
    } else {
        let file = File::create(&out).map_err(|e| e.to_string())?;
        JpegEncoder::new_with_quality(BufWriter::new(file), 92)
            .encode_image(&img.to_rgb8())
            .map_err(|e| e.to_string())?;
    }
    Ok(format!(
        "Metadata stripped → {}",
        out.file_name().unwrap_or_default().to_string_lossy()
    ))
}

fn resize_half_image(path: &str) -> Result<String, String> {
    let src = Path::new(path);
    let img = open_image(src)?;
    let nw = (img.width() / 2).max(1);
    let nh = (img.height() / 2).max(1);
    let resized = img.resize(nw, nh, image::imageops::FilterType::Lanczos3);
    let ext = if ext_of(src) == "png" { "png" } else { "jpg" };
    let out = out_path(src, " 50%", ext);
    if ext == "jpg" {
        let file = File::create(&out).map_err(|e| e.to_string())?;
        JpegEncoder::new_with_quality(BufWriter::new(file), 90)
            .encode_image(&resized.to_rgb8())
            .map_err(|e| e.to_string())?;
    } else {
        resized.save(&out).map_err(|e| e.to_string())?;
    }
    Ok(format!(
        "{nw}×{nh} → {}",
        out.file_name().unwrap_or_default().to_string_lossy()
    ))
}

fn rotate90_image(path: &str) -> Result<String, String> {
    let src = Path::new(path);
    let rot = open_image(src)?.rotate90();
    let ext = if ext_of(src) == "png" { "png" } else { "jpg" };
    let out = out_path(src, " rotated", ext);
    rot.save(&out).map_err(|e| e.to_string())?;
    Ok(format!("Saved {}", out.file_name().unwrap_or_default().to_string_lossy()))
}

fn grayscale_image(path: &str) -> Result<String, String> {
    let src = Path::new(path);
    let gray = open_image(src)?.grayscale();
    let ext = if ext_of(src) == "png" { "png" } else { "jpg" };
    let out = out_path(src, " bw", ext);
    gray.save(&out).map_err(|e| e.to_string())?;
    Ok(format!("Saved {}", out.file_name().unwrap_or_default().to_string_lossy()))
}

fn image_to_pdf(path: &str) -> Result<String, String> {
    let src = Path::new(path);
    let img = open_image(src)?.to_rgb8();
    let (w, h) = img.dimensions();
    let mut jpeg = Vec::new();
    JpegEncoder::new_with_quality(Cursor::new(&mut jpeg), 90)
        .encode_image(&img)
        .map_err(|e| e.to_string())?;

    let mut doc = Document::with_version("1.5");
    let pages_id = doc.new_object_id();
    let img_id = doc.add_object(Stream::new(
        dictionary! {
            "Type" => "XObject",
            "Subtype" => "Image",
            "Width" => w as i64,
            "Height" => h as i64,
            "ColorSpace" => "DeviceRGB",
            "BitsPerComponent" => 8,
            "Filter" => "DCTDecode",
        },
        jpeg,
    ));
    let resources_id = doc.add_object(dictionary! {
        "XObject" => dictionary! { "Im0" => img_id },
    });
    let content = format!("q {w} 0 0 {h} 0 0 cm /Im0 Do Q");
    let content_id = doc.add_object(Stream::new(dictionary! {}, content.into_bytes()));
    let page_id = doc.add_object(dictionary! {
        "Type" => "Page",
        "Parent" => pages_id,
        "MediaBox" => vec![0.into(), 0.into(), (w as i64).into(), (h as i64).into()],
        "Resources" => resources_id,
        "Contents" => content_id,
    });
    doc.objects.insert(
        pages_id,
        Object::Dictionary(dictionary! {
            "Type" => "Pages",
            "Kids" => vec![page_id.into()],
            "Count" => 1,
        }),
    );
    let catalog_id = doc.add_object(dictionary! {
        "Type" => "Catalog",
        "Pages" => pages_id,
    });
    doc.trailer.set("Root", catalog_id);

    let out = out_path(src, "", "pdf");
    doc.save(&out).map_err(|e| e.to_string())?;
    Ok(format!(
        "Saved {}",
        out.file_name().unwrap_or_default().to_string_lossy()
    ))
}

// ---------------------------------------------------------------------------
// VIDEO & AUDIO TOOLS (via local ffmpeg)
// ---------------------------------------------------------------------------

#[derive(Serialize, Clone)]
pub struct VideoMeta {
    pub name: String,
    pub size: u64,
    pub width: u32,
    pub height: u32,
    pub duration: f64,
    pub thumb: String,
    pub frames: Vec<String>,
    pub peaks: Vec<f32>,
}

pub fn probe_video(path: &str) -> Result<VideoMeta, String> {
    let src = Path::new(path);
    let size = std::fs::metadata(src).map_err(|e| e.to_string())?.len();
    let name = src
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "video".into());

    let out = hidden_cmd("ffprobe")
        .args([
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_entries",
            "stream=width,height:format=duration",
            "-of",
            "default=noprint_wrappers=1",
            path,
        ])
        .output()
        .map_err(|_| "ffprobe not found on PATH".to_string())?;
    let text = String::from_utf8_lossy(&out.stdout);
    let mut width = 1920u32;
    let mut height = 1080u32;
    let mut duration = 10.0f64;
    for line in text.lines() {
        if let Some(v) = line.strip_prefix("width=") {
            width = v.trim().parse().unwrap_or(width);
        } else if let Some(v) = line.strip_prefix("height=") {
            height = v.trim().parse().unwrap_or(height);
        } else if let Some(v) = line.strip_prefix("duration=") {
            duration = v.trim().parse().unwrap_or(duration);
        }
    }
    let duration = duration.max(0.5);

    // Extract 8 evenly spaced filmstrip frames in one ffmpeg pass
    let frame_dir = std::env::temp_dir().join("ring_vid_frames");
    let _ = std::fs::remove_dir_all(&frame_dir);
    let _ = std::fs::create_dir_all(&frame_dir);
    let pattern = frame_dir.join("f_%02d.jpg").to_string_lossy().to_string();
    let fps_expr = format!("fps={:.4},scale=220:-1", 8.0 / duration);
    let _ = run_ffmpeg(&[
        "-i", path, "-vf", &fps_expr, "-frames:v", "8", "-q:v", "5", &pattern,
    ]);

    let mut frames = Vec::new();
    for i in 1..=8 {
        let p = frame_dir.join(format!("f_{i:02}.jpg"));
        if let Ok(b) = std::fs::read(&p) {
            frames.push(format!("data:image/jpeg;base64,{}", B64.encode(b)));
        }
    }
    let _ = std::fs::remove_dir_all(&frame_dir);
    let thumb = frames.first().cloned().unwrap_or_default();

    // Extract 64 normalized audio waveform peaks via raw 4kHz mono PCM pipe
    let peaks = extract_waveform_peaks(path, 64);

    Ok(VideoMeta {
        name,
        size,
        width,
        height,
        duration,
        thumb,
        frames,
        peaks,
    })
}

fn extract_waveform_peaks(path: &str, bars: usize) -> Vec<f32> {
    let out = hidden_cmd("ffmpeg")
        .args([
            "-v", "error", "-i", path, "-vn", "-ac", "1", "-ar", "4000", "-f", "s16le", "pipe:1",
        ])
        .output();
    let Ok(o) = out else {
        return vec![0.25; bars];
    };
    let bytes = o.stdout;
    let total_samples = bytes.len() / 2;
    if total_samples < bars {
        return vec![0.2; bars];
    }
    let chunk = total_samples / bars;
    let mut raw = Vec::with_capacity(bars);
    let mut max_v = 0.001_f32;
    for b in 0..bars {
        let start = b * chunk;
        let end = ((b + 1) * chunk).min(total_samples);
        let mut sum = 0.0_f64;
        for i in start..end {
            let s = i16::from_le_bytes([bytes[i * 2], bytes[i * 2 + 1]]) as f64 / 32768.0;
            sum += s * s;
        }
        let rms = (sum / (end - start).max(1) as f64).sqrt() as f32;
        if rms > max_v {
            max_v = rms;
        }
        raw.push(rms);
    }
    raw.into_iter()
        .map(|v| (v / max_v).clamp(0.12, 1.0))
        .collect()
}

pub fn split_video_at(path: &str, split_sec: f64) -> Result<String, String> {
    let split_s = format!("{split_sec:.2}");
    let src = Path::new(path);
    let p1 = out_path(src, " part1", "mp4");
    let p2 = out_path(src, " part2", "mp4");
    let p1_s = p1.to_string_lossy().to_string();
    let p2_s = p2.to_string_lossy().to_string();
    run_ffmpeg(&[
        "-i", path, "-t", &split_s, "-vcodec", "libx264", "-preset", "veryfast", "-acodec", "aac",
        &p1_s,
    ])?;
    run_ffmpeg(&[
        "-ss", &split_s, "-i", path, "-vcodec", "libx264", "-preset", "veryfast", "-acodec",
        "aac", &p2_s,
    ])?;
    Ok(format!("Split at {split_sec:.1}s → part1 & part2"))
}

pub fn compress_video_custom(
    path: &str,
    max_height: u32,
    crf: u8,
    hevc: bool,
) -> Result<String, String> {
    let src = Path::new(path);
    let before = std::fs::metadata(src).map_err(|e| e.to_string())?.len();
    let out = out_path(src, " compressed", "mp4");
    let out_s = out.to_string_lossy().to_string();
    let codec = if hevc { "libx265" } else { "libx264" };
    let crf_s = crf.to_string();
    let scale = if max_height > 0 {
        format!("scale=-2:'min({max_height},ih)'")
    } else {
        "scale=trunc(iw/2)*2:trunc(ih/2)*2".into()
    };
    run_ffmpeg(&[
        "-i", path, "-vf", &scale, "-vcodec", codec, "-crf", &crf_s, "-preset", "veryfast",
        "-acodec", "aac", "-b:a", "128k", &out_s,
    ])?;
    let after = std::fs::metadata(&out).map_err(|e| e.to_string())?.len();
    Ok(format!(
        "{} → {} ({})",
        human(before),
        human(after),
        out.file_name().unwrap_or_default().to_string_lossy()
    ))
}

pub fn trim_video_range(path: &str, start_sec: f64, end_sec: f64) -> Result<String, String> {
    if end_sec <= start_sec + 0.1 {
        return Err("End time must be after start time".into());
    }
    let src = Path::new(path);
    let out = out_path(src, " trim", "mp4");
    let out_s = out.to_string_lossy().to_string();
    let ss = format!("{start_sec:.2}");
    let dur = format!("{:.2}", end_sec - start_sec);
    run_ffmpeg(&[
        "-ss", &ss, "-i", path, "-t", &dur, "-vcodec", "libx264", "-preset", "veryfast",
        "-acodec", "aac", &out_s,
    ])?;
    Ok(format!(
        "Trimmed ({:.1}s) → {}",
        end_sec - start_sec,
        out.file_name().unwrap_or_default().to_string_lossy()
    ))
}

fn convert_video_to(path: &str, ext: &str) -> Result<String, String> {
    let src = Path::new(path);
    let out = out_path(src, "", ext);
    let out_s = out.to_string_lossy().to_string();
    run_ffmpeg(&[
        "-i", path, "-vcodec", "libx264", "-preset", "veryfast", "-acodec", "aac", &out_s,
    ])?;
    Ok(format!(
        "Saved {}",
        out.file_name().unwrap_or_default().to_string_lossy()
    ))
}

fn extract_audio_to(path: &str, ext: &str) -> Result<String, String> {
    let src = Path::new(path);
    let out = out_path(src, "", ext);
    let out_s = out.to_string_lossy().to_string();
    if ext == "wav" {
        run_ffmpeg(&["-i", path, "-vn", &out_s])?;
    } else {
        run_ffmpeg(&["-i", path, "-vn", "-c:a", "aac", "-b:a", "192k", &out_s])?;
    }
    Ok(format!(
        "Saved {}",
        out.file_name().unwrap_or_default().to_string_lossy()
    ))
}

fn speed_video_factor(path: &str, factor: f64, tag: &str) -> Result<String, String> {
    let src = Path::new(path);
    let out = out_path(src, &format!(" {tag}"), "mp4");
    let out_s = out.to_string_lossy().to_string();
    let pts = 1.0 / factor;
    let vf_af = format!("[0:v]setpts={pts:.4}*PTS[v];[0:a]atempo={factor:.2}[a]");
    let vf_only = format!("setpts={pts:.4}*PTS");
    run_ffmpeg(&[
        "-i", path, "-filter_complex", &vf_af, "-map", "[v]", "-map", "[a]", &out_s,
    ])
    .or_else(|_| run_ffmpeg(&["-i", path, "-vf", &vf_only, "-an", &out_s]))?;
    Ok(format!(
        "Saved {}",
        out.file_name().unwrap_or_default().to_string_lossy()
    ))
}

fn mute_video(path: &str) -> Result<String, String> {
    let src = Path::new(path);
    let out = out_path(src, " muted", "mp4");
    let out_s = out.to_string_lossy().to_string();
    run_ffmpeg(&["-i", path, "-c:v", "copy", "-an", &out_s])?;
    Ok(format!(
        "Removed sound → {}",
        out.file_name().unwrap_or_default().to_string_lossy()
    ))
}

fn crop_video_ratio(path: &str, w_r: u32, h_r: u32, tag: &str) -> Result<String, String> {
    let src = Path::new(path);
    let out = out_path(src, &format!(" {tag}"), "mp4");
    let out_s = out.to_string_lossy().to_string();
    // Centered aspect-ratio crop that preserves maximum resolution and stays divisible by 2
    let expr = format!(
        "crop=w='trunc(min(iw,ih*{w_r}/{h_r})/2)*2':h='trunc(min(ih,iw*{h_r}/{w_r})/2)*2'"
    );
    run_ffmpeg(&[
        "-i", path, "-vf", &expr, "-vcodec", "libx264", "-preset", "veryfast", "-acodec", "copy",
        &out_s,
    ])?;
    Ok(format!(
        "Cropped ({tag}) → {}",
        out.file_name().unwrap_or_default().to_string_lossy()
    ))
}

fn split_video_half(path: &str) -> Result<String, String> {
    let meta = probe_video(path)?;
    let mid = meta.duration / 2.0;
    let mid_s = format!("{mid:.2}");
    let src = Path::new(path);
    let p1 = out_path(src, " part1", "mp4");
    let p2 = out_path(src, " part2", "mp4");
    let p1_s = p1.to_string_lossy().to_string();
    let p2_s = p2.to_string_lossy().to_string();
    run_ffmpeg(&["-i", path, "-t", &mid_s, "-c", "copy", &p1_s])?;
    run_ffmpeg(&["-ss", &mid_s, "-i", path, "-c", "copy", &p2_s])?;
    Ok(format!(
        "Split at {:.1}s → part1 & part2",
        mid
    ))
}

fn compress_video(path: &str) -> Result<String, String> {
    compress_video_custom(path, 0, 28, false)
}

fn video_to_gif(path: &str) -> Result<String, String> {
    let src = Path::new(path);
    let out = out_path(src, "", "gif");
    let out_s = out.to_string_lossy().to_string();
    run_ffmpeg(&[
        "-t", "10", "-i", path,
        "-vf", "fps=12,scale=640:-1:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse",
        &out_s,
    ])?;
    Ok(format!("Saved {}", out.file_name().unwrap_or_default().to_string_lossy()))
}

fn trim_video(path: &str) -> Result<String, String> {
    let src = Path::new(path);
    let out = out_path(src, " trim", "mp4");
    let out_s = out.to_string_lossy().to_string();
    run_ffmpeg(&["-i", path, "-t", "10", "-c", "copy", &out_s])?;
    Ok(format!("Trimmed first 10s → {}", out.file_name().unwrap_or_default().to_string_lossy()))
}

fn extract_frame(path: &str) -> Result<String, String> {
    let src = Path::new(path);
    let out = out_path(src, " frame", "jpg");
    let out_s = out.to_string_lossy().to_string();
    run_ffmpeg(&["-ss", "00:00:01", "-i", path, "-frames:v", "1", "-q:v", "2", &out_s])
        .or_else(|_| run_ffmpeg(&["-i", path, "-frames:v", "1", "-q:v", "2", &out_s]))?;
    Ok(format!("Saved {}", out.file_name().unwrap_or_default().to_string_lossy()))
}

fn join_media(paths: &[String], ext: &str) -> Result<String, String> {
    if paths.len() < 2 {
        return Err("Select 2 or more files to join".into());
    }
    let list_path = std::env::temp_dir().join("ring_concat.txt");
    let mut f = File::create(&list_path).map_err(|e| e.to_string())?;
    for p in paths {
        let escaped = p.replace('\'', "'\\''");
        writeln!(f, "file '{escaped}'").map_err(|e| e.to_string())?;
    }
    let out = out_path(Path::new(&paths[0]), " joined", ext);
    let list_s = list_path.to_string_lossy().to_string();
    let out_s = out.to_string_lossy().to_string();
    run_ffmpeg(&["-f", "concat", "-safe", "0", "-i", &list_s, "-c", "copy", &out_s])?;
    let _ = std::fs::remove_file(list_path);
    Ok(format!(
        "{} files → {}",
        paths.len(),
        out.file_name().unwrap_or_default().to_string_lossy()
    ))
}

#[derive(Serialize, Clone)]
pub struct AudioMeta {
    pub name: String,
    pub size: u64,
    pub duration: f64,
    pub peaks: Vec<f32>,
}

pub fn probe_audio(path: &str) -> Result<AudioMeta, String> {
    let src = Path::new(path);
    let size = std::fs::metadata(src).map_err(|e| e.to_string())?.len();
    let name = src
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "audio".into());

    let out = hidden_cmd("ffprobe")
        .args([
            "-v", "error", "-show_entries", "format=duration", "-of",
            "default=noprint_wrappers=1:nokey=1", path,
        ])
        .output()
        .map_err(|_| "ffprobe not found on PATH".to_string())?;
    let duration = String::from_utf8_lossy(&out.stdout)
        .trim()
        .parse::<f64>()
        .unwrap_or(10.0)
        .max(0.5);
    let peaks = extract_waveform_peaks(path, 64);

    Ok(AudioMeta {
        name,
        size,
        duration,
        peaks,
    })
}

fn convert_audio_to(path: &str, ext: &str) -> Result<String, String> {
    let src = Path::new(path);
    let target = if ext.is_empty() {
        if ext_of(src) == "m4a" { "wav" } else { "m4a" }
    } else {
        ext
    };
    let out = out_path(src, "", target);
    let out_s = out.to_string_lossy().to_string();
    match target {
        "m4a" => run_ffmpeg(&["-i", path, "-vn", "-c:a", "aac", "-b:a", "192k", &out_s])?,
        "mp3" => run_ffmpeg(&["-i", path, "-vn", "-c:a", "libmp3lame", "-q:a", "2", &out_s])?,
        "flac" => run_ffmpeg(&["-i", path, "-vn", "-c:a", "flac", &out_s])?,
        "aiff" => run_ffmpeg(&["-i", path, "-vn", "-f", "aiff", &out_s])?,
        _ => run_ffmpeg(&["-i", path, "-vn", &out_s])?,
    }
    Ok(format!(
        "Saved {}",
        out.file_name().unwrap_or_default().to_string_lossy()
    ))
}

pub fn compress_audio_bitrate(path: &str, kbps: u32) -> Result<String, String> {
    let src = Path::new(path);
    let before = std::fs::metadata(src).map_err(|e| e.to_string())?.len();
    let out = out_path(src, " compressed", "m4a");
    let out_s = out.to_string_lossy().to_string();
    let br = format!("{kbps}k");
    run_ffmpeg(&["-i", path, "-vn", "-c:a", "aac", "-b:a", &br, &out_s])?;
    let after = std::fs::metadata(&out).map_err(|e| e.to_string())?.len();
    Ok(format!(
        "{} → {} ({})",
        human(before),
        human(after),
        out.file_name().unwrap_or_default().to_string_lossy()
    ))
}

pub fn trim_audio_range(path: &str, start_sec: f64, end_sec: f64) -> Result<String, String> {
    if end_sec <= start_sec + 0.1 {
        return Err("End time must be after start time".into());
    }
    let src = Path::new(path);
    let out = out_path(src, " trim", "m4a");
    let out_s = out.to_string_lossy().to_string();
    let ss = format!("{start_sec:.2}");
    let dur = format!("{:.2}", end_sec - start_sec);
    run_ffmpeg(&[
        "-ss", &ss, "-i", path, "-t", &dur, "-vn", "-c:a", "aac", "-b:a", "192k", &out_s,
    ])?;
    Ok(format!(
        "Trimmed ({:.1}s) → {}",
        end_sec - start_sec,
        out.file_name().unwrap_or_default().to_string_lossy()
    ))
}

pub fn split_audio_at(path: &str, split_sec: f64) -> Result<String, String> {
    let split_s = format!("{split_sec:.2}");
    let src = Path::new(path);
    let p1 = out_path(src, " part1", "m4a");
    let p2 = out_path(src, " part2", "m4a");
    let p1_s = p1.to_string_lossy().to_string();
    let p2_s = p2.to_string_lossy().to_string();
    run_ffmpeg(&["-i", path, "-t", &split_s, "-vn", "-c:a", "aac", "-b:a", "192k", &p1_s])?;
    run_ffmpeg(&["-ss", &split_s, "-i", path, "-vn", "-c:a", "aac", "-b:a", "192k", &p2_s])?;
    Ok(format!("Split at {split_sec:.1}s → part1 & part2"))
}

fn speed_audio_factor(path: &str, factor: f64, tag: &str) -> Result<String, String> {
    let src = Path::new(path);
    let out = out_path(src, &format!(" {tag}"), "m4a");
    let out_s = out.to_string_lossy().to_string();
    let filt = format!("atempo={factor:.2}");
    run_ffmpeg(&["-i", path, "-vn", "-filter:a", &filt, "-c:a", "aac", "-b:a", "192k", &out_s])?;
    Ok(format!(
        "Saved {}",
        out.file_name().unwrap_or_default().to_string_lossy()
    ))
}

fn convert_audio(path: &str) -> Result<String, String> {
    convert_audio_to(path, "")
}

fn compress_audio(path: &str) -> Result<String, String> {
    compress_audio_bitrate(path, 96)
}

fn trim_audio(path: &str) -> Result<String, String> {
    trim_audio_range(path, 0.0, 30.0)
}

// ---------------------------------------------------------------------------
// PDF TOOLS (via lopdf)
// ---------------------------------------------------------------------------

fn merge_pdfs(paths: &[String]) -> Result<String, String> {
    if paths.len() < 2 {
        return Err("Select two or more PDFs to merge".into());
    }
    let mut max_id = 1;
    let mut pages: BTreeMap<ObjectId, Object> = BTreeMap::new();
    let mut objects: BTreeMap<ObjectId, Object> = BTreeMap::new();
    let mut merged = Document::with_version("1.5");

    for p in paths {
        let mut doc = Document::load(p).map_err(|e| format!("Couldn't open {p}: {e}"))?;
        doc.renumber_objects_with(max_id);
        max_id = doc.max_id + 1;
        for (_, oid) in doc.get_pages() {
            if let Ok(o) = doc.get_object(oid) {
                pages.insert(oid, o.to_owned());
            }
        }
        objects.extend(doc.objects);
    }

    let mut catalog: Option<(ObjectId, Object)> = None;
    let mut pages_root: Option<(ObjectId, Object)> = None;

    for (oid, object) in objects.iter() {
        match object.type_name().ok() {
            Some("Catalog") => {
                catalog = Some((
                    catalog.as_ref().map(|(id, _)| *id).unwrap_or(*oid),
                    object.clone(),
                ));
            }
            Some("Pages") => {
                if let Ok(dict) = object.as_dict() {
                    let mut dict = dict.clone();
                    if let Some((_, ref old)) = pages_root {
                        if let Ok(old) = old.as_dict() {
                            dict.extend(old);
                        }
                    }
                    pages_root = Some((
                        pages_root.as_ref().map(|(id, _)| *id).unwrap_or(*oid),
                        Object::Dictionary(dict),
                    ));
                }
            }
            Some("Page") | Some("Outlines") | Some("Outline") => {}
            _ => {
                merged.objects.insert(*oid, object.clone());
            }
        }
    }

    let (catalog_id, catalog_obj) = catalog.ok_or("PDF has no catalog")?;
    let (pages_id, pages_obj) = pages_root.ok_or("PDF has no page tree")?;

    for (oid, object) in pages.iter() {
        if let Ok(dict) = object.as_dict() {
            let mut dict = dict.clone();
            dict.set("Parent", pages_id);
            merged.objects.insert(*oid, Object::Dictionary(dict));
        }
    }

    if let Ok(dict) = pages_obj.as_dict() {
        let mut dict = dict.clone();
        dict.set("Count", pages.len() as u32);
        dict.set(
            "Kids",
            pages.keys().map(|id| Object::Reference(*id)).collect::<Vec<_>>(),
        );
        merged.objects.insert(pages_id, Object::Dictionary(dict));
    }
    if let Ok(dict) = catalog_obj.as_dict() {
        let mut dict = dict.clone();
        dict.set("Pages", pages_id);
        dict.remove(b"Outlines");
        merged.objects.insert(catalog_id, Object::Dictionary(dict));
    }

    merged.trailer.set("Root", catalog_id);
    merged.max_id = merged.objects.len() as u32;
    merged.renumber_objects();
    merged.compress();

    let out = out_path(Path::new(&paths[0]), " merged", "pdf");
    merged.save(&out).map_err(|e| e.to_string())?;
    Ok(format!(
        "{} files → {}",
        paths.len(),
        out.file_name().unwrap_or_default().to_string_lossy()
    ))
}

fn split_pdf(path: &str) -> Result<String, String> {
    let src = Path::new(path);
    let doc = Document::load(src).map_err(|e| format!("Couldn't open PDF: {e}"))?;
    let total = doc.get_pages().len() as u32;
    if total < 2 {
        return Err("PDF only has 1 page".into());
    }
    for page_num in 1..=total {
        let mut single = doc.clone();
        let to_delete: Vec<u32> = (1..=total).filter(|&n| n != page_num).collect();
        single.delete_pages(&to_delete);
        single.prune_objects();
        let out = out_path(src, &format!(" p{page_num}"), "pdf");
        single.save(&out).map_err(|e| e.to_string())?;
    }
    Ok(format!("Split into {total} PDFs"))
}

#[derive(Serialize, Clone)]
pub struct PdfPageInfo {
    pub num: u32,
    pub width: i64,
    pub height: i64,
}

#[derive(Serialize, Clone)]
pub struct PdfMeta {
    pub name: String,
    pub size: u64,
    pub pages: Vec<PdfPageInfo>,
}

pub fn probe_pdf(path: &str) -> Result<PdfMeta, String> {
    let src = Path::new(path);
    let size = std::fs::metadata(src).map_err(|e| e.to_string())?.len();
    let name = src
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "document.pdf".into());
    let doc = Document::load(src).map_err(|e| format!("Couldn't open PDF: {e}"))?;
    let mut pages = Vec::new();
    for (num, oid) in doc.get_pages() {
        let mut width = 595_i64;
        let mut height = 842_i64;
        if let Ok(dict) = doc.get_dictionary(oid) {
            if let Ok(mb) = dict.get(b"MediaBox").and_then(|o| o.as_array()) {
                if mb.len() == 4 {
                    let x0 = mb[0].as_i64().or_else(|_| mb[0].as_f32().map(|v| v as i64)).unwrap_or(0);
                    let y0 = mb[1].as_i64().or_else(|_| mb[1].as_f32().map(|v| v as i64)).unwrap_or(0);
                    let x1 = mb[2].as_i64().or_else(|_| mb[2].as_f32().map(|v| v as i64)).unwrap_or(595);
                    let y1 = mb[3].as_i64().or_else(|_| mb[3].as_f32().map(|v| v as i64)).unwrap_or(842);
                    width = (x1 - x0).abs().max(100);
                    height = (y1 - y0).abs().max(100);
                }
            }
        }
        pages.push(PdfPageInfo { num, width, height });
    }
    Ok(PdfMeta { name, size, pages })
}

fn page_box(doc: &Document, page_id: ObjectId) -> (f64, f64) {
    if let Ok(dict) = doc.get_dictionary(page_id) {
        if let Ok(mb) = dict.get(b"MediaBox").and_then(|o| o.as_array()) {
            if mb.len() == 4 {
                let x0 = mb[0].as_f32().map(|v| v as f64).or_else(|_| mb[0].as_i64().map(|v| v as f64)).unwrap_or(0.0);
                let y0 = mb[1].as_f32().map(|v| v as f64).or_else(|_| mb[1].as_i64().map(|v| v as f64)).unwrap_or(0.0);
                let x1 = mb[2].as_f32().map(|v| v as f64).or_else(|_| mb[2].as_i64().map(|v| v as f64)).unwrap_or(595.0);
                let y1 = mb[3].as_f32().map(|v| v as f64).or_else(|_| mb[3].as_i64().map(|v| v as f64)).unwrap_or(842.0);
                return ((x1 - x0).abs().max(100.0), (y1 - y0).abs().max(100.0));
            }
        }
    }
    (595.0, 842.0)
}

fn append_page_content(doc: &mut Document, page_id: ObjectId, ops: &str) -> Result<(), String> {
    let stream_id = doc.add_object(Stream::new(dictionary! {}, ops.as_bytes().to_vec()));
    let existing = doc
        .get_dictionary(page_id)
        .ok()
        .and_then(|d| d.get(b"Contents").ok().cloned());
    let new_contents = match existing {
        Some(Object::Reference(r)) => Object::Array(vec![Object::Reference(r), Object::Reference(stream_id)]),
        Some(Object::Array(mut arr)) => {
            arr.push(Object::Reference(stream_id));
            Object::Array(arr)
        }
        _ => Object::Reference(stream_id),
    };
    if let Ok(dict) = doc.get_dictionary_mut(page_id) {
        dict.set("Contents", new_contents);
    }
    Ok(())
}

/// Stamp a drawn signature JPEG (from Sign & Fill studio) onto a specific PDF page.
pub fn sign_pdf_with_image(
    path: &str,
    page_num: u32,
    corner: &str,
    base64_jpeg: &str,
) -> Result<String, String> {
    let raw = base64_jpeg.split_once(',').map(|(_, b)| b).unwrap_or(base64_jpeg);
    let jpeg_bytes = B64.decode(raw).map_err(|e| e.to_string())?;
    let sig_img = image::load_from_memory(&jpeg_bytes).map_err(|e| e.to_string())?;
    let (sw, sh) = (sig_img.width(), sig_img.height());

    let src = Path::new(path);
    let mut doc = Document::load(src).map_err(|e| format!("Couldn't open PDF: {e}"))?;
    let pages = doc.get_pages();
    let page_id = *pages
        .get(&page_num)
        .or_else(|| pages.values().next())
        .ok_or("PDF has no pages")?;

    let (pw, ph) = page_box(&doc, page_id);
    let draw_w = (pw * 0.34).min(220.0);
    let draw_h = draw_w * (sh as f64 / sw.max(1) as f64);
    let pad = 36.0;
    let (x, y) = match corner {
        "bottom-left" => (pad, pad),
        "top-right" => (pw - draw_w - pad, ph - draw_h - pad),
        "center" => ((pw - draw_w) / 2.0, (ph - draw_h) / 2.0),
        _ => (pw - draw_w - pad, pad), // bottom-right
    };

    let img_id = doc.add_object(Stream::new(
        dictionary! {
            "Type" => "XObject",
            "Subtype" => "Image",
            "Width" => sw as i64,
            "Height" => sh as i64,
            "ColorSpace" => "DeviceRGB",
            "BitsPerComponent" => 8,
            "Filter" => "DCTDecode",
        },
        jpeg_bytes,
    ));

    // Attach /RingSig XObject into the page's Resources
    let res_obj = doc
        .get_dictionary(page_id)
        .ok()
        .and_then(|d| d.get(b"Resources").ok().cloned());
    let mut res_dict = match res_obj {
        Some(Object::Dictionary(d)) => d,
        Some(Object::Reference(r)) => doc.get_dictionary(r).cloned().unwrap_or_default(),
        _ => lopdf::Dictionary::new(),
    };
    let mut xobj_dict = match res_dict.get(b"XObject").ok().cloned() {
        Some(Object::Dictionary(d)) => d,
        Some(Object::Reference(r)) => doc.get_dictionary(r).cloned().unwrap_or_default(),
        _ => lopdf::Dictionary::new(),
    };
    xobj_dict.set("RingSig", img_id);
    res_dict.set("XObject", Object::Dictionary(xobj_dict));
    if let Ok(pdict) = doc.get_dictionary_mut(page_id) {
        pdict.set("Resources", Object::Dictionary(res_dict));
    }

    let ops = format!("q {draw_w:.1} 0 0 {draw_h:.1} {x:.1} {y:.1} cm /RingSig Do Q");
    append_page_content(&mut doc, page_id, &ops)?;

    let out = out_path(src, " signed", "pdf");
    doc.save(&out).map_err(|e| e.to_string())?;
    Ok(format!(
        "Signed page {page_num} → {}",
        out.file_name().unwrap_or_default().to_string_lossy()
    ))
}

/// Reorder, rotate (0/90/180/270), and delete pages in a PDF.
pub fn organize_pdf_pages(path: &str, specs: &[(u32, i64)]) -> Result<String, String> {
    if specs.is_empty() {
        return Err("Keep at least 1 page".into());
    }
    let src = Path::new(path);
    let mut doc = Document::load(src).map_err(|e| format!("Couldn't open PDF: {e}"))?;
    let pages_map = doc.get_pages();

    let mut new_kids = Vec::new();
    for &(orig_num, rotate) in specs {
        if let Some(&pid) = pages_map.get(&orig_num) {
            if rotate != 0 {
                if let Ok(dict) = doc.get_dictionary_mut(pid) {
                    let cur = dict.get(b"Rotate").and_then(|o| o.as_i64()).unwrap_or(0);
                    dict.set("Rotate", (cur + rotate).rem_euclid(360));
                }
            }
            new_kids.push(Object::Reference(pid));
        }
    }
    if new_kids.is_empty() {
        return Err("No valid pages selected".into());
    }

    // Update the root Pages dictionary Kids & Count
    let pages_root_id = doc
        .catalog()
        .ok()
        .and_then(|c| c.get(b"Pages").ok())
        .and_then(|o| o.as_reference().ok())
        .ok_or("PDF has no page tree")?;
    let count = new_kids.len() as i64;
    if let Ok(pdict) = doc.get_dictionary_mut(pages_root_id) {
        pdict.set("Kids", Object::Array(new_kids));
        pdict.set("Count", count);
    }
    doc.prune_objects();

    let out = out_path(src, " organized", "pdf");
    doc.save(&out).map_err(|e| e.to_string())?;
    Ok(format!(
        "Saved {count} page(s) → {}",
        out.file_name().unwrap_or_default().to_string_lossy()
    ))
}

/// Add centered "1 / N" page numbers at the bottom of every page.
fn add_pdf_page_numbers(path: &str) -> Result<String, String> {
    let src = Path::new(path);
    let mut doc = Document::load(src).map_err(|e| format!("Couldn't open PDF: {e}"))?;
    let pages: Vec<(u32, ObjectId)> = doc.get_pages().into_iter().collect();
    let total = pages.len();
    let font_id = doc.add_object(dictionary! {
        "Type" => "Font",
        "Subtype" => "Type1",
        "BaseFont" => "Helvetica",
    });

    for (num, page_id) in pages {
        let (pw, _) = page_box(&doc, page_id);
        let res_obj = doc
            .get_dictionary(page_id)
            .ok()
            .and_then(|d| d.get(b"Resources").ok().cloned());
        let mut res_dict = match res_obj {
            Some(Object::Dictionary(d)) => d,
            Some(Object::Reference(r)) => doc.get_dictionary(r).cloned().unwrap_or_default(),
            _ => lopdf::Dictionary::new(),
        };
        let mut fdict = match res_dict.get(b"Font").ok().cloned() {
            Some(Object::Dictionary(d)) => d,
            Some(Object::Reference(r)) => doc.get_dictionary(r).cloned().unwrap_or_default(),
            _ => lopdf::Dictionary::new(),
        };
        fdict.set("RingF", font_id);
        res_dict.set("Font", Object::Dictionary(fdict));
        if let Ok(pdict) = doc.get_dictionary_mut(page_id) {
            pdict.set("Resources", Object::Dictionary(res_dict));
        }

        let label = format!("{num} / {total}");
        let tx = (pw / 2.0) - (label.len() as f64 * 2.8);
        let ops = format!("q 0.35 0.35 0.35 rg BT /RingF 10 Tf {tx:.1} 22 Td ({label}) Tj ET Q");
        append_page_content(&mut doc, page_id, &ops)?;
    }

    let out = out_path(src, " numbered", "pdf");
    doc.save(&out).map_err(|e| e.to_string())?;
    Ok(format!(
        "Numbered {total} page(s) → {}",
        out.file_name().unwrap_or_default().to_string_lossy()
    ))
}

/// Password-protect via qpdf if installed, otherwise stamp a clean watermark across every page.
pub fn protect_or_watermark_pdf(path: &str, secret_or_stamp: &str) -> Result<String, String> {
    let src = Path::new(path);
    let label = if secret_or_stamp.trim().is_empty() {
        "CONFIDENTIAL"
    } else {
        secret_or_stamp.trim()
    };

    // Try real AES-256 encryption via qpdf if user has it installed
    let locked = out_path(src, " locked", "pdf");
    let locked_s = locked.to_string_lossy().to_string();
    if let Ok(o) = hidden_cmd("qpdf")
        .args(["--encrypt", label, label, "256", "--", path, &locked_s])
        .output()
    {
        if o.status.success() {
            return Ok(format!(
                "Password locked → {}",
                locked.file_name().unwrap_or_default().to_string_lossy()
            ));
        }
    }

    // Offline pure-Rust fallback: stamp watermark banner onto every page
    let mut doc = Document::load(src).map_err(|e| format!("Couldn't open PDF: {e}"))?;
    let pages: Vec<(u32, ObjectId)> = doc.get_pages().into_iter().collect();
    let font_id = doc.add_object(dictionary! {
        "Type" => "Font",
        "Subtype" => "Type1",
        "BaseFont" => "Helvetica-Bold",
    });
    let esc = pdf_escape(&label.to_uppercase());
    for (_, page_id) in &pages {
        let (pw, ph) = page_box(&doc, *page_id);
        let res_obj = doc
            .get_dictionary(*page_id)
            .ok()
            .and_then(|d| d.get(b"Resources").ok().cloned());
        let mut res_dict = match res_obj {
            Some(Object::Dictionary(d)) => d,
            Some(Object::Reference(r)) => doc.get_dictionary(r).cloned().unwrap_or_default(),
            _ => lopdf::Dictionary::new(),
        };
        let mut fdict = match res_dict.get(b"Font").ok().cloned() {
            Some(Object::Dictionary(d)) => d,
            Some(Object::Reference(r)) => doc.get_dictionary(r).cloned().unwrap_or_default(),
            _ => lopdf::Dictionary::new(),
        };
        fdict.set("RingW", font_id);
        res_dict.set("Font", Object::Dictionary(fdict));
        if let Ok(pdict) = doc.get_dictionary_mut(*page_id) {
            pdict.set("Resources", Object::Dictionary(res_dict));
        }
        let tx = (pw * 0.22).max(40.0);
        let ty = ph * 0.45;
        let ops = format!(
            "q 0.85 0.22 0.22 rg BT /RingW 36 Tf 0.866 0.5 -0.5 0.866 {tx:.1} {ty:.1} Tm ({esc}) Tj ET Q"
        );
        append_page_content(&mut doc, *page_id, &ops)?;
    }

    let out = out_path(src, " protected", "pdf");
    doc.save(&out).map_err(|e| e.to_string())?;
    Ok(format!(
        "Stamped \"{esc}\" → {}",
        out.file_name().unwrap_or_default().to_string_lossy()
    ))
}

/// Extract all text from a PDF, copy to clipboard, and optionally save as .txt.
fn extract_pdf_text(path: &str, save_txt: bool) -> Result<String, String> {
    let src = Path::new(path);
    let doc = Document::load(src).map_err(|e| format!("Couldn't open PDF: {e}"))?;
    let page_nums: Vec<u32> = doc.get_pages().keys().copied().collect();
    let text = doc.extract_text(&page_nums).unwrap_or_default();
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Err("No selectable text found (scanned image PDF)".into());
    }
    if save_txt {
        let out = out_path(src, "", "txt");
        std::fs::write(&out, trimmed).map_err(|e| e.to_string())?;
        Ok(format!(
            "Exported {} chars → {}",
            trimmed.chars().count(),
            out.file_name().unwrap_or_default().to_string_lossy()
        ))
    } else {
        set_clipboard_text(trimmed)?;
        Ok(format!(
            "Copied {} characters from {} page(s)",
            trimmed.chars().count(),
            page_nums.len()
        ))
    }
}

fn compress_pdf(path: &str) -> Result<String, String> {
    let src = Path::new(path);
    let before = std::fs::metadata(src).map_err(|e| e.to_string())?.len();
    let mut doc = Document::load(src).map_err(|e| format!("Couldn't open PDF: {e}"))?;
    doc.prune_objects();
    doc.compress();
    let out = out_path(src, " compressed", "pdf");
    doc.save(&out).map_err(|e| e.to_string())?;
    let after = std::fs::metadata(&out).map_err(|e| e.to_string())?.len();
    Ok(format!(
        "{} → {} ({})",
        human(before),
        human(after),
        out.file_name().unwrap_or_default().to_string_lossy()
    ))
}

// ---------------------------------------------------------------------------
// FILE TOOLS
// ---------------------------------------------------------------------------

fn zip_files(paths: &[String]) -> Result<String, String> {
    let first = Path::new(&paths[0]);
    let suffix = if paths.len() > 1 { " archive" } else { "" };
    let out = out_path(first, suffix, "zip");
    let file = File::create(&out).map_err(|e| e.to_string())?;
    let mut zip = ZipWriter::new(file);
    let opts = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    let mut buf = Vec::new();
    for p in paths {
        let path = Path::new(p);
        let name = path
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| "file".into());
        zip.start_file(name, opts).map_err(|e| e.to_string())?;
        buf.clear();
        File::open(path)
            .map_err(|e| e.to_string())?
            .read_to_end(&mut buf)
            .map_err(|e| e.to_string())?;
        zip.write_all(&buf).map_err(|e| e.to_string())?;
    }
    zip.finish().map_err(|e| e.to_string())?;
    Ok(format!(
        "Zipped {} file(s) → {}",
        paths.len(),
        out.file_name().unwrap_or_default().to_string_lossy()
    ))
}

fn duplicate_files(paths: &[String]) -> Result<String, String> {
    let mut last = String::new();
    for p in paths {
        let src = Path::new(p);
        let ext = ext_of(src);
        let out = out_path(src, " copy", if ext.is_empty() { "bak" } else { &ext });
        std::fs::copy(src, &out).map_err(|e| e.to_string())?;
        last = out.file_name().unwrap_or_default().to_string_lossy().to_string();
    }
    Ok(if paths.len() == 1 {
        format!("Duplicated → {last}")
    } else {
        format!("Duplicated {} files", paths.len())
    })
}

fn reveal_in_shell(path: &str) -> Result<String, String> {
    #[cfg(target_os = "windows")]
    {
        let _ = Command::new("explorer")
            .arg(format!("/select,{path}"))
            .spawn();
    }
    #[cfg(target_os = "macos")]
    {
        let _ = Command::new("open").args(["-R", path]).spawn();
    }
    Ok("Revealed in file manager".into())
}

fn file_info(paths: &[String]) -> Result<String, String> {
    let p = Path::new(&paths[0]);
    let meta = std::fs::metadata(p).map_err(|e| e.to_string())?;
    let name = p.file_name().unwrap_or_default().to_string_lossy();
    let ext = ext_of(p).to_uppercase();
    if paths.len() == 1 {
        Ok(format!("{name} · {} · {}", human(meta.len()), ext))
    } else {
        let total: u64 = paths
            .iter()
            .filter_map(|x| std::fs::metadata(x).ok().map(|m| m.len()))
            .sum();
        Ok(format!("{} files · {} total", paths.len(), human(total)))
    }
}

fn set_clipboard_text(text: &str) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        let mut child = hidden_cmd("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", "$input | Set-Clipboard"])
            .stdin(std::process::Stdio::piped())
            .spawn()
            .map_err(|e| e.to_string())?;
        if let Some(mut stdin) = child.stdin.take() {
            let _ = stdin.write_all(text.as_bytes());
        }
        let _ = child.wait();
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        let mut child = Command::new("pbcopy")
            .stdin(std::process::Stdio::piped())
            .spawn()
            .map_err(|e| e.to_string())?;
        if let Some(mut stdin) = child.stdin.take() {
            let _ = stdin.write_all(text.as_bytes());
        }
        let _ = child.wait();
        return Ok(());
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    Err("Clipboard not supported on this OS".into())
}

fn copy_path(paths: &[String], name_only: bool) -> Result<String, String> {
    let text = paths
        .iter()
        .map(|p| {
            if name_only {
                Path::new(p)
                    .file_name()
                    .map(|s| s.to_string_lossy().to_string())
                    .unwrap_or_else(|| p.clone())
            } else {
                p.clone()
            }
        })
        .collect::<Vec<_>>()
        .join("\n");
    set_clipboard_text(&text)?;
    Ok(if name_only {
        format!("Copied name: {text}")
    } else {
        format!("Copied path: {text}")
    })
}

fn open_terminal_here(path: &str) -> Result<String, String> {
    let p = Path::new(path);
    let dir = if p.is_dir() {
        p
    } else {
        p.parent().unwrap_or_else(|| Path::new("."))
    };
    let dir_s = dir.to_string_lossy().to_string();
    #[cfg(target_os = "windows")]
    {
        let wt = Command::new("wt").args(["-d", &dir_s]).spawn();
        if wt.is_err() {
            let _ = Command::new("cmd")
                .args(["/C", "start", "powershell", "-NoExit", "-Command", &format!("Set-Location -LiteralPath '{dir_s}'")])
                .spawn();
        }
        return Ok(format!("Opened Terminal in {}", dir.file_name().unwrap_or_default().to_string_lossy()));
    }
    #[cfg(target_os = "macos")]
    {
        let _ = Command::new("open").args(["-a", "Terminal", &dir_s]).spawn();
        return Ok(format!("Opened Terminal in {}", dir.file_name().unwrap_or_default().to_string_lossy()));
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    Err("Not supported on this OS".into())
}

fn pick_folder() -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    {
        let script = r#"
Add-Type -AssemblyName System.Windows.Forms
$d = New-Object System.Windows.Forms.FolderBrowserDialog
$d.Description = 'Choose destination folder'
if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { $d.SelectedPath }
"#;
        let out = hidden_cmd("powershell")
            .args(["-NoProfile", "-STA", "-Command", script])
            .output()
            .ok()?;
        let p = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if p.is_empty() { None } else { Some(PathBuf::from(p)) }
    }
    #[cfg(target_os = "macos")]
    {
        let out = Command::new("osascript")
            .args(["-e", "POSIX path of (choose folder with prompt \"Choose destination folder\")"])
            .output()
            .ok()?;
        let p = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if p.is_empty() { None } else { Some(PathBuf::from(p)) }
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    None
}

fn unique_dest(dir: &Path, src: &Path) -> PathBuf {
    let stem = src
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "file".into());
    let ext = ext_of(src);
    let mut dst = if ext.is_empty() {
        dir.join(&stem)
    } else {
        dir.join(format!("{stem}.{ext}"))
    };
    let mut n = 2;
    while dst.exists() {
        dst = if ext.is_empty() {
            dir.join(format!("{stem} {n}"))
        } else {
            dir.join(format!("{stem} {n}.{ext}"))
        };
        n += 1;
    }
    dst
}

fn move_or_copy_to(paths: &[String], is_move: bool) -> Result<String, String> {
    let Some(dest_dir) = pick_folder() else {
        return Err("Cancelled".into());
    };
    let mut pairs = Vec::new();
    for p in paths {
        let src = PathBuf::from(p);
        let dst = unique_dest(&dest_dir, &src);
        if is_move {
            if std::fs::rename(&src, &dst).is_err() {
                std::fs::copy(&src, &dst).map_err(|e| e.to_string())?;
                std::fs::remove_file(&src).map_err(|e| e.to_string())?;
            }
        } else {
            std::fs::copy(&src, &dst).map_err(|e| e.to_string())?;
        }
        pairs.push((src, dst));
    }
    let count = pairs.len();
    undo_stack().lock().unwrap().push(FileOp { is_move, pairs });
    let folder_name = dest_dir.file_name().unwrap_or_default().to_string_lossy();
    Ok(if is_move {
        format!("Moved {count} file(s) to {folder_name}")
    } else {
        format!("Copied {count} file(s) to {folder_name}")
    })
}

pub fn undo_last_file_op() -> Result<String, String> {
    let op = undo_stack().lock().unwrap().pop();
    let Some(op) = op else {
        return Err("Nothing to undo".into());
    };
    let mut undone = 0usize;
    for (src, dst) in op.pairs {
        if op.is_move {
            if dst.exists() {
                if std::fs::rename(&dst, &src).is_err() {
                    let _ = std::fs::copy(&dst, &src);
                    let _ = std::fs::remove_file(&dst);
                }
                undone += 1;
            }
        } else if dst.exists() {
            let _ = std::fs::remove_file(&dst);
            undone += 1;
        }
    }
    Ok(if op.is_move {
        format!("Put back {undone} file(s)")
    } else {
        format!("Removed {undone} copied file(s)")
    })
}

/// Extract rows from an .xlsx spreadsheet (xl/sharedStrings.xml + xl/worksheets/sheet1.xml) using zip.
fn extract_xlsx_rows(path: &Path) -> Result<Vec<Vec<String>>, String> {
    let file = File::open(path).map_err(|e| e.to_string())?;
    let mut archive = ZipArchive::new(file).map_err(|e| format!("Invalid XLSX: {e}"))?;

    // 1. Parse shared strings if present
    let mut shared: Vec<String> = Vec::new();
    if let Ok(mut ss) = archive.by_name("xl/sharedStrings.xml") {
        let mut xml = String::new();
        let _ = ss.read_to_string(&mut xml);
        for si in xml.split("<si").skip(1) {
            let mut val = String::new();
            for tpart in si.split("<t").skip(1) {
                if let Some(gt) = tpart.find('>') {
                    if let Some(end) = tpart[gt + 1..].find("</t>") {
                        val.push_str(&tpart[gt + 1..gt + 1 + end]);
                    }
                }
            }
            shared.push(
                val.replace("&amp;", "&")
                    .replace("&lt;", "<")
                    .replace("&gt;", ">")
                    .replace("&quot;", "\""),
            );
        }
    }

    // 2. Parse first worksheet
    let mut sheet_xml = String::new();
    archive
        .by_name("xl/worksheets/sheet1.xml")
        .map_err(|_| "XLSX has no sheet1.xml".to_string())?
        .read_to_string(&mut sheet_xml)
        .map_err(|e| e.to_string())?;

    let mut rows: Vec<Vec<String>> = Vec::new();
    for row_part in sheet_xml.split("<row").skip(1).take(120) {
        let Some(row_end) = row_part.find("</row>") else {
            continue;
        };
        let row_body = &row_part[..row_end];
        let mut cols: Vec<String> = Vec::new();
        for cell in row_body.split("<c ").skip(1) {
            let is_shared = cell.contains("t=\"s\"");
            let is_inline = cell.contains("t=\"inlineStr\"");
            let val = if is_inline {
                cell.split("<t")
                    .nth(1)
                    .and_then(|s| s.find('>').map(|i| &s[i + 1..]))
                    .and_then(|s| s.find("</t>").map(|e| s[..e].to_string()))
                    .unwrap_or_default()
            } else if let Some(v_start) = cell.find("<v>") {
                let rest = &cell[v_start + 3..];
                let raw = rest.find("</v>").map(|e| &rest[..e]).unwrap_or("");
                if is_shared {
                    raw.parse::<usize>()
                        .ok()
                        .and_then(|idx| shared.get(idx).cloned())
                        .unwrap_or_default()
                } else {
                    raw.to_string()
                }
            } else {
                String::new()
            };
            cols.push(val);
        }
        if cols.iter().any(|c| !c.is_empty()) {
            rows.push(cols);
        }
    }
    Ok(rows)
}

/// Extract plain paragraphs from a .docx zip archive without needing Word or LibreOffice.
fn extract_docx_text(path: &Path) -> Result<String, String> {
    let file = File::open(path).map_err(|e| e.to_string())?;
    let mut archive = ZipArchive::new(file).map_err(|e| format!("Invalid DOCX: {e}"))?;
    let mut xml = String::new();
    archive
        .by_name("word/document.xml")
        .map_err(|_| "DOCX has no word/document.xml".to_string())?
        .read_to_string(&mut xml)
        .map_err(|e| e.to_string())?;

    // Break paragraphs on </w:p> and strip XML tags
    let with_nl = xml.replace("</w:p>", "\n").replace("<w:br/>", "\n").replace("<w:tab/>", "    ");
    let mut out = String::new();
    let mut in_tag = false;
    for ch in with_nl.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    let out = out
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'");
    Ok(out)
}

fn pdf_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '\\' => out.push_str("\\\\"),
            '(' => out.push_str("\\("),
            ')' => out.push_str("\\)"),
            c if c.is_ascii() && !c.is_control() => out.push(c),
            '—' | '–' => out.push('-'),
            '’' | '‘' => out.push('\''),
            '“' | '”' => out.push('"'),
            _ => out.push(' '),
        }
    }
    out
}

fn text_to_pdf(src: &Path, text: &str) -> Result<String, String> {
    let mut lines: Vec<String> = Vec::new();
    for para in text.lines() {
        if para.trim().is_empty() {
            lines.push(String::new());
            continue;
        }
        let mut cur = String::new();
        for word in para.split_whitespace() {
            if cur.len() + word.len() + 1 > 82 {
                lines.push(cur);
                cur = word.to_string();
            } else {
                if !cur.is_empty() {
                    cur.push(' ');
                }
                cur.push_str(word);
            }
        }
        if !cur.is_empty() {
            lines.push(cur);
        }
    }
    if lines.is_empty() {
        lines.push("(Empty document)".into());
    }

    let mut doc = Document::with_version("1.5");
    let pages_id = doc.new_object_id();
    let font_id = doc.add_object(dictionary! {
        "Type" => "Font",
        "Subtype" => "Type1",
        "BaseFont" => "Helvetica",
    });
    let resources_id = doc.add_object(dictionary! {
        "Font" => dictionary! { "F1" => font_id },
    });

    let mut page_ids = Vec::new();
    for chunk in lines.chunks(46) {
        let mut ops = String::from("BT /F1 11 Tf 54 780 Td 15 TL ");
        for (i, line) in chunk.iter().enumerate() {
            let esc = pdf_escape(line);
            if i == 0 {
                ops.push_str(&format!("({esc}) Tj "));
            } else {
                ops.push_str(&format!("T* ({esc}) Tj "));
            }
        }
        ops.push_str("ET");
        let content_id = doc.add_object(Stream::new(dictionary! {}, ops.into_bytes()));
        let page_id = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 595.into(), 842.into()],
            "Resources" => resources_id,
            "Contents" => content_id,
        });
        page_ids.push(page_id.into());
    }

    doc.objects.insert(
        pages_id,
        Object::Dictionary(dictionary! {
            "Type" => "Pages",
            "Kids" => page_ids.clone(),
            "Count" => page_ids.len() as i64,
        }),
    );
    let catalog_id = doc.add_object(dictionary! {
        "Type" => "Catalog",
        "Pages" => pages_id,
    });
    doc.trailer.set("Root", catalog_id);

    let out = out_path(src, "", "pdf");
    doc.save(&out).map_err(|e| e.to_string())?;
    let sz = std::fs::metadata(&out).map(|m| human(m.len())).unwrap_or_default();
    Ok(format!(
        "Saved {} · {sz}",
        out.file_name().unwrap_or_default().to_string_lossy()
    ))
}

fn convert_doc_to_pdf(path: &str) -> Result<String, String> {
    let src = Path::new(path);
    match ext_of(src).as_str() {
        "png" | "jpg" | "jpeg" | "webp" | "bmp" | "gif" => image_to_pdf(path),
        "docx" => {
            let text = extract_docx_text(src)?;
            text_to_pdf(src, &text)
        }
        "xlsx" => {
            let rows = extract_xlsx_rows(src)?;
            let text = rows
                .into_iter()
                .map(|r| r.join("   |   "))
                .collect::<Vec<_>>()
                .join("\n");
            text_to_pdf(src, &text)
        }
        "txt" | "md" | "csv" | "json" | "log" | "xml" | "html" | "htm" | "rs" | "ts" | "tsx"
        | "js" | "py" | "yaml" | "yml" | "toml" => {
            let text = std::fs::read_to_string(src).map_err(|e| e.to_string())?;
            text_to_pdf(src, &text)
        }
        other => Err(format!(".{other} → PDF needs DOCX, XLSX, TXT, MD, CSV, HTML or image")),
    }
}

pub fn rename_file(path: &str, new_name: &str) -> Result<String, String> {
    let new_name = new_name.trim();
    if new_name.is_empty() || new_name.contains(['/', '\\']) {
        return Err("Invalid file name".into());
    }
    let src = Path::new(path);
    let dst = src.parent().unwrap_or_else(|| Path::new(".")).join(new_name);
    if dst.exists() {
        return Err(format!("{new_name} already exists"));
    }
    std::fs::rename(src, &dst).map_err(|e| e.to_string())?;
    Ok(format!("Renamed → {new_name}"))
}

#[derive(Serialize, Clone)]
pub struct FloatPreview {
    pub name: String,
    pub path: String,
    pub size: String,
    pub kind: String,
    pub content: String,
}

pub fn read_float_preview(path: &str) -> Result<FloatPreview, String> {
    let src = Path::new(path);
    let meta = std::fs::metadata(src).map_err(|e| e.to_string())?;
    let name = src
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "file".into());
    let size = human(meta.len());
    let ext = ext_of(src);
    if matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp") {
        let url = read_image_data_url(path)?;
        return Ok(FloatPreview {
            name,
            path: path.to_string(),
            size,
            kind: "image".into(),
            content: url,
        });
    }
    if ext == "docx" {
        let text = extract_docx_text(src).unwrap_or_default();
        return Ok(FloatPreview {
            name,
            path: path.to_string(),
            size,
            kind: "text".into(),
            content: text.chars().take(12_000).collect(),
        });
    }
    if ext == "xlsx" {
        let rows = extract_xlsx_rows(src).unwrap_or_default();
        let csv = rows
            .into_iter()
            .map(|r| r.join(","))
            .collect::<Vec<_>>()
            .join("\n");
        return Ok(FloatPreview {
            name,
            path: path.to_string(),
            size,
            kind: "csv".into(),
            content: csv,
        });
    }
    if ext == "csv" {
        let text = std::fs::read_to_string(src).unwrap_or_default();
        return Ok(FloatPreview {
            name,
            path: path.to_string(),
            size,
            kind: "csv".into(),
            content: text.chars().take(12_000).collect(),
        });
    }
    if matches!(
        ext.as_str(),
        "txt" | "md" | "json" | "log" | "xml" | "html" | "rs" | "ts" | "tsx" | "js" | "py" | "toml" | "yaml"
    ) {
        let text = std::fs::read_to_string(src).unwrap_or_default();
        return Ok(FloatPreview {
            name,
            path: path.to_string(),
            size,
            kind: "text".into(),
            content: text.chars().take(12_000).collect(),
        });
    }
    Ok(FloatPreview {
        name,
        path: path.to_string(),
        size,
        kind: "file".into(),
        content: ext.to_uppercase(),
    })
}

// ---------------------------------------------------------------------------
// QUICK TOOLS (Windows + macOS)
// ---------------------------------------------------------------------------

#[derive(Serialize, Clone)]
pub struct ClipItem {
    pub id: u64,
    pub text: String,
    pub kind: String, // "color" | "url" | "text"
    pub starred: bool,
    pub at: String,
}

#[derive(Serialize, Clone)]
pub struct ClipState {
    pub paused: bool,
    pub items: Vec<ClipItem>,
}

struct ClipStore {
    paused: bool,
    next_id: u64,
    last_seen: String,
    items: Vec<ClipItem>,
}

static CLIP_STORE: OnceLock<Mutex<ClipStore>> = OnceLock::new();

fn clip_store() -> &'static Mutex<ClipStore> {
    CLIP_STORE.get_or_init(|| {
        Mutex::new(ClipStore {
            paused: false,
            next_id: 1,
            last_seen: String::new(),
            items: Vec::new(),
        })
    })
}

fn classify_clip(s: &str) -> &'static str {
    let t = s.trim();
    if t.starts_with('#')
        && (t.len() == 4 || t.len() == 7)
        && t[1..].chars().all(|c| c.is_ascii_hexdigit())
    {
        return "color";
    }
    if t.starts_with("http://") || t.starts_with("https://") || t.starts_with("www.") {
        return "url";
    }
    "text"
}

fn read_os_clipboard() -> Option<String> {
    #[cfg(target_os = "windows")]
    {
        let out = hidden_cmd("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", "Get-Clipboard -Raw"])
            .output()
            .ok()?;
        let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if s.is_empty() { None } else { Some(s) }
    }
    #[cfg(target_os = "macos")]
    {
        let out = Command::new("pbpaste").output().ok()?;
        let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if s.is_empty() { None } else { Some(s) }
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    None
}

pub fn start_clipboard_monitor() {
    std::thread::spawn(|| loop {
        std::thread::sleep(std::time::Duration::from_millis(1400));
        let paused = clip_store().lock().unwrap().paused;
        if paused {
            continue;
        }
        if let Some(text) = read_os_clipboard() {
            let mut st = clip_store().lock().unwrap();
            if text != st.last_seen {
                st.last_seen = text.clone();
                // Avoid duplicate consecutive/existing non-starred entries
                st.items.retain(|i| i.starred || i.text != text);
                let id = st.next_id;
                st.next_id += 1;
                let kind = classify_clip(&text).to_string();
                let item = ClipItem {
                    id,
                    text: text.chars().take(2000).collect(),
                    kind,
                    starred: false,
                    at: "Just now".into(),
                };
                st.items.insert(0, item);
                if st.items.len() > 60 {
                    st.items.truncate(60);
                }
            }
        }
    });
}

pub fn get_clipboard_state() -> ClipState {
    // Also grab current clipboard immediately if history is empty
    if let Some(text) = read_os_clipboard() {
        let mut st = clip_store().lock().unwrap();
        if text != st.last_seen && !st.paused {
            st.last_seen = text.clone();
            st.items.retain(|i| i.starred || i.text != text);
            let id = st.next_id;
            st.next_id += 1;
            let kind = classify_clip(&text).to_string();
            st.items.insert(
                0,
                ClipItem {
                    id,
                    text: text.chars().take(2000).collect(),
                    kind,
                    starred: false,
                    at: "Now".into(),
                },
            );
        }
    }
    let st = clip_store().lock().unwrap();
    ClipState {
        paused: st.paused,
        items: st.items.clone(),
    }
}

pub fn copy_clip_item(text: &str) -> Result<String, String> {
    set_clipboard_text(text)?;
    let preview: String = text.chars().take(40).collect();
    Ok(format!("Copied: {preview}"))
}

pub fn toggle_clip_star(id: u64) -> ClipState {
    let mut st = clip_store().lock().unwrap();
    if let Some(item) = st.items.iter_mut().find(|i| i.id == id) {
        item.starred = !item.starred;
    }
    ClipState {
        paused: st.paused,
        items: st.items.clone(),
    }
}

pub fn toggle_clip_pause() -> ClipState {
    let mut st = clip_store().lock().unwrap();
    st.paused = !st.paused;
    ClipState {
        paused: st.paused,
        items: st.items.clone(),
    }
}

pub fn clear_clip_history() -> ClipState {
    let mut st = clip_store().lock().unwrap();
    st.items.retain(|i| i.starred);
    ClipState {
        paused: st.paused,
        items: st.items.clone(),
    }
}

fn keep_awake_hours(hours: u64) -> Result<String, String> {
    let enable = if hours == 0 {
        !KEEP_AWAKE.load(Ordering::SeqCst)
    } else {
        true
    };
    KEEP_AWAKE.store(enable, Ordering::SeqCst);
    #[cfg(target_os = "windows")]
    {
        let flags = if enable { "0x80000003" } else { "0x80000000" };
        let script = format!(
            "Add-Type 'using System.Runtime.InteropServices;public class KA{{[DllImport(\"kernel32.dll\")]public static extern uint SetThreadExecutionState(uint f);}}'; [KA]::SetThreadExecutionState({flags})"
        );
        let _ = hidden_cmd("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", &script])
            .output();
    }
    #[cfg(target_os = "macos")]
    {
        if enable {
            let secs = if hours > 0 { hours * 3600 } else { 28800 };
            let _ = Command::new("caffeinate").args(["-di", "-t", &secs.to_string()]).spawn();
        } else {
            let _ = Command::new("pkill").arg("caffeinate").output();
        }
    }
    if enable && hours > 0 {
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_secs(hours * 3600));
            if KEEP_AWAKE.swap(false, Ordering::SeqCst) {
                #[cfg(target_os = "windows")]
                {
                    let _ = hidden_cmd("powershell")
                        .args(["-NoProfile", "-NonInteractive", "-Command", "Add-Type 'using System.Runtime.InteropServices;public class KA{[DllImport(\"kernel32.dll\")]public static extern uint SetThreadExecutionState(uint f);}'; [KA]::SetThreadExecutionState(0x80000000)"])
                        .output();
                }
            }
        });
        return Ok(format!("Keep Awake ON for {hours}h"));
    }
    Ok(if enable { "Keep Awake ON" } else { "Keep Awake OFF" }.into())
}

fn capture_full_screen() -> Result<String, String> {
    let desk = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .map(|h| PathBuf::from(h).join("Desktop"))
        .unwrap_or_else(|_| std::env::temp_dir());
    let out = out_path(&desk.join("screenshot.png"), "", "png");
    let out_s = out.to_string_lossy().to_string();
    #[cfg(target_os = "windows")]
    {
        let script = format!(
            "Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $bmp=New-Object System.Drawing.Bitmap($b.Width,$b.Height); $g=[System.Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen($b.Location,[System.Drawing.Point]::Empty,$b.Size); $bmp.Save('{out_s}',[System.Drawing.Imaging.ImageFormat]::Png); $g.Dispose(); $bmp.Dispose()"
        );
        let res = hidden_cmd("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", &script])
            .output()
            .map_err(|e| e.to_string())?;
        if !res.status.success() {
            return Err("Screenshot capture failed".into());
        }
        return Ok(format!("Saved {}", out.file_name().unwrap_or_default().to_string_lossy()));
    }
    #[cfg(target_os = "macos")]
    {
        let _ = Command::new("screencapture").args(["-x", &out_s]).output();
        return Ok(format!("Saved {}", out.file_name().unwrap_or_default().to_string_lossy()));
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    Err("Not supported on this OS".into())
}

fn activate_focus_mode() -> Result<String, String> {
    #[cfg(target_os = "windows")]
    {
        let script = r#"
Add-Type 'using System;using System.Runtime.InteropServices;public class Foc{public delegate bool EnumProc(IntPtr h,IntPtr l);[DllImport("user32.dll")]public static extern IntPtr GetForegroundWindow();[DllImport("user32.dll")]public static extern bool EnumWindows(EnumProc p,IntPtr l);[DllImport("user32.dll")]public static extern bool IsWindowVisible(IntPtr h);[DllImport("user32.dll")]public static extern bool ShowWindow(IntPtr h,int c);[DllImport("user32.dll")]public static extern int GetWindowTextLength(IntPtr h);}'
$fg = [Foc]::GetForegroundWindow()
$n = 0
[void][Foc]::EnumWindows({param($h,$l) if($h -ne $fg -and [Foc]::IsWindowVisible($h) -and [Foc]::GetWindowTextLength($h) -gt 0){ [void][Foc]::ShowWindow($h, 6); $script:n++ }; $true}, [IntPtr]::Zero)
"Focus ON — tucked away other windows"
"#;
        let out = hidden_cmd("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", script])
            .output()
            .map_err(|e| e.to_string())?;
        let msg = String::from_utf8_lossy(&out.stdout).trim().to_string();
        return Ok(if msg.is_empty() { "Focus ON".into() } else { msg });
    }
    #[cfg(target_os = "macos")]
    {
        let _ = Command::new("osascript")
            .args(["-e", r#"tell application "System Events" to set visible of every process whose frontmost is false and visible is true to false"#])
            .output();
        return Ok("Focus ON — other apps hidden".into());
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    Ok("Focus ON".into())
}

fn open_task_view() -> Result<String, String> {
    #[cfg(target_os = "windows")]
    {
        let _ = Command::new("explorer.exe")
            .arg("shell:::{3080F90E-D7AD-11D9-BD98-0000947B0257}")
            .spawn();
        return Ok("Task View opened".into());
    }
    #[cfg(target_os = "macos")]
    {
        let _ = Command::new("open").args(["-a", "Mission Control"]).spawn();
        return Ok("Mission Control opened".into());
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    Err("Not supported on this OS".into())
}

pub fn send_media_key(action: &str) -> Result<String, String> {
    #[cfg(target_os = "windows")]
    {
        let (vk, label) = match action {
            "next" => (176, "Next track"),
            "prev" => (177, "Previous track"),
            "mute" => (173, "Toggled Mute"),
            _ => (179, "Play / Pause"),
        };
        let script = format!("(New-Object -ComObject WScript.Shell).SendKeys([char]{vk})");
        let _ = hidden_cmd("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", &script])
            .output();
        return Ok(label.into());
    }
    #[cfg(target_os = "macos")]
    {
        let cmd = match action {
            "next" => r#"tell application "Music" to next track"#,
            "prev" => r#"tell application "Music" to previous track"#,
            "mute" => "set volume output muted not (output muted of (get volume settings))",
            _ => r#"tell application "Music" to playpause"#,
        };
        let _ = Command::new("osascript").args(["-e", cmd]).output();
        return Ok(format!("Media: {action}"));
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    Err("Not supported on this OS".into())
}

fn lock_screen() -> Result<String, String> {
    #[cfg(target_os = "windows")]
    {
        let _ = Command::new("rundll32.exe")
            .args(["user32.dll,LockWorkStation"])
            .spawn();
        return Ok("Screen locked".into());
    }
    #[cfg(target_os = "macos")]
    {
        let _ = Command::new("pmset").arg("displaysleepnow").spawn();
        return Ok("Screen locked".into());
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    Err("Not supported on this OS".into())
}

fn toggle_dark_mode() -> Result<String, String> {
    #[cfg(target_os = "windows")]
    {
        let script = r#"
$p = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize'
$cur = (Get-ItemProperty -Path $p -Name AppsUseLightTheme -ErrorAction SilentlyContinue).AppsUseLightTheme
if ($null -eq $cur) { $cur = 1 }
$next = if ($cur -eq 1) { 0 } else { 1 }
Set-ItemProperty -Path $p -Name AppsUseLightTheme -Value $next -Type DWord
Set-ItemProperty -Path $p -Name SystemUsesLightTheme -Value $next -Type DWord
Add-Type 'using System;using System.Runtime.InteropServices;public class ThemeBcast{[DllImport("user32.dll",CharSet=CharSet.Auto,SetLastError=true)]public static extern IntPtr SendMessageTimeout(IntPtr hWnd,uint Msg,UIntPtr wParam,string lParam,uint fuFlags,uint uTimeout,out UIntPtr lpdwResult);}'
$res = [UIntPtr]::Zero
[void][ThemeBcast]::SendMessageTimeout([IntPtr]0xffff, 0x001A, [UIntPtr]::Zero, 'ImmersiveColorSet', 2, 5000, [ref]$res)
if ($next -eq 0) { 'Dark Mode ON' } else { 'Light Mode ON' }
"#;
        let out = hidden_cmd("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", script])
            .output()
            .map_err(|e| e.to_string())?;
        let msg = String::from_utf8_lossy(&out.stdout).trim().to_string();
        return Ok(if msg.is_empty() { "Toggled Theme".into() } else { msg });
    }
    #[cfg(target_os = "macos")]
    {
        let _ = Command::new("osascript")
            .args(["-e", r#"tell app "System Events" to tell appearance preferences to set dark mode to not dark mode"#])
            .output();
        return Ok("Toggled Dark Mode".into());
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    Err("Not supported on this OS".into())
}

fn pick_color_at_cursor() -> Result<String, String> {
    #[cfg(target_os = "windows")]
    {
        let script = r#"
Add-Type -AssemblyName System.Windows.Forms,System.Drawing
$pt = [System.Windows.Forms.Cursor]::Position
$bmp = New-Object System.Drawing.Bitmap(1,1)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($pt, [System.Drawing.Point]::Empty, (New-Object System.Drawing.Size(1,1)))
$c = $bmp.GetPixel(0,0)
$hex = ('#{0:X2}{1:X2}{2:X2}' -f $c.R, $c.G, $c.B)
Set-Clipboard -Value $hex
$g.Dispose(); $bmp.Dispose()
$hex
"#;
        let out = hidden_cmd("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", script])
            .output()
            .map_err(|e| e.to_string())?;
        let hex = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if hex.starts_with('#') {
            return Ok(format!("Copied {hex}"));
        }
        return Err("Couldn't sample pixel".into());
    }
    #[cfg(not(target_os = "windows"))]
    Err("Colour picker currently implemented on Windows".into())
}

fn launch_screenshot() -> Result<String, String> {
    #[cfg(target_os = "windows")]
    {
        let _ = hidden_cmd("cmd")
            .args(["/C", "start", "", "ms-screenclip:"])
            .spawn();
        return Ok("Snipping Tool opened".into());
    }
    #[cfg(target_os = "macos")]
    {
        let _ = Command::new("screencapture").args(["-i", "-c"]).spawn();
        return Ok("Screenshot captured to clipboard".into());
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    Err("Not supported on this OS".into())
}

fn open_clipboard_history() -> Result<String, String> {
    #[cfg(target_os = "windows")]
    {
        let out = hidden_cmd("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", "Get-Clipboard"])
            .output()
            .map_err(|e| e.to_string())?;
        let text = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if text.is_empty() {
            return Ok("Clipboard is empty (or holds non-text)".into());
        }
        let preview: String = text.chars().take(60).collect();
        return Ok(format!("Clipboard: {preview}"));
    }
    #[cfg(not(target_os = "windows"))]
    Ok("Clipboard inspected".into())
}

// ---------------------------------------------------------------------------
// EDITOR HELPERS
// ---------------------------------------------------------------------------

pub fn read_image_data_url(path: &str) -> Result<String, String> {
    let p = Path::new(path);
    let bytes = std::fs::read(p).map_err(|e| format!("Couldn't read {path}: {e}"))?;
    let mime = match ext_of(p).as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "bmp" => "image/bmp",
        _ => "image/png",
    };
    Ok(format!("data:{mime};base64,{}", B64.encode(bytes)))
}

/// Read an audio or video file as a base64 data URL so <audio> / <video> can play it directly.
/// For formats WebView doesn't play natively (like .aiff), creates a fast temporary MP3 preview.
pub fn read_media_data_url(path: &str) -> Result<String, String> {
    let p = Path::new(path);
    let ext = ext_of(p);
    if ext == "aiff" || ext == "aif" {
        let tmp = std::env::temp_dir().join("ring_preview.mp3");
        let tmp_s = tmp.to_string_lossy().to_string();
        run_ffmpeg(&["-i", path, "-vn", "-c:a", "libmp3lame", "-b:a", "128k", &tmp_s])?;
        let bytes = std::fs::read(&tmp).map_err(|e| e.to_string())?;
        let _ = std::fs::remove_file(&tmp);
        return Ok(format!("data:audio/mpeg;base64,{}", B64.encode(bytes)));
    }
    let meta = std::fs::metadata(p).map_err(|e| format!("Couldn't read {path}: {e}"))?;
    // Cap raw base64 preview at 60 MB to keep WebView responsive
    if meta.len() > 60 * 1024 * 1024 {
        let tmp = std::env::temp_dir().join("ring_preview.mp3");
        let tmp_s = tmp.to_string_lossy().to_string();
        run_ffmpeg(&["-i", path, "-vn", "-c:a", "libmp3lame", "-b:a", "96k", &tmp_s])?;
        let bytes = std::fs::read(&tmp).map_err(|e| e.to_string())?;
        let _ = std::fs::remove_file(&tmp);
        return Ok(format!("data:audio/mpeg;base64,{}", B64.encode(bytes)));
    }
    let bytes = std::fs::read(p).map_err(|e| format!("Couldn't read {path}: {e}"))?;
    let mime = match ext.as_str() {
        "mp3" => "audio/mpeg",
        "m4a" | "aac" => "audio/mp4",
        "wav" => "audio/wav",
        "flac" => "audio/flac",
        "ogg" => "audio/ogg",
        "mp4" | "m4v" => "video/mp4",
        "mov" => "video/mp4",
        "webm" => "video/webm",
        _ => "application/octet-stream",
    };
    Ok(format!("data:{mime};base64,{}", B64.encode(bytes)))
}

pub fn save_image_base64(
    source_path: &str,
    suffix: &str,
    ext: &str,
    base64_data: &str,
) -> Result<String, String> {
    let raw = base64_data
        .split_once(',')
        .map(|(_, b)| b)
        .unwrap_or(base64_data);
    let bytes = B64.decode(raw).map_err(|e| e.to_string())?;
    let out = out_path(Path::new(source_path), suffix, ext);
    std::fs::write(&out, bytes).map_err(|e| e.to_string())?;
    Ok(format!(
        "Saved {}",
        out.file_name().unwrap_or_default().to_string_lossy()
    ))
}

// ---------------------------------------------------------------------------
// DISPATCHER
// ---------------------------------------------------------------------------

pub fn run(tool_id: &str, paths: &[String]) -> Result<String, String> {
    // Quick tools don't need a selected file.
    match tool_id {
        "q.dark" => return toggle_dark_mode(),
        "q.awake" | "q.awake.toggle" => return keep_awake_hours(0),
        "q.awake.1h" => return keep_awake_hours(1),
        "q.awake.3h" => return keep_awake_hours(3),
        "q.awake.8h" => return keep_awake_hours(8),
        "q.color" => return pick_color_at_cursor(),
        "q.shot" | "q.shot.area" => return launch_screenshot(),
        "q.shot.full" => return capture_full_screen(),
        "q.focus" => return activate_focus_mode(),
        "q.windows" => return open_task_view(),
        "q.music" | "q.music.play" => return send_media_key("play"),
        "q.music.next" => return send_media_key("next"),
        "q.music.prev" => return send_media_key("prev"),
        "q.mute" => return send_media_key("mute"),
        "q.lock" => return lock_screen(),
        "q.utils" => return pick_color_at_cursor(),
        "q.clip" => return open_clipboard_history(),
        _ => {}
    }

    if paths.is_empty() {
        return Err("No file selected — select a file in Explorer first".into());
    }

    match tool_id {
        // Photo
        "img.compress" => Ok(paths
            .iter()
            .map(|p| compress_image(p, 70))
            .collect::<Result<Vec<_>, _>>()?
            .join("\n")),
        "img.convert" => Ok(paths
            .iter()
            .map(|p| convert_image_to(p, ""))
            .collect::<Result<Vec<_>, _>>()?
            .join("\n")),
        "img.convert.png" => Ok(paths
            .iter()
            .map(|p| convert_image_to(p, "png"))
            .collect::<Result<Vec<_>, _>>()?
            .join("\n")),
        "img.convert.jpg" => Ok(paths
            .iter()
            .map(|p| convert_image_to(p, "jpg"))
            .collect::<Result<Vec<_>, _>>()?
            .join("\n")),
        "img.convert.pdf" => Ok(paths
            .iter()
            .map(|p| convert_image_to(p, "pdf"))
            .collect::<Result<Vec<_>, _>>()?
            .join("\n")),
        "img.convert.webp" => Ok(paths
            .iter()
            .map(|p| convert_image_to(p, "webp"))
            .collect::<Result<Vec<_>, _>>()?
            .join("\n")),
        "img.bg.remove" => Ok(paths
            .iter()
            .map(|p| remove_bg_image(p))
            .collect::<Result<Vec<_>, _>>()?
            .join("\n")),
        "img.share" => Ok(paths
            .iter()
            .map(|p| share_safely_image(p))
            .collect::<Result<Vec<_>, _>>()?
            .join("\n")),
        "img.resize50" => Ok(paths
            .iter()
            .map(|p| resize_half_image(p))
            .collect::<Result<Vec<_>, _>>()?
            .join("\n")),
        "img.rotate" => Ok(paths
            .iter()
            .map(|p| rotate90_image(p))
            .collect::<Result<Vec<_>, _>>()?
            .join("\n")),
        "img.grayscale" => Ok(paths
            .iter()
            .map(|p| grayscale_image(p))
            .collect::<Result<Vec<_>, _>>()?
            .join("\n")),
        "img.file" => reveal_in_shell(&paths[0]),
        "more" => file_info(paths),

        // Video
        "vid.compress" => Ok(paths
            .iter()
            .map(|p| compress_video(p))
            .collect::<Result<Vec<_>, _>>()?
            .join("\n")),
        "vid.convert" | "vid.convert.mp4" => Ok(paths
            .iter()
            .map(|p| convert_video_to(p, "mp4"))
            .collect::<Result<Vec<_>, _>>()?
            .join("\n")),
        "vid.convert.mov" => Ok(paths
            .iter()
            .map(|p| convert_video_to(p, "mov"))
            .collect::<Result<Vec<_>, _>>()?
            .join("\n")),
        "vid.gif" => Ok(paths
            .iter()
            .map(|p| video_to_gif(p))
            .collect::<Result<Vec<_>, _>>()?
            .join("\n")),
        "vid.audio" => Ok(paths
            .iter()
            .map(|p| extract_audio_to(p, "m4a"))
            .collect::<Result<Vec<_>, _>>()?
            .join("\n")),
        "vid.audio.wav" => Ok(paths
            .iter()
            .map(|p| extract_audio_to(p, "wav"))
            .collect::<Result<Vec<_>, _>>()?
            .join("\n")),
        "vid.speed" | "vid.speed.20" => Ok(paths
            .iter()
            .map(|p| speed_video_factor(p, 2.0, "2x"))
            .collect::<Result<Vec<_>, _>>()?
            .join("\n")),
        "vid.speed.05" => Ok(paths
            .iter()
            .map(|p| speed_video_factor(p, 0.5, "0.5x"))
            .collect::<Result<Vec<_>, _>>()?
            .join("\n")),
        "vid.speed.15" => Ok(paths
            .iter()
            .map(|p| speed_video_factor(p, 1.5, "1.5x"))
            .collect::<Result<Vec<_>, _>>()?
            .join("\n")),
        "vid.mute" => Ok(paths
            .iter()
            .map(|p| mute_video(p))
            .collect::<Result<Vec<_>, _>>()?
            .join("\n")),
        "vid.crop" | "vid.crop.1x1" => Ok(paths
            .iter()
            .map(|p| crop_video_ratio(p, 1, 1, "1x1"))
            .collect::<Result<Vec<_>, _>>()?
            .join("\n")),
        "vid.crop.16x9" => Ok(paths
            .iter()
            .map(|p| crop_video_ratio(p, 16, 9, "16x9"))
            .collect::<Result<Vec<_>, _>>()?
            .join("\n")),
        "vid.crop.9x16" => Ok(paths
            .iter()
            .map(|p| crop_video_ratio(p, 9, 16, "9x16"))
            .collect::<Result<Vec<_>, _>>()?
            .join("\n")),
        "vid.crop.4x3" => Ok(paths
            .iter()
            .map(|p| crop_video_ratio(p, 4, 3, "4x3"))
            .collect::<Result<Vec<_>, _>>()?
            .join("\n")),
        "vid.split" => split_video_half(&paths[0]),
        "vid.trim" => Ok(paths
            .iter()
            .map(|p| trim_video(p))
            .collect::<Result<Vec<_>, _>>()?
            .join("\n")),
        "vid.frames" => Ok(paths
            .iter()
            .map(|p| extract_frame(p))
            .collect::<Result<Vec<_>, _>>()?
            .join("\n")),
        "vid.join" => join_media(paths, "mp4"),
        "vid.file" => reveal_in_shell(&paths[0]),

        // Audio
        "aud.convert" => Ok(paths
            .iter()
            .map(|p| convert_audio(p))
            .collect::<Result<Vec<_>, _>>()?
            .join("\n")),
        "aud.convert.m4a" => Ok(paths
            .iter()
            .map(|p| convert_audio_to(p, "m4a"))
            .collect::<Result<Vec<_>, _>>()?
            .join("\n")),
        "aud.convert.mp3" => Ok(paths
            .iter()
            .map(|p| convert_audio_to(p, "mp3"))
            .collect::<Result<Vec<_>, _>>()?
            .join("\n")),
        "aud.convert.wav" => Ok(paths
            .iter()
            .map(|p| convert_audio_to(p, "wav"))
            .collect::<Result<Vec<_>, _>>()?
            .join("\n")),
        "aud.convert.flac" => Ok(paths
            .iter()
            .map(|p| convert_audio_to(p, "flac"))
            .collect::<Result<Vec<_>, _>>()?
            .join("\n")),
        "aud.convert.aiff" => Ok(paths
            .iter()
            .map(|p| convert_audio_to(p, "aiff"))
            .collect::<Result<Vec<_>, _>>()?
            .join("\n")),
        "aud.compress" => Ok(paths
            .iter()
            .map(|p| compress_audio(p))
            .collect::<Result<Vec<_>, _>>()?
            .join("\n")),
        "aud.speed" | "aud.speed.15" => Ok(paths
            .iter()
            .map(|p| speed_audio_factor(p, 1.5, "1.5x"))
            .collect::<Result<Vec<_>, _>>()?
            .join("\n")),
        "aud.speed.05" => Ok(paths
            .iter()
            .map(|p| speed_audio_factor(p, 0.5, "0.5x"))
            .collect::<Result<Vec<_>, _>>()?
            .join("\n")),
        "aud.speed.125" => Ok(paths
            .iter()
            .map(|p| speed_audio_factor(p, 1.25, "1.25x"))
            .collect::<Result<Vec<_>, _>>()?
            .join("\n")),
        "aud.speed.20" => Ok(paths
            .iter()
            .map(|p| speed_audio_factor(p, 2.0, "2x"))
            .collect::<Result<Vec<_>, _>>()?
            .join("\n")),
        "aud.trim" | "aud.crop" => Ok(paths
            .iter()
            .map(|p| trim_audio(p))
            .collect::<Result<Vec<_>, _>>()?
            .join("\n")),
        "aud.join" => join_media(paths, "m4a"),
        "aud.file" => reveal_in_shell(&paths[0]),

        // PDF
        "pdf.merge" => merge_pdfs(paths),
        "pdf.split" => split_pdf(&paths[0]),
        "pdf.compress" => Ok(paths
            .iter()
            .map(|p| compress_pdf(p))
            .collect::<Result<Vec<_>, _>>()?
            .join("\n")),
        "pdf.ocr" => extract_pdf_text(&paths[0], false),
        "pdf.totxt" => extract_pdf_text(&paths[0], true),
        "pdf.numbers" => add_pdf_page_numbers(&paths[0]),
        "pdf.lock" => protect_or_watermark_pdf(&paths[0], "CONFIDENTIAL"),
        "pdf.more" => file_info(paths),

        // File / Document
        "file.pdf" => convert_doc_to_pdf(&paths[0]),
        "file.share" => reveal_in_shell(&paths[0]),
        "file.move" => move_or_copy_to(paths, true),
        "file.copyto" => move_or_copy_to(paths, false),
        "file.terminal" => open_terminal_here(&paths[0]),
        "file.path" | "file.path.full" => copy_path(paths, false),
        "file.path.name" => copy_path(paths, true),
        "file.zip" => zip_files(paths),
        "file.copy" => duplicate_files(paths),
        "file.info" | "file.more" => file_info(paths),
        "file.undo" => undo_last_file_op(),

        other => Err(format!("\"{other}\" isn't built yet")),
    }
}
