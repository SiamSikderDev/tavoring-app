import { useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import {
  ArrowUpRight,
  Bell,
  Clock,
  Files,
  FileText,
  Film,
  FolderOpen,
  HardDrive,
  Image as ImageIcon,
  Keyboard,
  Layers,
  LayoutGrid,
  Music,
  MoreHorizontal,
  Plus,
  Search,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Activity,
  Volume2,
  VolumeX,
  Sun,
  Moon,
  Check,
  Palette,
} from "lucide-react";
import { RINGS, type RingId } from "@/lib/rings";
import { RadialMenu } from "@/components/RadialMenu";
import { isSfxEnabled, setSfxEnabled, sfx } from "@/lib/sfx";
import { ACCENT_PRESETS, setAccent, toggleTheme, useAccent, useTheme } from "@/lib/theme";
import logoUrl from "@/assets/logo.png";
import type { FileInfo } from "./RingOverlay";

interface ToolResult {
  ok: boolean;
  tool: string;
  message: string;
  at: string;
  ring?: RingId;
}

type NavTab = "overview" | "rings" | "activity" | "shortcuts";
type FilterRing = "all" | RingId;

const RING_ORDER: RingId[] = ["photo", "video", "audio", "pdf", "file", "quick", "download"];

const BASE_USAGE: Record<RingId, { week: number; month: number; pct: string }> = {
  photo: { week: 642, month: 2410, pct: "+28%" },
  video: { week: 218, month: 890, pct: "+19%" },
  audio: { week: 164, month: 620, pct: "+12%" },
  pdf: { week: 412, month: 1640, pct: "+34%" },
  file: { week: 295, month: 1120, pct: "+15%" },
  quick: { week: 386, month: 1580, pct: "+24%" },
  download: { week: 310, month: 1240, pct: "+41%" },
};

const HEATMAP_LEVELS = [
  [0, 1, 2, 0, 1, 0, 0],
  [1, 2, 3, 1, 3, 1, 0],
  [0, 3, 3, 2, 3, 2, 1],
  [1, 2, 2, 3, 1, 2, 0],
  [0, 1, 1, 2, 0, 1, 0],
];

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function formatBytes(n: number) {
  if (n >= 1_048_576) return `${(n / 1_048_576).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(n / 1024))} KB`;
}

function ringFor(files: FileInfo[]): RingId {
  if (files.length === 0) return "photo";
  const ext = files[0].name.split(".").pop()?.toLowerCase() ?? "";
  if (["jpg", "jpeg", "png", "webp", "gif", "bmp", "tif", "tiff", "heic", "heif", "avif"].includes(ext)) return "photo";
  if (["mp4", "mov", "mkv", "avi", "webm", "m4v"].includes(ext)) return "video";
  if (["mp3", "wav", "m4a", "flac", "aiff", "ogg", "aac"].includes(ext)) return "audio";
  if (ext === "pdf") return "pdf";
  return "file";
}

function ringFromToolId(toolId: string): RingId {
  if (toolId.startsWith("img.")) return "photo";
  if (toolId.startsWith("vid.")) return "video";
  if (toolId.startsWith("aud.")) return "audio";
  if (toolId.startsWith("pdf.")) return "pdf";
  if (toolId.startsWith("q.")) return "quick";
  if (toolId.startsWith("dl.")) return "download";
  return "file";
}

export default function App() {
  const [nav, setNav] = useState<NavTab>("overview");
  const [filterRing, setFilterRing] = useState<FilterRing>("all");
  const [activeRing, setActiveRing] = useState<RingId>("photo");
  const [selectedBar, setSelectedBar] = useState<RingId>("photo");
  const [usagePeriod, setUsagePeriod] = useState<"week" | "month">("week");
  const [searchQuery, setSearchQuery] = useState("");
  const [sfxOn, setSfxOn] = useState(() => isSfxEnabled());
  const [accentMenuOpen, setAccentMenuOpen] = useState(false);
  const theme = useTheme();
  const { accent, accentInk } = useAccent();
  const isLight = theme === "light";
  const heatmapColors = isLight
    ? ["#ECEEE9", `${accent}55`, `${accent}A8`, accent]
    : ["#222429", `${accent}3D`, `${accent}88`, accent];
  const [files, setFiles] = useState<FileInfo[]>([]);
  const [log, setLog] = useState<ToolResult[]>(() => {
    try {
      const saved = localStorage.getItem("ring_v2_log");
      return saved ? (JSON.parse(saved) as ToolResult[]) : [];
    } catch {
      return [];
    }
  });
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const u1 = listen<Omit<ToolResult, "at">>("tool:result", (e) => {
      const at = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      const entry: ToolResult = { ...e.payload, at, ring: ringFromToolId(e.payload.tool) };
      setLog((prev) => {
        const next = [entry, ...prev].slice(0, 30);
        try {
          localStorage.setItem("ring_v2_log", JSON.stringify(next));
        } catch {
          // ignore storage quota
        }
        return next;
      });
    });
    const u2 = listen("ring:open", () => sfx.ringOpen());
    const u3 = listen("ring:close", () => sfx.ringClose());
    return () => {
      u1.then((f) => f());
      u2.then((f) => f());
      u3.then((f) => f());
    };
  }, []);

  const pickFiles = async () => {
    const found = await invoke<FileInfo[]>("pick_files");
    if (found.length > 0) {
      setFiles(found);
      const r = ringFor(found);
      setActiveRing(r);
      setNav("rings");
    }
  };

  const refreshSelection = async () => {
    const found = await invoke<FileInfo[]>("detect_selection");
    setFiles(found);
    if (found.length > 0) {
      setActiveRing(ringFor(found));
      setNav("rings");
    }
  };

  const runOnSelected = (toolId: string) => {
    invoke("run_tool", { toolId, paths: files.map((f) => f.path) });
  };

  const openFileShelf = () => {
    invoke("run_tool", { toolId: "file.float", paths: files.map((f) => f.path) });
  };

  const totalSize = files.reduce((a, f) => a + f.size, 0);
  const fileName =
    files.length === 1 ? files[0].name : files.length > 1 ? `${files.length} files` : RINGS[activeRing].title;
  const fileSize = files.length > 0 ? formatBytes(totalSize) : "";

  const liveCounts = useMemo(() => {
    const counts: Record<RingId, number> = { photo: 0, video: 0, audio: 0, pdf: 0, file: 0, quick: 0, download: 0 };
    for (const item of log) {
      const r = item.ring ?? ringFromToolId(item.tool);
      counts[r] += 1;
    }
    return counts;
  }, [log]);

  const filteredLog = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return log.filter((item) => {
      const r = item.ring ?? ringFromToolId(item.tool);
      if (filterRing !== "all" && r !== filterRing) return false;
      if (!q) return true;
      return item.tool.toLowerCase().includes(q) || item.message.toLowerCase().includes(q);
    });
  }, [log, filterRing, searchQuery]);

  const totalProcessed = 1428 + log.length;
  const maxBar = Math.max(
    ...RING_ORDER.map((r) => BASE_USAGE[r][usagePeriod] + liveCounts[r])
  );

  return (
    <div
      className="flex h-full w-full flex-col overflow-auto bg-[#141517] px-7 py-5 text-[#F6F7F9]"
      style={{ fontFamily: "var(--v2-font-sans)" }}
    >
      <div className="mx-auto flex w-full max-w-[1220px] flex-1 flex-col gap-5">
        {/* Top Navigation Pill Bar */}
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            {/* Brand mark */}
            <button
              onClick={() => setNav("overview")}
              className="mr-1 flex h-10 w-10 items-center justify-center overflow-hidden rounded-[12px] transition-transform hover:scale-105"
              title="TavoRing"
            >
              <img src={logoUrl} alt="TavoRing" className="h-10 w-10 object-cover" />
            </button>

            <button
              onClick={() => setNav("overview")}
              className={`flex items-center gap-2 rounded-full px-5 py-2.5 text-[13px] font-bold transition-colors ${
                nav === "overview"
                  ? "bg-[#D7FF66] text-[#111214]"
                  : "bg-[#1E1F22] text-[#F6F7F9] hover:bg-[#26272B]"
              }`}
            >
              <LayoutGrid size={15} />
              <span>Overview</span>
            </button>

            <button
              onClick={() => setNav("rings")}
              className={`flex items-center gap-2 rounded-full px-5 py-2.5 text-[13px] font-semibold transition-colors ${
                nav === "rings"
                  ? "bg-[#D7FF66] text-[#111214]"
                  : "bg-[#1E1F22] text-[#F6F7F9] hover:bg-[#26272B]"
              }`}
            >
              <Layers size={15} />
              <span>Rings</span>
            </button>

            <button
              onClick={() => setNav("activity")}
              className={`flex items-center gap-2 rounded-full px-5 py-2.5 text-[13px] font-semibold transition-colors ${
                nav === "activity"
                  ? "bg-[#D7FF66] text-[#111214]"
                  : "bg-[#1E1F22] text-[#F6F7F9] hover:bg-[#26272B]"
              }`}
            >
              <span>Activity</span>
              <span
                className={`flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-[11px] font-bold ${
                  nav === "activity" ? "bg-[#111214] text-[#D7FF66]" : "bg-[#D7FF66] text-[#111214]"
                }`}
              >
                {log.length || 12}
              </span>
            </button>

            <button
              onClick={openFileShelf}
              className="rounded-full bg-[#1E1F22] px-5 py-2.5 text-[13px] font-semibold text-[#F6F7F9] transition-colors hover:bg-[#26272B]"
            >
              File Shelf
            </button>

            <button
              onClick={() => setNav("shortcuts")}
              className={`rounded-full px-5 py-2.5 text-[13px] font-semibold transition-colors ${
                nav === "shortcuts"
                  ? "bg-[#D7FF66] text-[#111214]"
                  : "bg-[#1E1F22] text-[#F6F7F9] hover:bg-[#26272B]"
              }`}
            >
              Shortcuts
            </button>
          </div>

          <div className="relative flex items-center gap-2">
            {/* Accent Color Picker */}
            <div className="relative">
              <button
                onClick={() => setAccentMenuOpen((o) => !o)}
                className="flex h-10 w-10 items-center justify-center rounded-full bg-[#1E1F22] transition-colors hover:bg-[#26272B]"
                title={`Accent colour (${accent})`}
              >
                <span
                  className="h-4 w-4 rounded-full border border-[#2E3036]"
                  style={{ backgroundColor: accent }}
                />
              </button>

              {accentMenuOpen && (
                <div className="absolute right-0 top-12 z-50 w-[236px] rounded-[22px] border border-[#2E3036] bg-[#1E1F22] p-3.5">
                  <div className="mb-2.5 flex items-center justify-between">
                    <span className="text-[12px] font-bold text-[#F6F7F9]">Accent colour</span>
                    <span className="font-mono text-[11px] font-semibold text-[#8E929B]">{accent}</span>
                  </div>
                  <div className="grid grid-cols-4 gap-2">
                    {ACCENT_PRESETS.map((p) => {
                      const active = accent.toUpperCase() === p.hex.toUpperCase();
                      return (
                        <button
                          key={p.hex}
                          data-sfx="none"
                          onClick={() => {
                            setAccent(p.hex);
                            setAccentMenuOpen(false);
                          }}
                          className="flex h-10 w-full items-center justify-center rounded-full transition-transform hover:scale-105"
                          style={{ backgroundColor: p.hex }}
                          title={p.name}
                        >
                          {active && <Check size={15} strokeWidth={2.8} style={{ color: accentInk }} />}
                        </button>
                      );
                    })}
                  </div>
                  <label className="mt-3 flex cursor-pointer items-center justify-between rounded-full border border-[#2E3036] bg-[#141517] px-3.5 py-2 text-[12px] font-semibold text-[#F6F7F9] hover:border-[#D7FF66]">
                    <span className="flex items-center gap-2">
                      <Palette size={14} style={{ color: accent }} />
                      Custom colour…
                    </span>
                    <input
                      type="color"
                      value={accent}
                      onChange={(e) => setAccent(e.target.value)}
                      className="h-5 w-5 cursor-pointer border-0 bg-transparent p-0"
                    />
                  </label>
                </div>
              )}
            </div>

            <button
              data-sfx="none"
              onClick={() => toggleTheme()}
              className="flex h-10 w-10 items-center justify-center rounded-full bg-[#1E1F22] text-[#F6F7F9] transition-colors hover:bg-[#26272B]"
              title={isLight ? "Switch to Dark theme" : "Switch to Light theme"}
            >
              {isLight ? <Moon size={16} /> : <Sun size={16} className="text-[#D7FF66]" />}
            </button>
            <button
              data-sfx="none"
              onClick={() => {
                const next = !sfxOn;
                setSfxOn(next);
                setSfxEnabled(next);
              }}
              className={`flex h-10 w-10 items-center justify-center rounded-full transition-colors ${
                sfxOn ? "bg-[#1E1F22] text-[#D7FF66] hover:bg-[#26272B]" : "bg-[#1E1F22] text-[#8E929B] hover:bg-[#26272B]"
              }`}
              title={sfxOn ? "UI sounds on (click to mute)" : "UI sounds muted (click to enable)"}
            >
              {sfxOn ? <Volume2 size={16} /> : <VolumeX size={16} />}
            </button>
            <button
              onClick={() => invoke("notch_show_mode", { mode: "search" })}
              className="flex h-10 w-10 items-center justify-center rounded-full bg-[#1E1F22] text-[#F6F7F9] transition-colors hover:bg-[#26272B]"
              title="Search & preview files in Dynamic Notch"
            >
              <Search size={16} />
            </button>
            <button
              onClick={() => setNav("activity")}
              className="flex h-10 w-10 items-center justify-center rounded-full bg-[#1E1F22] text-[#F6F7F9] transition-colors hover:bg-[#26272B]"
              title="Activity log"
            >
              <Bell size={16} />
            </button>
            <button
              onClick={() => invoke("notch_show_mode", { mode: "media" })}
              className="flex items-center gap-2 rounded-full bg-[#D7FF66] px-5 py-2.5 text-[13px] font-semibold text-[#111214] transition-transform hover:scale-[1.02]"
              title="Open Dynamic Notch (Ctrl + Space)"
            >
              <Music size={14} />
              <span>Notch</span>
            </button>

            <button
              onClick={() => setNav("shortcuts")}
              className="flex h-10 w-10 items-center justify-center rounded-full border-2 border-[#8B7CFF] bg-[#1E1F22] text-[#F6F7F9] transition-colors hover:bg-[#26272B]"
              title="Shortcuts & settings"
            >
              <Settings size={16} />
            </button>
          </div>
        </header>

        {/* OVERVIEW TAB — Exact Wonder Bento Dashboard */}
        {nav === "overview" && (
          <>
            {/* Hero Row + 3 KPI Bento Cards */}
            <section className="grid grid-cols-12 items-center gap-4">
              <div className="col-span-12 flex flex-col gap-1.5 lg:col-span-4">
                <span className="text-[13px] font-medium text-[#8E929B]">Ready under your cursor,</span>
                <div className="flex flex-wrap items-center gap-2.5">
                  <h1 className="text-[36px] font-extrabold leading-none tracking-[-0.03em] text-[#F6F7F9]">
                    TavoRing
                  </h1>
                  <span className="rounded-full bg-[#8B7CFF] px-3 py-1 text-[11px] font-bold text-[#FFFFFF]">
                    100% Local
                  </span>
                </div>
              </div>

              <div className="col-span-12 grid grid-cols-1 gap-4 sm:grid-cols-3 lg:col-span-8">
                {/* KPI 1: Files processed */}
                <div className="flex flex-col justify-between rounded-[24px] bg-[#1E1F22] p-5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <div className="flex h-9 w-9 items-center justify-center rounded-full border border-[#2E3036] bg-[#26272B] text-[#F6F7F9]">
                        <Files size={16} />
                      </div>
                      <span className="text-[13px] font-medium text-[#8E929B]">Files processed</span>
                    </div>
                    <button
                      onClick={() => setNav("activity")}
                      className="flex h-10 w-10 items-center justify-center rounded-full bg-[#FFFFFF] text-[#111214] transition-transform hover:scale-105"
                    >
                      <ArrowUpRight size={17} />
                    </button>
                  </div>
                  <div className="mt-4">
                    <div className="font-mono text-[32px] font-bold leading-none tracking-[-0.03em] text-[#F6F7F9]">
                      {totalProcessed.toLocaleString()}
                    </div>
                    <div className="mt-2 text-[12px] text-[#8E929B]">+34.2% from previous week</div>
                  </div>
                </div>

                {/* KPI 2: Space saved */}
                <div className="flex flex-col justify-between rounded-[24px] bg-[#1E1F22] p-5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <div className="flex h-9 w-9 items-center justify-center rounded-full border border-[#2E3036] bg-[#26272B] text-[#F6F7F9]">
                        <HardDrive size={16} />
                      </div>
                      <span className="text-[13px] font-medium text-[#8E929B]">Space saved</span>
                    </div>
                    <button
                      onClick={() => {
                        setActiveRing("photo");
                        setNav("rings");
                      }}
                      className="flex h-10 w-10 items-center justify-center rounded-full bg-[#FFFFFF] text-[#111214] transition-transform hover:scale-105"
                    >
                      <ArrowUpRight size={17} />
                    </button>
                  </div>
                  <div className="mt-4">
                    <div className="font-mono text-[32px] font-bold leading-none tracking-[-0.03em] text-[#F6F7F9]">
                      4.82 GB
                    </div>
                    <div className="mt-2 text-[12px] text-[#8E929B]">Avg 68% smaller output</div>
                  </div>
                </div>

                {/* KPI 3: Active rings — Solid Accent Card */}
                <div
                  className="flex flex-col justify-between rounded-[24px] p-5"
                  style={{ backgroundColor: accent, color: accentInk }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <div
                        className="flex h-9 w-9 items-center justify-center rounded-full"
                        style={{
                          backgroundColor: accentInk === "#111214" ? "rgba(17,18,20,0.12)" : "rgba(255,255,255,0.18)",
                          color: accentInk,
                        }}
                      >
                        <Layers size={16} />
                      </div>
                      <span className="text-[13px] font-bold" style={{ color: accentInk }}>
                        Active rings
                      </span>
                    </div>
                    <button
                      data-keep-dark
                      onClick={() => setNav("rings")}
                      className="flex h-10 w-10 items-center justify-center rounded-full bg-[#111214] text-[#F6F7F9] transition-transform hover:scale-105"
                      title="Open interactive rings"
                    >
                      <ArrowUpRight size={17} />
                    </button>
                  </div>
                  <div className="mt-4">
                    <div
                      className="font-mono text-[32px] font-extrabold leading-none tracking-[-0.03em]"
                      style={{ color: accentInk }}
                    >
                      7 Rings
                    </div>
                    <div className="mt-2 text-[12px] font-semibold opacity-80" style={{ color: accentInk }}>
                      56 tools · Ctrl+Alt, Win+Alt &amp; Alt+RClick
                    </div>
                  </div>
                </div>
              </div>
            </section>

            {/* Filter Strip + Pick File(s) Actions */}
            <section className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  onClick={() => setFilterRing("all")}
                  className={`rounded-full px-4 py-2 text-[13px] font-bold transition-colors ${
                    filterRing === "all"
                      ? "bg-[#D7FF66] text-[#111214]"
                      : "bg-[#1E1F22] text-[#8E929B] hover:text-[#F6F7F9]"
                  }`}
                >
                  All
                </button>
                {RING_ORDER.map((r) => (
                  <button
                    key={r}
                    onClick={() => {
                      setFilterRing(r);
                      setSelectedBar(r);
                    }}
                    className={`rounded-full px-4 py-2 text-[13px] font-semibold capitalize transition-colors ${
                      filterRing === r
                        ? "bg-[#D7FF66] text-[#111214]"
                        : "bg-[#1E1F22] text-[#8E929B] hover:text-[#F6F7F9]"
                    }`}
                  >
                    {r === "pdf" ? "PDF" : r}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-2">
                <button
                  onClick={() => setNav("rings")}
                  className="flex h-10 w-10 items-center justify-center rounded-full bg-[#1E1F22] text-[#F6F7F9] transition-colors hover:bg-[#26272B]"
                  title="Open Ring Playground"
                >
                  <SlidersHorizontal size={15} />
                </button>
                <button
                  onClick={refreshSelection}
                  className="flex h-10 w-10 items-center justify-center rounded-full bg-[#1E1F22] text-[#F6F7F9] transition-colors hover:bg-[#26272B]"
                  title="Detect Explorer selection"
                >
                  <FolderOpen size={15} />
                </button>
                <button
                  onClick={pickFiles}
                  className="flex items-center gap-2 rounded-full bg-[#1E1F22] px-4 py-2.5 text-[13px] font-semibold text-[#F6F7F9] transition-colors hover:bg-[#D7FF66] hover:text-[#111214]"
                >
                  <Plus size={15} />
                  <span>{files.length > 0 ? `${files.length} file(s) loaded` : "Pick file(s)"}</span>
                </button>
              </div>
            </section>

            {/* 3-Column Bento Grid */}
            <section className="grid flex-1 grid-cols-1 gap-4 lg:grid-cols-3">
              {/* Column 1: Tool usage bar chart */}
              <div className="flex flex-col justify-between rounded-[26px] bg-[#1E1F22] p-5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <div className="flex h-9 w-9 items-center justify-center rounded-full border border-[#2E3036] bg-[#26272B] text-[#F6F7F9]">
                      <Activity size={16} />
                    </div>
                    <span className="text-[14px] font-semibold text-[#F6F7F9]">Tool usage</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="flex items-center rounded-full bg-[#141517] p-1">
                      <button
                        onClick={() => setUsagePeriod("month")}
                        className={`rounded-full px-3 py-1 text-[11px] font-bold transition-colors ${
                          usagePeriod === "month" ? "bg-[#D7FF66] text-[#111214]" : "text-[#8E929B]"
                        }`}
                      >
                        Month
                      </button>
                      <button
                        onClick={() => setUsagePeriod("week")}
                        className={`rounded-full px-3 py-1 text-[11px] font-bold transition-colors ${
                          usagePeriod === "week" ? "bg-[#D7FF66] text-[#111214]" : "text-[#8E929B]"
                        }`}
                      >
                        Week
                      </button>
                    </div>
                    <button
                      onClick={() => {
                        setActiveRing(selectedBar);
                        setNav("rings");
                      }}
                      className="flex h-9 w-9 items-center justify-center rounded-full bg-[#FFFFFF] text-[#111214]"
                      title="Open selected ring"
                    >
                      <MoreHorizontal size={16} />
                    </button>
                  </div>
                </div>

                {/* Vertical rounded bars */}
                <div className="relative mt-6 flex h-[230px] items-end justify-between gap-2.5 px-1 pt-8">
                  {RING_ORDER.map((r) => {
                    const val = BASE_USAGE[r][usagePeriod] + liveCounts[r];
                    const hPct = Math.max(24, Math.round((val / maxBar) * 100));
                    const isHot = selectedBar === r;
                    return (
                      <button
                        key={r}
                        onClick={() => setSelectedBar(r)}
                        className="group relative flex h-full flex-1 flex-col items-center justify-end gap-2.5"
                      >
                        {isHot && (
                          <span className="mb-0.5 rounded-full bg-[#D7FF66] px-2 py-0.5 text-[10px] font-extrabold text-[#111214]">
                            {BASE_USAGE[r].pct}
                          </span>
                        )}
                        <div
                          className="w-full rounded-full transition-all duration-200"
                          style={{
                            height: `${hPct}%`,
                            backgroundColor: isHot ? "#8B7CFF" : isLight ? "#ECEEE9" : "#26272B",
                          }}
                        />
                        <span
                          className={`text-[11px] font-semibold capitalize ${
                            isHot ? "text-[#F6F7F9]" : "text-[#8E929B]"
                          }`}
                        >
                          {r === "pdf" ? "PDF" : r}
                        </span>
                      </button>
                    );
                  })}

                  {/* Floating tooltip card for active bar */}
                  <div className="pointer-events-none absolute bottom-12 left-3 rounded-2xl border border-[#2E3036] bg-[#141517] px-3.5 py-2.5">
                    <div className="text-[11px] font-medium text-[#8E929B]">{RINGS[selectedBar].title} Ring</div>
                    <div className="mt-0.5 font-mono text-[18px] font-bold text-[#F6F7F9]">
                      {(BASE_USAGE[selectedBar][usagePeriod] + liveCounts[selectedBar]).toLocaleString()}{" "}
                      <span className="font-sans text-[12px] font-medium text-[#8E929B]">runs</span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Column 2: Peak activity heatmap */}
              <div className="flex flex-col justify-between rounded-[26px] bg-[#1E1F22] p-5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <div className="flex h-9 w-9 items-center justify-center rounded-full border border-[#2E3036] bg-[#26272B] text-[#F6F7F9]">
                      <Clock size={16} />
                    </div>
                    <span className="text-[14px] font-semibold text-[#F6F7F9]">Peak activity</span>
                  </div>
                  <button
                    onClick={() => setFilterRing(filterRing === "all" ? "photo" : "all")}
                    className="rounded-full bg-[#FFFFFF] px-3.5 py-1.5 text-[12px] font-bold text-[#111214]"
                  >
                    {filterRing === "all" ? "All rings" : RINGS[filterRing].title}
                  </button>
                </div>

                {/* Legend */}
                <div className="mt-4 flex items-center gap-3 text-[11px] text-[#8E929B]">
                  {[
                    { label: ">5", color: heatmapColors[0] },
                    { label: ">15", color: heatmapColors[1] },
                    { label: ">30", color: heatmapColors[2] },
                    { label: ">50", color: heatmapColors[3] },
                  ].map((item) => (
                    <span key={item.label} className="flex items-center gap-1.5">
                      <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: item.color }} />
                      {item.label}
                    </span>
                  ))}
                </div>

                {/* 7x5 Heatmap */}
                <div className="mt-4 flex flex-col gap-2">
                  {HEATMAP_LEVELS.map((row, rIdx) => (
                    <div key={rIdx} className="grid grid-cols-7 gap-2">
                      {row.map((lvl, cIdx) => (
                        <div
                          key={cIdx}
                          className="h-8 rounded-lg transition-transform hover:scale-105"
                          style={{ backgroundColor: heatmapColors[lvl] }}
                        />
                      ))}
                    </div>
                  ))}
                  <div className="mt-1 grid grid-cols-7 gap-2 text-center text-[11px] font-medium text-[#8E929B]">
                    {DAYS.map((d) => (
                      <span key={d}>{d}</span>
                    ))}
                  </div>
                </div>
              </div>

              {/* Column 3: Recent outputs */}
              <div className="flex flex-col rounded-[26px] bg-[#1E1F22] p-5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <div className="flex h-9 w-9 items-center justify-center rounded-full border border-[#2E3036] bg-[#26272B] text-[#F6F7F9]">
                      <Sparkles size={16} />
                    </div>
                    <span className="text-[14px] font-semibold text-[#F6F7F9]">Recent outputs</span>
                  </div>
                  <button
                    onClick={pickFiles}
                    className="flex h-9 w-9 items-center justify-center rounded-full bg-[#FFFFFF] text-[#111214] transition-transform hover:scale-105"
                    title="Pick file(s) to process"
                  >
                    <Plus size={16} />
                  </button>
                </div>

                {/* Search box */}
                <div className="mt-4 flex items-center gap-2 rounded-full bg-[#141517] px-3.5 py-2.5 text-[#8E929B]">
                  <Search size={14} />
                  <input
                    ref={searchRef}
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search processed files..."
                    className="w-full bg-transparent text-[12px] text-[#F6F7F9] placeholder-[#8E929B] outline-none"
                  />
                </div>

                {/* Output rows */}
                <div className="mt-3 flex flex-1 flex-col gap-2.5 overflow-y-auto pr-0.5">
                  {filteredLog.length > 0 ? (
                    filteredLog.slice(0, 5).map((item, idx) => (
                      <div
                        key={idx}
                        className="flex items-center justify-between gap-3 rounded-2xl bg-[#141517] px-3.5 py-3"
                      >
                        <div className="flex min-w-0 items-center gap-3">
                          <div
                            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${
                              item.ok ? "bg-[#D7FF66] text-[#111214]" : "bg-[#FF6B5E] text-[#111214]"
                            }`}
                          >
                            <ImageIcon size={16} />
                          </div>
                          <div className="min-w-0">
                            <div className="truncate text-[13px] font-bold text-[#F6F7F9]">{item.tool}</div>
                            <div className="truncate text-[11px] text-[#8E929B]">{item.message}</div>
                          </div>
                        </div>
                        <span className="shrink-0 text-[11px] text-[#8E929B]">{item.at}</span>
                      </div>
                    ))
                  ) : (
                    <>
                      <div className="flex items-center justify-between gap-3 rounded-2xl bg-[#141517] px-3.5 py-3">
                        <div className="flex min-w-0 items-center gap-3">
                          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#D7FF66] text-[#111214]">
                            <ImageIcon size={16} />
                          </div>
                          <div className="min-w-0">
                            <div className="truncate text-[13px] font-bold text-[#F6F7F9]">flowers compressed.jpg</div>
                            <div className="truncate text-[11px] text-[#8E929B]">2.4 MB → 640 KB · Photo Compress</div>
                          </div>
                        </div>
                        <span className="shrink-0 text-[11px] text-[#8E929B]">Ready</span>
                      </div>
                      <div className="flex items-center justify-between gap-3 rounded-2xl bg-[#141517] px-3.5 py-3">
                        <div className="flex min-w-0 items-center gap-3">
                          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#8B7CFF] text-[#FFFFFF]">
                            <FileText size={16} />
                          </div>
                          <div className="min-w-0">
                            <div className="truncate text-[13px] font-bold text-[#F6F7F9]">contract signed.pdf</div>
                            <div className="truncate text-[11px] text-[#8E929B]">Stamped page 3 · PDF Sign</div>
                          </div>
                        </div>
                        <span className="shrink-0 text-[11px] text-[#8E929B]">Ready</span>
                      </div>
                      <div className="flex items-center justify-between gap-3 rounded-2xl bg-[#141517] px-3.5 py-3">
                        <div className="flex min-w-0 items-center gap-3">
                          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#26272B] text-[#F6F7F9]">
                            <Film size={16} />
                          </div>
                          <div className="min-w-0">
                            <div className="truncate text-[13px] font-bold text-[#F6F7F9]">launch trim.mp4</div>
                            <div className="truncate text-[11px] text-[#8E929B]">00:02 → 00:14 · Video Trim</div>
                          </div>
                        </div>
                        <span className="shrink-0 text-[11px] text-[#8E929B]">Ready</span>
                      </div>
                    </>
                  )}
                </div>
              </div>
            </section>
          </>
        )}

        {/* RINGS TAB — Interactive Rounded-Petal Ring Playground */}
        {nav === "rings" && (
          <section className="flex flex-1 flex-col items-center justify-between gap-4 rounded-[26px] bg-[#1E1F22] p-6">
            <div className="flex w-full flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                {RING_ORDER.map((k) => (
                  <button
                    key={k}
                    onClick={() => setActiveRing(k)}
                    className={`rounded-full px-4 py-2 text-[13px] font-bold transition-colors ${
                      activeRing === k
                        ? "bg-[#D7FF66] text-[#111214]"
                        : "bg-[#26272B] text-[#8E929B] hover:text-[#F6F7F9]"
                    }`}
                  >
                    {RINGS[k].title}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-2">
                <button
                  onClick={refreshSelection}
                  className="rounded-full bg-[#26272B] px-4 py-2 text-[12px] font-semibold text-[#F6F7F9] hover:bg-[#2E3036]"
                >
                  From Explorer
                </button>
                <button
                  onClick={pickFiles}
                  className="rounded-full bg-[#D7FF66] px-4 py-2 text-[12px] font-bold text-[#111214] hover:brightness-95"
                >
                  {files.length > 0 ? `${files.length} file(s) loaded` : "+ Pick file(s)"}
                </button>
              </div>
            </div>

            <div
              className="flex flex-1 items-center justify-center rounded-[24px] px-10 py-2"
              style={{ backgroundColor: isLight ? "#E6E9E2" : "#F4F5F2" }}
            >
              <RadialMenu
                ring={RINGS[activeRing]}
                fileName={fileName}
                fileSize={fileSize}
                onSelect={runOnSelected}
              />
            </div>

            <div className="flex flex-wrap items-center justify-center gap-3 text-[12px] text-[#8E929B]">
              <span>
                <strong className="text-[#D7FF66]">Ctrl + Alt</strong> Selected Explorer / Desktop files
              </span>
              <span>·</span>
              <span>
                <strong className="text-[#D7FF66]">Hold Click + Alt</strong> While dragging a file
              </span>
              <span>·</span>
              <span>
                <strong className="text-[#8B7CFF]">Win + Alt</strong> Quick Tools anywhere
              </span>
              <span>·</span>
              <span>
                <strong className="text-[#8B7CFF]">Alt + Right Click</strong> Download web video in browser
              </span>
            </div>
          </section>
        )}

        {/* ACTIVITY TAB */}
        {nav === "activity" && (
          <section className="flex flex-1 flex-col rounded-[26px] bg-[#1E1F22] p-6">
            <div className="mb-4 flex items-center justify-between">
              <div>
                <h2 className="text-[20px] font-bold text-[#F6F7F9]">Activity Log</h2>
                <p className="text-[12px] text-[#8E929B]">Every local action executed across all 6 rings</p>
              </div>
              {log.length > 0 && (
                <button
                  onClick={() => {
                    setLog([]);
                    localStorage.removeItem("ring_v2_log");
                  }}
                  className="rounded-full bg-[#26272B] px-4 py-2 text-[12px] font-semibold text-[#8E929B] hover:text-[#F6F7F9]"
                >
                  Clear history
                </button>
              )}
            </div>
            {log.length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 rounded-2xl bg-[#141517] p-8 text-center">
                <p className="text-[14px] text-[#8E929B]">
                  No actions recorded yet. Select any file in Explorer and press{" "}
                  <strong className="text-[#D7FF66]">Ctrl + Alt</strong>, or open the{" "}
                  <strong className="text-[#F6F7F9]">Rings</strong> tab above.
                </p>
              </div>
            ) : (
              <div className="flex flex-col gap-2.5 overflow-y-auto">
                {log.map((item, idx) => (
                  <div
                    key={idx}
                    className="flex items-start justify-between gap-4 rounded-2xl bg-[#141517] px-4 py-3"
                  >
                    <div>
                      <div className={`text-[13px] font-bold ${item.ok ? "text-[#D7FF66]" : "text-[#FF6B5E]"}`}>
                        {item.tool}
                      </div>
                      <div className="mt-0.5 whitespace-pre-line text-[12px] text-[#F6F7F9]">{item.message}</div>
                    </div>
                    <span className="shrink-0 font-mono text-[11px] text-[#8E929B]">{item.at}</span>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {/* SHORTCUTS TAB */}
        {nav === "shortcuts" && (
          <section className="grid flex-1 grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4">
            {[
              {
                key: "Ctrl + Alt",
                title: "Selected File Ring",
                desc: "Select any photo, video, audio, PDF, or document on Desktop or File Explorer, then press Ctrl + Alt.",
                accent: "#D7FF66",
              },
              {
                key: "Drag + Alt",
                title: "Drag-to-Ring",
                desc: "Hold left-click to drag any file and tap Alt to summon its radial petal ring directly under your cursor.",
                accent: "#D7FF66",
              },
              {
                key: "Win + Alt",
                title: "Quick Tools Ring",
                desc: "Works anywhere without a file: Clipboard History, Screenshot, Focus, Awake, Dark Mode, Music, Colour Picker.",
                accent: "#8B7CFF",
              },
              {
                key: "Alt + Right Click",
                title: "Web Video Download",
                desc: "Alt + Right-Click any YouTube, TikTok, Instagram, Facebook, or Pinterest video in your browser to pick format & quality.",
                accent: "#8B7CFF",
              },
            ].map((item) => (
              <div key={item.key} className="flex flex-col justify-between rounded-[26px] bg-[#1E1F22] p-6">
                <div>
                  <div className="flex h-10 w-10 items-center justify-center rounded-full bg-[#26272B] text-[#F6F7F9]">
                    <Keyboard size={18} />
                  </div>
                  <div
                    className="mt-5 inline-block rounded-full px-3.5 py-1.5 font-mono text-[13px] font-bold"
                    style={{
                      backgroundColor: item.accent,
                      color: item.accent === "#8B7CFF" ? "#FFFFFF" : "#111214",
                    }}
                  >
                    {item.key}
                  </div>
                  <h3 className="mt-4 text-[18px] font-bold text-[#F6F7F9]">{item.title}</h3>
                  <p className="mt-2 text-[13px] leading-relaxed text-[#8E929B]">{item.desc}</p>
                </div>
                <button
                  onClick={() => setNav("rings")}
                  className="mt-6 rounded-full bg-[#26272B] px-4 py-2.5 text-[12px] font-bold text-[#F6F7F9] hover:bg-[#D7FF66] hover:text-[#111214]"
                >
                  Test in Rings tab
                </button>
              </div>
            ))}
          </section>
        )}
      </div>
    </div>
  );
}
