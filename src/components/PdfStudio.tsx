import { useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { X, Check, RotateCw, Trash2, ArrowLeft, ArrowRight, Lock, PenLine } from "lucide-react";

export interface PdfPageInfo {
  num: number;
  width: number;
  height: number;
}

export interface PdfMeta {
  name: string;
  size: number;
  pages: PdfPageInfo[];
}

interface Props {
  mode: "pdf-sign" | "pdf-organize" | "pdf-lock";
  sourcePath: string;
  meta: PdfMeta;
  onClose: () => void;
}

export function PdfStudio({ mode, sourcePath, meta, onClose }: Props) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  // --- Sign & Fill state ---
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawing = useRef(false);
  const [ink, setInk] = useState("#111111");
  const [pageNum, setPageNum] = useState(meta.pages[meta.pages.length - 1]?.num ?? 1);
  const [corner, setCorner] = useState("bottom-right");
  const [addDate, setAddDate] = useState(true);
  const [addCheck, setAddCheck] = useState(false);
  const [note, setNote] = useState("");

  // --- Organize Pages state ---
  const [pageList, setPageList] = useState(() =>
    meta.pages.map((p) => ({ ...p, rotate: 0 })),
  );

  // --- Protect / Watermark state ---
  const [secret, setSecret] = useState("");

  // ---------------- SIGN & FILL ----------------
  if (mode === "pdf-sign") {
    const posOf = (e: React.MouseEvent<HTMLCanvasElement>) => {
      const r = e.currentTarget.getBoundingClientRect();
      const sx = e.currentTarget.width / r.width;
      const sy = e.currentTarget.height / r.height;
      return [(e.clientX - r.left) * sx, (e.clientY - r.top) * sy] as const;
    };

    const onDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
      drawing.current = true;
      const ctx = canvasRef.current?.getContext("2d");
      if (!ctx) return;
      const [x, y] = posOf(e);
      ctx.strokeStyle = ink;
      ctx.lineWidth = 4;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.beginPath();
      ctx.moveTo(x, y);
    };

    const onMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
      if (!drawing.current) return;
      const ctx = canvasRef.current?.getContext("2d");
      if (!ctx) return;
      const [x, y] = posOf(e);
      ctx.lineTo(x, y);
      ctx.stroke();
    };

    const onUp = () => {
      drawing.current = false;
    };

    const clearPad = () => {
      const c = canvasRef.current;
      if (!c) return;
      c.getContext("2d")?.clearRect(0, 0, c.width, c.height);
    };

    const handleSign = async () => {
      const pad = canvasRef.current;
      if (!pad) return;
      setBusy(true);
      setErr(null);
      try {
        // Composite white-backed signature card (JPEG for PDF DCTDecode)
        const out = document.createElement("canvas");
        out.width = 560;
        out.height = 240;
        const ctx = out.getContext("2d")!;
        ctx.fillStyle = "#FFFFFF";
        ctx.fillRect(0, 0, out.width, out.height);
        ctx.drawImage(pad, 0, 0, out.width, 170);

        // Footer line with date / checkmark / note
        ctx.fillStyle = "#444444";
        ctx.font = "600 18px Inter, system-ui, sans-serif";
        const parts: string[] = [];
        if (addCheck) parts.push("✓ Approved");
        if (addDate) {
          parts.push(
            new Date().toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" }),
          );
        }
        if (note.trim()) parts.push(note.trim());
        if (parts.length > 0) {
          ctx.strokeStyle = "#CCCCCC";
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(20, 182);
          ctx.lineTo(out.width - 20, 182);
          ctx.stroke();
          ctx.fillText(parts.join("  ·  "), 20, 214);
        }

        const jpeg = out.toDataURL("image/jpeg", 0.92);
        await invoke("run_pdf_sign", {
          path: sourcePath,
          pageNum,
          corner,
          base64Jpeg: jpeg,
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
          <span className="text-sm font-bold">Sign &amp; Fill — {meta.name}</span>
          <button
            onClick={handleSign}
            disabled={busy}
            className="flex items-center gap-1.5 rounded-full bg-[#D7FF66] px-5 py-1.5 text-xs font-bold text-[#111214] hover:bg-[#C6F04D] disabled:opacity-50"
          >
            <PenLine size={14} />
            {busy ? "Signing…" : "Sign PDF"}
          </button>
        </header>

        <div className="flex flex-1 flex-col items-center justify-center gap-5 p-6">
          <div className="flex w-full max-w-[640px] flex-col gap-4 rounded-2xl border border-[#2E3036] bg-[#1E1F22] p-5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-[#8E929B]">Draw your signature</span>
              <div className="flex items-center gap-2">
                {["#111111", "#1D4ED8", "#15803D"].map((c) => (
                  <button
                    key={c}
                    onClick={() => setInk(c)}
                    className={`h-5 w-5 rounded-full border border-white/30 ${
                      ink === c ? "ring-2 ring-[#D7FF66]" : ""
                    }`}
                    style={{ backgroundColor: c }}
                  />
                ))}
                <button
                  onClick={clearPad}
                  className="ml-2 rounded-full bg-[#26272B] px-3 py-1 text-[11px] font-semibold text-[#8E929B] hover:text-[#F6F7F9]"
                >
                  Clear
                </button>
              </div>
            </div>

            <canvas
              ref={canvasRef}
              width={560}
              height={180}
              onMouseDown={onDown}
              onMouseMove={onMove}
              onMouseUp={onUp}
              onMouseLeave={onUp}
              className="h-[180px] w-full cursor-crosshair rounded-xl border-2 border-[#2E3036] bg-white"
            />

            <div className="grid grid-cols-2 gap-3">
              <label className="flex flex-col gap-1 text-xs text-[#8E929B]">
                <span>Page</span>
                <select
                  value={pageNum}
                  onChange={(e) => setPageNum(parseInt(e.target.value, 10))}
                  className="rounded-xl border border-[#2E3036] bg-[#141517] px-3 py-2 text-xs text-[#F6F7F9]"
                >
                  {meta.pages.map((p) => (
                    <option key={p.num} value={p.num}>
                      Page {p.num} of {meta.pages.length}
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex flex-col gap-1 text-xs text-[#8E929B]">
                <span>Position</span>
                <select
                  value={corner}
                  onChange={(e) => setCorner(e.target.value)}
                  className="rounded-xl border border-[#2E3036] bg-[#141517] px-3 py-2 text-xs text-[#F6F7F9]"
                >
                  <option value="bottom-right">Bottom right</option>
                  <option value="bottom-left">Bottom left</option>
                  <option value="top-right">Top right</option>
                  <option value="center">Center</option>
                </select>
              </label>
            </div>

            <div className="flex items-center gap-3">
              <button
                onClick={() => setAddDate((v) => !v)}
                className={`rounded-full px-3.5 py-1.5 text-xs font-semibold ${
                  addDate ? "bg-[#D7FF66] text-[#111214]" : "bg-[#26272B] text-[#8E929B]"
                }`}
              >
                + Date
              </button>
              <button
                onClick={() => setAddCheck((v) => !v)}
                className={`rounded-full px-3.5 py-1.5 text-xs font-semibold ${
                  addCheck ? "bg-[#D7FF66] text-[#111214]" : "bg-[#26272B] text-[#8E929B]"
                }`}
              >
                + ✓ Approved
              </button>
              <input
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Optional name or note…"
                className="flex-1 rounded-xl border border-[#2E3036] bg-[#141517] px-3 py-1.5 text-xs text-[#F6F7F9] outline-none focus:border-[#D7FF66]"
              />
            </div>

            {err && <p className="text-xs text-[#FF6B5E]">{err}</p>}
          </div>
        </div>
      </div>
    );
  }

  // ---------------- ORGANIZE PAGES ----------------
  if (mode === "pdf-organize") {
    const move = (idx: number, dir: -1 | 1) => {
      const target = idx + dir;
      if (target < 0 || target >= pageList.length) return;
      const copy = [...pageList];
      [copy[idx], copy[target]] = [copy[target], copy[idx]];
      setPageList(copy);
    };
    const rotate = (idx: number) => {
      setPageList((prev) => prev.map((p, i) => (i === idx ? { ...p, rotate: (p.rotate + 90) % 360 } : p)));
    };
    const remove = (idx: number) => {
      if (pageList.length <= 1) return;
      setPageList((prev) => prev.filter((_, i) => i !== idx));
    };

    const handleSave = async () => {
      setBusy(true);
      setErr(null);
      try {
        await invoke("run_pdf_organize", {
          path: sourcePath,
          specs: pageList.map((p) => [p.num, p.rotate]),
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
          <span className="text-sm font-bold">
            Organize Pages — {meta.name} ({pageList.length} pages)
          </span>
          <button
            onClick={handleSave}
            disabled={busy}
            className="flex items-center gap-1.5 rounded-full bg-[#D7FF66] px-5 py-1.5 text-xs font-bold text-[#111214] hover:bg-[#C6F04D] disabled:opacity-50"
          >
            <Check size={14} />
            {busy ? "Saving…" : "Save PDF"}
          </button>
        </header>

        <div className="flex-1 overflow-auto p-6">
          <div className="mx-auto grid max-w-[820px] grid-cols-4 gap-4">
            {pageList.map((p, idx) => (
              <div
                key={`${p.num}-${idx}`}
                className="flex flex-col items-center gap-2 rounded-2xl border border-[#2E3036] bg-[#1E1F22] p-3"
              >
                <div
                  className="flex h-32 w-24 flex-col items-center justify-center rounded-xl border border-[#2E3036] bg-[#141517] transition-transform"
                  style={{ transform: `rotate(${p.rotate}deg)` }}
                >
                  <span className="text-2xl font-bold text-[#D7FF66]">{p.num}</span>
                  <span className="font-mono text-[10px] text-[#8E929B]">
                    {p.width}×{p.height}
                  </span>
                </div>
                <div className="flex items-center gap-1">
                  <button
                    onClick={() => move(idx, -1)}
                    disabled={idx === 0}
                    className="flex h-7 w-7 items-center justify-center rounded-full bg-[#26272B] text-[#F6F7F9] disabled:opacity-30"
                    title="Move left"
                  >
                    <ArrowLeft size={13} />
                  </button>
                  <button
                    onClick={() => rotate(idx)}
                    className="flex h-7 w-7 items-center justify-center rounded-full bg-[#26272B] text-[#F6F7F9] hover:text-[#D7FF66]"
                    title="Rotate 90°"
                  >
                    <RotateCw size={13} />
                  </button>
                  <button
                    onClick={() => remove(idx)}
                    disabled={pageList.length <= 1}
                    className="flex h-7 w-7 items-center justify-center rounded-full bg-[#26272B] text-[#FF6B5E] disabled:opacity-30"
                    title="Delete page"
                  >
                    <Trash2 size={13} />
                  </button>
                  <button
                    onClick={() => move(idx, 1)}
                    disabled={idx === pageList.length - 1}
                    className="flex h-7 w-7 items-center justify-center rounded-full bg-[#26272B] text-[#F6F7F9] disabled:opacity-30"
                    title="Move right"
                  >
                    <ArrowRight size={13} />
                  </button>
                </div>
              </div>
            ))}
          </div>
          {err && <p className="mt-4 text-center text-xs text-[#FF6B5E]">{err}</p>}
        </div>
      </div>
    );
  }

  // ---------------- LOCK / WATERMARK ----------------
  const handleProtect = async () => {
    setBusy(true);
    setErr(null);
    try {
      await invoke("run_pdf_protect", { path: sourcePath, secret });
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
        <span className="text-sm font-bold">Protect PDF — {meta.name}</span>
        <button
          onClick={handleProtect}
          disabled={busy}
          className="flex items-center gap-1.5 rounded-full bg-[#D7FF66] px-5 py-1.5 text-xs font-bold text-[#111214] hover:bg-[#C6F04D] disabled:opacity-50"
        >
          <Lock size={14} />
          {busy ? "Saving…" : "Protect"}
        </button>
      </header>

      <div className="flex flex-1 items-center justify-center p-8">
        <div className="flex w-full max-w-[440px] flex-col gap-4 rounded-2xl border border-[#2E3036] bg-[#1E1F22] p-6">
          <div className="text-sm font-bold">Password or Watermark Stamp</div>
          <p className="text-xs text-[#8E929B]">
            If <code className="text-[#D7FF66]">qpdf</code> is installed, this locks the PDF with AES-256 encryption.
            Otherwise it stamps your text as a diagonal watermark across all {meta.pages.length} page(s).
          </p>
          <input
            autoFocus
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
            placeholder="Password or stamp text (default: CONFIDENTIAL)"
            className="rounded-xl border border-[#2E3036] bg-[#141517] px-3.5 py-2.5 text-sm text-[#F6F7F9] outline-none focus:border-[#D7FF66]"
          />
          {err && <p className="text-xs text-[#FF6B5E]">{err}</p>}
        </div>
      </div>
    </div>
  );
}
