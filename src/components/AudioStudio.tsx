import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { X, Scissors, Split, Check, Music, Play, Pause } from "lucide-react";

export interface AudioMeta {
  name: string;
  size: number;
  duration: number;
  peaks: number[];
}

function fmtSize(n: number) {
  if (n >= 1_048_576) return `${(n / 1_048_576).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(n / 1024))} KB`;
}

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
  mode: "aud-compress" | "aud-trim";
  sourcePath: string;
  meta: AudioMeta;
  onClose: () => void;
}

const BITRATES = [
  { label: "64k", kbps: 64, hint: "Voice" },
  { label: "96k", kbps: 96, hint: "Compact" },
  { label: "128k", kbps: 128, hint: "Balanced" },
  { label: "192k", kbps: 192, hint: "High" },
];

export function AudioStudio({ mode, sourcePath, meta, onClose }: Props) {
  const [kbps, setKbps] = useState(96);
  const [start, setStart] = useState(0);
  const [end, setEnd] = useState(meta.duration);
  const [playhead, setPlayhead] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [mediaUrl, setMediaUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ mode: DragMode; x0: number; s0: number; e0: number } | null>(null);
  const rangeRef = useRef({ start, end });
  rangeRef.current = { start, end };

  // Load playable audio data URL in background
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
    if (audioRef.current) {
      audioRef.current.currentTime = sec;
    }
  }, []);

  const togglePlay = useCallback(() => {
    const el = audioRef.current;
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

  // Spacebar toggles playback
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code === "Space" && mode === "aud-trim") {
        e.preventDefault();
        togglePlay();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mode, togglePlay]);

  // Smooth playhead animation while playing + auto-stop at trim end
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const tick = () => {
      const el = audioRef.current;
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

  // Drag trim bracket handles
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

  const beginDrag = (m: DragMode) => (e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    dragRef.current = { mode: m, x0: e.clientX, s0: start, e0: end };
  };

  const peaks = meta.peaks.length > 0 ? meta.peaks : Array.from({ length: 64 }, () => 0.35);

  if (mode === "aud-compress") {
    const estBytes = Math.max(16_000, Math.round((kbps * 1000 * meta.duration) / 8));
    const handleCompress = async () => {
      setBusy("compress");
      setErr(null);
      try {
        await invoke("run_audio_compress", { path: sourcePath, kbps });
        onClose();
      } catch (e) {
        setErr(String(e));
      } finally {
        setBusy(null);
      }
    };

    return (
      <div className="flex h-full w-full flex-col bg-[#141517] text-[#F6F7F9]">
        <header
          data-tauri-drag-region
          className="flex items-center justify-between border-b border-[#2E3036] bg-[#1E1F22] px-4 py-3"
        >
          <button
            onClick={onClose}
            className="flex h-8 w-8 items-center justify-center rounded-full bg-[#26272B] text-[#8E929B] hover:text-[#F6F7F9]"
          >
            <X size={16} />
          </button>
          <span className="text-sm font-bold">Compress Audio</span>
          <button
            onClick={handleCompress}
            disabled={busy !== null}
            className="flex items-center gap-1.5 rounded-full bg-[#D7FF66] px-5 py-1.5 text-xs font-bold text-[#111214] hover:bg-[#C6F04D] disabled:opacity-50"
          >
            <Check size={15} />
            {busy ? "Compressing…" : "Compress"}
          </button>
        </header>

        <div className="flex flex-1 flex-col items-center justify-center gap-6 p-8">
          <div className="flex w-full max-w-[540px] flex-col gap-5 rounded-2xl border border-[#2E3036] bg-[#1E1F22] p-6">
            <div className="flex items-center gap-3">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#26272B] text-[#D7FF66]">
                <Music size={22} />
              </div>
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-bold">{meta.name}</div>
                <div className="font-mono text-xs text-[#8E929B]">{fmtRuler(meta.duration)} · M4A output</div>
              </div>
            </div>

            <div className="flex h-16 items-center gap-[3px] rounded-xl bg-[#141517] px-3">
              {peaks.map((amp, i) => (
                <div
                  key={i}
                  className="flex-1 rounded-full bg-[#D7FF66]"
                  style={{ height: `${Math.round(amp * 46)}px` }}
                />
              ))}
            </div>

            <div className="flex items-center justify-between rounded-xl bg-[#141517] p-4">
              <div className="flex flex-col">
                <span className="text-xs text-[#8E929B]">Original</span>
                <span className="text-2xl font-bold text-[#8E929B] line-through">{fmtSize(meta.size)}</span>
              </div>
              <div className="flex flex-col items-end">
                <span className="text-xs text-[#8E929B]">Estimated</span>
                <span className="text-2xl font-bold text-[#D7FF66]">{fmtSize(estBytes)}</span>
              </div>
            </div>

            <div className="grid grid-cols-4 gap-2">
              {BITRATES.map((b) => (
                <button
                  key={b.kbps}
                  onClick={() => setKbps(b.kbps)}
                  className={`flex flex-col items-center rounded-xl py-2.5 text-xs font-bold transition-colors ${
                    kbps === b.kbps
                      ? "bg-[#D7FF66] text-[#111214]"
                      : "bg-[#26272B] text-[#8E929B] hover:text-[#F6F7F9]"
                  }`}
                >
                  <span>{b.label}</span>
                  <span className="text-[10px] font-normal opacity-75">{b.hint}</span>
                </button>
              ))}
            </div>

            {err && <p className="text-xs text-[#FF6B5E]">{err}</p>}
          </div>
        </div>
      </div>
    );
  }

  // Trim & Split waveform studio with live audio preview
  const startPct = (start / meta.duration) * 100;
  const endPct = (end / meta.duration) * 100;
  const playPct = (playhead / meta.duration) * 100;

  const handleTrim = async () => {
    audioRef.current?.pause();
    setPlaying(false);
    setBusy("trim");
    setErr(null);
    try {
      await invoke("run_audio_trim", { path: sourcePath, startSec: start, endSec: end });
      onClose();
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(null);
    }
  };

  const handleSplit = async () => {
    audioRef.current?.pause();
    setPlaying(false);
    const cut = Math.min(meta.duration - 0.2, Math.max(0.2, playhead));
    setBusy("split");
    setErr(null);
    try {
      await invoke("run_audio_split", { path: sourcePath, splitSec: cut });
      onClose();
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="flex h-full w-full flex-col bg-[#141517] text-[#F6F7F9]">
      {mediaUrl && <audio ref={audioRef} src={mediaUrl} preload="auto" onEnded={() => setPlaying(false)} />}

      <header
        data-tauri-drag-region
        className="flex items-center justify-between border-b border-[#2E3036] bg-[#1E1F22] px-4 py-3"
      >
        <button
          onClick={() => {
            audioRef.current?.pause();
            onClose();
          }}
          className="flex h-8 w-8 items-center justify-center rounded-full bg-[#26272B] text-[#8E929B] hover:text-[#F6F7F9]"
        >
          <X size={16} />
        </button>

        <div className="flex flex-col items-center">
          <span className="text-sm font-bold">Trim &amp; Split Audio</span>
          <span className="font-mono text-[11px] text-[#8E929B]">
            {meta.name} · {fmtExact(start)} → {fmtExact(end)} ({fmtExact(end - start)})
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={handleSplit}
            disabled={busy !== null}
            className="flex items-center gap-1.5 rounded-full border border-[#2E3036] bg-[#26272B] px-4 py-1.5 text-xs font-semibold text-[#F6F7F9] hover:border-[#D7FF66] disabled:opacity-50"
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

      <div className="flex flex-1 flex-col items-center justify-center gap-6 px-8 py-6">
        <div className="flex w-full max-w-[760px] flex-col gap-3 rounded-2xl border border-[#2E3036] bg-[#1E1F22] p-6">
          {/* Play / Pause Transport Bar */}
          <div className="mb-1 flex items-center justify-between">
            <div className="flex items-center gap-3">
              <button
                onClick={togglePlay}
                disabled={!mediaUrl}
                className="flex h-11 w-11 items-center justify-center rounded-full bg-[#D7FF66] text-[#111214] hover:bg-[#C6F04D] disabled:opacity-40"
                title="Play / Pause preview (Space)"
              >
                {playing ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" className="ml-0.5" />}
              </button>
              <div className="flex flex-col">
                <span className="font-mono text-sm font-bold text-[#F6F7F9]">{fmtExact(playhead)}</span>
                <span className="text-[11px] text-[#8E929B]">
                  {mediaUrl ? "Space to play/pause · click waveform to scrub" : "Loading audio preview…"}
                </span>
              </div>
            </div>
            <span className="rounded-full bg-[#26272B] px-3 py-1 font-mono text-xs text-[#D7FF66]">
              Selection {fmtExact(end - start)}
            </span>
          </div>

          {/* Timecode Ruler */}
          <div className="flex items-center justify-between px-1 font-mono text-xs text-[#8E929B]">
            <span>{fmtRuler(0)}</span>
            <span className="h-2 w-px bg-[#2E3036]" />
            <span className="h-2 w-px bg-[#2E3036]" />
            <span>{fmtRuler(meta.duration * 0.5)}</span>
            <span className="h-2 w-px bg-[#2E3036]" />
            <span className="h-2 w-px bg-[#2E3036]" />
            <span>{fmtRuler(meta.duration)}</span>
          </div>

          {/* Interactive Waveform Track */}
          <div
            ref={trackRef}
            onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              seekTo(Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)) * meta.duration);
            }}
            className="relative cursor-pointer select-none overflow-hidden rounded-2xl border border-[#2E3036] bg-[#141517] p-2"
          >
            <div className="flex h-[130px] w-full items-center justify-between gap-[3px] rounded-xl bg-[#111214] px-2">
              {peaks.map((amp, i) => {
                const pct = ((i + 0.5) / peaks.length) * 100;
                const inside = pct >= startPct && pct <= endPct;
                return (
                  <div
                    key={i}
                    className="flex-1 rounded-full transition-colors duration-75"
                    style={{
                      height: `${Math.round(amp * 106)}px`,
                      backgroundColor: inside ? "#D7FF66" : "#2E3036",
                    }}
                  />
                );
              })}
            </div>

            <div
              className="pointer-events-none absolute inset-y-0 left-0 bg-[#141517]/65"
              style={{ width: `${startPct}%` }}
            />
            <div
              className="pointer-events-none absolute inset-y-0 right-0 bg-[#141517]/65"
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
                <div className="h-8 w-[3px] rounded-full bg-[#111214]" />
              </div>
              <div
                onMouseDown={beginDrag("right")}
                className="absolute -right-[3px] inset-y-0 flex w-4 cursor-ew-resize items-center justify-center rounded-r-lg bg-[#D7FF66]"
              >
                <div className="h-8 w-[3px] rounded-full bg-[#111214]" />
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
