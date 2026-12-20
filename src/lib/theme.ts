import { useEffect, useState } from "react";
import { emit, listen } from "@tauri-apps/api/event";
import { sfx } from "@/lib/sfx";

export type ThemeMode = "dark" | "light";

export interface AccentPreset {
  name: string;
  hex: string;
}

export const ACCENT_PRESETS: AccentPreset[] = [
  { name: "Lime", hex: "#D7FF66" },
  { name: "Lavender", hex: "#8B7CFF" },
  { name: "Sky", hex: "#5CE1E6" },
  { name: "Mint", hex: "#5CE6A0" },
  { name: "Amber", hex: "#FFD166" },
  { name: "Coral", hex: "#FF6B5E" },
  { name: "Rose", hex: "#FF5CA8" },
  { name: "Cobalt", hex: "#4F8BFF" },
];

const THEME_KEY = "ring_theme";
const ACCENT_KEY = "ring_accent";
const DEFAULT_ACCENT = "#D7FF66";

const themeListeners = new Set<(t: ThemeMode) => void>();
const accentListeners = new Set<(hex: string) => void>();

let currentTheme: ThemeMode = (() => {
  try {
    return localStorage.getItem(THEME_KEY) === "light" ? "light" : "dark";
  } catch {
    return "dark";
  }
})();

let currentAccent: string = (() => {
  try {
    const saved = localStorage.getItem(ACCENT_KEY);
    return saved && /^#[0-9A-Fa-f]{6}$/.test(saved) ? saved.toUpperCase() : DEFAULT_ACCENT;
  } catch {
    return DEFAULT_ACCENT;
  }
})();

/** Computes crisp high-contrast ink (#111214 or #FFFFFF) for any hex accent color. */
export function getAccentInk(hex: string): string {
  const clean = hex.replace("#", "");
  if (clean.length !== 6) return "#111214";
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  const lum = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  return lum > 0.38 ? "#111214" : "#FFFFFF";
}

function applyTheme(t: ThemeMode) {
  currentTheme = t;
  if (typeof document !== "undefined") {
    document.documentElement.dataset.theme = t;
    document.documentElement.style.colorScheme = t;
  }
  themeListeners.forEach((fn) => fn(t));
}

function applyAccent(hex: string) {
  const normalized = /^#[0-9A-Fa-f]{6}$/.test(hex) ? hex.toUpperCase() : DEFAULT_ACCENT;
  currentAccent = normalized;
  const ink = getAccentInk(normalized);
  if (typeof document !== "undefined") {
    const root = document.documentElement;
    root.style.setProperty("--v2-lime", normalized);
    root.style.setProperty("--accent", normalized);
    root.style.setProperty("--v2-accent-ink", ink);
  }
  accentListeners.forEach((fn) => fn(normalized));
}

export function initTheme(): void {
  applyTheme(currentTheme);
  applyAccent(currentAccent);
  if (typeof window !== "undefined") {
    window.addEventListener("storage", (e) => {
      if (e.key === THEME_KEY) {
        applyTheme(e.newValue === "light" ? "light" : "dark");
      } else if (e.key === ACCENT_KEY && e.newValue) {
        applyAccent(e.newValue);
      }
    });
    // Tauri cross-window broadcast (WebView2 throttles storage events on hidden windows)
    listen<ThemeMode>("tavoring:theme", (e) => {
      applyTheme(e.payload === "light" ? "light" : "dark");
    }).catch(() => {});
    listen<string>("tavoring:accent", (e) => {
      if (e.payload) applyAccent(e.payload);
    }).catch(() => {});
    // Also re-read from localStorage whenever the ring opens
    listen("ring:open", () => {
      try {
        const savedTheme = localStorage.getItem(THEME_KEY) === "light" ? "light" : "dark";
        if (savedTheme !== currentTheme) applyTheme(savedTheme);
        const savedAccent = localStorage.getItem(ACCENT_KEY);
        if (savedAccent && savedAccent.toUpperCase() !== currentAccent) applyAccent(savedAccent);
      } catch {
        // ignore
      }
    }).catch(() => {});
  }
}

export function getTheme(): ThemeMode {
  return currentTheme;
}

export function setTheme(next: ThemeMode): void {
  applyTheme(next);
  try {
    localStorage.setItem(THEME_KEY, next);
  } catch {
    // ignore storage quota
  }
  emit("tavoring:theme", next).catch(() => {});
  sfx.toggle(next === "light");
}

export function toggleTheme(): ThemeMode {
  const next: ThemeMode = currentTheme === "dark" ? "light" : "dark";
  setTheme(next);
  return next;
}

export function getAccent(): string {
  return currentAccent;
}

export function setAccent(hex: string): void {
  applyAccent(hex);
  try {
    localStorage.setItem(ACCENT_KEY, currentAccent);
  } catch {
    // ignore storage quota
  }
  emit("tavoring:accent", currentAccent).catch(() => {});
  sfx.select();
}

export function useTheme(): ThemeMode {
  const [theme, setLocal] = useState<ThemeMode>(currentTheme);
  useEffect(() => {
    const fn = (t: ThemeMode) => setLocal(t);
    themeListeners.add(fn);
    return () => {
      themeListeners.delete(fn);
    };
  }, []);
  return theme;
}

export function useAccent(): { accent: string; accentInk: string } {
  const [accent, setLocal] = useState<string>(currentAccent);
  useEffect(() => {
    const fn = (hex: string) => setLocal(hex);
    accentListeners.add(fn);
    return () => {
      accentListeners.delete(fn);
    };
  }, []);
  return { accent, accentInk: getAccentInk(accent) };
}
