import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { RINGS, type RingId } from "@/lib/rings";
import { RadialMenu, type HoverState, type WavePulse } from "@/components/RadialMenu";

export interface FileInfo {
  path: string;
  name: string;
  size: number;
}

interface RingPayload {
  kind: RingId;
  files: FileInfo[];
}

function formatBytes(n: number) {
  if (n >= 1_048_576) return `${(n / 1_048_576).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(n / 1024))} KB`;
}

const EMPTY_HOVER: HoverState = { slot: null, parent: null, sub: null };

/** Compact overlay window; positioned and driven entirely by the Rust global hook (single source of truth). */
export default function RingOverlay() {
  const [id, setId] = useState<RingId>("photo");
  const [files, setFiles] = useState<FileInfo[]>([]);
  const [hover, setHover] = useState<HoverState>(EMPTY_HOVER);
  const [open, setOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const [sessionKey, setSessionKey] = useState(0);
  const [pulse, setPulse] = useState<WavePulse | null>(null);

  useEffect(() => {
    let cancelled = false;
    const unlisteners: Array<() => void> = [];

    const add = (p: Promise<() => void>) => {
      p.then((fn) => {
        if (cancelled) fn();
        else unlisteners.push(fn);
      });
    };

    add(
      listen<RingPayload>("ring:open", (e) => {
        setId(e.payload.kind);
        setFiles(e.payload.files);
        setHover(EMPTY_HOVER);
        setPulse(null);
        setClosing(false);
        setSessionKey((k) => k + 1);
        setOpen(true);
      }),
    );
    add(
      listen<RingPayload>("ring:update", (e) => {
        setId(e.payload.kind);
        setFiles(e.payload.files);
      }),
    );
    add(
      listen<HoverState>("ring:hover", (e) => {
        setHover((prev) =>
          prev.slot === e.payload.slot &&
          prev.parent === e.payload.parent &&
          prev.sub === e.payload.sub
            ? prev
            : e.payload,
        );
      }),
    );
    add(
      listen("ring:close", () => {
        setOpen(false);
        setClosing(false);
        setPulse(null);
        setHover(EMPTY_HOVER);
      }),
    );
    add(
      listen<{ x: number; y: number }>("ring:pulse", (e) => {
        setClosing(true);
        setPulse({ id: Date.now() + Math.random(), x: e.payload.x, y: e.payload.y });
      }),
    );

    return () => {
      cancelled = true;
      for (const fn of unlisteners) fn();
    };
  }, []);

  const ring = RINGS[id] ?? RINGS.photo;
  const totalSize = files.reduce((a, f) => a + f.size, 0);
  const fileName =
    files.length === 1 ? files[0].name : files.length > 1 ? `${files.length} files` : ring.title;
  const fileSize = files.length > 0 ? formatBytes(totalSize) : "";

  return (
    <div
      className="h-full w-full transition-all duration-100"
      style={{
        opacity: open ? 1 : 0,
        transform: open ? "scale(1)" : "scale(0.92)",
        pointerEvents: open && !closing ? "auto" : "none",
      }}
    >
      <RadialMenu
        ring={ring}
        fileName={fileName}
        fileSize={fileSize}
        hoverState={hover}
        externalPulse={pulse}
        isActive={open && !closing}
        resetKey={sessionKey}
      />
    </div>
  );
}
