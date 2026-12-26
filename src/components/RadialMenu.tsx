import { useEffect, useId, useRef, useState } from "react";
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

export interface WavePulse {
  id: number;
  x: number;
  y: number;
}

interface Props {
  ring: Ring;
  fileName?: string;
  fileSize?: string;
  /** Controlled hover state (driven by Rust global mouse hook while dragging). */
  hoverState?: HoverState;
  /** Optional external wave pulse triggered from Rust hook release/click. */
  externalPulse?: WavePulse | null;
  /** When false (e.g. overlay hidden/closing), suppress hover SFX and clicks. */
  isActive?: boolean;
  /** Incremented on ring:open to clear stale wave animations. */
  resetKey?: number;
  onSelect?: (toolId: string) => void;
}

export function RadialMenu({
  ring,
  fileName = "photo.heic",
  fileSize = "2.4 MB",
  hoverState,
  externalPulse,
  isActive = true,
  resetKey = 0,
  onSelect,
}: Props) {
  const [local, setLocal] = useState<HoverState>({ slot: null, parent: null, sub: null });
  const [waves, setWaves] = useState<WavePulse[]>([]);
  const [popping, setPopping] = useState(false);
  const uid = useId().replace(/:/g, "");
  const donutClipId = `tavoring-donut-clip-${uid}`;
  const prismRimId = `tavoring-prism-rim-${uid}`;
  const liquidBlurId = `tavoring-liquid-blur-${uid}`;
  const controlled = hoverState !== undefined;
  const h = hoverState ?? local;
  const prevHover = useRef<HoverState>({ slot: null, parent: null, sub: null });
  const timersRef = useRef<number[]>([]);
  const isLight = useTheme() === "light";
  const { accent, accentInk } = useAccent();

  const clearTimers = () => {
    for (const t of timersRef.current) window.clearTimeout(t);
    timersRef.current = [];
  };

  useEffect(() => {
    return () => clearTimers();
  }, []);

  useEffect(() => {
    clearTimers();
    setWaves([]);
    setPopping(false);
    prevHover.current = { slot: null, parent: null, sub: null };
  }, [resetKey]);

  const triggerWave = (x: number, y: number) => {
    const id = Date.now() + Math.random();
    setWaves((prev) => [...prev.slice(-1), { id, x, y }]);
    setPopping(true);
    const t1 = window.setTimeout(() => setPopping(false), 380);
    const t2 = window.setTimeout(() => {
      setWaves((prev) => prev.filter((w) => w.id !== id));
    }, 600);
    timersRef.current.push(t1, t2);
  };

  useEffect(() => {
    if (externalPulse) {
      sfx.select();
      triggerWave(externalPulse.x, externalPulse.y);
    }
  }, [externalPulse?.id]);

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
    if (isActive) {
      if (h.sub !== null && h.sub !== prev.sub) {
        sfx.ringSub();
      } else if (h.slot !== null && h.slot !== prev.slot && h.sub === null) {
        sfx.ringPetal();
      }
    }
    prevHover.current = h;
  }, [h.slot, h.parent, h.sub, isActive]);

  const activeTool = h.slot === null ? null : ring.tools[h.slot];
  const parentTool = h.parent === null ? null : ring.tools[h.parent];
  const subs = parentTool?.subs ?? [];
  const activeSub = h.sub !== null && subs[h.sub] ? subs[h.sub] : null;
  const hubLabel = activeSub?.label ?? activeTool?.label ?? null;

  return (
    <div
      className={`relative select-none ${popping ? "ring-pop-pulse" : ""}`}
      style={{ width: RING_W, height: RING_H, fontFamily: "var(--v2-font-sans)" }}
      onMouseLeave={() => !hoverState && setLocal({ slot: null, parent: null, sub: null })}
    >
      <svg
        className="absolute left-0 top-0"
        width={RING_W}
        height={RING_H}
        viewBox={`0 0 ${RING_W} ${RING_H}`}
      >
        <defs>
          {/* Clip path matching the exact hollow donut shell so the chromatic wave hugs the ring */}
          <clipPath id={donutClipId} clipPathUnits="userSpaceOnUse">
            <path d={SHELL_DONUT_PATH} clipRule="evenodd" />
          </clipPath>
          {/* Iridescent prismatic rim gradient (Lime -> Cyan -> Violet -> Coral -> Gold -> Lime) */}
          <linearGradient id={prismRimId} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor={accent} />
            <stop offset="28%" stopColor="#38BDF8" />
            <stop offset="56%" stopColor="#A855F7" />
            <stop offset="82%" stopColor="#FB7185" />
            <stop offset="100%" stopColor={accent} />
          </linearGradient>
          {/* Subtle liquid optical displacement filter during wavefront */}
          <filter id={liquidBlurId} x="-20%" y="-20%" width="140%" height="140%">
            <feGaussianBlur stdDeviation="3.5" />
          </filter>
        </defs>

        {/* Solid circular shell with hollow center hole */}
        <path d={SHELL_DONUT_PATH} fill={shellFill} fillRule="evenodd" />

        {/* 8 rounded pie petals */}
        {ring.tools.map((tool, i) => {
          const isHot = h.slot === i || h.parent === i;
          const midA = ((-90 + 22.5 + i * 45) * Math.PI) / 180;
          const px = RING_CX + ICON_R * Math.cos(midA);
          const py = RING_CY + ICON_R * Math.sin(midA);
          return (
            <path
              key={tool.id}
              d={PETAL_PATHS[i]}
              fill={isHot ? accent : petalIdleFill}
              style={{ cursor: "pointer", transition: "fill 90ms ease-out" }}
              onMouseEnter={() =>
                !controlled &&
                setLocal({
                  slot: i,
                  parent: tool.subs?.length ? i : null,
                  sub: null,
                })
              }
              onClick={() => {
                // When controlled by Rust global hook (RingOverlay), Rust handles clicks as single source of truth
                if (controlled || !isActive) return;
                sfx.select();
                triggerWave(px, py);
                onSelect?.(tool.id);
              }}
            />
          );
        })}

        {/* Luminous prismatic outer & inner rim flash on click (Muse DistortionWaves edge glow) */}
        {waves.map((w) => (
          <g key={`rim-${w.id}`} className="pointer-events-none">
            <circle
              cx={RING_CX}
              cy={RING_CY}
              r={SHELL_R - 1.5}
              fill="none"
              stroke={`url(#${prismRimId})`}
              className="ring-rim-prism"
              filter={`url(#${liquidBlurId})`}
            />
            <circle
              cx={RING_CX}
              cy={RING_CY}
              r={SHELL_R - 1}
              fill="none"
              stroke={`url(#${prismRimId})`}
              className="ring-rim-prism"
            />
            <circle
              cx={RING_CX}
              cy={RING_CY}
              r={HOLE_R + 1}
              fill="none"
              stroke={`url(#${prismRimId})`}
              className="ring-rim-prism"
            />
          </g>
        ))}
      </svg>

      {/* Clipped Liquid Iridescent Gradient Shockwave sweeping across the ring from exact click origin */}
      {waves.length > 0 && (
        <div
          className="pointer-events-none absolute inset-0"
          style={{ clipPath: `url(#${donutClipId})` }}
        >
          {waves.map((w) => (
            <div key={w.id} className="absolute inset-0">
              {/* Main prismatic chromatic wave band */}
              <div
                className="ring-wave-prism absolute rounded-full"
                style={{
                  left: w.x,
                  top: w.y,
                  width: 240,
                  height: 240,
                  background: `radial-gradient(circle, transparent 28%, ${accent}cc 44%, #38bdf8cc 56%, #a855f7d9 68%, #fb7185cc 78%, transparent 90%)`,
                  mixBlendMode: isLight ? "normal" : "screen",
                }}
              />
              {/* Bright specular liquid leading edge */}
              <div
                className="ring-wave-specular absolute rounded-full"
                style={{
                  left: w.x,
                  top: w.y,
                  width: 220,
                  height: 220,
                  background: `radial-gradient(circle, transparent 42%, rgba(255,255,255,0.85) 54%, ${accent}99 62%, transparent 74%)`,
                  mixBlendMode: isLight ? "overlay" : "screen",
                }}
              />
            </div>
          ))}
        </div>
      )}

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
              onMouseEnter={() => !controlled && setLocal({ slot: h.parent, parent: h.parent, sub: idx })}
              onClick={() => {
                if (controlled || !isActive) return;
                sfx.select();
                triggerWave(sx, sy);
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
