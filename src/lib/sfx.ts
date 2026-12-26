import { playSound, decodeAudioData } from "@/lib/sound-engine";
import { back001Sound } from "@/sounds/back-001";
import { click002Sound } from "@/sounds/click-002";
import { click003Sound } from "@/sounds/click-003";
import { click004Sound } from "@/sounds/click-004";
import { clickSoftSound } from "@/sounds/click-soft";
import { close001Sound } from "@/sounds/close-001";
import { drop002Sound } from "@/sounds/drop-002";
import { drop004Sound } from "@/sounds/drop-004";
import { open001Sound } from "@/sounds/open-001";
import { select001Sound } from "@/sounds/select-001";

/**
 * Cohesive 4-family premium UI sound system for Ring Studio (all CC0 @soundcn/UI):
 *
 * 1. DIAL / MICRO-DETENT (`click-002`, 0.01s)
 *    - Radial petal hover, sub-ring hover, range slider ticks.
 *    - Ultra-short machined detent (Digital Crown feel), never noisy.
 *
 * 2. NAVIGATION & CONTROLS (`click-soft` 0.01s, `click-004` 0.02s, `select-001` 0.04s)
 *    - Tabs, filters, secondary pills -> `click-soft` (quiet uniform tap).
 *    - Toggles & switches -> `click-004` (pitch 1.12 ON / 0.88 OFF, same timbre).
 *    - Primary confirm / petal select / lime CTAs -> `select-001` (crisp commit).
 *
 * 3. SPATIAL OPEN / CLOSE (`open-001` 0.15s, `close-001` 0.15s, `back-001` 0.06s)
 *    - Ring open, Studio open, File Shelf open -> `open-001`.
 *    - Sub-ring fan-out -> same `open-001` at higher pitch (1.24) & softer gain so
 *      parent + child sound unmistakably related.
 *    - Ring close, Studio close, File Shelf close -> `close-001` (exact reciprocal).
 *    - Undo / Cancel -> `back-001` (concise reverse cue).
 *
 * 4. SYSTEM OUTCOME (reuses `select-001` & `back-001` — no cartoonish plops)
 *    - Success toast -> clean rising micro double-tap (`select-001` at 1.0 -> 1.24).
 *    - Error toast -> calm low `back-001` at 0.78 pitch.
 */

const STORAGE_KEY = "ring_sfx_enabled";

let enabled = (() => {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    return v === null ? true : v === "true";
  } catch {
    return true;
  }
})();

let lastDetentAt = 0;
let lastOpenAt = 0;
let lastCloseAt = 0;

if (typeof window !== "undefined") {
  window.addEventListener("storage", (e) => {
    if (e.key === STORAGE_KEY) {
      enabled = e.newValue === null ? true : e.newValue === "true";
    }
  });
}

export function isSfxEnabled(): boolean {
  return enabled;
}

export function setSfxEnabled(next: boolean): void {
  enabled = next;
  try {
    localStorage.setItem(STORAGE_KEY, String(next));
  } catch {
    // ignore storage errors
  }
  if (next) {
    sfx.toggle(true);
  }
}

function fire(dataUri: string, volume: number, playbackRate = 1): void {
  if (!enabled) return;
  playSound(dataUri, { volume, playbackRate }).catch(() => {
    // AudioContext may be suspended before first user gesture
  });
}

/** Pre-decode all UI sound buffers so every interaction has 0ms latency. */
export function warmupSfx(): void {
  const all = [
    click002Sound,
    click003Sound,
    clickSoftSound,
    click004Sound,
    select001Sound,
    drop002Sound,
    drop004Sound,
    open001Sound,
    close001Sound,
    back001Sound,
  ];
  for (const asset of all) {
    decodeAudioData(asset.dataUri).catch(() => {});
  }
}

