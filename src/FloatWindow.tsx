import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { X, Pin, FolderOpen, FileText, Pencil, Check } from "lucide-react";
import { sfx } from "@/lib/sfx";

interface FloatPreview {
  name: string;
  path: string;
  size: string;
  kind: "image" | "text" | "csv" | "file";
  content: string;
}

/** Always-on-top File Shelf / Float window matching File Shelf Float v2. */
export default function FloatWindow() {
  const [items, setItems] = useState<FloatPreview[]>([]);
  const [activePath, setActivePath] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [draftName, setDraftName] = useState("");
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    const u = listen<string>("float:open", async (e) => {
      setErr(null);
      setRenaming(false);
      try {
        const res = await invoke<FloatPreview>("read_float_preview", { path: e.payload });
        setItems((prev) => {
          const exists = prev.some((x) => x.path === res.path);
          return exists ? prev.map((x) => (x.path === res.path ? res : x)) : [...prev, res];
        });
        setActivePath(res.path);
        sfx.open();
      } catch (ex) {
        setErr(String(ex));
      }
    });
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        if (renaming) setRenaming(false);
        else invoke("close_float");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      u.then((f) => f());
      window.removeEventListener("keydown", onKey);
    };
  }, [renaming]);

  const data = items.find((x) => x.path === activePath) ?? items[0] ?? null;

  const removeItem = (path: string) => {
    const next = items.filter((x) => x.path !== path);
    setItems(next);
    if (next.length === 0) {
      setActivePath(null);
      invoke("close_float");
    } else if (activePath === path) {
      setActivePath(next[next.length - 1].path);
    }
  };

  const startRename = () => {
    if (!data) return;
    setDraftName(data.name);
    setRenaming(true);
  };

  const commitRename = async () => {
    if (!data || !draftName.trim() || draftName.trim() === data.name) {
      setRenaming(false);
      return;
    }
    try {
      await invoke("rename_file", { path: data.path, newName: draftName.trim() });
      const sep = data.path.includes("\\") ? "\\" : "/";
      const dir = data.path.slice(0, data.path.lastIndexOf(sep));
      const newPath = `${dir}${sep}${draftName.trim()}`;
      setItems((prev) =>
        prev.map((x) => (x.path === data.path ? { ...x, name: draftName.trim(), path: newPath } : x)),
      );
      setActivePath(newPath);
      setRenaming(false);
    } catch (ex) {
      setErr(String(ex));
    }
  };

  const reveal = () => {
    if (data) invoke("run_tool", { toolId: "img.file", paths: [data.path] });
  };

  const csvRows =
    data?.kind === "csv"
      ? data.content
          .split(/\r?\n/)
          .filter((r) => r.trim())
          .slice(0, 80)
          .map((r) => r.split(",").map((c) => c.trim()))
      : [];

  return (
    <div className="flex h-full w-full flex-col overflow-hidden rounded-[22px] border-2 border-[#D7FF66] bg-[#141517] text-[#F6F7F9]">
      {/* Header */}
      <header
        data-tauri-drag-region
        className="flex items-center justify-between gap-2 border-b border-[#2E3036] bg-[#1E1F22] px-4 py-3"
      >
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <Pin size={15} className="shrink-0 text-[#D7FF66]" />
          {renaming ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                commitRename();
              }}
              className="flex flex-1 items-center gap-1.5"
            >
              <input
                autoFocus
                value={draftName}
                onChange={(e) => setDraftName(e.target.value)}
                className="w-full rounded-full border border-[#D7FF66] bg-[#141517] px-3 py-1 text-xs text-[#F6F7F9] outline-none"
              />
              <button
                type="submit"
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#D7FF66] text-[#111214]"
              >
                <Check size={13} />
              </button>
            </form>
          ) : (
            <>
              <span className="truncate text-[14px] font-bold tracking-[-0.01em]">{data?.name ?? "File Shelf"}</span>
              {data?.size && <span className="shrink-0 font-mono text-[12px] text-[#8E929B]">{data.size}</span>}
            </>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {data && !renaming && (
            <>
              <button
                onClick={startRename}
                className="flex h-8 w-8 items-center justify-center rounded-full bg-[#26272B] text-[#F6F7F9] transition-colors hover:bg-[#2E3036]"
                title="Rename file"
              >
                <Pencil size={13} />
              </button>
              <button
                onClick={reveal}
                className="flex h-8 w-8 items-center justify-center rounded-full bg-[#26272B] text-[#F6F7F9] transition-colors hover:bg-[#2E3036]"
                title="Reveal in folder"
              >
                <FolderOpen size={14} />
              </button>
            </>
          )}
          <button
            data-sfx="close"
            onClick={() => invoke("close_float")}
            className="flex h-8 w-8 items-center justify-center rounded-full bg-[#FFFFFF] text-[#111214] transition-transform hover:scale-105"
            title="Hide shelf"
          >
            <X size={14} strokeWidth={2.4} />
          </button>
        </div>
      </header>

      {/* Multi-file Shelf Tabs */}
      {items.length > 1 && (
        <div className="flex items-center gap-2 overflow-x-auto border-b border-[#2E3036] bg-[#141517] px-4 py-2.5">
          {items.map((it) => {
            const active = it.path === data?.path;
            return (
              <div
                key={it.path}
                onClick={() => {
                  setActivePath(it.path);
                  setRenaming(false);
                }}
                className={`flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full px-3.5 py-1.5 text-[12px] font-bold transition-colors ${
                  active ? "bg-[#D7FF66] text-[#111214]" : "bg-[#1E1F22] text-[#8E929B] hover:text-[#F6F7F9]"
                }`}
              >
                <span className="max-w-[120px] truncate">{it.name}</span>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    removeItem(it.path);
                  }}
                  className="opacity-70 hover:opacity-100"
                >
                  <X size={11} />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* Preview Body */}
      <div className="flex-1 overflow-auto p-4">
        {err ? (
          <p className="text-xs text-[#FF6B5E]">{err}</p>
        ) : !data ? (
          <p className="text-xs text-[#8E929B]">Loading…</p>
        ) : data.kind === "image" ? (
          <img src={data.content} alt={data.name} className="mx-auto max-h-full max-w-full rounded-2xl object-contain" />
        ) : data.kind === "csv" ? (
          <div className="flex flex-col gap-2">
            {csvRows.map((cells, rIdx) => {
              const isHeader = rIdx === 0;
              const isTotal =
                rIdx > 0 &&
                (cells[0]?.toLowerCase().includes("total") ||
                  (rIdx === csvRows.length - 1 && csvRows.length >= 3));
              return (
                <div
                  key={rIdx}
                  className={`grid rounded-2xl px-4 py-3 font-mono text-[12px] ${
                    isHeader
                      ? "bg-[#1E1F22] font-bold text-[#D7FF66]"
                      : isTotal
                        ? "bg-[#8B7CFF] font-bold text-[#111214]"
                        : "bg-[#1E1F22] text-[#F6F7F9]"
                  }`}
                  style={{ gridTemplateColumns: `repeat(${Math.max(1, cells.length)}, minmax(0, 1fr))` }}
                >
                  {cells.map((cell, cIdx) => (
                    <span key={cIdx} className="truncate pr-2">
                      {cell}
                    </span>
                  ))}
                </div>
              );
            })}
          </div>
        ) : data.kind === "text" ? (
          <pre className="whitespace-pre-wrap break-words rounded-2xl bg-[#1E1F22] p-4 font-mono text-xs leading-relaxed text-[#F6F7F9]">
            {data.content}
          </pre>
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-2.5 text-center">
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-[#1E1F22] text-[#D7FF66]">
              <FileText size={26} />
            </div>
            <div className="text-sm font-bold">{data.name}</div>
            <div className="font-mono text-xs text-[#8E929B]">
              {data.content} · {data.size}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
