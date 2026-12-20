import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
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

/** Compact overlay window; positioned and driven by the Rust global hook. */
export default function RingOverlay() {
  const [id, setId] = useState<RingId>("photo");
  const [files, setFiles] = useState<FileInfo[]>([]);
  const [hover, setHover] = useState<HoverState>(EMPTY_HOVER);
  const [open, setOpen] = useState(false);
  const [pulse, setPulse] = useState<WavePulse | null>(null);

  useEffect(() => {
    const u1 = listen<RingPayload>("ring:open", (e) => {
      setId(e.payload.kind);
      setFiles(e.payload.files);
      setHover(EMPTY_HOVER);
      setOpen(true);
    });
    const u2 = listen<RingPayload>("ring:update", (e) => {
      setId(e.payload.kind);
      setFiles(e.payload.files);
    });
    const u3 = listen<HoverState>("ring:hover", (e) => setHover(e.payload));
    const u4 = listen("ring:close", () => {
      setOpen(false);
      setHover(EMPTY_HOVER);
    });
    const u5 = listen<{ x: number; y: number }>("ring:pulse", (e) => {
      setPulse({ id: Date.now() + Math.random(), x: e.payload.x, y: e.payload.y });
    });
    return () => {
      u1.then((f) => f());
      u2.then((f) => f());
      u3.then((f) => f());
      u4.then((f) => f());
      u5.then((f) => f());
    };
  }, []);

  const select = (toolId: string) => {
    const needsInstantHide =
      toolId === "q.shot" || toolId === "q.color" || toolId === "q.utils";
    if (needsInstantHide) {
      invoke("close_ring");
      invoke("run_tool", { toolId, paths: files.map((f) => f.path) });
      return;
    }
    // Run tool immediately, let the 420ms chromatic distortion wave sweep across the ring before hiding
    invoke("run_tool", { toolId, paths: files.map((f) => f.path) });
    window.setTimeout(() => {
      invoke("close_ring");
    }, 420);
  };

  const totalSize = files.reduce((a, f) => a + f.size, 0);
  const fileName =
    files.length === 1 ? files[0].name : files.length > 1 ? `${files.length} files` : RINGS[id].title;
  const fileSize = files.length > 0 ? formatBytes(totalSize) : "";

  return (
    <div
      className="h-full w-full transition-all duration-100"
      style={{ opacity: open ? 1 : 0, transform: open ? "scale(1)" : "scale(0.92)" }}
    >
      <RadialMenu
        ring={RINGS[id]}
        fileName={fileName}
        fileSize={fileSize}
        hoverState={hover}
        externalPulse={pulse}
        onSelect={select}
      />
    </div>
  );
}
