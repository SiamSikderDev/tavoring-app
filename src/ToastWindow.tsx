import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { Check, AlertCircle, Undo2, Download, Sparkles } from "lucide-react";
import { sfx } from "@/lib/sfx";
import { useAccent } from "@/lib/theme";

interface ToolResult {
  ok: boolean;
  tool: string;
  message: string;
  can_undo?: boolean;
}

interface DownloadProgress {
  percent: number;
  speed: string;
  eta: string;
  status: string;
}

interface BgProgress {
  percent: number;
  stage: string;
}

/** Always-on-top bottom-right v2 pill toast with live download & AI background removal progress. */
export default function ToastWindow() {
  const [item, setItem] = useState<ToolResult | null>(null);
  const [dl, setDl] = useState<DownloadProgress | null>(null);
  const [bg, setBg] = useState<BgProgress | null>(null);
  const { accent, accentInk } = useAccent();
  const timer = useRef<number | null>(null);
  const bgTick = useRef<number | null>(null);

  const stopBgTick = () => {
    if (bgTick.current) {
      window.clearInterval(bgTick.current);
      bgTick.current = null;
    }
  };

  const scheduleHide = (ms: number) => {
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      setItem(null);
      setDl(null);
      setBg(null);
      invoke("hide_toast");
    }, ms);
  };

  useEffect(() => {
    const u1 = listen<ToolResult>("tool:result", (e) => {
      const p = e.payload;
      setItem(p);

      const isStartingDownload = p.ok && p.tool.startsWith("dl.") && p.message.startsWith("Downloading ");
      const isStartingBg = p.ok && p.tool === "img.bg.remove" && p.message.startsWith("Removing ");

      if (isStartingDownload) {
        stopBgTick();
        setBg(null);
        if (timer.current) window.clearTimeout(timer.current);
        setDl({ percent: 2, speed: "Starting…", eta: "", status: "downloading" });
        sfx.open();
      } else if (isStartingBg) {
        setDl(null);
        if (timer.current) window.clearTimeout(timer.current);
        stopBgTick();
        const startedAt = performance.now();
        setBg({ percent: 8, stage: "Segmenting subject…" });
        sfx.open();
        bgTick.current = window.setInterval(() => {
          const elapsed = (performance.now() - startedAt) / 1000;
          // Smoothly approaches 94% over ~6s while IS-Net ONNX runs
          const pct = Math.min(94, Math.round(8 + 86 * (1 - Math.exp(-elapsed / 2.6))));
          const stage =
            pct < 35
              ? "Analyzing subject…"
              : pct < 70
                ? "Segmenting mask…"
                : "Refining edges…";
          setBg({ percent: pct, stage });
        }, 120);
      } else {
        stopBgTick();
        setDl(null);
        setBg(null);
        if (p.ok) sfx.success();
        else sfx.error();
        scheduleHide(p.can_undo ? 6500 : 4200);
      }
    });

    const u2 = listen<DownloadProgress>("download:progress", (e) => {
      const p = e.payload;
      if (p.status === "downloading") {
        if (timer.current) window.clearTimeout(timer.current);
        setDl(p);
      } else if (p.status === "done" || p.status === "error") {
        setDl(null);
      }
    });

    return () => {
      u1.then((f) => f());
      u2.then((f) => f());
      stopBgTick();
      if (timer.current) window.clearTimeout(timer.current);
    };
  }, []);

  if (!item && !dl && !bg) return null;

  const isDownloading = dl && dl.status === "downloading";

  const handleUndo = (e: React.MouseEvent) => {
    e.stopPropagation();
    invoke("undo_file_op");
  };

  const handleCancel = (e: React.MouseEvent) => {
    e.stopPropagation();
    invoke("cancel_web_download");
    setDl(null);
    setItem(null);
    invoke("hide_toast");
  };

  if (bg) {
    return (
      <div className="flex h-full w-full items-center justify-center p-1 select-none">
        <div className="flex h-full w-full items-center gap-3 rounded-full border border-[#2E3036] bg-[#1E1F22] px-3.5 py-2">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#8B7CFF] text-[#111214]">
            <Sparkles size={18} strokeWidth={2.4} className="animate-pulse" />
          </div>

          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <div className="flex items-center justify-between gap-2">
              <span className="truncate text-[13px] font-bold tracking-[-0.01em] text-[#F6F7F9]">
                Removing BG · {bg.percent}%
              </span>
              <span className="shrink-0 font-mono text-[11px] font-semibold text-[#8E929B]">
                {bg.stage}
              </span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-[#26272B]">
              <div
                className="h-full rounded-full bg-[#D7FF66] transition-all duration-150"
                style={{ width: `${Math.max(8, bg.percent)}%` }}
              />
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (isDownloading) {
    const pct = Math.min(100, Math.max(0, Math.round(dl.percent)));
    return (
      <div className="flex h-full w-full items-center justify-center p-1 select-none">
        <div className="flex h-full w-full items-center gap-3 rounded-full border border-[#2E3036] bg-[#1E1F22] px-3.5 py-2">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#D7FF66] text-[#111214]">
            <Download size={18} strokeWidth={2.5} />
          </div>

          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <div className="flex items-center justify-between gap-2">
              <span className="truncate text-[13px] font-bold tracking-[-0.01em] text-[#F6F7F9]">
                Downloading {pct}%
              </span>
              <span className="shrink-0 font-mono text-[11px] font-semibold text-[#8E929B]">
                {dl.speed || "…"}
                {dl.eta && dl.eta !== "…" ? ` · ${dl.eta}` : ""}
              </span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-[#26272B]">
              <div
                className="h-full rounded-full bg-[#D7FF66] transition-all duration-150"
                style={{ width: `${Math.max(4, pct)}%` }}
              />
            </div>
          </div>

          <button
            data-sfx="back"
            onClick={handleCancel}
            className="shrink-0 rounded-full bg-[#FFFFFF] px-3.5 py-1.5 text-[12px] font-bold text-[#111214] transition-transform hover:scale-[1.03]"
          >
            Cancel
          </button>
        </div>
      </div>
    );
  }

  if (!item) return null;

  return (
    <div className="flex h-full w-full items-center justify-center p-1 select-none">
      <div
        onClick={() => {
          setItem(null);
          invoke("hide_toast");
        }}
        className="flex h-full w-full cursor-pointer items-center gap-3.5 rounded-full border border-[#2E3036] bg-[#1E1F22] px-3.5 py-2"
      >
        <div
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full"
          style={{
            backgroundColor: item.ok ? accent : "#FF6B5E",
            color: item.ok ? accentInk : "#111214",
          }}
        >
          {item.ok ? <Check size={19} strokeWidth={2.6} /> : <AlertCircle size={19} strokeWidth={2.5} />}
        </div>

        <div className="min-w-0 flex-1">
          <div className="truncate text-[11px] font-semibold uppercase tracking-[0.06em] text-[#8E929B]">
            {item.tool}
          </div>
          <div className="truncate text-[14px] font-bold tracking-[-0.01em] text-[#F6F7F9]">
            {item.message}
          </div>
        </div>

        {item.ok && item.can_undo && (
          <button
            data-sfx="back"
            onClick={handleUndo}
            className="flex shrink-0 items-center gap-1.5 rounded-full bg-[#FFFFFF] px-4 py-2 text-[13px] font-bold text-[#111214] transition-transform hover:scale-[1.03]"
          >
            <Undo2 size={14} strokeWidth={2.2} />
            <span>Undo</span>
          </button>
        )}
      </div>
    </div>
  );
}
