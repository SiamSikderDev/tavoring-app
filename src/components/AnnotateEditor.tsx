import { useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { X, ArrowUpRight, Square, Circle, Pen, EyeOff, Type, Undo2, Trash2 } from "lucide-react";

type DrawTool = "arrow" | "rect" | "circle" | "pen" | "redact" | "text";

interface Shape {
  tool: DrawTool;
  color: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  points?: [number, number][];
  text?: string;
}

const COLORS = ["#D7FF66", "#FF5A36", "#FDE047", "#FFFFFF", "#141517"];

function drawShape(ctx: CanvasRenderingContext2D, s: Shape, w: number, h: number) {
  const x1 = s.x1 * w;
  const y1 = s.y1 * h;
  const x2 = s.x2 * w;
  const y2 = s.y2 * h;
  const lw = Math.max(3, Math.round(Math.min(w, h) * 0.006));

  ctx.save();
  ctx.strokeStyle = s.color;
  ctx.fillStyle = s.color;
  ctx.lineWidth = lw;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  if (s.tool === "redact") {
    ctx.fillStyle = "#000000";
    ctx.fillRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
  } else if (s.tool === "rect") {
    ctx.strokeRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
  } else if (s.tool === "circle") {
    const cx = (x1 + x2) / 2;
    const cy = (y1 + y2) / 2;
    ctx.beginPath();
    ctx.ellipse(cx, cy, Math.abs(x2 - x1) / 2, Math.abs(y2 - y1) / 2, 0, 0, Math.PI * 2);
    ctx.stroke();
  } else if (s.tool === "arrow") {
    const angle = Math.atan2(y2 - y1, x2 - x1);
    const head = lw * 4.2;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - head * Math.cos(angle - Math.PI / 6), y2 - head * Math.sin(angle - Math.PI / 6));
    ctx.lineTo(x2 - head * Math.cos(angle + Math.PI / 6), y2 - head * Math.sin(angle + Math.PI / 6));
    ctx.closePath();
    ctx.fill();
  } else if (s.tool === "pen" && s.points && s.points.length > 1) {
    ctx.beginPath();
    ctx.moveTo(s.points[0][0] * w, s.points[0][1] * h);
    for (let i = 1; i < s.points.length; i++) {
      ctx.lineTo(s.points[i][0] * w, s.points[i][1] * h);
    }
    ctx.stroke();
  } else if (s.tool === "text" && s.text) {
    const fontSize = Math.max(18, Math.round(Math.min(w, h) * 0.042));
    ctx.font = `700 ${fontSize}px Inter, system-ui, sans-serif`;
    const padX = fontSize * 0.4;
    const padY = fontSize * 0.28;
    const tw = ctx.measureText(s.text).width;
    ctx.fillStyle = "rgba(14, 15, 12, 0.85)";
    ctx.beginPath();
    ctx.roundRect(x1 - padX, y1 - fontSize - padY / 2, tw + padX * 2, fontSize + padY * 1.4, 8);
    ctx.fill();
    ctx.fillStyle = s.color;
    ctx.fillText(s.text, x1, y1);
  }
  ctx.restore();
}

interface Props {
  sourcePath: string;
  imageUrl: string;
  onClose: () => void;
}

