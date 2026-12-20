import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { X, Search, Star, Pause, Play, Trash2, Link2, FileText, Keyboard } from "lucide-react";

interface ClipItem {
  id: number;
  text: string;
  kind: "color" | "url" | "text";
  starred: boolean;
  at: string;
}

interface ClipState {
  paused: boolean;
  items: ClipItem[];
}

interface Props {
  mode: "quick-clip" | "quick-clean";
  onClose: () => void;
}

export function QuickStudio({ mode, onClose }: Props) {
  const [state, setState] = useState<ClipState>({ paused: false, items: [] });
  const [query, setQuery] = useState("");
  const [onlyStarred, setOnlyStarred] = useState(false);

  // Clean Keyboard countdown state
  const [cleanLeft, setCleanLeft] = useState(60);
  const [cleanActive, setCleanActive] = useState(true);

  useEffect(() => {
    if (mode !== "quick-clip") return;
    invoke<ClipState>("get_clipboard_state").then(setState).catch(() => {});
  }, [mode]);

  useEffect(() => {
    if (mode !== "quick-clean" || !cleanActive) return;
    const swallow = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("keydown", swallow, true);
    const id = window.setInterval(() => {
      setCleanLeft((s) => {
        if (s <= 1) {
          setCleanActive(false);
          return 0;
        }
        return s - 1;
      });
    }, 1000);
    return () => {
      window.removeEventListener("keydown", swallow, true);
      window.clearInterval(id);
    };
  }, [mode, cleanActive]);

  if (mode === "quick-clean") {
    return (
      <div
        data-tauri-drag-region
        className="flex h-full w-full flex-col items-center justify-center gap-6 bg-[#141517] p-8 text-[#F6F7F9]"
      >
        <div className="flex w-full max-w-[540px] items-center justify-between gap-4 rounded-[26px] border border-[#2E3036] bg-[#1E1F22] px-6 py-5">
          <div className="flex items-center gap-4">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-[#8B7CFF] text-[#111214]">
              <Keyboard size={22} strokeWidth={2.1} />
            </div>
            <div className="flex flex-col">
              <span className="text-[16px] font-bold tracking-[-0.01em] text-[#F6F7F9]">
                Clean Keyboard
              </span>
              <span className="font-mono text-[13px] font-semibold text-[#D7FF66]">
                {cleanActive ? `${cleanLeft}s locked` : "Unlocked"}
              </span>
            </div>
          </div>

          <button
            onClick={onClose}
            className="rounded-full bg-[#D7FF66] px-6 py-2.5 text-[13px] font-bold text-[#111214] transition-transform hover:scale-[1.03]"
          >
            Unlock
          </button>
        </div>

        <p className="max-w-[420px] text-center text-[13px] text-[#8E929B]">
          {cleanActive
            ? "Wipe your keys safely — keystrokes inside this window are absorbed until the timer ends or you click Unlock."
            : "Keyboard unlocked — safe to close or restart a timer."}
        </p>

        <div className="flex items-center gap-2">
          {[30, 60, 120].map((sec) => (
            <button
              key={sec}
              onClick={() => {
                setCleanLeft(sec);
                setCleanActive(true);
              }}
              className="rounded-full border border-[#2E3036] bg-[#1E1F22] px-4 py-1.5 font-mono text-[12px] font-semibold text-[#F6F7F9] transition-colors hover:border-[#D7FF66] hover:text-[#D7FF66]"
            >
              {sec}s
            </button>
          ))}
        </div>
      </div>
    );
  }

  // ---------------- CLIPBOARD HISTORY ----------------
  const filtered = state.items.filter((it) => {
    if (onlyStarred && !it.starred) return false;
    if (!query.trim()) return true;
    return it.text.toLowerCase().includes(query.trim().toLowerCase());
  });

  const handleCopy = async (text: string) => {
    await invoke("copy_clip_item", { text });
    onClose();
  };

  return (
    <div className="flex h-full w-full flex-col bg-[#141517] text-[#F6F7F9]">
      <header
        data-tauri-drag-region
        className="flex items-center justify-between border-b border-[#2E3036] bg-[#141517] px-5 py-4"
      >
        <button
          onClick={onClose}
          className="flex h-9 w-9 items-center justify-center rounded-full bg-[#1E1F22] text-[#F6F7F9] transition-colors hover:bg-[#26272B]"
        >
          <X size={16} />
        </button>

        <span className="text-[16px] font-bold tracking-[-0.01em]">Clipboard History</span>

        <div className="flex items-center gap-2">
          <button
            onClick={() => invoke<ClipState>("toggle_clip_pause").then(setState)}
            className={`flex items-center gap-1.5 rounded-full px-4 py-2 text-[12px] font-bold transition-colors ${
              state.paused ? "bg-[#FF6B5E] text-[#111214]" : "bg-[#1E1F22] text-[#F6F7F9] hover:bg-[#26272B]"
            }`}
            title="Pause clipboard recording"
          >
            {state.paused ? <Play size={13} /> : <Pause size={13} />}
            <span>{state.paused ? "Paused" : "Pause"}</span>
          </button>
          <button
            onClick={() => invoke<ClipState>("clear_clip_history").then(setState)}
            className="flex h-9 w-9 items-center justify-center rounded-full bg-[#FFFFFF] text-[#111214] transition-transform hover:scale-105"
            title="Clear unstarred items"
          >
            <Trash2 size={15} />
          </button>
        </div>
      </header>

      {/* Search & Starred Pill Row */}
      <div className="flex items-center gap-2.5 px-5 pt-4 pb-2">
        <div className="flex flex-1 items-center gap-2.5 rounded-full border border-[#2E3036] bg-[#1E1F22] px-4 py-3">
          <Search size={15} className="text-[#8E929B]" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search everything you copied…"
            className="w-full bg-transparent text-[13px] text-[#F6F7F9] outline-none placeholder:text-[#8E929B]"
          />
        </div>
        <button
          onClick={() => setOnlyStarred((v) => !v)}
          className={`flex items-center gap-1.5 rounded-full px-5 py-3 text-[13px] font-bold transition-colors ${
            onlyStarred ? "bg-[#D7FF66] text-[#111214]" : "bg-[#1E1F22] text-[#F6F7F9] hover:bg-[#26272B]"
          }`}
        >
          <Star size={14} fill={onlyStarred ? "currentColor" : "none"} />
          <span>Starred</span>
        </button>
      </div>

      {/* Items List */}
      <div className="flex-1 overflow-auto px-5 py-3">
        {filtered.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-center text-[13px] text-[#8E929B]">
            <p>{query ? "No matching clipboard entries." : "Copy any text, link or hex colour — it appears here automatically."}</p>
          </div>
        ) : (
          <ul className="mx-auto flex max-w-[820px] flex-col gap-2.5">
            {filtered.map((item) => {
              const kindLabel =
                item.kind === "color" ? "Picked colour" : item.kind === "url" ? "URL" : "Text";
              return (
                <li
                  key={item.id}
                  onClick={() => handleCopy(item.text)}
                  className="flex cursor-pointer items-center gap-3.5 rounded-[18px] bg-[#1E1F22] px-4 py-3.5 transition-colors hover:bg-[#26272B]"
                >
                  {item.kind === "color" ? (
                    <div
                      className="h-10 w-10 shrink-0 rounded-xl"
                      style={{ backgroundColor: item.text.trim() }}
                    />
                  ) : item.kind === "url" ? (
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#8B7CFF] text-[#111214]">
                      <Link2 size={18} strokeWidth={2.2} />
                    </div>
                  ) : (
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#26272B] text-[#F6F7F9]">
                      <FileText size={17} />
                    </div>
                  )}

                  <div className="min-w-0 flex-1">
                    <div className="truncate font-mono text-[13px] font-bold text-[#F6F7F9]">{item.text}</div>
                    <div className="mt-0.5 text-[12px] text-[#8E929B]">
                      {kindLabel} · {item.at || "Just now"}
                    </div>
                  </div>

                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      invoke<ClipState>("toggle_clip_star", { id: item.id }).then(setState);
                    }}
                    className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full transition-colors ${
                      item.starred ? "text-[#D7FF66]" : "text-[#8E929B] hover:text-[#F6F7F9]"
                    }`}
                    title="Star to keep"
                  >
                    <Star size={16} fill={item.starred ? "currentColor" : "none"} />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
