import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { X, RotateCw, FlipHorizontal2, Check } from "lucide-react";

type RatioId = "free" | "1:1" | "3:2" | "4:3" | "16:9";
const RATIOS: { id: RatioId; label: string; value: number | null }[] = [
  { id: "free", label: "Free", value: null },
  { id: "1:1", label: "1:1", value: 1 },
  { id: "3:2", label: "3:2", value: 3 / 2 },
  { id: "4:3", label: "4:3", value: 4 / 3 },
  { id: "16:9", label: "16:9", value: 16 / 9 },
];

interface Box { x: number; y: number; w: number; h: number }
type Handle = "move" | "nw" | "ne" | "sw" | "se" | "n" | "s" | "e" | "w";

interface Props {
  sourcePath: string;
  imageUrl: string;
  onClose: () => void;
}

export function CropEditor({ sourcePath, imageUrl, onClose }: Props) {
  const [ratio, setRatio] = useState<RatioId>("free");
  const [rot90, setRot90] = useState(0); // 0, 90, 180, 270
  const [flipX, setFlipX] = useState(false);
  const [angle, setAngle] = useState(0); // -45..45
  const [nat, setNat] = useState({ w: 0, h: 0 });
  const [box, setBox] = useState<Box>({ x: 0.08, y: 0.08, w: 0.84, h: 0.84 });
  const [saving, setSaving] = useState(false);

  const imgRef = useRef<HTMLImageElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ handle: Handle; startX: number; startY: number; startBox: Box } | null>(null);

  const effW = rot90 % 180 === 0 ? nat.w : nat.h;
  const effH = rot90 % 180 === 0 ? nat.h : nat.w;
  const outW = Math.max(1, Math.round(effW * box.w));
  const outH = Math.max(1, Math.round(effH * box.h));

  // Snap box when aspect ratio changes
  const applyRatio = (id: RatioId) => {
    setRatio(id);
    const r = RATIOS.find((x) => x.id === id)?.value;
    if (!r || effW === 0 || effH === 0) return;
    const imgAspect = effW / effH;
    // Target normalized ratio: (w * effW) / (h * effH) = r => w / h = r / imgAspect
    const normR = r / imgAspect;
    let w = box.w;
    let h = w / normR;
    if (h > 0.92) {
      h = 0.92;
      w = h * normR;
    }
    if (w > 0.92) {
      w = 0.92;
      h = w / normR;
    }
    setBox({ x: (1 - w) / 2, y: (1 - h) / 2, w, h });
  };

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const d = dragRef.current;
      const stage = stageRef.current;
      if (!d || !stage) return;
      const rect = stage.getBoundingClientRect();
      const dx = (e.clientX - d.startX) / rect.width;
      const dy = (e.clientY - d.startY) / rect.height;
      const b = { ...d.startBox };
      const min = 0.08;
      const locked = RATIOS.find((x) => x.id === ratio)?.value ?? null;
      const normR = locked && effW && effH ? locked / (effW / effH) : null;

      if (d.handle === "move") {
        b.x = Math.min(1 - b.w, Math.max(0, b.x + dx));
        b.y = Math.min(1 - b.h, Math.max(0, b.y + dy));
      } else {
        if (d.handle.includes("e")) b.w = Math.min(1 - b.x, Math.max(min, b.w + dx));
        if (d.handle.includes("s")) b.h = Math.min(1 - b.y, Math.max(min, b.h + dy));
        if (d.handle.includes("w")) {
          const nx = Math.min(b.x + b.w - min, Math.max(0, b.x + dx));
          b.w = b.x + b.w - nx;
          b.x = nx;
        }
        if (d.handle.includes("n")) {
          const ny = Math.min(b.y + b.h - min, Math.max(0, b.y + dy));
          b.h = b.y + b.h - ny;
          b.y = ny;
        }
        if (normR) {
          b.h = Math.min(1 - b.y, Math.max(min, b.w / normR));
          b.w = Math.min(1 - b.x, b.h * normR);
        }
      }
      setBox(b);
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
  }, [ratio, effW, effH]);

  const startDrag = (handle: Handle) => (e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    dragRef.current = { handle, startX: e.clientX, startY: e.clientY, startBox: box };
  };

  const handleDone = async () => {
    const img = imgRef.current;
    if (!img || !effW || !effH) return;
    setSaving(true);
    try {
      // Step 1: render rotated/flipped/straightened full image
      const full = document.createElement("canvas");
      full.width = effW;
      full.height = effH;
      const fctx = full.getContext("2d")!;
      fctx.translate(effW / 2, effH / 2);
      if (flipX) fctx.scale(-1, 1);
      fctx.rotate(((rot90 + angle) * Math.PI) / 180);
      fctx.drawImage(img, -nat.w / 2, -nat.h / 2, nat.w, nat.h);

      // Step 2: extract crop rect
      const sx = Math.round(box.x * effW);
      const sy = Math.round(box.y * effH);
      const out = document.createElement("canvas");
      out.width = outW;
      out.height = outH;
      out.getContext("2d")!.drawImage(full, sx, sy, outW, outH, 0, 0, outW, outH);

      const dataUrl = out.toDataURL("image/jpeg", 0.94);
      await invoke("save_image_base64", {
        sourcePath,
        suffix: " crop",
        ext: "jpg",
        base64Data: dataUrl,
      });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex h-full w-full flex-col bg-[#141517] text-[#F6F7F9]">
      {/* Top Bar matching Crop Studio v2 */}
      <header
        data-tauri-drag-region
        className="flex items-center justify-between border-b border-[#2E3036] bg-[#141517] px-5 py-3.5"
      >
        <button
          onClick={onClose}
          className="flex h-9 w-9 items-center justify-center rounded-full bg-[#1E1F22] text-[#F6F7F9] hover:bg-[#26272B]"
          title="Close"
        >
          <X size={16} />
        </button>

        <div className="flex items-center gap-2">
          {RATIOS.map((r) => (
            <button
              key={r.id}
              onClick={() => applyRatio(r.id)}
              className={`rounded-full px-4 py-2 text-[13px] font-bold transition-colors ${
                ratio === r.id
                  ? "bg-[#D7FF66] text-[#111214]"
                  : "bg-[#1E1F22] text-[#8E929B] hover:text-[#F6F7F9]"
              }`}
            >
              {r.label}
            </button>
          ))}
          <button
            onClick={() => setRot90((r) => (r + 90) % 360)}
            className="ml-1 flex h-9 w-9 items-center justify-center rounded-full bg-[#FFFFFF] text-[#111214] transition-transform hover:scale-105"
            title="Rotate 90°"
          >
            <RotateCw size={15} strokeWidth={2.2} />
          </button>
          <button
            onClick={() => setFlipX((f) => !f)}
            className={`flex h-9 w-9 items-center justify-center rounded-full transition-colors ${
              flipX ? "bg-[#D7FF66] text-[#111214]" : "bg-[#1E1F22] text-[#F6F7F9] hover:bg-[#26272B]"
            }`}
            title="Flip horizontal"
          >
            <FlipHorizontal2 size={15} />
          </button>
        </div>

        <button
          onClick={handleDone}
          disabled={saving}
          className="flex items-center gap-1.5 rounded-full bg-[#D7FF66] px-5 py-2 text-[13px] font-bold text-[#111214] transition-transform hover:scale-[1.03] disabled:opacity-50"
        >
          <Check size={15} strokeWidth={2.5} />
          <span>{saving ? "Saving…" : "Done"}</span>
        </button>
      </header>

      {/* Crop Stage */}
      <div className="flex flex-1 items-center justify-center overflow-hidden p-8">
        <div ref={stageRef} className="relative inline-block max-h-full max-w-full select-none overflow-hidden">
          <img
            ref={imgRef}
            src={imageUrl}
            alt="Crop source"
            draggable={false}
            onLoad={(e) => setNat({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
            className="block max-h-[430px] max-w-[780px] object-contain"
            style={{
              transform: `scaleX(${flipX ? -1 : 1}) rotate(${rot90 + angle}deg)`,
              transition: "transform 80ms linear",
            }}
          />

          {/* Dimmed outside + interactive crop box */}
          <div
            onMouseDown={startDrag("move")}
            className="absolute cursor-move border-2 border-[#D7FF66]"
            style={{
              left: `${box.x * 100}%`,
              top: `${box.y * 100}%`,
              width: `${box.w * 100}%`,
              height: `${box.h * 100}%`,
              boxShadow: "0 0 0 9999px rgba(14, 15, 12, 0.72)",
            }}
          >
            {/* Rule-of-thirds grid */}
            <div className="pointer-events-none absolute inset-0 grid grid-cols-3 grid-rows-3">
              {Array.from({ length: 9 }).map((_, i) => (
                <div key={i} className="border border-white/25" />
              ))}
            </div>

            {/* Corner handles */}
            {(["nw", "ne", "sw", "se"] as Handle[]).map((h) => (
              <div
                key={h}
                onMouseDown={startDrag(h)}
                className="absolute h-4 w-4 rounded-sm bg-[#D7FF66]"
                style={{
                  top: h.includes("n") ? -6 : undefined,
                  bottom: h.includes("s") ? -6 : undefined,
                  left: h.includes("w") ? -6 : undefined,
                  right: h.includes("e") ? -6 : undefined,
                  cursor: `${h}-resize`,
                }}
              />
            ))}
          </div>
        </div>
      </div>

      {/* Bottom Straighten Dial + Output Size matching Crop Studio v2 */}
      <footer className="flex items-center justify-between border-t border-[#2E3036] bg-[#141517] px-5 py-3.5">
        <span className="max-w-[200px] truncate rounded-full bg-[#1E1F22] px-3.5 py-1.5 text-[12px] font-medium text-[#8E929B]">
          {sourcePath.split(/[\\/]/).pop()}
        </span>
        <div className="flex items-center gap-3">
          <button
            onClick={() => setAngle(0)}
            className="rounded-full bg-[#8B7CFF] px-3.5 py-1 font-mono text-[12px] font-bold text-[#111214]"
            title="Click to reset angle"
          >
            {angle.toFixed(1)}°
          </button>
          <input
            type="range"
            min={-45}
            max={45}
            step={0.5}
            value={angle}
            onChange={(e) => setAngle(parseFloat(e.target.value))}
            className="w-56 accent-[#D7FF66]"
          />
        </div>
        <span className="font-mono text-[13px] font-semibold text-[#F6F7F9]">
          {outW} × {outH}
        </span>
      </footer>
    </div>
  );
}