export function AnnotateEditor({ sourcePath, imageUrl, onClose }: Props) {
  const [tool, setTool] = useState<DrawTool>("arrow");
  const [color, setColor] = useState("#D7FF66");
  const [shapes, setShapes] = useState<Shape[]>([]);
  const [draft, setDraft] = useState<Shape | null>(null);
  const [nat, setNat] = useState({ w: 0, h: 0 });
  const [saving, setSaving] = useState(false);

  const imgRef = useRef<HTMLImageElement | null>(null);
  const overlayRef = useRef<SVGSVGElement | null>(null);

  const normPos = (e: React.MouseEvent): [number, number] => {
    const rect = overlayRef.current!.getBoundingClientRect();
    return [
      Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)),
      Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height)),
    ];
  };

  const onDown = (e: React.MouseEvent) => {
    const [x, y] = normPos(e);
    if (tool === "text") {
      const note = window.prompt("Annotation text:");
      if (note && note.trim()) {
        setShapes((prev) => [...prev, { tool: "text", color, x1: x, y1: y, x2: x, y2: y, text: note.trim() }]);
      }
      return;
    }
    setDraft({
      tool,
      color,
      x1: x,
      y1: y,
      x2: x,
      y2: y,
      points: tool === "pen" ? [[x, y]] : undefined,
    });
  };

  const onMove = (e: React.MouseEvent) => {
    if (!draft) return;
    const [x, y] = normPos(e);
    setDraft((prev) =>
      prev
        ? {
            ...prev,
            x2: x,
            y2: y,
            points: prev.points ? [...prev.points, [x, y]] : undefined,
          }
        : null,
    );
  };

  const onUp = () => {
    if (!draft) return;
    setShapes((prev) => [...prev, draft]);
    setDraft(null);
  };

  const handleDone = async () => {
    const img = imgRef.current;
    if (!img || !nat.w || !nat.h) return;
    setSaving(true);
    try {
      const c = document.createElement("canvas");
      c.width = nat.w;
      c.height = nat.h;
      const ctx = c.getContext("2d")!;
      ctx.drawImage(img, 0, 0, nat.w, nat.h);
      for (const s of shapes) drawShape(ctx, s, nat.w, nat.h);
      const dataUrl = c.toDataURL("image/png");
      await invoke("save_image_base64", {
        sourcePath,
        suffix: " annotated",
        ext: "png",
        base64Data: dataUrl,
      });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const allShapes = draft ? [...shapes, draft] : shapes;
  const toolsList: { id: DrawTool; label: string; Icon: typeof ArrowUpRight }[] = [
    { id: "arrow", label: "Arrow", Icon: ArrowUpRight },
    { id: "rect", label: "Box", Icon: Square },
    { id: "circle", label: "Circle", Icon: Circle },
    { id: "pen", label: "Draw", Icon: Pen },
    { id: "redact", label: "Redact", Icon: EyeOff },
    { id: "text", label: "Note", Icon: Type },
  ];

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

        <div className="flex items-center gap-1.5">
          {toolsList.map(({ id, label, Icon }) => (
            <button
              key={id}
              onClick={() => setTool(id)}
              title={label}
              className={`flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold transition-colors ${
                tool === id
                  ? "bg-[#D7FF66] text-[#111214]"
                  : "bg-[#26272B] text-[#8E929B] hover:text-[#F6F7F9]"
              }`}
            >
              <Icon size={14} />
              <span>{label}</span>
            </button>
          ))}
          <div className="mx-1 h-5 w-px bg-[#2E3036]" />
          {COLORS.map((c) => (
            <button
              key={c}
              onClick={() => setColor(c)}
              className={`h-6 w-6 rounded-full border border-[#2E3036] ${
                color === c ? "ring-2 ring-[#D7FF66] ring-offset-2 ring-offset-[#1E1F22]" : ""
              }`}
              style={{ backgroundColor: c }}
            />
          ))}
          <div className="mx-1 h-5 w-px bg-[#2E3036]" />
          <button
            onClick={() => setShapes((p) => p.slice(0, -1))}
            disabled={shapes.length === 0}
            className="flex h-7 w-7 items-center justify-center rounded-full bg-[#26272B] text-[#F6F7F9] disabled:opacity-40"
            title="Undo"
          >
            <Undo2 size={14} />
          </button>
          <button
            onClick={() => setShapes([])}
            disabled={shapes.length === 0}
            className="flex h-7 w-7 items-center justify-center rounded-full bg-[#26272B] text-[#F6F7F9] disabled:opacity-40"
            title="Clear all"
          >
            <Trash2 size={14} />
          </button>
        </div>

        <button
          onClick={handleDone}
          disabled={saving}
          className="rounded-full bg-[#D7FF66] px-5 py-1.5 text-sm font-bold text-[#111214] hover:bg-[#C6F04D] disabled:opacity-50"
        >
          {saving ? "Saving…" : "Done"}
        </button>
      </header>

      {/* Canvas Stage */}
      <div className="flex flex-1 items-center justify-center overflow-hidden p-6">
        <div className="relative inline-block select-none">
          <img
            ref={imgRef}
            src={imageUrl}
            alt="Annotate source"
            draggable={false}
            onLoad={(e) => setNat({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
            className="block max-h-[520px] max-w-[860px] object-contain"
          />
          <svg
            ref={overlayRef}
            onMouseDown={onDown}
            onMouseMove={onMove}
            onMouseUp={onUp}
            onMouseLeave={onUp}
            viewBox="0 0 1000 1000"
            preserveAspectRatio="none"
            className="absolute inset-0 h-full w-full cursor-crosshair"
          >
            {allShapes.map((s, idx) => {
              const x1 = s.x1 * 1000;
              const y1 = s.y1 * 1000;
              const x2 = s.x2 * 1000;
              const y2 = s.y2 * 1000;
              if (s.tool === "redact") {
                return (
                  <rect
                    key={idx}
                    x={Math.min(x1, x2)}
                    y={Math.min(y1, y2)}
                    width={Math.abs(x2 - x1)}
                    height={Math.abs(y2 - y1)}
                    fill="#000000"
                  />
                );
              }
              if (s.tool === "rect") {
                return (
                  <rect
                    key={idx}
                    x={Math.min(x1, x2)}
                    y={Math.min(y1, y2)}
                    width={Math.abs(x2 - x1)}
                    height={Math.abs(y2 - y1)}
                    fill="none"
                    stroke={s.color}
                    strokeWidth={6}
                  />
                );
              }
              if (s.tool === "circle") {
                return (
                  <ellipse
                    key={idx}
                    cx={(x1 + x2) / 2}
                    cy={(y1 + y2) / 2}
                    rx={Math.abs(x2 - x1) / 2}
                    ry={Math.abs(y2 - y1) / 2}
                    fill="none"
                    stroke={s.color}
                    strokeWidth={6}
                  />
                );
              }
              if (s.tool === "arrow") {
                const a = Math.atan2(y2 - y1, x2 - x1);
                const head = 26;
                const p1 = `${x2 - head * Math.cos(a - Math.PI / 6)},${y2 - head * Math.sin(a - Math.PI / 6)}`;
                const p2 = `${x2 - head * Math.cos(a + Math.PI / 6)},${y2 - head * Math.sin(a + Math.PI / 6)}`;
                return (
                  <g key={idx}>
                    <line x1={x1} y1={y1} x2={x2} y2={y2} stroke={s.color} strokeWidth={6} strokeLinecap="round" />
                    <polygon points={`${x2},${y2} ${p1} ${p2}`} fill={s.color} />
                  </g>
                );
              }
              if (s.tool === "pen" && s.points) {
                return (
                  <polyline
                    key={idx}
                    points={s.points.map(([px, py]) => `${px * 1000},${py * 1000}`).join(" ")}
                    fill="none"
                    stroke={s.color}
                    strokeWidth={6}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                );
              }
              if (s.tool === "text" && s.text) {
                return (
                  <text key={idx} x={x1} y={y1} fill={s.color} fontSize={32} fontWeight="bold">
                    {s.text}
                  </text>
                );
              }
              return null;
            })}
          </svg>
        </div>
      </div>
    </div>
  );
}
