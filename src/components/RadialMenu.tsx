import { useEffect, useRef, useState } from "react";
import type { Ring } from "@/lib/rings";
import { sfx } from "@/lib/sfx";
import { useTheme, useAccent } from "@/lib/theme";

/** Compact rounded-petal ring (outer shell R=126) inside 420x420 canvas so sub-ring flyout pills never clip. */
export const RING_W = 420;
export const RING_H = 420;
export const RING_CX = 210;
export const RING_CY = 210;

const SHELL_R = 126;
const PETAL_R = 122;
const PETAL_INNER_R = 46;
const HOLE_R = 42;
const ICON_R = 85;
const ICON = 20;
const SUB_R = 166;

export interface HoverState {
  slot: number | null;
  parent: number | null;
  sub: number | null;
}

/** Generates a smoothly rounded annular-sector ("pie petal") SVG path matching the approved Wonder v2 design. */
function roundedPetalPath(i: number): string {
  const gapDeg = 2.8;
  const crO = 11;
  const crI = 7.5;
  const deg = (d: number) => (d * Math.PI) / 180;
  const pt = (rad: number, ang: number): [number, number] => [
    +(RING_CX + rad * Math.cos(ang)).toFixed(2),
    +(RING_CY + rad * Math.sin(ang)).toFixed(2),
  ];

  const a0 = deg(-90 + i * 45 + gapDeg / 2);
  const a1 = deg(-90 + (i + 1) * 45 - gapDeg / 2);
  const dO = crO / PETAL_R;
  const dI = crI / PETAL_INNER_R;

  const p1 = pt(PETAL_R, a0 + dO);
  const p2 = pt(PETAL_R, a1 - dO);
  const p2c = pt(PETAL_R, a1);
  const p3 = pt(PETAL_R - crO, a1);
  const p4 = pt(PETAL_INNER_R + crI, a1);
  const p4c = pt(PETAL_INNER_R, a1);
  const p5 = pt(PETAL_INNER_R, a1 - dI);
  const p6 = pt(PETAL_INNER_R, a0 + dI);
  const p6c = pt(PETAL_INNER_R, a0);
  const p7 = pt(PETAL_INNER_R + crI, a0);
  const p8 = pt(PETAL_R - crO, a0);
  const p8c = pt(PETAL_R, a0);

  return [
    `M ${p1[0]} ${p1[1]}`,
    `A ${PETAL_R} ${PETAL_R} 0 0 1 ${p2[0]} ${p2[1]}`,
    `Q ${p2c[0]} ${p2c[1]} ${p3[0]} ${p3[1]}`,
    `L ${p4[0]} ${p4[1]}`,
    `Q ${p4c[0]} ${p4c[1]} ${p5[0]} ${p5[1]}`,
    `A ${PETAL_INNER_R} ${PETAL_INNER_R} 0 0 0 ${p6[0]} ${p6[1]}`,
    `Q ${p6c[0]} ${p6c[1]} ${p7[0]} ${p7[1]}`,
    `L ${p8[0]} ${p8[1]}`,
    `Q ${p8c[0]} ${p8c[1]} ${p1[0]} ${p1[1]}`,
    "Z",
  ].join(" ");
}

const PETAL_PATHS = Array.from({ length: 8 }, (_, i) => roundedPetalPath(i));

/** Hollow donut shell path (outer circle minus inner hole via evenodd). */
const SHELL_DONUT_PATH = [
  `M ${RING_CX - SHELL_R} ${RING_CY}`,
  `A ${SHELL_R} ${SHELL_R} 0 1 0 ${RING_CX + SHELL_R} ${RING_CY}`,
  `A ${SHELL_R} ${SHELL_R} 0 1 0 ${RING_CX - SHELL_R} ${RING_CY}`,
  "Z",
  `M ${RING_CX - HOLE_R} ${RING_CY}`,
  `A ${HOLE_R} ${HOLE_R} 0 1 1 ${RING_CX + HOLE_R} ${RING_CY}`,
  `A ${HOLE_R} ${HOLE_R} 0 1 1 ${RING_CX - HOLE_R} ${RING_CY}`,
  "Z",
].join(" ");

/** Must match sub_button_xy in src-tauri/src/lib.rs. */
function subPos(slot: number, count: number, idx: number): [number, number] {
  const mid = -90 + 22.5 + slot * 45;
  const step = count <= 2 ? 26 : count >= 5 ? 21 : 24;
  const start = mid - step * ((count - 1) / 2);
  const rad = ((start + idx * step) * Math.PI) / 180;
  return [RING_CX + SUB_R * Math.cos(rad), RING_CY + SUB_R * Math.sin(rad)];
}

interface Props {
  ring: Ring;
  fileName?: string;
  fileSize?: string;
  /** Controlled hover state (driven by Rust global mouse hook while dragging). */
  hoverState?: HoverState;
  onSelect?: (toolId: string) => void;
}

