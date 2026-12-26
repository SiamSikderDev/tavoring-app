import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import {
  ArrowLeft,
  ArrowUp,
  Check,
  ChevronRight,
  CircleDot,
  ExternalLink,
  FileCode,
  FileImage,
  FileText,
  Film,
  Folder,
  Music,
  Pause,
  Play,
  Plus,
  Search,
  SkipBack,
  SkipForward,
  X,
} from "lucide-react";
import { useAccent } from "@/lib/theme";
import { sfx } from "@/lib/sfx";

interface FoundFile {
  name: string;
  path: string;
  folder: string;
  size_text: string;
  modified_text: string;
}

interface FloatPreview {
  name: string;
  path: string;
  size: string;
  kind: "image" | "text" | "meta" | string;
  content: string;
}

interface StoredTrack {
  id: string;
  title: string;
  artist: string;
  filename: string;
  stored_path: string;
  size_text: string;
  ext: string;
}

interface BrowseEntry {
  name: string;
  path: string;
  is_dir: boolean;
  size_text: string;
  ext: string;
}

interface QuickDir {
  label: string;
  path: string;
}

interface BrowseResult {
  current_dir: string;
  parent_dir: string | null;
  quick_dirs: QuickDir[];
  entries: BrowseEntry[];
}

interface BatteryInfo {
  percent: number;
  charging: boolean;
}

type Mode = "idle" | "media" | "search";

function fileExt(name: string): string {
  const idx = name.lastIndexOf(".");
  return idx >= 0 ? name.slice(idx + 1).toUpperCase() : "FILE";
}

function fmtTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

function FileTypeIcon({
  name,
  active,
  accentInk,
}: {
  name: string;
  active: boolean;
  accentInk: string;
}) {
  const ext = fileExt(name).toLowerCase();
  const color = active ? accentInk : "#8E929B";
  if (["png", "jpg", "jpeg", "webp", "gif", "bmp", "svg"].includes(ext)) {
    return <FileImage size={13} style={{ color }} className="shrink-0" />;
  }
  if (["mp4", "mov", "mkv", "avi", "webm"].includes(ext)) {
    return <Film size={13} style={{ color }} className="shrink-0" />;
  }
  if (["mp3", "wav", "m4a", "flac", "ogg"].includes(ext)) {
    return <Music size={13} style={{ color }} className="shrink-0" />;
  }
  if (["ts", "tsx", "js", "jsx", "rs", "py", "json", "css", "html", "md"].includes(ext)) {
    return <FileCode size={13} style={{ color }} className="shrink-0" />;
  }
  return <FileText size={13} style={{ color }} className="shrink-0" />;
}

/** Concave MacBook-style hardware notch shell (#000000 solid, zero glass/blur). */
function NotchShell({
  width,
  bottomRadius = 28,
  children,
}: {
  width: number;
  bottomRadius?: number;
  children: React.ReactNode;
}) {
  return (
    <div className="relative flex items-start justify-center">
      {/* Left concave inverted ear */}
      <svg
        width="24"
        height="24"
        viewBox="0 0 24 24"
        className="-mr-[1px] shrink-0"
        aria-hidden="true"
      >
        <path d="M0 0 H24 V24 A24 24 0 0 0 0 0 Z" fill="#000000" />
      </svg>

      {/* Solid pitch-black hardware body */}
      <div
        className="shrink-0 bg-[#000000] text-[#FFFFFF] transition-all duration-150"
        style={{
          width: `${width}px`,
          borderBottomLeftRadius: `${bottomRadius}px`,
          borderBottomRightRadius: `${bottomRadius}px`,
        }}
      >
        {children}
      </div>

      {/* Right concave inverted ear */}
      <svg
        width="24"
        height="24"
        viewBox="0 0 24 24"
        className="-ml-[1px] shrink-0"
        aria-hidden="true"
      >
        <path d="M0 0 H24 A24 24 0 0 0 0 24 Z" fill="#000000" />
      </svg>
    </div>
  );
}

function BatteryPill({ battery, accent }: { battery: BatteryInfo; accent: string }) {
  const fillW = Math.max(2, Math.round((battery.percent / 100) * 16));
  return (
    <div
      className="flex items-center gap-[2px]"
      title={`Battery ${battery.percent}%${battery.charging ? " (Charging)" : ""}`}
    >
      <div className="flex h-[13px] w-[22px] items-center rounded-[4px] border border-[#6E737D] p-[2px]">
        <div
          className="h-full rounded-[1.5px]"
          style={{
            width: `${fillW}px`,
            backgroundColor: battery.percent <= 20 ? "#FB7185" : accent,
          }}
        />
      </div>
      <div className="h-[5px] w-[2px] rounded-r-[1px] bg-[#6E737D]" />
    </div>
  );
}