export const sfx = {
  /** Ring appearance: @soundcn/drop-002 */
  ringOpen() {
    const now = performance.now();
    if (now - lastOpenAt < 160) return;
    lastOpenAt = now;
    fire(drop002Sound.dataUri, 0.34, 1.0);
  },

  /** Ring close: @soundcn/drop-004 */
  ringClose() {
    const now = performance.now();
    if (now - lastCloseAt < 160) return;
    lastCloseAt = now;
    fire(drop004Sound.dataUri, 0.32, 1.0);
  },

  /** Ring main buttons (petals): @soundcn/click-003 */
  ringPetal() {
    const now = performance.now();
    if (now - lastDetentAt < 65) return;
    lastDetentAt = now;
    fire(click003Sound.dataUri, 0.32, 1.0);
  },

  /** Ring sub buttons (sub-ring pills): @soundcn/click-002 */
  ringSub() {
    const now = performance.now();
    if (now - lastDetentAt < 65) return;
    lastDetentAt = now;
    fire(click002Sound.dataUri, 0.32, 1.0);
  },

  /** Family 1: Ultra-short machined dial detent for sliders. */
  hover(slotIndex = 0) {
    const now = performance.now();
    if (now - lastDetentAt < 35) return;
    lastDetentAt = now;
    const rate = 0.98 + (slotIndex % 8) * 0.012;
    fire(click002Sound.dataUri, 0.16, rate);
  },

  /** Family 2a: Quiet uniform tap for tabs, filters, and secondary buttons. */
  softClick() {
    fire(clickSoftSound.dataUri, 0.24, 1.0);
  },

  /** Family 2b: Crisp tactile click for standard interactive buttons. */
  click() {
    fire(click004Sound.dataUri, 0.24, 1.0);
  },

  /** Family 2c: Primary commit / petal select / lime CTA confirm. */
  select() {
    fire(select001Sound.dataUri, 0.28, 1.02);
  },

  /** Family 2d: Paired ON/OFF switch using the same crisp click timbre. */
  toggle(on = true) {
    fire(click004Sound.dataUri, 0.24, on ? 1.14 : 0.86);
  },

  /** Family 3a: Spatial open (Ring, Studio, File Shelf). */
  open() {
    fire(open001Sound.dataUri, 0.22, 1.04);
  },

  /** Family 3b: Child sub-ring fan-out — same timbre as open(), lighter & brighter. */
  subOpen() {
    fire(open001Sound.dataUri, 0.14, 1.26);
  },

  /** Family 3c: Spatial close (exact reciprocal of open). */
  close() {
    fire(close001Sound.dataUri, 0.2, 1.04);
  },

  /** Family 3d: Undo / Cancel / Back. */
  back() {
    fire(back001Sound.dataUri, 0.24, 1.0);
  },

  /** Family 4a: Subtle two-step confirmation chime using select-001 (no gamey plop). */
  success() {
    if (!enabled) return;
    fire(select001Sound.dataUri, 0.22, 0.96);
    window.setTimeout(() => {
      fire(select001Sound.dataUri, 0.26, 1.24);
    }, 68);
  },

  /** Family 4b: Calm muted error cue using back-001 at lower pitch. */
  error() {
    fire(back001Sound.dataUri, 0.28, 0.78);
  },
};

let globalInstalled = false;

/**
 * Delegated UI sound router that automatically assigns each control to its
 * matching sonic family based on role/styling (or explicit `data-sfx`).
 */
export function installGlobalButtonSfx(): void {
  if (globalInstalled || typeof document === "undefined") return;
  globalInstalled = true;

  document.addEventListener(
    "pointerdown",
    (e) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      const btn = target.closest("button, [role='button'], [role='tab']") as HTMLElement | null;
      if (!btn || (btn as HTMLButtonElement).disabled) return;

      const custom = btn.getAttribute("data-sfx");
      if (custom === "none") return;
      if (custom === "back") {
        sfx.back();
        return;
      }
      if (custom === "close") {
        sfx.close();
        return;
      }
      if (custom === "toggle") {
        sfx.toggle(true);
        return;
      }
      if (custom === "select") {
        sfx.select();
        return;
      }
      if (custom === "soft") {
        sfx.softClick();
        return;
      }

      // Automatic family classification so related UI elements always sound alike
      const cls = btn.className || "";
      const title = (btn.getAttribute("title") || btn.textContent || "").trim().toLowerCase();

      if (title === "close" || title === "hide shelf") {
        sfx.close();
      } else if (title === "cancel" || title === "undo" || title.startsWith("clear")) {
        sfx.back();
      } else if (typeof cls === "string" && cls.includes("#D7FF66") && cls.includes("bg-")) {
        // Primary lime CTAs & active confirm pills -> Family 2c (select)
        sfx.select();
      } else {
        // Navigation pills, filter chips, icon buttons -> Family 2a (soft uniform tap)
        sfx.softClick();
      }
    },
    true,
  );

  let lastRangeTick = 0;
  document.addEventListener(
    "input",
    (e) => {
      const target = e.target as HTMLInputElement | null;
      if (!target || target.tagName !== "INPUT" || target.type !== "range") return;
      const now = performance.now();
      if (now - lastRangeTick > 55) {
        lastRangeTick = now;
        sfx.hover(2);
      }
    },
    true,
  );
}