export function RadialMenu({ ring, fileName = "photo.heic", fileSize = "2.4 MB", hoverState, onSelect }: Props) {
  const [local, setLocal] = useState<HoverState>({ slot: null, parent: null, sub: null });
  const h = hoverState ?? local;
  const prevHover = useRef<HoverState>({ slot: null, parent: null, sub: null });
  const isLight = useTheme() === "light";
  const { accent, accentInk } = useAccent();

  const shellFill = isLight ? "#D8DBD4" : "#111214";
  const petalIdleFill = isLight ? "#FFFFFF" : "#28292E";
  const iconIdleColor = isLight ? "#111214" : "#F6F7F9";
  const subIdleBg = isLight ? "#FFFFFF" : "#1E1F22";
  const subIdleBorder = isLight ? "#D8DBD4" : "#2E3036";
  const subIdleText = isLight ? "#111214" : "#F6F7F9";
  const hubBg = isLight ? "#FFFFFF" : "#1E1F22";
  const hubBorder = isLight ? "#D8DBD4" : "#2E3036";
  const hubText = isLight ? "#111214" : "#F6F7F9";
  const hubMuted = isLight ? "#5F646E" : "#8E929B";

  useEffect(() => {
    const prev = prevHover.current;
    if (h.sub !== null && h.sub !== prev.sub) {
      sfx.ringSub();
    } else if (h.slot !== null && h.slot !== prev.slot) {
      sfx.ringPetal();
    }
    prevHover.current = h;
  }, [h.slot, h.parent, h.sub]);

  const activeTool = h.slot === null ? null : ring.tools[h.slot];
  const parentTool = h.parent === null ? null : ring.tools[h.parent];
  const subs = parentTool?.subs ?? [];
  const activeSub = h.sub !== null && subs[h.sub] ? subs[h.sub] : null;
  const hubLabel = activeSub?.label ?? activeTool?.label ?? null;

  return (
    <div
      className="relative select-none"
      style={{ width: RING_W, height: RING_H, fontFamily: "var(--v2-font-sans)" }}
      onMouseLeave={() => !hoverState && setLocal({ slot: null, parent: null, sub: null })}
    >
      <svg
        className="absolute left-0 top-0"
        width={RING_W}
        height={RING_H}
        viewBox={`0 0 ${RING_W} ${RING_H}`}
      >
        {/* Solid circular shell with hollow center hole */}
        <path d={SHELL_DONUT_PATH} fill={shellFill} fillRule="evenodd" />

        {/* 8 rounded pie petals */}
        {ring.tools.map((tool, i) => {
          const isHot = h.slot === i || h.parent === i;
          return (
            <path
              key={tool.id}
              d={PETAL_PATHS[i]}
              fill={isHot ? accent : petalIdleFill}
              style={{ cursor: "pointer", transition: "fill 90ms ease-out" }}
              onMouseEnter={() =>
                !hoverState &&
                setLocal({
                  slot: i,
                  parent: tool.subs?.length ? i : null,
                  sub: null,
                })
              }
              onClick={() => {
                sfx.ringPetal();
                onSelect?.(tool.id);
              }}
            />
          );
        })}
      </svg>

      {/* Petal icons */}
      {ring.tools.map((tool, i) => {
        const Icon = tool.icon;
        const a = ((-90 + 22.5 + i * 45) * Math.PI) / 180;
        const x = RING_CX + ICON_R * Math.cos(a);
        const y = RING_CY + ICON_R * Math.sin(a);
        const isHot = h.slot === i || h.parent === i;
        return (
          <div
            key={tool.id}
            className="pointer-events-none absolute flex items-center justify-center transition-colors duration-75"
            style={{
              left: x - ICON / 2,
              top: y - ICON / 2,
              width: ICON,
              height: ICON,
              color: isHot ? accentInk : iconIdleColor,
            }}
          >
            <Icon size={isHot ? ICON + 1 : ICON} strokeWidth={isHot ? 2.1 : 1.75} />
          </div>
        );
      })}

      {/* Sub-ring flyout pills — lime active pill (#D7FF66 + #111214 ink) matching user Wonder edit */}
      {h.parent !== null &&
        subs.map((sub, idx) => {
          const [sx, sy] = subPos(h.parent!, subs.length, idx);
          const isSubHot = h.sub === idx;
          const SubIcon = sub.icon;
          const w = SubIcon ? 64 : 54;
          const ht = SubIcon ? 50 : 34;
          return (
            <button
              key={sub.id}
              data-sfx="none"
              onMouseEnter={() => !hoverState && setLocal({ slot: h.parent, parent: h.parent, sub: idx })}
              onClick={() => {
                sfx.ringSub();
                onSelect?.(sub.id);
              }}
              className="absolute flex flex-col items-center justify-center gap-0.5 rounded-full border text-center font-bold transition-all duration-100"
              style={{
                left: sx - w / 2,
                top: sy - ht / 2,
                width: w,
                height: ht,
                backgroundColor: isSubHot ? accent : subIdleBg,
                borderColor: isSubHot ? accent : subIdleBorder,
                color: isSubHot ? accentInk : subIdleText,
                transform: isSubHot ? "scale(1.06)" : "scale(1)",
              }}
            >
              {SubIcon && <SubIcon size={15} strokeWidth={2} />}
              <span className={SubIcon ? "text-[10px] leading-none" : "text-[12px] leading-none tracking-[-0.01em]"}>
                {sub.label}
              </span>
            </button>
          );
        })}

      {/* Center pill badge inside the hollow hub */}
      <div
        className="pointer-events-none absolute flex items-center justify-center"
        style={{
          left: RING_CX - HOLE_R,
          top: RING_CY - HOLE_R,
          width: HOLE_R * 2,
          height: HOLE_R * 2,
        }}
      >
        {hubLabel ? (
          <div
            className="whitespace-nowrap rounded-full border px-3.5 py-1.5 text-[12px] font-bold tracking-[-0.01em]"
            style={{ backgroundColor: hubBg, borderColor: hubBorder, color: hubText }}
          >
            {hubLabel}
          </div>
        ) : (
          <div
            className="flex flex-col items-center justify-center rounded-full border px-3 py-1.5 text-center"
            style={{ backgroundColor: hubBg, borderColor: hubBorder }}
          >
            <span className="max-w-[66px] truncate text-[9px] font-semibold leading-tight" style={{ color: hubMuted }}>
              {fileName}
            </span>
            {fileSize && (
              <span className="text-[11px] font-bold leading-tight" style={{ color: hubText }}>
                {fileSize}
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
