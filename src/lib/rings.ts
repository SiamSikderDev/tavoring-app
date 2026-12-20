import {
  ArrowRightLeft, CircleArrowDown, SquareUser, Crop, PenTool, File as FileIcon, Hand, CircleEllipsis,
  Scissors, Gauge, FilePlus2, PenLine, Lock, Split, LayoutGrid, ScanText,
  FolderInput, ClipboardList, Scan, AppWindow, Zap, Contrast, Music, ToggleRight,
  ImagePlus, UserMinus, Layers, SquareSplitHorizontal,
  Pin, Radio, FolderPlus, Terminal, Link2, Download, SlidersHorizontal, Captions, Image as ImageIcon, type LucideIcon,
} from "lucide-react";

export type RingId = "photo" | "video" | "audio" | "pdf" | "file" | "quick" | "download";
export interface SubTool { id: string; label: string; icon?: LucideIcon }
export interface Tool { id: string; label: string; hint: string; icon: LucideIcon; subs?: SubTool[] }
export interface Ring { id: RingId; title: string; trigger: string; tools: Tool[] }

const t = (id: string, label: string, hint: string, icon: LucideIcon, subs?: SubTool[]): Tool => ({
  id, label, hint, icon, subs,
});

/** Slot 0 is the wedge just right of 12 o'clock; slots run clockwise. 8 per ring. */
export const RINGS: Record<RingId, Ring> = {
  photo: { id: "photo", title: "Photo", trigger: "Ctrl + Alt on a photo", tools: [
    t("img.convert", "Convert", "PNG, JPG, PDF or WebP", ArrowRightLeft, [
      { id: "img.convert.png", label: "PNG" },
      { id: "img.convert.jpg", label: "JPG" },
      { id: "img.convert.pdf", label: "PDF" },
      { id: "img.convert.webp", label: "WebP" },
    ]),
    t("img.compress", "Compress", "Pick a size, see it first", CircleArrowDown),
    t("img.bg", "Background", "Remove it, or add a new one", SquareUser, [
      { id: "img.bg.remove", label: "Remove BG", icon: UserMinus },
      { id: "img.bg.add", label: "Add BG", icon: ImagePlus },
    ]),
    t("img.crop", "Crop", "Frame it, then save a copy", Crop),
    t("img.annotate", "Annotate", "Arrows, notes, redact", PenTool),
    t("img.file", "File", "Rename, move, zip", FileIcon),
    t("img.share", "Share Safely", "Faces and names hidden", Hand),
    t("more", "More", "Resize, rotate, B&W, info", CircleEllipsis, [
      { id: "img.resize50", label: "50%" },
      { id: "img.rotate", label: "90°" },
      { id: "img.grayscale", label: "B&W" },
      { id: "file.info", label: "Info" },
    ]),
  ]},
  video: { id: "video", title: "Video", trigger: "Ctrl + Alt on a video", tools: [
    t("vid.convert", "Convert", "MP4, MOV, GIF, M4A or WAV", ArrowRightLeft, [
      { id: "vid.convert.mp4", label: "MP4" },
      { id: "vid.convert.mov", label: "MOV" },
      { id: "vid.gif", label: "GIF" },
      { id: "vid.audio", label: "M4A" },
      { id: "vid.audio.wav", label: "WAV" },
    ]),
    t("vid.compress", "Compress", "Aim for a size, estimated first", CircleArrowDown),
    t("vid.trim", "Trim", "Cut the ends", SquareSplitHorizontal),
    t("vid.speed", "Speed", "Half time to double", Gauge, [
      { id: "vid.speed.05", label: "0.5×" },
      { id: "vid.speed.15", label: "1.5×" },
      { id: "vid.speed.20", label: "2×" },
      { id: "vid.mute", label: "Mute" },
    ]),
    t("vid.crop", "Crop", "Frame the picture", Crop, [
      { id: "vid.crop.1x1", label: "1:1" },
      { id: "vid.crop.16x9", label: "16:9" },
      { id: "vid.crop.9x16", label: "9:16" },
      { id: "vid.crop.4x3", label: "4:3" },
    ]),
    t("vid.split", "Split", "Cut it into two halves", Scissors),
    t("vid.join", "Join", "Several clips, one file", Layers),
    t("vid.file", "File", "Frame, zip, copy, reveal", FileIcon, [
      { id: "vid.frames", label: "Frame" },
      { id: "file.zip", label: "Zip" },
      { id: "file.copy", label: "Copy" },
      { id: "img.file", label: "Reveal" },
    ]),
  ]},
  audio: { id: "audio", title: "Audio", trigger: "Ctrl + Alt on audio", tools: [
    t("aud.convert", "Convert", "M4A, MP3, WAV, FLAC or AIFF", ArrowRightLeft, [
      { id: "aud.convert.m4a", label: "M4A" },
      { id: "aud.convert.mp3", label: "MP3" },
      { id: "aud.convert.wav", label: "WAV" },
      { id: "aud.convert.flac", label: "FLAC" },
      { id: "aud.convert.aiff", label: "AIFF" },
    ]),
    t("aud.compress", "Compress", "Smaller, estimated first", CircleArrowDown),
    t("aud.trim", "Trim", "Keep the part you need", SquareSplitHorizontal),
    t("aud.speed", "Speed", "Half time to double", Gauge, [
      { id: "aud.speed.05", label: "0.5×" },
      { id: "aud.speed.125", label: "1.25×" },
      { id: "aud.speed.15", label: "1.5×" },
      { id: "aud.speed.20", label: "2×" },
    ]),
    t("aud.crop", "Crop", "Trim selection", Crop),
    t("aud.split", "Split", "Cut it into parts", Scissors),
    t("aud.join", "Join", "Several, one file", Layers),
    t("aud.file", "File", "Info, zip, copy, reveal", FileIcon, [
      { id: "file.info", label: "Info" },
      { id: "file.zip", label: "Zip" },
      { id: "file.copy", label: "Copy" },
      { id: "img.file", label: "Reveal" },
    ]),
  ]},
  pdf: { id: "pdf", title: "PDF", trigger: "Ctrl + Alt on a PDF", tools: [
    t("pdf.merge", "Merge", "Several files, one PDF", FilePlus2),
    t("pdf.sign", "Sign", "Draw a signature, fill text", PenLine),
    t("pdf.lock", "Protect", "Lock or watermark PDF", Lock),
    t("pdf.split", "Split", "Pull pages out", Split),
    t("pdf.compress", "Compress", "The size shown first", CircleArrowDown),
    t("pdf.organize", "Organize", "Reorder, rotate, delete", LayoutGrid),
    t("pdf.ocr", "Copy Text", "Every word, ready to paste", ScanText),
    t("pdf.more", "More", "Page numbers, TXT, zip, info", CircleEllipsis, [
      { id: "pdf.numbers", label: "Page No." },
      { id: "pdf.totxt", label: "To TXT" },
      { id: "file.zip", label: "Zip" },
      { id: "file.info", label: "Info" },
    ]),
  ]},
  file: { id: "file", title: "File", trigger: "Ctrl + Alt on a file", tools: [
    t("file.pdf", "Convert", "Word, text or images to PDF", ArrowRightLeft),
    t("file.float", "Float", "Pin it beside your window", Pin),
    t("file.share", "Share", "Reveal or share nearby", Radio),
    t("file.move", "Move To", "Move it, with Undo", FolderInput),
    t("file.copyto", "Copy To", "A copy, with Undo", FolderPlus),
    t("file.terminal", "Terminal", "A Terminal in its folder", Terminal),
    t("file.path", "Path", "Copy its path or name", Link2, [
      { id: "file.path.full", label: "Path" },
      { id: "file.path.name", label: "Name" },
    ]),
    t("file.more", "More", "Zip, duplicate, info, undo", CircleEllipsis, [
      { id: "file.zip", label: "Zip" },
      { id: "file.copy", label: "Copy" },
      { id: "file.info", label: "Info" },
      { id: "file.undo", label: "Undo" },
    ]),
  ]},
  quick: { id: "quick", title: "Quick Tools", trigger: "Win + Alt anywhere", tools: [
    t("q.clip", "Clipboard", "Everything you copied, searchable", ClipboardList),
    t("q.shot", "Screenshot", "An area, a window or the screen", Scan, [
      { id: "q.shot.area", label: "Area" },
      { id: "q.shot.full", label: "Screen" },
    ]),
    t("q.focus", "Focus", "Everything else steps back", AppWindow),
    t("q.awake", "Awake", "Keep the PC on, lid closed", Zap, [
      { id: "q.awake.toggle", label: "Toggle" },
      { id: "q.awake.1h", label: "1h" },
      { id: "q.awake.3h", label: "3h" },
      { id: "q.awake.8h", label: "8h" },
    ]),
    t("q.windows", "Task View", "Every window at once", LayoutGrid),
    t("q.dark", "Dark Mode", "Switch in one move", Contrast),
    t("q.music", "Music", "Play, pause, next, prev", Music, [
      { id: "q.music.play", label: "Play" },
      { id: "q.music.next", label: "Next" },
      { id: "q.music.prev", label: "Prev" },
      { id: "q.mute", label: "Mute" },
    ]),
    t("q.utils", "Utilities", "Colour, Lock, Clean Keyboard, Mute", ToggleRight, [
      { id: "q.color", label: "Colour" },
      { id: "q.lock", label: "Lock" },
      { id: "q.clean", label: "Clean" },
      { id: "q.mute", label: "Mute" },
    ]),
  ]},
  download: { id: "download", title: "Download", trigger: "Alt + Right Click on any web video", tools: [
    t("dl.video", "Video MP4", "4K, 1080p, 720p or 480p", Download, [
      { id: "dl.video.2160", label: "4K" },
      { id: "dl.video.1080", label: "1080p" },
      { id: "dl.video.720", label: "720p" },
      { id: "dl.video.480", label: "480p" },
    ]),
    t("dl.audio", "Audio Only", "MP3, M4A, WAV or FLAC", Music, [
      { id: "dl.audio.mp3", label: "MP3" },
      { id: "dl.audio.m4a", label: "M4A" },
      { id: "dl.audio.wav", label: "WAV" },
      { id: "dl.audio.flac", label: "FLAC" },
    ]),
    t("dl.studio", "Studio", "Pick format, quality, trim & cookies", SlidersHorizontal),
    t("dl.subs", "Subtitles", "Download SRT or VTT captions", Captions, [
      { id: "dl.subs.srt", label: "SRT" },
      { id: "dl.subs.vtt", label: "VTT" },
    ]),
    t("dl.thumb", "Thumbnail", "Save full-res cover image", ImageIcon),
    t("dl.gif", "Clip / GIF", "Trim and export a short GIF", Scissors),
    t("dl.copy", "Copy URL", "Copy clean video link", Link2),
    t("dl.saveto", "Save To…", "Choose folder then download", FolderInput),
  ]},
};
