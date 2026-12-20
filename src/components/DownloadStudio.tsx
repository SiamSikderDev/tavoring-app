import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  X,
  Download,
  FolderOpen,
  Link2,
  Play,
  Cookie,
  Captions,
  Scissors,
  RefreshCw,
} from "lucide-react";

interface WebFormatOption {
  id: string;
  label: string;
  height: number;
  size_text: string;
}

interface WebVideoMeta {
  url: string;
  title: string;
  uploader: string;
  platform: string;
  duration: number;
  duration_text: string;
  thumbnail: string;
  formats: WebFormatOption[];
}

interface DownloadProgress {
  percent: number;
  speed: string;
  eta: string;
  status: string;
}

interface Props {
  initialUrl: string;
  initialMode?: "video" | "audio" | "gif";
  onClose: () => void;
}

const VIDEO_FORMATS = ["mp4", "mkv", "webm", "mov"] as const;
const AUDIO_FORMATS = ["mp3", "m4a", "wav", "flac"] as const;
const COOKIE_BROWSERS = ["none", "chrome", "edge", "firefox", "brave"] as const;
const SUB_MODES = ["off", "embed", "srt"] as const;

export function DownloadStudio({ initialUrl, initialMode = "video", onClose }: Props) {
  const [url, setUrl] = useState(initialUrl);
  const [meta, setMeta] = useState<WebVideoMeta | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [mode, setMode] = useState<"video" | "audio" | "gif">(initialMode);
  const [format, setFormat] = useState<string>(initialMode === "audio" ? "mp3" : "mp4");
  const [quality, setQuality] = useState<string>("1080");
  const [trimStart, setTrimStart] = useState("00:00");
  const [trimEnd, setTrimEnd] = useState("");
  const [subs, setSubs] = useState<(typeof SUB_MODES)[number]>("off");
  const [cookies, setCookies] = useState<(typeof COOKIE_BROWSERS)[number]>("none");
  const [outputDir, setOutputDir] = useState<string>("");

  const [downloading, setDownloading] = useState(false);
  const [progress, setProgress] = useState<DownloadProgress | null>(null);

  useEffect(() => {
    invoke<string>("get_default_download_dir")
      .then((d) => {
        const saved = localStorage.getItem("ring_download_dir");
        setOutputDir(saved && !saved.endsWith("\\Ring") && !saved.endsWith("/Ring") ? saved : d);
      })
      .catch(() => {});

    const u = listen<DownloadProgress>("download:progress", (e) => {
      setProgress(e.payload);
      if (e.payload.status === "done" || e.payload.status === "error") {
        setDownloading(false);
      }
    });
    return () => {
      u.then((f) => f());
    };
  }, []);

  const probe = async (targetUrl: string, browser: string) => {
    const clean = targetUrl.trim();
    if (!clean) return;
    setLoading(true);
    setError(null);
    try {
      const res = await invoke<WebVideoMeta>("probe_web_video", {
        url: clean,
        cookies: browser === "none" ? null : browser,
      });
      setMeta(res);
      if (res.formats.length > 0) {
        const preferred = res.formats.find((f) => f.id === "1080") ?? res.formats[0];
        setQuality(preferred.id);
      }
      if (res.duration_text) {
        setTrimEnd(res.duration_text);
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (initialUrl.trim()) {
      probe(initialUrl, cookies);
    }
  }, [initialUrl]);

  const handleModeChange = (next: "video" | "audio" | "gif") => {
    setMode(next);
    if (next === "audio") setFormat("mp3");
    else if (next === "gif") setFormat("gif");
    else setFormat("mp4");
  };

  const handlePickFolder = async () => {
    const picked = await invoke<string | null>("pick_download_folder");
    if (picked) {
      setOutputDir(picked);
      localStorage.setItem("ring_download_dir", picked);
    }
  };

  const handleDownload = async () => {
    if (!url.trim() || downloading) return;
    setDownloading(true);
    setError(null);
    setProgress({ percent: 2, speed: "Starting…", eta: "…", status: "downloading" });
    try {
      const useTrim =
        trimStart.trim() !== "" &&
        trimEnd.trim() !== "" &&
        (trimStart.trim() !== "00:00" || (meta && trimEnd.trim() !== meta.duration_text));
      await invoke<string>("download_web_video", {
        req: {
          url: url.trim(),
          mode,
          format,
          quality,
          trim_start: useTrim ? trimStart.trim() : null,
          trim_end: useTrim ? trimEnd.trim() : null,
          subs,
          cookies,
          output_dir: outputDir || null,
        },
      });
    } catch (e) {
      setError(String(e));
      setDownloading(false);
    }
  };

  const handleCancel = () => {
    invoke("cancel_web_download");
    setDownloading(false);
    setProgress(null);
  };

  const cycleSubs = () => {
    const idx = SUB_MODES.indexOf(subs);
    setSubs(SUB_MODES[(idx + 1) % SUB_MODES.length]);
  };

  const cycleCookies = () => {
    const idx = COOKIE_BROWSERS.indexOf(cookies);
    const next = COOKIE_BROWSERS[(idx + 1) % COOKIE_BROWSERS.length];
    setCookies(next);
  };

  const formatsList = mode === "audio" ? AUDIO_FORMATS : VIDEO_FORMATS;
  const qualityOptions: WebFormatOption[] =
    meta?.formats ?? [
      { id: "2160", label: "2160p 4K", height: 2160, size_text: "Best" },
      { id: "1080", label: "1080p HD", height: 1080, size_text: "Auto" },
      { id: "720", label: "720p HD", height: 720, size_text: "Auto" },
      { id: "480", label: "480p SD", height: 480, size_text: "Auto" },
    ];

  return (
    <div
      className="flex h-full w-full flex-col bg-[#141517] text-[#F6F7F9]"
      style={{ fontFamily: "var(--v2-font-sans)" }}
    >
      {/* Top Bar — matches Download Studio v2 */}
      <header
        data-tauri-drag-region
        className="flex h-[68px] shrink-0 items-center justify-between border-b border-[#2E3036] bg-[#141517] px-6"
      >
        <button
          onClick={onClose}
          className="flex h-9 w-9 items-center justify-center rounded-full bg-[#1E1F22] text-[#F6F7F9] hover:bg-[#26272B]"
          title="Close"
        >
          <X size={16} />
        </button>

        <div className="flex items-center gap-2.5">
          <span className="text-[15px] font-bold tracking-[-0.01em]">Download Studio</span>
          <span className="rounded-full bg-[#8B7CFF] px-3 py-1 text-[12px] font-bold text-[#FFFFFF]">
            {meta?.platform ?? "Web Video"}
          </span>
        </div>

        <button
          onClick={handleDownload}
          disabled={downloading || !url.trim()}
          className="flex items-center gap-1.5 rounded-full bg-[#D7FF66] px-5 py-2 text-[13px] font-bold text-[#111214] transition-transform hover:scale-[1.02] disabled:opacity-50"
        >
          <Download size={15} strokeWidth={2.4} />
          <span>{downloading ? "Downloading…" : "Download"}</span>
        </button>
      </header>

      {/* 2-Column Body */}
      <div className="flex flex-1 gap-5 overflow-hidden p-6">
        {/* Left Column: Preview Card + Live Progress */}
        <div className="flex w-[348px] shrink-0 flex-col gap-4">
          <div className="flex flex-col gap-3.5 rounded-[24px] border border-[#2E3036] bg-[#1E1F22] p-4">
            <div className="relative flex h-[184px] w-full items-center justify-center overflow-hidden rounded-[18px] bg-[#26272B]">
              {meta?.thumbnail ? (
                <img src={meta.thumbnail} alt={meta.title} className="h-full w-full object-cover" />
              ) : (
                <span className="text-xs font-semibold text-[#8E929B]">
                  {loading ? "Inspecting video…" : "Paste a video URL below"}
                </span>
              )}
              <div className="absolute flex h-11 w-11 items-center justify-center rounded-full bg-[#D7FF66] text-[#111214]">
                <Play size={16} fill="currentColor" />
              </div>
              {meta?.duration_text && (
                <div className="absolute right-2.5 bottom-2.5 rounded-full bg-[#111214] px-2.5 py-1 font-mono text-[12px] font-bold text-[#F6F7F9]">
                  {meta.duration_text}
                </div>
              )}
            </div>

            <div className="flex flex-col gap-1">
              <div className="line-clamp-2 text-[15px] font-bold leading-snug text-[#F6F7F9]">
                {meta?.title ?? (loading ? "Fetching video details…" : "Ready to download")}
              </div>
              <div className="truncate text-[12px] font-medium text-[#8E929B]">
                {meta ? `${meta.uploader} · ${meta.formats.length} qualities` : "YouTube · TikTok · Instagram · Facebook · Pinterest"}
              </div>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                probe(url, cookies);
              }}
              className="flex items-center gap-2 rounded-full border border-[#2E3036] bg-[#141517] px-3.5 py-2"
            >
              <Link2 size={14} className="shrink-0 text-[#8E929B]" />
              <input
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="Paste video URL…"
                className="w-full bg-transparent text-[12px] text-[#F6F7F9] placeholder-[#8E929B] outline-none"
              />
              <button
                type="submit"
                disabled={loading}
                className="shrink-0 text-[#8E929B] hover:text-[#D7FF66]"
                title="Refresh video metadata"
              >
                <RefreshCw size={13} className={loading ? "animate-spin" : ""} />
              </button>
            </form>

            {error && <p className="text-[11px] font-medium text-[#FF6B5E]">{error}</p>}
          </div>

          {/* Progress Card */}
          <div className="flex flex-col gap-3 rounded-[24px] border border-[#2E3036] bg-[#1E1F22] p-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex flex-col">
                <span className="text-[13px] font-bold text-[#F6F7F9]">
                  {progress
                    ? progress.status === "done"
                      ? "Download complete"
                      : progress.status === "error"
                        ? "Download failed"
                        : `Downloading ${Math.round(progress.percent)}%`
                    : "Ready"}
                </span>
                <span className="font-mono text-[12px] text-[#8E929B]">
                  {progress
                    ? `${progress.speed || "—"}${progress.eta ? ` · ${progress.eta}` : ""}`
                    : "100% local via yt-dlp + ffmpeg"}
                </span>
              </div>
              {downloading && (
                <button
                  onClick={handleCancel}
                  className="rounded-full bg-[#FFFFFF] px-3.5 py-1.5 text-[12px] font-bold text-[#111214]"
                >
                  Cancel
                </button>
              )}
            </div>
            <div className="h-2.5 w-full overflow-hidden rounded-full bg-[#26272B]">
              <div
                className="h-full rounded-full bg-[#D7FF66] transition-all duration-150"
                style={{ width: `${progress ? Math.max(4, progress.percent) : 0}%` }}
              />
            </div>
          </div>
        </div>

        {/* Right Column: Mode, Format, Quality, Extras, Destination */}
        <div className="flex flex-1 flex-col justify-between gap-4 rounded-[24px] border border-[#2E3036] bg-[#1E1F22] p-5">
          {/* Mode */}
          <div className="flex flex-col gap-2">
            <span className="text-[12px] font-bold uppercase tracking-wider text-[#8E929B]">Mode</span>
            <div className="flex items-center gap-2">
              {(
                [
                  { id: "video", label: "Video + Audio" },
                  { id: "audio", label: "Audio Only" },
                  { id: "gif", label: "GIF Clip" },
                ] as const
              ).map((m) => (
                <button
                  key={m.id}
                  onClick={() => handleModeChange(m.id)}
                  className={`rounded-full px-4 py-2 text-[13px] font-bold transition-colors ${
                    mode === m.id
                      ? "bg-[#D7FF66] text-[#111214]"
                      : "bg-[#26272B] text-[#F6F7F9] hover:bg-[#2E3036]"
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          {/* Format */}
          {mode !== "gif" && (
            <div className="flex flex-col gap-2">
              <span className="text-[12px] font-bold uppercase tracking-wider text-[#8E929B]">Format</span>
              <div className="flex items-center gap-2">
                {formatsList.map((f) => (
                  <button
                    key={f}
                    onClick={() => setFormat(f)}
                    className={`rounded-full px-4 py-2 text-[13px] font-bold uppercase transition-colors ${
                      format === f
                        ? "bg-[#D7FF66] text-[#111214]"
                        : "bg-[#26272B] text-[#F6F7F9] hover:bg-[#2E3036]"
                    }`}
                  >
                    {f}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Quality Grid */}
          {mode === "video" && (
            <div className="flex flex-col gap-2">
              <span className="text-[12px] font-bold uppercase tracking-wider text-[#8E929B]">Quality</span>
              <div className="grid grid-cols-2 gap-2.5">
                {qualityOptions.slice(0, 4).map((q) => {
                  const active = quality === q.id;
                  return (
                    <button
                      key={q.id}
                      onClick={() => setQuality(q.id)}
                      className={`flex items-center justify-between rounded-[16px] px-4 py-3 text-left transition-colors ${
                        active
                          ? "bg-[#D7FF66] text-[#111214]"
                          : "bg-[#26272B] text-[#F6F7F9] hover:bg-[#2E3036]"
                      }`}
                    >
                      <span className="text-[13px] font-bold">{q.label}</span>
                      <span
                        className={`font-mono text-[12px] font-bold ${
                          active ? "text-[#111214]" : "text-[#8E929B]"
                        }`}
                      >
                        {q.size_text}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Extras: Trim, Subtitles, Cookies */}
          <div className="grid grid-cols-3 gap-2.5">
            <div className="flex items-center gap-1.5 rounded-[16px] border border-[#2E3036] bg-[#141517] px-3 py-2.5">
              <Scissors size={14} className="shrink-0 text-[#D7FF66]" />
              <input
                value={trimStart}
                onChange={(e) => setTrimStart(e.target.value)}
                className="w-12 bg-transparent font-mono text-[12px] font-semibold text-[#F6F7F9] outline-none"
                title="Trim start (MM:SS)"
              />
              <span className="text-[11px] text-[#8E929B]">→</span>
              <input
                value={trimEnd}
                onChange={(e) => setTrimEnd(e.target.value)}
                placeholder="End"
                className="w-12 bg-transparent font-mono text-[12px] font-semibold text-[#F6F7F9] outline-none"
                title="Trim end (MM:SS)"
              />
            </div>

            <button
              onClick={cycleSubs}
              className="flex items-center justify-center gap-2 rounded-[16px] border border-[#2E3036] bg-[#141517] px-3 py-2.5 text-[12px] font-semibold text-[#F6F7F9] hover:border-[#D7FF66]"
              title="Click to cycle subtitle mode"
            >
              <Captions size={14} className="text-[#8E929B]" />
              <span>Subs: {subs === "off" ? "Off" : subs === "embed" ? "Embed" : "SRT"}</span>
            </button>

            <button
              onClick={cycleCookies}
              className={`flex items-center justify-center gap-2 rounded-[16px] px-3 py-2.5 text-[12px] font-bold transition-colors ${
                cookies !== "none"
                  ? "bg-[#8B7CFF] text-[#FFFFFF]"
                  : "border border-[#2E3036] bg-[#141517] text-[#F6F7F9] hover:border-[#8B7CFF]"
              }`}
              title="Use browser cookies for private/login-gated videos"
            >
              <Cookie size={14} />
              <span className="capitalize">Cookies: {cookies === "none" ? "Off" : cookies}</span>
            </button>
          </div>

          {/* Save Destination */}
          <div className="flex items-center justify-between border-t border-[#2E3036] pt-3">
            <div className="min-w-0 pr-3">
              <div className="text-[12px] text-[#8E929B]">Save destination</div>
              <div className="truncate font-mono text-[13px] font-bold text-[#F6F7F9]">
                {outputDir || "Downloads"}
              </div>
            </div>
            <button
              onClick={handlePickFolder}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#FFFFFF] text-[#111214] transition-transform hover:scale-105"
              title="Choose download folder"
            >
              <FolderOpen size={15} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
