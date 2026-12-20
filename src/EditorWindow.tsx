import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { CropEditor } from "@/components/CropEditor";
import { AddBgEditor } from "@/components/AddBgEditor";
import { AnnotateEditor } from "@/components/AnnotateEditor";
import { VideoCompressEditor, type VideoMeta } from "@/components/VideoCompressEditor";
import { VideoTrimEditor } from "@/components/VideoTrimEditor";
import { AudioStudio, type AudioMeta } from "@/components/AudioStudio";
import { PdfStudio, type PdfMeta } from "@/components/PdfStudio";
import { QuickStudio } from "@/components/QuickStudio";
import { DownloadStudio } from "@/components/DownloadStudio";
import { sfx } from "@/lib/sfx";

type EditorMode =
  | "crop"
  | "add-bg"
  | "annotate"
  | "vid-compress"
  | "vid-trim"
  | "aud-compress"
  | "aud-trim"
  | "pdf-sign"
  | "pdf-organize"
  | "pdf-lock"
  | "quick-clip"
  | "quick-clean"
  | "web-download"
  | "web-download-gif";

interface EditorPayload {
  mode: EditorMode;
  path: string;
}

/** Floating editor window for Photo, Video, Audio & PDF studios. */
export default function EditorWindow() {
  const [payload, setPayload] = useState<EditorPayload | null>(null);
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [videoMeta, setVideoMeta] = useState<VideoMeta | null>(null);
  const [audioMeta, setAudioMeta] = useState<AudioMeta | null>(null);
  const [pdfMeta, setPdfMeta] = useState<PdfMeta | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const u = listen<EditorPayload>("editor:open", async (e) => {
      setPayload(e.payload);
      setImageUrl(null);
      setVideoMeta(null);
      setAudioMeta(null);
      setPdfMeta(null);
      setError(null);
      sfx.open();
      try {
        if (
          e.payload.mode === "quick-clip" ||
          e.payload.mode === "quick-clean" ||
          e.payload.mode === "web-download" ||
          e.payload.mode === "web-download-gif"
        ) {
          return;
        }
        if (e.payload.mode === "vid-compress" || e.payload.mode === "vid-trim") {
          const meta = await invoke<VideoMeta>("probe_video", { path: e.payload.path });
          setVideoMeta(meta);
        } else if (e.payload.mode === "aud-compress" || e.payload.mode === "aud-trim") {
          const meta = await invoke<AudioMeta>("probe_audio", { path: e.payload.path });
          setAudioMeta(meta);
        } else if (
          e.payload.mode === "pdf-sign" ||
          e.payload.mode === "pdf-organize" ||
          e.payload.mode === "pdf-lock"
        ) {
          const meta = await invoke<PdfMeta>("probe_pdf", { path: e.payload.path });
          setPdfMeta(meta);
        } else {
          const url = await invoke<string>("read_image_data_url", { path: e.payload.path });
          setImageUrl(url);
        }
      } catch (err) {
        setError(String(err));
      }
    });
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") invoke("close_editor");
    };
    window.addEventListener("keydown", onKey);
    return () => {
      u.then((f) => f());
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  const close = () => {
    sfx.close();
    invoke("close_editor");
  };

  if (error) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 bg-[#141517] p-6 text-[#F6F7F9]">
        <p className="text-sm text-[#FF6B5E]">{error}</p>
        <button onClick={close} className="rounded-full bg-[#D7FF66] px-4 py-1.5 text-sm font-bold text-[#111214]">
          Close
        </button>
      </div>
    );
  }

  if (!payload) {
    return (
      <div className="flex h-full items-center justify-center bg-[#141517] text-sm text-[#8E929B]">
        Loading…
      </div>
    );
  }

  if (payload.mode === "quick-clip" || payload.mode === "quick-clean") {
    return <QuickStudio mode={payload.mode} onClose={close} />;
  }

  if (payload.mode === "web-download" || payload.mode === "web-download-gif") {
    return (
      <DownloadStudio
        initialUrl={payload.path}
        initialMode={payload.mode === "web-download-gif" ? "gif" : "video"}
        onClose={close}
      />
    );
  }

  if (payload.mode === "vid-compress" || payload.mode === "vid-trim") {
    if (!videoMeta) {
      return (
        <div className="flex h-full items-center justify-center bg-[#141517] text-sm text-[#8E929B]">
          Inspecting video…
        </div>
      );
    }
    return payload.mode === "vid-compress" ? (
      <VideoCompressEditor sourcePath={payload.path} meta={videoMeta} onClose={close} />
    ) : (
      <VideoTrimEditor sourcePath={payload.path} meta={videoMeta} onClose={close} />
    );
  }

  if (payload.mode === "aud-compress" || payload.mode === "aud-trim") {
    if (!audioMeta) {
      return (
        <div className="flex h-full items-center justify-center bg-[#141517] text-sm text-[#8E929B]">
          Analyzing audio waveform…
        </div>
      );
    }
    return <AudioStudio mode={payload.mode} sourcePath={payload.path} meta={audioMeta} onClose={close} />;
  }

  if (payload.mode === "pdf-sign" || payload.mode === "pdf-organize" || payload.mode === "pdf-lock") {
    if (!pdfMeta) {
      return (
        <div className="flex h-full items-center justify-center bg-[#141517] text-sm text-[#8E929B]">
          Reading PDF pages…
        </div>
      );
    }
    return <PdfStudio mode={payload.mode} sourcePath={payload.path} meta={pdfMeta} onClose={close} />;
  }

  if (!imageUrl) {
    return (
      <div className="flex h-full items-center justify-center bg-[#141517] text-sm text-[#8E929B]">
        Loading image…
      </div>
    );
  }

  return payload.mode === "crop" ? (
    <CropEditor sourcePath={payload.path} imageUrl={imageUrl} onClose={close} />
  ) : payload.mode === "annotate" ? (
    <AnnotateEditor sourcePath={payload.path} imageUrl={imageUrl} onClose={close} />
  ) : (
    <AddBgEditor sourcePath={payload.path} imageUrl={imageUrl} onClose={close} />
  );
}