/**
 * TavoRing Dynamic Notch — Boring Notch Hardware Aesthetic
 * 100% solid pitch-black (#000000) with concave top ears, zero glass/blur.
 *   1. Built-in Music Player with native inline Notch File Picker & persistent storage
 *   2. Full-Bleed File Search & Instant Preview with bottom-center scrollable pills
 */
export default function VoiceIslandWindow() {
  const [mode, setMode] = useState<Mode>("idle");

  // Built-in Stored Music Library & Audio Player
  const [tracks, setTracks] = useState<StoredTrack[]>([]);
  const [trackIdx, setTrackIdx] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [loadingAudio, setLoadingAudio] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [eqBars, setEqBars] = useState<number[]>([6, 6, 6, 6]);
  const [battery, setBattery] = useState<BatteryInfo>({ percent: 100, charging: true });

  // Inline Native Music File Picker (lives right inside the Notch!)
  const [pickingMusic, setPickingMusic] = useState(false);
  const [browseDir, setBrowseDir] = useState<string | null>(null);
  const [browseQuery, setBrowseQuery] = useState("");
  const [browseData, setBrowseData] = useState<BrowseResult | null>(null);
  const [browseLoading, setBrowseLoading] = useState(false);
  const [pickedPaths, setPickedPaths] = useState<string[]>([]);

  // File Search + Full-Bleed Preview
  const [searchQuery, setSearchQuery] = useState("");
  const [searchFiles, setSearchFiles] = useState<FoundFile[]>([]);
  const [searching, setSearching] = useState(false);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [preview, setPreview] = useState<FloatPreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);

  const { accent, accentInk } = useAccent();
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const loadedTrackIdRef = useRef<string | null>(null);
  const dataUrlCacheRef = useRef<Map<string, string>>(new Map());
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const pickerInputRef = useRef<HTMLInputElement | null>(null);
  const pillsRef = useRef<HTMLDivElement | null>(null);
  const musicPillsRef = useRef<HTMLDivElement | null>(null);
  const modeRef = useRef<Mode>("idle");
  modeRef.current = mode;

  const activeTrack = tracks[trackIdx] ?? null;
  const trimmedQuery = searchQuery.trim();
  const selectedFile = trimmedQuery ? (searchFiles[selectedIdx] ?? null) : null;

  const ensureAnalyser = () => {
    const audio = audioRef.current;
    if (!audio || analyserRef.current) return;
    try {
      const ctx = new AudioContext();
      const src = ctx.createMediaElementSource(audio);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 64;
      analyser.smoothingTimeConstant = 0.72;
      src.connect(analyser);
      analyser.connect(ctx.destination);
      audioCtxRef.current = ctx;
      analyserRef.current = analyser;
    } catch {
      // ignore if already connected
    }
  };

  const playTrackByObj = async (track: StoredTrack, autoPlay = true) => {
    const audio = audioRef.current;
    if (!audio) return;
    setLoadingAudio(true);
    try {
      let url = dataUrlCacheRef.current.get(track.id);
      if (!url) {
        url = await invoke<string>("read_media_data_url", { path: track.stored_path });
        dataUrlCacheRef.current.set(track.id, url);
      }
      if (loadedTrackIdRef.current !== track.id) {
        audio.src = url;
        loadedTrackIdRef.current = track.id;
        setCurrentTime(0);
        setDuration(0);
      }
      if (autoPlay) {
        ensureAnalyser();
        if (audioCtxRef.current?.state === "suspended") {
          await audioCtxRef.current.resume().catch(() => {});
        }
        await audio.play();
        setIsPlaying(true);
      }
    } catch {
      setIsPlaying(false);
    } finally {
      setLoadingAudio(false);
    }
  };

  const togglePlayPause = async () => {
    const audio = audioRef.current;
    if (!audio || !activeTrack) return;
    if (isPlaying) {
      audio.pause();
      setIsPlaying(false);
      return;
    }
    if (loadedTrackIdRef.current !== activeTrack.id || !audio.src) {
      await playTrackByObj(activeTrack, true);
    } else {
      ensureAnalyser();
      if (audioCtxRef.current?.state === "suspended") {
        await audioCtxRef.current.resume().catch(() => {});
      }
      await audio.play().catch(() => {});
      setIsPlaying(true);
    }
  };

  const playNext = () => {
    if (tracks.length === 0) return;
    const next = (trackIdx + 1) % tracks.length;
    setTrackIdx(next);
    playTrackByObj(tracks[next], true);
  };

  const playPrev = () => {
    if (tracks.length === 0) return;
    const audio = audioRef.current;
    if (audio && audio.currentTime > 3) {
      audio.currentTime = 0;
      return;
    }
    const prev = (trackIdx - 1 + tracks.length) % tracks.length;
    setTrackIdx(prev);
    playTrackByObj(tracks[prev], true);
  };

  const openInlinePicker = () => {
    setPickingMusic(true);
    setPickedPaths([]);
    setBrowseQuery("");
    setTimeout(() => pickerInputRef.current?.focus(), 60);
  };

  const commitPickedTracks = async (pathsToAdd: string[]) => {
    if (pathsToAdd.length === 0) return;
    const prevCount = tracks.length;
    const updated = await invoke<StoredTrack[]>("notch_add_music", { paths: pathsToAdd });
    setTracks(updated);
    setPickingMusic(false);
    setPickedPaths([]);
    if (updated.length > prevCount) {
      const firstNewIdx = prevCount;
      setTrackIdx(firstNewIdx);
      playTrackByObj(updated[firstNewIdx], true);
    }
  };

  const togglePickPath = (path: string) => {
    setPickedPaths((prev) =>
      prev.includes(path) ? prev.filter((p) => p !== path) : [...prev, path]
    );
  };

  const handleRemoveTrack = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const audio = audioRef.current;
    const removingActive = activeTrack?.id === id;
    if (removingActive && audio) {
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
      loadedTrackIdRef.current = null;
      setIsPlaying(false);
      setCurrentTime(0);
      setDuration(0);
    }
    dataUrlCacheRef.current.delete(id);
    const updated = await invoke<StoredTrack[]>("notch_remove_music", { id });
    setTracks(updated);
    setTrackIdx((i) => Math.max(0, Math.min(i, updated.length - 1)));
  };

  const refreshLibraryAndBattery = async () => {
    try {
      const [list, b] = await Promise.all([
        invoke<StoredTrack[]>("notch_list_music"),
        invoke<BatteryInfo>("notch_get_battery"),
      ]);
      setTracks(list);
      setBattery(b);
    } catch {
      // ignore
    }
  };

  const openSearchMode = (initialQuery = "") => {
    setPickingMusic(false);
    setMode("search");
    setSearchQuery(initialQuery);
    if (!initialQuery.trim()) {
      setSearchFiles([]);
      setPreview(null);
      setSelectedIdx(0);
    }
    setTimeout(() => searchInputRef.current?.focus(), 60);
  };

  const openMediaMode = () => {
    setMode("media");
    refreshLibraryAndBattery();
  };

  const dismiss = () => {
    setMode("idle");
    setPickingMusic(false);
    sfx.ringClose();
    invoke("voice_hide_island");
  };

  // Load saved library once on startup
  useEffect(() => {
    refreshLibraryAndBattery();
  }, []);

  // Load inline music browser entries whenever picker is open / dir or query changes
  useEffect(() => {
    if (mode !== "media" || !pickingMusic) return;
    let cancelled = false;
    setBrowseLoading(true);
    const t = window.setTimeout(async () => {
      try {
        const res = await invoke<BrowseResult>("notch_browse_music", {
          dir: browseDir,
          query: browseQuery.trim() || null,
        });
        if (!cancelled) {
          setBrowseData(res);
          setBrowseLoading(false);
        }
      } catch {
        if (!cancelled) setBrowseLoading(false);
      }
    }, 90);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [mode, pickingMusic, browseDir, browseQuery]);

  // Real audio-reactive 4-bar equalizer loop while playing
  useEffect(() => {
    if (!isPlaying || mode !== "media" || pickingMusic) {
      setEqBars([6, 6, 6, 6]);
      return;
    }
    let raf = 0;
    const bins = new Uint8Array(32);
    const tick = () => {
      const analyser = analyserRef.current;
      if (analyser) {
        analyser.getByteFrequencyData(bins);
        const b0 = Math.max(6, Math.round((bins[1] / 255) * 24));
        const b1 = Math.max(6, Math.round((bins[3] / 255) * 24));
        const b2 = Math.max(6, Math.round((bins[6] / 255) * 24));
        const b3 = Math.max(6, Math.round((bins[10] / 255) * 24));
        setEqBars([b0, b1, b2, b3]);
      } else {
        setEqBars([12, 20, 14, 18]);
      }
      raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(raf);
  }, [isPlaying, mode, pickingMusic]);

  // Debounced live file search ONLY when user has typed something
  useEffect(() => {
    if (mode !== "search") return;
    if (!trimmedQuery) {
      setSearchFiles([]);
      setPreview(null);
      setSelectedIdx(0);
      setSearching(false);
      return;
    }
    let cancelled = false;
    setSearching(true);
    const t = window.setTimeout(async () => {
      try {
        const files = await invoke<FoundFile[]>("notch_search_files", {
          query: trimmedQuery,
        });
        if (!cancelled) {
          setSearchFiles(files);
          setSelectedIdx(0);
          setSearching(false);
        }
      } catch {
        if (!cancelled) setSearching(false);
      }
    }, 130);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [mode, trimmedQuery]);

  // Load instant inline preview for currently selected file
  useEffect(() => {
    if (mode !== "search" || !selectedFile) {
      setPreview(null);
      return;
    }
    let cancelled = false;
    setPreviewLoading(true);
    invoke<FloatPreview>("read_float_preview", { path: selectedFile.path })
      .then((p) => {
        if (!cancelled) {
          setPreview(p);
          setPreviewLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setPreview(null);
          setPreviewLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [mode, selectedFile?.path]);

  // Auto-scroll active pill into view
  useEffect(() => {
    const container = pillsRef.current;
    if (!container) return;
    const activeEl = container.children[selectedIdx] as HTMLElement | undefined;
    activeEl?.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" });
  }, [selectedIdx, searchFiles.length]);

  // Keyboard shortcuts & Tauri event listeners
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (pickingMusic) {
          setPickingMusic(false);
        } else {
          dismiss();
        }
      } else if (modeRef.current === "search" && searchFiles.length > 0) {
        if (e.key === "ArrowRight") {
          e.preventDefault();
          setSelectedIdx((i) => Math.min(searchFiles.length - 1, i + 1));
        } else if (e.key === "ArrowLeft") {
          e.preventDefault();
          setSelectedIdx((i) => Math.max(0, i - 1));
        } else if (e.key === "Enter" && selectedFile) {
          e.preventDefault();
          invoke("voice_open_path", { path: selectedFile.path });
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);

    const u1 = listen<{ mode?: string }>("notch:open_mode", (e) => {
      const m = e.payload?.mode || "media";
      sfx.ringOpen();
      if (m === "search") openSearchMode("");
      else openMediaMode();
    });

    const u2 = listen("notch:close", () => {
      setMode("idle");
      setPickingMusic(false);
      sfx.ringClose();
    });

    return () => {
      window.removeEventListener("keydown", onKeyDown);
      u1.then((f) => f());
      u2.then((f) => f());
    };
  }, [searchFiles.length, selectedFile?.path, pickingMusic]);

  const progressPct = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;

  return (
    <div
      className="flex h-full w-full items-start justify-center select-none"
      style={{ fontFamily: "var(--v2-font-sans)" }}
    >
      {/* Persistent audio element — keeps playing smoothly even when Notch is hidden! */}
      <audio
        ref={audioRef}
        onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
        onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
        onEnded={() => playNext()}
        onPause={() => setIsPlaying(false)}
        onPlay={() => setIsPlaying(true)}
      />

      {/* 1. BUILT-IN MUSIC PLAYER NOTCH (+ INLINE NATIVE FILE PICKER) */}
      {mode === "media" && !pickingMusic && (
        <NotchShell width={500} bottomRadius={28}>
          <div className="flex flex-col gap-3 px-[22px] pb-[18px] pt-[12px]">
            {/* Top utility row */}
            <div className="flex items-center justify-between">
              <span className="text-[13px] font-medium text-[#8E929B]">TavoRing Music</span>
              <div className="flex items-center gap-2.5">
                <button
                  onClick={openInlinePicker}
                  className="flex items-center gap-1 rounded-full bg-[#16181C] px-2.5 py-1 text-[11.5px] font-semibold text-[#F6F7F9] transition-colors hover:bg-[#22252C]"
                  title="Add music to library"
                >
                  <Plus size={12} style={{ color: accent }} />
                  <span>Add</span>
                </button>
                <button
                  onClick={() => openSearchMode("")}
                  className="flex items-center gap-1.5 rounded-full bg-[#16181C] px-2.5 py-1 text-[11.5px] font-semibold text-[#C8CCD4] transition-colors hover:bg-[#22252C] hover:text-white"
                  title="Search & Preview Files"
                >
                  <Search size={12} style={{ color: accent }} />
                  <span>Files</span>
                </button>
                <BatteryPill battery={battery} accent={accent} />
                <button
                  onClick={dismiss}
                  className="text-[#8E929B] transition-colors hover:text-white"
                  title="Close (music keeps playing)"
                >
                  <X size={14} />
                </button>
              </div>
            </div>

            {tracks.length === 0 ? (
              /* Empty Library: Clean Add Music CTA */
              <div className="flex h-[108px] w-full flex-col items-center justify-center gap-2.5 rounded-[18px] border border-[#24262C] bg-[#0D0D0D]">
                <div className="text-[13.5px] font-semibold text-[#F6F7F9]">
                  Your music library is empty
                </div>
                <button
                  onClick={openInlinePicker}
                  className="flex items-center gap-1.5 rounded-full px-4 py-1.5 text-[12.5px] font-bold transition-transform hover:scale-[1.03]"
                  style={{ backgroundColor: accent, color: accentInk }}
                >
                  <Plus size={14} strokeWidth={2.5} />
                  <span>Add Music</span>
                </button>
              </div>
            ) : (
              <>
                {/* Main Player Row: Cover + Track Info + Controls + Live Equalizer */}
                <div className="flex items-center justify-between gap-4">
                  <div className="flex min-w-0 items-center gap-4">
                    <div
                      className="flex h-[68px] w-[68px] shrink-0 flex-col items-center justify-center rounded-[14px] bg-[#16181C]"
                      style={{
                        border: isPlaying ? `1.5px solid ${accent}` : "1.5px solid #26282E",
                      }}
                    >
                      <Music size={24} style={{ color: accent }} />
                      <span className="mt-1 font-mono text-[10px] font-bold text-[#8E929B]">
                        {activeTrack?.ext || "MP3"}
                      </span>
                    </div>

                    <div className="flex min-w-0 flex-col gap-1">
                      <div className="truncate text-[15px] font-semibold leading-tight text-white">
                        {activeTrack?.title || "Select a track"}
                      </div>
                      <div className="truncate text-[12.5px] text-[#8E929B]">
                        {loadingAudio
                          ? "Loading audio…"
                          : `${activeTrack?.artist || "Stored Track"} · ${activeTrack?.size_text || ""}`}
                      </div>
                      <div className="mt-1 flex items-center gap-5">
                        <button
                          data-sfx="none"
                          onClick={playPrev}
                          className="text-white transition-transform hover:scale-110 active:scale-95"
                          title="Previous"
                        >
                          <SkipBack size={18} fill="currentColor" />
                        </button>
                        <button
                          data-sfx="none"
                          onClick={togglePlayPause}
                          className="text-white transition-transform hover:scale-110 active:scale-95"
                          title={isPlaying ? "Pause" : "Play"}
                        >
                          {isPlaying ? (
                            <Pause size={19} fill="currentColor" />
                          ) : (
                            <Play size={19} fill="currentColor" />
                          )}
                        </button>
                        <button
                          data-sfx="none"
                          onClick={playNext}
                          className="text-white transition-transform hover:scale-110 active:scale-95"
                          title="Next"
                        >
                          <SkipForward size={18} fill="currentColor" />
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Real Audio-Reactive 4-bar Equalizer */}
                  <div className="flex h-[26px] shrink-0 items-center gap-[3px] pr-1">
                    {eqBars.map((h, i) => (
                      <span
                        key={i}
                        className="w-[3px] rounded-full transition-all duration-75"
                        style={{
                          height: `${h}px`,
                          backgroundColor: isPlaying ? accent : "#4E525A",
                        }}
                      />
                    ))}
                  </div>
                </div>

                {/* Interactive Seek Bar + Time */}
                <div className="flex items-center gap-2.5">
                  <span className="w-[34px] font-mono text-[11px] text-[#8E929B]">
                    {fmtTime(currentTime)}
                  </span>
                  <div
                    onClick={(e) => {
                      const audio = audioRef.current;
                      if (!audio || !duration) return;
                      const rect = e.currentTarget.getBoundingClientRect();
                      const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                      audio.currentTime = ratio * duration;
                      setCurrentTime(audio.currentTime);
                    }}
                    className="relative h-[5px] flex-1 cursor-pointer overflow-hidden rounded-full bg-[#1E2025]"
                  >
                    <div
                      className="h-full rounded-full"
                      style={{ width: `${progressPct}%`, backgroundColor: accent }}
                    />
                  </div>
                  <span className="w-[34px] text-right font-mono text-[11px] text-[#8E929B]">
                    {fmtTime(duration)}
                  </span>
                </div>

                {/* Stored Tracks Horizontal Pill Strip */}
                <div
                  ref={musicPillsRef}
                  onWheel={(e) => {
                    if (musicPillsRef.current && Math.abs(e.deltaY) > 0) {
                      e.preventDefault();
                      musicPillsRef.current.scrollLeft += e.deltaY;
                    }
                  }}
                  className="flex items-center gap-2 overflow-x-auto pt-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
                >
                  {tracks.map((t, idx) => {
                    const active = idx === trackIdx;
                    return (
                      <button
                        key={t.id}
                        data-sfx="none"
                        onClick={() => {
                          setTrackIdx(idx);
                          playTrackByObj(t, true);
                        }}
                        className="flex h-[30px] shrink-0 items-center gap-1.5 rounded-full px-3 text-[12px] whitespace-nowrap transition-transform hover:scale-[1.02]"
                        style={
                          active
                            ? { backgroundColor: accent, color: accentInk, fontWeight: 700 }
                            : {
                                backgroundColor: "#141517",
                                color: "#F6F7F9",
                                border: "1px solid #2E3036",
                                fontWeight: 500,
                              }
                        }
                      >
                        <Music size={11} className="shrink-0" />
                        <span className="max-w-[130px] truncate">{t.title}</span>
                        <span
                          onClick={(e) => handleRemoveTrack(t.id, e)}
                          className="ml-0.5 flex h-4 w-4 items-center justify-center rounded-full opacity-60 hover:opacity-100"
                          title="Remove from library"
                        >
                          <X size={10} />
                        </span>
                      </button>
                    );
                  })}
                </div>
              </>
            )}
          </div>
        </NotchShell>
      )}

      {/* 1B. NATIVE INLINE MUSIC FILE PICKER INSIDE THE NOTCH */}
      {mode === "media" && pickingMusic && (
        <NotchShell width={580} bottomRadius={28}>
          <div className="flex flex-col gap-3 px-[20px] pb-[18px] pt-[14px]">
            {/* Picker Top Row */}
            <div className="flex items-center gap-2">
              <button
                onClick={() => setPickingMusic(false)}
                className="flex h-[36px] w-[36px] shrink-0 items-center justify-center rounded-full bg-[#181A1F] text-white transition-colors hover:bg-[#24272F]"
                title="Back to Player"
              >
                <ArrowLeft size={15} />
              </button>

              <div className="flex h-[36px] flex-1 items-center gap-2 rounded-full border border-[#2E3036] bg-[#141517] px-3.5">
                <Search size={14} style={{ color: accent }} className="shrink-0" />
                <input
                  ref={pickerInputRef}
                  value={browseQuery}
                  onChange={(e) => setBrowseQuery(e.target.value)}
                  placeholder="Filter audio files (MP3, WAV, FLAC...)"
                  className="w-full bg-transparent text-[13px] text-white placeholder-[#8E929B] outline-none"
                />
                {browseQuery && (
                  <button
                    onClick={() => setBrowseQuery("")}
                    className="text-[#8E929B] hover:text-white"
                  >
                    <X size={12} />
                  </button>
                )}
              </div>

              {pickedPaths.length > 0 && (
                <button
                  onClick={() => commitPickedTracks(pickedPaths)}
                  className="flex h-[36px] shrink-0 items-center gap-1.5 rounded-full px-4 text-[12.5px] font-bold transition-transform hover:scale-[1.03]"
                  style={{ backgroundColor: accent, color: accentInk }}
                >
                  <Plus size={14} strokeWidth={2.5} />
                  <span>Add ({pickedPaths.length})</span>
                </button>
              )}

              <button
                onClick={dismiss}
                className="flex h-[36px] w-[36px] shrink-0 items-center justify-center rounded-full bg-[#181A1F] text-white transition-colors hover:bg-[#24272F]"
                title="Close"
              >
                <X size={15} />
              </button>
            </div>

            {/* Quick Folder Pills + Up Button */}
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                {browseData?.quick_dirs.map((qd) => {
                  const active =
                    !browseQuery.trim() &&
                    browseData.current_dir.toLowerCase() === qd.path.toLowerCase();
                  return (
                    <button
                      key={qd.path}
                      onClick={() => {
                        setBrowseQuery("");
                        setBrowseDir(qd.path);
                      }}
                      className="flex h-[28px] shrink-0 items-center gap-1.5 rounded-full px-3 text-[12px] font-semibold transition-colors"
                      style={
                        active
                          ? { backgroundColor: accent, color: accentInk }
                          : { backgroundColor: "#141517", color: "#C8CCD4", border: "1px solid #26282E" }
                      }
                    >
                      <Folder size={11} />
                      <span>{qd.label}</span>
                    </button>
                  );
                })}
              </div>

              {browseData?.parent_dir && !browseQuery.trim() && (
                <button
                  onClick={() => setBrowseDir(browseData.parent_dir)}
                  className="flex h-[28px] shrink-0 items-center gap-1 rounded-full border border-[#26282E] bg-[#141517] px-2.5 text-[11.5px] font-semibold text-[#C8CCD4] hover:text-white"
                  title="Go up one folder"
                >
                  <ArrowUp size={12} />
                  <span>Up</span>
                </button>
              )}
            </div>

            {/* Directory & Audio File List */}
            <div className="flex max-h-[218px] flex-col gap-1.5 overflow-y-auto rounded-[16px] border border-[#24262C] bg-[#0D0D0D] p-2">
              {browseLoading ? (
                <div className="flex h-[140px] items-center justify-center text-[12.5px] text-[#8E929B]">
                  Scanning folder…
                </div>
              ) : !browseData || browseData.entries.length === 0 ? (
                <div className="flex h-[140px] flex-col items-center justify-center gap-1 text-center">
                  <span className="text-[13px] font-semibold text-[#C8CCD4]">
                    No audio files in this folder
                  </span>
                  <span className="text-[11.5px] text-[#8E929B]">
                    Try Music, Downloads, Desktop, or search above
                  </span>
                </div>
              ) : (
                browseData.entries.map((entry) => {
                  if (entry.is_dir) {
                    return (
                      <button
                        key={entry.path}
                        onClick={() => {
                          setBrowseQuery("");
                          setBrowseDir(entry.path);
                        }}
                        className="flex w-full items-center justify-between rounded-[12px] bg-[#141517] px-3 py-2 text-left transition-colors hover:bg-[#1E2026]"
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <Folder size={14} className="shrink-0 text-[#8E929B]" />
                          <span className="truncate text-[13px] font-medium text-[#F6F7F9]">
                            {entry.name}
                          </span>
                        </div>
                        <ChevronRight size={14} className="shrink-0 text-[#6E737D]" />
                      </button>
                    );
                  }

                  const alreadyStored = tracks.some(
                    (t) => t.filename.toLowerCase() === entry.name.toLowerCase()
                  );
                  const selected = pickedPaths.includes(entry.path);

                  return (
                    <button
                      key={entry.path}
                      onClick={() => !alreadyStored && togglePickPath(entry.path)}
                      onDoubleClick={() => !alreadyStored && commitPickedTracks([entry.path])}
                      className="flex w-full items-center justify-between gap-3 rounded-[12px] px-3 py-2 text-left transition-colors"
                      style={{
                        backgroundColor: selected ? "#171A14" : "#141517",
                        border: selected ? `1px solid ${accent}` : "1px solid transparent",
                        opacity: alreadyStored ? 0.55 : 1,
                      }}
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <Music
                          size={14}
                          className="shrink-0"
                          style={{ color: selected ? accent : "#8E929B" }}
                        />
                        <div className="min-w-0">
                          <div className="truncate text-[13px] font-semibold text-white">
                            {entry.name}
                          </div>
                          <div className="font-mono text-[11px] text-[#8E929B]">
                            {entry.ext} · {entry.size_text}
                          </div>
                        </div>
                      </div>

                      {alreadyStored ? (
                        <span className="shrink-0 rounded-full bg-[#1E2025] px-2.5 py-0.5 text-[11px] font-semibold text-[#8E929B]">
                          Saved
                        </span>
                      ) : (
                        <span
                          className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border"
                          style={
                            selected
                              ? { backgroundColor: accent, borderColor: accent, color: accentInk }
                              : { borderColor: "#4A4E58", backgroundColor: "transparent" }
                          }
                        >
                          {selected && <Check size={12} strokeWidth={3} />}
                        </span>
                      )}
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </NotchShell>
      )}

      {/* 2. FULL-BLEED FILE SEARCH & INSTANT PREVIEW NOTCH */}
      {mode === "search" && (
        <NotchShell width={680} bottomRadius={28}>
          <div className="flex flex-col gap-3 px-[20px] pb-[18px] pt-[14px]">
            {/* Top Search Row */}
            <div className="flex items-center gap-2.5">
              <div className="flex h-[40px] flex-1 items-center gap-2.5 rounded-full border border-[#2E3036] bg-[#141517] px-4">
                <Search size={15} style={{ color: accent }} className="shrink-0" />
                <input
                  ref={searchInputRef}
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search files..."
                  className="w-full bg-transparent text-[14px] font-medium text-white placeholder-[#8E929B] outline-none"
                />
                {trimmedQuery && (
                  <span className="shrink-0 font-mono text-[12px] text-[#8E929B]">
                    {searching ? "…" : `${searchFiles.length} matches`}
                  </span>
                )}
              </div>

              <button
                onClick={openMediaMode}
                className="flex h-[40px] items-center gap-1.5 rounded-full bg-[#1E1F22] px-3.5 text-[12px] font-semibold text-[#F6F7F9] transition-colors hover:bg-[#282A30]"
                title="Music Player"
              >
                <Music size={14} style={{ color: accent }} />
                <span>Music</span>
              </button>
              <button
                onClick={dismiss}
                className="flex h-[40px] w-[40px] shrink-0 items-center justify-center rounded-full bg-[#1E1F22] text-white transition-colors hover:bg-[#282A30]"
                title="Close (Esc)"
              >
                <X size={16} />
              </button>
            </div>

            {/* Preview Stage: Empty Screen when nothing typed, Full-Bleed File Background when matched */}
            {!trimmedQuery ? (
              <div className="flex h-[240px] w-full flex-col items-center justify-center gap-2 rounded-[20px] bg-[#0D0D0D]">
                <div className="flex h-[44px] w-[44px] items-center justify-center rounded-full bg-[#1E1F22] text-[#8E929B]">
                  <Search size={18} />
                </div>
                <div className="text-[14px] font-semibold text-[#F6F7F9]">
                  Start typing to search
                </div>
                <div className="text-[12px] text-[#8E929B]">
                  Matched files preview live right here
                </div>
              </div>
            ) : !selectedFile ? (
              <div className="flex h-[276px] w-full flex-col items-center justify-center gap-2 rounded-[20px] bg-[#0D0D0D]">
                <div className="text-[13.5px] font-medium text-[#8E929B]">
                  {searching ? "Searching your files…" : `No files matching "${trimmedQuery}"`}
                </div>
              </div>
            ) : (
              <div className="relative h-[276px] w-full overflow-hidden rounded-[20px] border border-[#2E3036] bg-[#0D0D0D]">
                {/* Full-Bleed Matched File Background */}
                {previewLoading ? (
                  <div className="flex h-full w-full items-center justify-center text-[13px] text-[#8E929B]">
                    Loading preview…
                  </div>
                ) : preview?.kind === "image" && preview.content ? (
                  <img
                    src={preview.content}
                    alt={selectedFile.name}
                    className="absolute inset-0 h-full w-full object-cover"
                  />
                ) : preview?.kind === "text" && preview.content ? (
                  <pre className="h-full w-full overflow-auto whitespace-pre-wrap px-5 pb-16 pt-4 font-mono text-[12px] leading-relaxed text-[#F6F7F9]">
                    {preview.content.slice(0, 3200)}
                  </pre>
                ) : (
                  <div className="flex h-full w-full flex-col items-center justify-center gap-2 pb-10 text-center">
                    <div
                      className="flex h-14 w-14 items-center justify-center rounded-[16px] bg-[#1E1F22] font-mono text-[14px] font-bold"
                      style={{ color: accent }}
                    >
                      {fileExt(selectedFile.name)}
                    </div>
                    <div className="max-w-[420px] truncate text-[15px] font-semibold text-white">
                      {selectedFile.name}
                    </div>
                    <div className="text-[12.5px] text-[#8E929B]">
                      {selectedFile.folder} · {selectedFile.size_text} ·{" "}
                      {selectedFile.modified_text}
                    </div>
                  </div>
                )}

                {/* Floating Compact Solid Action Pills (Top-Right) */}
                <div className="absolute right-3 top-3 z-10 flex items-center gap-2">
                  <div className="flex h-[34px] items-center rounded-full border border-[#2E3036] bg-[#000000] px-3 font-mono text-[12px] font-medium text-[#F6F7F9]">
                    {fileExt(selectedFile.name)} · {selectedFile.size_text}
                  </div>
                  <button
                    onClick={() => invoke("notch_reveal_path", { path: selectedFile.path })}
                    className="flex h-[34px] w-[34px] items-center justify-center rounded-full border border-[#2E3036] bg-[#000000] text-white transition-transform hover:scale-105"
                    title="Reveal in Explorer"
                  >
                    <Folder size={14} />
                  </button>
                  <button
                    onClick={() => invoke("voice_open_path", { path: selectedFile.path })}
                    className="flex h-[34px] w-[34px] items-center justify-center rounded-full border border-[#2E3036] bg-[#000000] text-white transition-transform hover:scale-105"
                    title="Open File (Enter)"
                  >
                    <ExternalLink size={14} />
                  </button>
                  <button
                    onClick={() =>
                      invoke("notch_open_ring_for_file", { path: selectedFile.path })
                    }
                    className="flex h-[34px] items-center gap-1.5 rounded-full px-3.5 text-[12px] font-bold transition-transform hover:scale-105"
                    style={{ backgroundColor: accent, color: accentInk }}
                    title="Open TavoRing actions for this file"
                  >
                    <CircleDot size={13} strokeWidth={2.5} />
                    <span>Ring</span>
                  </button>
                </div>

                {/* Bottom-Center Horizontally Scrollable Rounded File Pills */}
                <div className="absolute bottom-3 left-3 right-3 z-10 flex justify-center">
                  <div
                    ref={pillsRef}
                    onWheel={(e) => {
                      if (pillsRef.current && Math.abs(e.deltaY) > 0) {
                        e.preventDefault();
                        pillsRef.current.scrollLeft += e.deltaY;
                      }
                    }}
                    className="flex max-w-full items-center gap-2 overflow-x-auto px-1 py-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
                  >
                    {searchFiles.map((f, idx) => {
                      const active = idx === selectedIdx;
                      return (
                        <button
                          key={f.path}
                          onClick={() => {
                            setSelectedIdx(idx);
                            sfx.softClick();
                          }}
                          className="flex h-[34px] shrink-0 items-center gap-1.5 rounded-full px-3.5 text-[12px] whitespace-nowrap transition-transform hover:scale-[1.03]"
                          style={
                            active
                              ? {
                                  backgroundColor: accent,
                                  color: accentInk,
                                  fontWeight: 700,
                                }
                              : {
                                  backgroundColor: "#000000",
                                  color: "#F6F7F9",
                                  border: "1px solid #2E3036",
                                  fontWeight: 600,
                                }
                          }
                        >
                          <FileTypeIcon name={f.name} active={active} accentInk={accentInk} />
                          <span className="max-w-[160px] truncate">{f.name}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}
          </div>
        </NotchShell>
      )}
    </div>
  );
}
