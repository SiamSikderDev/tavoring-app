import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { X, Scissors, Split, Play, Pause } from "lucide-react";
import type { VideoMeta } from "./VideoCompressEditor";

function fmtRuler(sec: number) {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`;
}

function fmtExact(sec: number) {
  const m = Math.floor(sec / 60);
  const s = (sec % 60).toFixed(1).padStart(4, "0");
  return `${m.toString().padStart(2, "0")}:${s}`;
}

type DragMode = "left" | "right" | "move";

interface Props {
  sourcePath: string;
  meta: VideoMeta;
  onClose: () => void;
}

export function VideoTrimEditor({ sourcePath, meta, onClose }: Props) {
  const [start, setStart] = useState(0);
  const [end, setEnd] = useState(meta.duration);
  const [playhead, setPlayhead] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [mediaUrl, setMediaUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState<null | "trim" | "split">(null);
  const [err, setErr] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ mode: DragMode; x0: number; s0: number; e0: number } | null>(null);
  const rangeRef = useRef({ start, end });
  rangeRef.current = { start, end };

  // Load playable video/audio preview URL
  useEffect(() => {
    let alive = true;
    setMediaUrl(null);
    setPlaying(false);
    invoke<string>("read_media_data_url", { path: sourcePath })
      .then((u) => alive && setMediaUrl(u))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [sourcePath]);

  const seekTo = useCallback((sec: number) => {
    setPlayhead(sec);
    if (videoRef.current) {
      videoRef.current.currentTime = sec;
    }
  }, []);

  const togglePlay = useCallback(() => {
    const el = videoRef.current;
    if (!el || !mediaUrl) return;
    if (el.paused) {
      const { start: s, end: e } = rangeRef.current;
      if (el.currentTime < s || el.currentTime >= e - 0.05) {
        el.currentTime = s;
        setPlayhead(s);
      }
      el.play().then(() => setPlaying(true)).catch(() => {});
    } else {
      el.pause();
      setPlaying(false);
    }
  }, [mediaUrl]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code === "Space") {
        e.preventDefault();
        togglePlay();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [togglePlay]);

  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const tick = () => {
      const el = videoRef.current;
      if (!el || el.paused) {
        setPlaying(false);
        return;
      }
      const { end: e } = rangeRef.current;
      if (el.currentTime >= e) {
        el.pause();
        el.currentTime = e;
        setPlayhead(e);
        setPlaying(false);
        return;
      }
      setPlayhead(el.currentTime);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing]);

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const d = dragRef.current;
      const el = trackRef.current;
      if (!d || !el) return;
      const rect = el.getBoundingClientRect();
      const dt = ((e.clientX - d.x0) / rect.width) * meta.duration;
      const minGap = Math.min(0.4, meta.duration * 0.1);

      if (d.mode === "left") {
        const next = Math.min(d.e0 - minGap, Math.max(0, d.s0 + dt));
        setStart(next);
        seekTo(next);
      } else if (d.mode === "right") {
        const next = Math.max(d.s0 + minGap, Math.min(meta.duration, d.e0 + dt));
        setEnd(next);
        seekTo(next);
      } else {
        const len = d.e0 - d.s0;
        const ns = Math.min(meta.duration - len, Math.max(0, d.s0 + dt));
        setStart(ns);
        setEnd(ns + len);
        seekTo(ns);
      }
    };
    const onUp = () => {
      dragRef.current = null;
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [meta.duration, seekTo]);

  const beginDrag = (mode: DragMode) => (e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    dragRef.current = { mode, x0: e.clientX, s0: start, e0: end };
  };

  const onTrackClick = (e: React.MouseEvent) => {
    const el = trackRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    seekTo(ratio * meta.duration);
  };

  const startPct = (start / meta.duration) * 100;
  const endPct = (end / meta.duration) * 100;
  const playPct = (playhead / meta.duration) * 100;

  const frames = meta.frames.length > 0 ? meta.frames : meta.thumb ? [meta.thumb] : [];
  const frameIdx = frames.length
    ? Math.min(frames.length - 1, Math.max(0, Math.floor((playhead / meta.duration) * frames.length)))
    : 0;
  const previewSrc = frames[frameIdx] ?? meta.thumb;
  const peaks = meta.peaks.length > 0 ? meta.peaks : Array.from({ length: 64 }, () => 0.35);

  const handleTrim = async () => {
    videoRef.current?.pause();
    setPlaying(false);
    setBusy("trim");
    setErr(null);
    try {
      await invoke("run_video_trim", { path: sourcePath, startSec: start, endSec: end });
      onClose();
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(null);
    }
  };

  const handleSplit = async () => {
    videoRef.current?.pause();
    setPlaying(false);
    const cut = Math.min(meta.duration - 0.2, Math.max(0.2, playhead));
    setBusy("split");
    setErr(null);
    try {
      await invoke("run_video_split", { path: sourcePath, splitSec: cut });
      onClose();
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(null);
    }
  };

  const isVideoUrl = mediaUrl?.startsWith("data:video/");

  return (
    <div className="flex h-full w-full flex-col bg-[#141517] text-[#F6F7F9]">
      <header
        data-tauri-drag-region
        className="flex items-center justify-between border-b border-[#2E3036] bg-[#1E1F22] px-4 py-3"
      >
        <button
          onClick={() => {
            videoRef.current?.pause();
            onClose();
          }}
          className="flex h-8 w-8 items-center justify-center rounded-full bg-[#26272B] text-[#8E929B] hover:text-[#F6F7F9]"
        >
          <X size={16} />
        </button>

        <div className="flex flex-col items-center">
          <span className="text-sm font-bold">Trim &amp; Split</span>
          <span className="font-mono text-[11px] text-[#8E929B]">
            {meta.name} · {fmtExact(start)} → {fmtExact(end)} ({fmtExact(end - start)})
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={handleSplit}
            disabled={busy !== null}
            className="flex items-center gap-1.5 rounded-full border border-[#2E3036] bg-[#26272B] px-4 py-1.5 text-xs font-semibold text-[#F6F7F9] hover:border-[#D7FF66] disabled:opacity-50"
            title="Split clip into 2 files at the playhead"
          >
            <Split size={14} />
            {busy === "split" ? "Splitting…" : `Split at ${fmtRuler(playhead)}`}
          </button>
          <button
            onClick={handleTrim}
            disabled={busy !== null}
            className="flex items-center gap-1.5 rounded-full bg-[#D7FF66] px-5 py-1.5 text-xs font-bold text-[#111214] hover:bg-[#C6F04D] disabled:opacity-50"
          >
            <Scissors size={14} />
            {busy === "trim" ? "Trimming…" : "Save trim"}
          </button>
        </div>
      </header>

      <div className="flex flex-1 flex-col items-center justify-center gap-5 px-8 py-5">
        {/* Live Video Preview (with real audio!) */}
        <div
          onClick={togglePlay}
          className="relative cursor-pointer overflow-hidden rounded-2xl border border-[#2E3036] bg-[#1E1F22]"
        >
          {isVideoUrl ? (
            <video
              ref={videoRef}
              src={mediaUrl!}
              playsInline
              onEnded={() => setPlaying(false)}
              className="block max-h-[280px] max-w-[540px] object-contain"
            />
          ) : (
            <>
              {mediaUrl && <video ref={videoRef} src={mediaUrl} className="hidden" onEnded={() => setPlaying(false)} />}
              {previewSrc ? (
                <img src={previewSrc} alt={meta.name} className="block max-h-[280px] max-w-[540px] object-contain" />
              ) : (
                <div className="flex h-[220px] w-[400px] items-center justify-center text-xs text-[#8E929B]">
                  {meta.name}
                </div>
              )}
            </>
          )}

          {/* Play/Pause badge */}
          <button
            onClick={(e) => {
              e.stopPropagation();
              togglePlay();
            }}
            disabled={!mediaUrl}
            className="absolute bottom-2.5 left-2.5 flex h-9 w-9 items-center justify-center rounded-full bg-[#D7FF66] text-[#111214] hover:bg-[#C6F04D] disabled:opacity-40"
            title="Play / Pause preview (Space)"
          >
            {playing ? <Pause size={16} fill="currentColor" /> : <Play size={16} fill="currentColor" className="ml-0.5" />}
          </button>

          <span className="absolute bottom-2.5 right-2.5 rounded-md bg-[#141517] px-2.5 py-1 font-mono text-xs font-bold text-[#D7FF66]">
            {fmtExact(playhead)}
          </span>
        </div>

        {/* Filmstrip + Audio Waveform Card */}
        <div className="flex w-full max-w-[780px] flex-col gap-2.5 rounded-2xl border border-[#2E3036] bg-[#1E1F22] p-5">
          <div className="flex items-center justify-between px-1 font-mono text-xs text-[#8E929B]">
            <span>{fmtRuler(0)}</span>
            <span className="h-2 w-px bg-[#2E3036]" />
            <span className="h-2 w-px bg-[#2E3036]" />
            <span>{fmtRuler(meta.duration * 0.5)}</span>
            <span className="h-2 w-px bg-[#2E3036]" />
            <span className="h-2 w-px bg-[#2E3036]" />
            <span>{fmtRuler(meta.duration)}</span>
          </div>

          <div
            ref={trackRef}
            onClick={onTrackClick}
            className="relative cursor-pointer select-none overflow-hidden rounded-2xl border border-[#2E3036] bg-[#141517] p-1.5"
          >
            <div className="grid h-[64px] w-full grid-cols-8 overflow-hidden rounded-t-xl bg-[#111214]">
              {(frames.length > 0 ? frames : Array.from({ length: 8 }, () => "")).map((src, i) =>
                src ? (
                  <img key={i} src={src} alt="" draggable={false} className="h-full w-full object-cover" />
                ) : (
                  <div key={i} className="h-full w-full border-r border-[#26272B] bg-[#1E1F22]" />
                ),
              )}
            </div>

            <div className="mt-1 flex h-[52px] w-full items-center justify-between gap-[3px] rounded-b-xl bg-[#111214] px-2">
              {peaks.map((amp, i) => {
                const pct = ((i + 0.5) / peaks.length) * 100;
                const inside = pct >= startPct && pct <= endPct;
                return (
                  <div
                    key={i}
                    className="flex-1 rounded-full transition-colors duration-75"
                    style={{
                      height: `${Math.round(amp * 40)}px`,
                      backgroundColor: inside ? "#D7FF66" : "#2E3036",
                    }}
                  />
                );
              })}
            </div>

            <div
              className="pointer-events-none absolute inset-y-0 left-0 bg-[#141517]/70"
              style={{ width: `${startPct}%` }}
            />
            <div
              className="pointer-events-none absolute inset-y-0 right-0 bg-[#141517]/70"
              style={{ width: `${100 - endPct}%` }}
            />
            <div
              className="pointer-events-none absolute inset-y-0 z-10 w-[2px] bg-[#F6F7F9]"
              style={{ left: `${playPct}%` }}
            />

            <div
              onMouseDown={beginDrag("move")}
              className="absolute inset-y-0 z-20 cursor-grab rounded-xl border-[3px] border-[#D7FF66] active:cursor-grabbing"
              style={{ left: `${startPct}%`, width: `${Math.max(4, endPct - startPct)}%` }}
            >
              <div
                onMouseDown={beginDrag("left")}
                className="absolute -left-[3px] inset-y-0 flex w-4 cursor-ew-resize items-center justify-center rounded-l-lg bg-[#D7FF66]"
              >
                <div className="h-7 w-[3px] rounded-full bg-[#111214]" />
              </div>
              <div
                onMouseDown={beginDrag("right")}
                className="absolute -right-[3px] inset-y-0 flex w-4 cursor-ew-resize items-center justify-center rounded-r-lg bg-[#D7FF66]"
              >
                <div className="h-7 w-[3px] rounded-full bg-[#111214]" />
              </div>
            </div>
          </div>

          <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-[#26272B]">
            <div
              className="h-full rounded-full bg-[#D7FF66]"
              style={{ marginLeft: `${startPct}%`, width: `${Math.max(2, endPct - startPct)}%` }}
            />
          </div>

          {err && <p className="text-xs text-[#FF6B5E]">{err}</p>}
        </div>
      </div>
    </div>
  );
}
