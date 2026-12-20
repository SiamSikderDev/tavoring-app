import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { X, Check } from "lucide-react";

export interface VideoMeta {
  name: string;
  size: number;
  width: number;
  height: number;
  duration: number;
  thumb: string;
  frames: string[];
  peaks: number[];
}

function fmtSize(n: number) {
  if (n >= 1_048_576) return `${(n / 1_048_576).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(n / 1024))} KB`;
}

function fmtTime(sec: number) {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

interface Props {
  sourcePath: string;
  meta: VideoMeta;
  onClose: () => void;
}

const RES_OPTIONS = [
  { label: "Original", h: 0 },
  { label: "1080p", h: 1080 },
  { label: "720p", h: 720 },
  { label: "480p", h: 480 },
];

export function VideoCompressEditor({ sourcePath, meta, onClose }: Props) {
  const [maxHeight, setMaxHeight] = useState(1080);
  const [crf, setCrf] = useState(26);
  const [hevc, setHevc] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  // Estimate output size based on resolution scale, CRF curve, and HEVC savings
  const targetH = maxHeight > 0 ? Math.min(maxHeight, meta.height) : meta.height;
  const resFactor = Math.pow(targetH / Math.max(1, meta.height), 1.65);
  const crfFactor = Math.pow(0.88, (crf - 18) / 2);
  const codecFactor = hevc ? 0.68 : 1.0;
  const estBytes = Math.max(64_000, Math.round(meta.size * Math.min(0.95, resFactor * crfFactor * codecFactor)));

  const handleCompress = async () => {
    setBusy(true);
    setErr(null);
    try {
      await invoke("run_video_compress", {
        path: sourcePath,
        maxHeight,
        crf,
        hevc,
      });
      onClose();
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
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
        <span className="text-sm font-bold">Compress Video</span>
        <button
          onClick={handleCompress}
          disabled={busy}
          className="flex items-center gap-1.5 rounded-full bg-[#D7FF66] px-5 py-1.5 text-xs font-bold text-[#111214] hover:bg-[#C6F04D] disabled:opacity-50"
        >
          <Check size={15} />
          {busy ? "Compressing…" : "Compress"}
        </button>
      </header>

      <div className="flex flex-1 items-center justify-center gap-8 p-8">
        {/* Video preview card */}
        <div className="flex w-[360px] flex-col gap-3">
          <div className="relative overflow-hidden rounded-2xl border border-[#2E3036] bg-[#1E1F22]">
            {meta.thumb ? (
              <img src={meta.thumb} alt={meta.name} className="block h-[220px] w-full object-cover" />
            ) : (
              <div className="flex h-[220px] items-center justify-center text-xs text-[#8E929B]">Video preview</div>
            )}
            <span className="absolute bottom-2.5 right-2.5 rounded-md bg-[#141517] px-2 py-0.5 font-mono text-xs font-bold text-[#F6F7F9]">
              {fmtTime(meta.duration)}
            </span>
          </div>
          <div className="flex items-center justify-between px-1 text-xs text-[#8E929B]">
            <span className="truncate font-semibold text-[#F6F7F9]">{meta.name}</span>
            <span className="shrink-0 font-mono">
              {meta.width} × {meta.height}
            </span>
          </div>
        </div>

        {/* Controls */}
        <div className="flex w-[380px] flex-col gap-4 rounded-2xl border border-[#2E3036] bg-[#1E1F22] p-5">
          {/* Size comparison */}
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

          {/* Resolution */}
          <div>
            <span className="mb-2 block text-xs font-bold text-[#F6F7F9]">Resolution</span>
            <div className="grid grid-cols-4 gap-1.5">
              {RES_OPTIONS.map((r) => (
                <button
                  key={r.label}
                  onClick={() => setMaxHeight(r.h)}
                  className={`rounded-xl py-2 text-xs font-semibold transition-colors ${
                    maxHeight === r.h
                      ? "bg-[#D7FF66] text-[#111214]"
                      : "bg-[#26272B] text-[#8E929B] hover:text-[#F6F7F9]"
                  }`}
                >
                  {r.label}
                </button>
              ))}
            </div>
          </div>

          {/* Quality CRF slider */}
          <div>
            <div className="mb-1.5 flex items-center justify-between text-xs">
              <span className="font-bold text-[#F6F7F9]">Compression</span>
              <span className="font-mono text-[#D7FF66]">CRF {crf}</span>
            </div>
            <input
              type="range"
              min={18}
              max={34}
              value={crf}
              onChange={(e) => setCrf(parseInt(e.target.value, 10))}
              className="w-full accent-[#D7FF66]"
            />
            <div className="mt-1 flex justify-between text-[11px] text-[#8E929B]">
              <span>Higher quality</span>
              <span>Smaller file</span>
            </div>
          </div>

          {/* Codec toggle */}
          <div className="flex items-center justify-between rounded-xl bg-[#141517] px-3.5 py-2.5">
            <div>
              <div className="text-xs font-bold text-[#F6F7F9]">HEVC (H.265)</div>
              <div className="text-[11px] text-[#8E929B]">Even smaller file, slower encode</div>
            </div>
            <button
              onClick={() => setHevc((v) => !v)}
              className={`rounded-full px-3.5 py-1 text-xs font-bold ${
                hevc ? "bg-[#D7FF66] text-[#111214]" : "bg-[#26272B] text-[#8E929B]"
              }`}
            >
              {hevc ? "ON" : "OFF"}
            </button>
          </div>

          {err && <p className="text-xs text-[#FF6B5E]">{err}</p>}
        </div>
      </div>
    </div>
  );
}
