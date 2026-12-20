import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";

/** Minimal click-through color swatch + #HEX pill matching Toast Eyedropper Clean v2. */
export default function EyedropperWindow() {
  const [hex, setHex] = useState("#8B7CFF");

  useEffect(() => {
    const u = listen<string>("eyedropper:color", (e) => setHex(e.payload));
    return () => {
      u.then((f) => f());
    };
  }, []);

  return (
    <div className="flex h-full w-full items-center justify-center p-1 select-none">
      <div className="flex h-full w-full items-center justify-center gap-2.5 rounded-full border border-[#2E3036] bg-[#1E1F22] px-3.5">
        <div
          className="h-5 w-5 shrink-0 rounded-full"
          style={{ backgroundColor: hex }}
        />
        <span className="font-mono text-[13px] font-bold tracking-[0.02em] text-[#F6F7F9]">
          {hex}
        </span>
      </div>
    </div>
  );
}
