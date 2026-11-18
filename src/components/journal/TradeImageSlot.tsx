"use client";

import { useRef, useState, type ReactNode } from "react";
import { ImagePlus, Loader2, Plus } from "lucide-react";
import { ATTACHMENT_LABEL, type AttachmentKind } from "@/lib/journal/labels";
import { imageFiles, imageUrl, type Attachment } from "./attachments";

/**
 * One spot on the trade page (order entry, chart at entry, chart at exit, other).
 * Empty: a drop zone that takes a dragged file, a picked file, or ⌘V when it's
 * the paste target. Filled: the image itself, with any extras as a strip below.
 */
export function TradeImageSlot({
  accountId,
  kind,
  icon,
  images,
  hint,
  highlight = false,
  compact = false,
  pasteTarget,
  uploading,
  error,
  onFiles,
  onTarget,
  onOpen,
}: {
  accountId: string;
  kind: AttachmentKind;
  icon: ReactNode;
  images: Attachment[];
  hint: string;
  /** Draw attention to an empty spot (a closed trade with no exit chart). */
  highlight?: boolean;
  /** A slim strip instead of a big spot (Other screenshots). */
  compact?: boolean;
  pasteTarget: boolean;
  uploading: number;
  error: string | null;
  onFiles: (kind: AttachmentKind, files: File[]) => void;
  onTarget: (kind: AttachmentKind) => void;
  onOpen: (id: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const main = compact ? undefined : images[0];
  const rest = compact ? images : images.slice(1);
  const pick = () => input.current?.click();

  const dropProps = {
    onDragOver: (e: React.DragEvent) => {
      e.preventDefault();
      setDragging(true);
    },
    onDragLeave: () => setDragging(false),
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      setDragging(false);
      const files = imageFiles(e.dataTransfer);
      if (files.length) onFiles(kind, files);
    },
  };

  const ring = dragging
    ? "border-accent bg-accent/5"
    : highlight
      ? "border-warning bg-warning/5"
      : pasteTarget
        ? "border-accent/50"
        : "border-border";

  return (
    <section
      className="flex min-w-0 flex-col gap-2"
      onPointerEnter={() => onTarget(kind)}
      onFocus={() => onTarget(kind)}
      aria-label={ATTACHMENT_LABEL[kind]}
    >
      <header className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-sm font-semibold">
          {icon}
          {ATTACHMENT_LABEL[kind]}
          {images.length > 1 && <span className="text-xs font-normal text-muted">({images.length})</span>}
        </h3>
        {(main || compact) && (
          <button type="button" onClick={pick} className="flex items-center gap-1 text-xs text-muted hover:text-foreground">
            <Plus className="h-3.5 w-3.5" /> Add
          </button>
        )}
      </header>

      <input
        ref={input}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        multiple
        hidden
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = "";
          if (files.length) onFiles(kind, files);
        }}
      />

      {main ? (
        <button
          type="button"
          onClick={() => onOpen(main.id)}
          {...dropProps}
          className={`group relative overflow-hidden rounded-xl border bg-background transition-colors ${ring}`}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={imageUrl(accountId, main.id)}
            alt={main.caption ?? ATTACHMENT_LABEL[kind]}
            width={main.width || undefined}
            height={main.height || undefined}
            className="h-56 w-full object-contain transition-transform duration-300 group-hover:scale-[1.02]"
          />
          {main.caption && (
            <span className="absolute inset-x-0 bottom-0 truncate bg-card/90 px-2 py-1 text-left text-xs">{main.caption}</span>
          )}
        </button>
      ) : !compact ? (
        <button
          type="button"
          onClick={pick}
          {...dropProps}
          className={`flex h-56 flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed px-4 text-center transition-colors hover:border-accent/60 ${ring}`}
        >
          {uploading ? <Loader2 className="h-6 w-6 animate-spin text-accent" /> : <ImagePlus className={`h-6 w-6 ${highlight ? "text-warning" : "text-muted"}`} />}
          <span className={`text-sm font-medium ${highlight ? "text-warning" : ""}`}>{uploading ? "Uploading…" : hint}</span>
          <span className="text-xs text-muted">Drop, paste ⌘V{pasteTarget ? " here" : ""}, or click to upload</span>
        </button>
      ) : null}

      {(rest.length > 0 || compact) && (
        <div {...dropProps} className={`flex min-h-16 flex-wrap gap-2 rounded-xl ${compact ? `border-2 border-dashed p-2 ${ring}` : ""}`}>
          {rest.map((a) => (
            <button
              key={a.id}
              type="button"
              onClick={() => onOpen(a.id)}
              className="overflow-hidden rounded-lg border border-border bg-background hover:border-accent/60"
              title={a.caption ?? undefined}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={imageUrl(accountId, a.id, "thumb")} alt={a.caption ?? ATTACHMENT_LABEL[kind]} className="h-16 w-24 object-cover" />
            </button>
          ))}
          {compact && (
            <button type="button" onClick={pick} className="flex h-16 flex-1 items-center justify-center gap-2 text-xs text-muted hover:text-foreground">
              {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <ImagePlus className="h-4 w-4" />}
              {uploading ? "Uploading…" : `${hint} · drop, paste or click`}
            </button>
          )}
        </div>
      )}

      {main && uploading > 0 && (
        <p className="flex items-center gap-1.5 text-xs text-muted">
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> Uploading {uploading}…
        </p>
      )}
      {error && <p className="text-xs text-danger">{error}</p>}
    </section>
  );
}
