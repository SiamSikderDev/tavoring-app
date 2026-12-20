import { useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { X, Check } from "lucide-react";

interface BgPreset {
  id: string;
  name: string;
  colors: [string, string] | [string];
  angle?: number;
}

const GRADIENTS: BgPreset[] = [
  { id: "sunset", name: "Sunset", colors: ["#FF5E3A", "#A626D3"], angle: 135 },
  { id: "violet", name: "Violet", colors: ["#4C1D95", "#DB2777"], angle: 135 },
  { id: "rose", name: "Rose", colors: ["#F472B6", "#C084FC"], angle: 135 },
  { id: "coral", name: "Coral", colors: ["#60A5FA", "#F97316"], angle: 135 },
  { id: "aurora", name: "Aurora", colors: ["#4ADE80", "#EC4899"], angle: 135 },
  { id: "ocean", name: "Ocean", colors: ["#0EA5E9", "#2563EB"], angle: 135 },
  { id: "dusk", name: "Dusk", colors: ["#EC4899", "#FDBA74"], angle: 135 },
  { id: "frost", name: "Frost", colors: ["#E0E7FF", "#C7D2FE"], angle: 135 },
  { id: "sky", name: "Sky", colors: ["#93C5FD", "#DDD6FE"], angle: 135 },
  { id: "lime", name: "Lime Glow", colors: ["#D7FF66", "#22C55E"], angle: 135 },
  { id: "sand", name: "Sand", colors: ["#FDE68A", "#FDBA74"], angle: 135 },
  { id: "gold", name: "Gold", colors: ["#86EFAC", "#FDE047"], angle: 135 },
  { id: "indigo", name: "Indigo", colors: ["#6366F1", "#312E81"], angle: 135 },
  { id: "silver", name: "Silver", colors: ["#D4D4D8", "#71717A"], angle: 135 },
  { id: "obsidian", name: "Obsidian", colors: ["#27272A", "#09090B"], angle: 135 },
];

const SOLIDS: BgPreset[] = [
  { id: "white", name: "White", colors: ["#FFFFFF"] },
  { id: "cream", name: "Cream", colors: ["#F5F0E6"] },
  { id: "black", name: "Black", colors: ["#141517"] },
  { id: "solid-lime", name: "Lime", colors: ["#D7FF66"] },
];

type CanvasRatio = "fit" | "1:1" | "16:9" | "4:5" | "9:16";
const CANVAS_RATIOS: { id: CanvasRatio; label: string; value: number | null }[] = [
  { id: "fit", label: "Fit", value: null },
  { id: "1:1", label: "1:1", value: 1 },
  { id: "16:9", label: "16:9", value: 16 / 9 },
  { id: "4:5", label: "4:5", value: 4 / 5 },
  { id: "9:16", label: "9:16", value: 9 / 16 },
];

function cssBg(p: BgPreset): string {
  return p.colors.length === 2
    ? `linear-gradient(${p.angle ?? 135}deg, ${p.colors[0]}, ${p.colors[1]})`
    : p.colors[0];
}

interface PillSliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (v: number) => void;
}

/** Chunky pill-fill slider matching launch.mp4 (Space / Corners / Shadow). */
function PillSlider({ label, value, min, max, onChange }: PillSliderProps) {
  const pct = ((value - min) / (max - min)) * 100;
  return (
    <div className="relative flex h-11 w-full items-center overflow-hidden rounded-xl border border-[#2E3036] bg-[#26272B]">
      <div
        className="pointer-events-none absolute inset-y-0 left-0 rounded-xl bg-[#D7FF66]"
        style={{ width: `${Math.max(12, pct)}%` }}
      />
      <span className="pointer-events-none relative z-10 pl-3.5 text-xs font-bold text-[#111214]">
        {label}
      </span>
      <span className="pointer-events-none relative z-10 ml-auto pr-3.5 font-mono text-xs font-semibold text-[#F6F7F9] mix-blend-difference">
        {value}
      </span>
      <input
        type="range"
        min={min}
        max={max}
        value={value}
        onChange={(e) => onChange(parseInt(e.target.value, 10))}
        className="absolute inset-0 z-20 h-full w-full cursor-ew-resize opacity-0"
      />
    </div>
  );
}

interface Props {
  sourcePath: string;
  imageUrl: string;
  onClose: () => void;
}

export function AddBgEditor({ sourcePath, imageUrl, onClose }: Props) {
  const [preset, setPreset] = useState<BgPreset>(GRADIENTS[0]);
  const [canvasRatio, setCanvasRatio] = useState<CanvasRatio>("fit");
  const [space, setSpace] = useState(96);
  const [corners, setCorners] = useState(16);
  const [shadow, setShadow] = useState(22);
  const [nat, setNat] = useState({ w: 0, h: 0 });
  const [copied, setCopied] = useState(false);
  const [saving, setSaving] = useState(false);
  const imgRef = useRef<HTMLImageElement | null>(null);

  const computeOutputSize = () => {
    const baseW = (nat.w || 1200) + space * 2;
    const baseH = (nat.h || 800) + space * 2;
    const r = CANVAS_RATIOS.find((x) => x.id === canvasRatio)?.value;
    if (!r) return { w: baseW, h: baseH };
    if (baseW / baseH > r) {
      return { w: baseW, h: Math.round(baseW / r) };
    }
    return { w: Math.round(baseH * r), h: baseH };
  };

  const out = computeOutputSize();

  const renderToCanvas = (): HTMLCanvasElement | null => {
    const img = imgRef.current;
    if (!img || !nat.w || !nat.h) return null;
    const c = document.createElement("canvas");
    c.width = out.w;
    c.height = out.h;
    const ctx = c.getContext("2d")!;

    // Background fill
    if (preset.colors.length === 2) {
      const grad = ctx.createLinearGradient(0, 0, out.w, out.h);
      grad.addColorStop(0, preset.colors[0]);
      grad.addColorStop(1, preset.colors[1]);
      ctx.fillStyle = grad;
    } else {
      ctx.fillStyle = preset.colors[0];
    }
    ctx.fillRect(0, 0, out.w, out.h);

    const drawX = Math.round((out.w - nat.w) / 2);
    const drawY = Math.round((out.h - nat.h) / 2);
    const rad = corners * Math.max(1, nat.w / 700);

    // Shadow pass
    if (shadow > 0) {
      ctx.save();
      ctx.shadowColor = "rgba(0, 0, 0, 0.42)";
      ctx.shadowBlur = shadow * 2.4;
      ctx.shadowOffsetY = shadow * 0.8;
      ctx.fillStyle = "#000";
      ctx.beginPath();
      ctx.roundRect(drawX, drawY, nat.w, nat.h, rad);
      ctx.fill();
      ctx.restore();
    }

    // Rounded image pass
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(drawX, drawY, nat.w, nat.h, rad);
    ctx.clip();
    ctx.drawImage(img, drawX, drawY, nat.w, nat.h);
    ctx.restore();
    return c;
  };

  const handleExport = async () => {
    const c = renderToCanvas();
    if (!c) return;
    setSaving(true);
    try {
      const dataUrl = c.toDataURL("image/png");
      await invoke("save_image_base64", {
        sourcePath,
        suffix: " backdrop",
        ext: "png",
        base64Data: dataUrl,
      });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const handleCopy = async () => {
    const c = renderToCanvas();
    if (!c) return;
    c.toBlob(async (blob) => {
      if (!blob) return;
      try {
        await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
        setCopied(true);
        setTimeout(() => setCopied(false), 1800);
      } catch {
        // Clipboard API may fail if unfocused
      }
    }, "image/png");
  };

  const previewPad = Math.round(space * 0.25);

  return (
    <div className="flex h-full w-full flex-col bg-[#141517] text-[#F6F7F9]">
      {/* Top Bar */}
      <header
        data-tauri-drag-region
        className="flex items-center justify-between border-b border-[#2E3036] bg-[#1E1F22] px-4 py-3"
      >
        <button
          onClick={onClose}
          className="flex h-8 w-8 items-center justify-center rounded-full bg-[#26272B] text-[#8E929B] hover:text-[#F6F7F9]"
          title="Close"
        >
          <X size={16} />
        </button>

        <span className="text-sm font-bold text-[#F6F7F9]">Add Background</span>

        <div className="flex items-center gap-2">
          <button
            onClick={handleCopy}
            className="flex items-center gap-1.5 rounded-full border border-[#2E3036] bg-[#26272B] px-4 py-1.5 text-xs font-semibold text-[#F6F7F9] hover:border-[#D7FF66]"
          >
            {copied ? <Check size={14} className="text-[#D7FF66]" /> : null}
            {copied ? "Copied" : "Copy"}
          </button>
          <button
            onClick={handleExport}
            disabled={saving}
            className="rounded-full bg-[#D7FF66] px-5 py-1.5 text-xs font-bold text-[#111214] hover:bg-[#C6F04D] disabled:opacity-50"
          >
            {saving ? "Exporting…" : "Export"}
          </button>
        </div>
      </header>

      {/* Main Split */}
      <div className="flex flex-1 overflow-hidden">
        {/* Live Preview */}
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6">
          <div
            className="flex items-center justify-center overflow-hidden rounded-2xl transition-all duration-100"
            style={{
              background: cssBg(preset),
              padding: previewPad,
              aspectRatio:
                CANVAS_RATIOS.find((x) => x.id === canvasRatio)?.value ?? undefined,
              maxWidth: "100%",
              maxHeight: "480px",
            }}
          >
            <img
              ref={imgRef}
              src={imageUrl}
              alt="Backdrop preview"
              draggable={false}
              onLoad={(e) => setNat({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
              className="block max-h-[380px] max-w-[480px] object-contain transition-all duration-100"
              style={{
                borderRadius: corners,
                boxShadow:
                  shadow > 0
                    ? `0 ${Math.round(shadow * 0.6)}px ${Math.round(shadow * 1.8)}px rgba(0,0,0,0.45)`
                    : "none",
              }}
            />
          </div>
          <span className="font-mono text-xs text-[#8E929B]">
            {out.w} × {out.h}
          </span>
        </div>

        {/* Right Controls Sidebar */}
        <aside className="flex w-[300px] shrink-0 flex-col gap-3 overflow-y-auto border-l border-[#2E3036] bg-[#1E1F22] p-4">
          {/* Background swatches */}
          <section className="rounded-2xl border border-[#2E3036] bg-[#141517] p-3.5">
            <div className="mb-2.5 flex items-center justify-between">
              <span className="text-xs font-bold text-[#F6F7F9]">Background</span>
              <span className="text-xs text-[#8E929B]">{preset.name}</span>
            </div>
            <p className="mb-2 text-[11px] font-medium text-[#8E929B]">Gradient</p>
            <div className="grid grid-cols-5 gap-2">
              {GRADIENTS.map((g) => (
                <button
                  key={g.id}
                  onClick={() => setPreset(g)}
                  title={g.name}
                  className={`h-9 w-full rounded-xl transition-transform ${
                    preset.id === g.id ? "ring-2 ring-[#D7FF66] ring-offset-2 ring-offset-[#141517]" : "hover:scale-105"
                  }`}
                  style={{ background: cssBg(g) }}
                />
              ))}
            </div>
            <p className="mb-2 mt-3.5 text-[11px] font-medium text-[#8E929B]">Solid</p>
            <div className="flex items-center gap-2">
              {SOLIDS.map((s) => (
                <button
                  key={s.id}
                  onClick={() => setPreset(s)}
                  title={s.name}
                  className={`h-9 w-9 rounded-xl border border-[#2E3036] ${
                    preset.id === s.id ? "ring-2 ring-[#D7FF66] ring-offset-2 ring-offset-[#141517]" : ""
                  }`}
                  style={{ background: s.colors[0] }}
                />
              ))}
              <label
                className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-xl border border-[#2E3036] bg-[#26272B] text-xs font-bold text-[#F6F7F9] hover:border-[#D7FF66]"
                title="Custom colour"
              >
                +
                <input
                  type="color"
                  className="sr-only"
                  onChange={(e) =>
                    setPreset({ id: "custom", name: e.target.value.toUpperCase(), colors: [e.target.value] })
                  }
                />
              </label>
            </div>
          </section>

          {/* Canvas Aspect Ratio */}
          <section className="rounded-2xl border border-[#2E3036] bg-[#141517] p-3.5">
            <span className="mb-2.5 block text-xs font-bold text-[#F6F7F9]">Canvas</span>
            <div className="flex gap-1.5">
              {CANVAS_RATIOS.map((r) => (
                <button
                  key={r.id}
                  onClick={() => setCanvasRatio(r.id)}
                  className={`flex-1 rounded-xl py-1.5 text-xs font-semibold transition-colors ${
                    canvasRatio === r.id
                      ? "bg-[#D7FF66] text-[#111214]"
                      : "bg-[#26272B] text-[#8E929B] hover:text-[#F6F7F9]"
                  }`}
                >
                  {r.label}
                </button>
              ))}
            </div>
          </section>

          {/* Style Sliders */}
          <section className="flex flex-col gap-2 rounded-2xl border border-[#2E3036] bg-[#141517] p-3.5">
            <span className="mb-1 text-xs font-bold text-[#F6F7F9]">Style</span>
            <PillSlider label="Space" value={space} min={0} max={240} onChange={setSpace} />
            <PillSlider label="Corners" value={corners} min={0} max={64} onChange={setCorners} />
            <PillSlider label="Shadow" value={shadow} min={0} max={60} onChange={setShadow} />
          </section>
        </aside>
      </div>
    </div>
  );
}
