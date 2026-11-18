"use client";

import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, ExternalLink, Trash2, X } from "lucide-react";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { ATTACHMENT_LABEL, type AttachmentKind } from "@/lib/journal/labels";
import { imageUrl, type Attachment } from "./attachments";

/** Full-size view of a trade's screenshots: ←/→ to step through, caption, move to another spot, delete. */
export function ImageLightbox({
  accountId,
  images,
  openId,
  onNavigate,
  onClose,
  onChanged,
}: {
  accountId: string;
  images: Attachment[];
  openId: string;
  onNavigate: (id: string) => void;
  onClose: () => void;
  onChanged: () => void;
}) {
  const index = Math.max(0, images.findIndex((a) => a.id === openId));
  const image = images[index];
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === "INPUT" || (e.target as HTMLElement)?.tagName === "SELECT") return;
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowRight" && images.length > 1) onNavigate(images[(index + 1) % images.length].id);
      if (e.key === "ArrowLeft" && images.length > 1) onNavigate(images[(index - 1 + images.length) % images.length].id);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [images, index, onClose, onNavigate]);

  if (!image) return null;

  const patch = async (data: { caption?: string | null; kind?: AttachmentKind }) => {
    await fetch(`/api/accounts/${accountId}/journal/attachments/${image.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
    onChanged();
  };
  const remove = async () => {
    setDeleting(true);
    await fetch(`/api/accounts/${accountId}/journal/attachments/${image.id}`, { method: "DELETE" });
    setDeleting(false);
    setConfirming(false);
    if (images.length > 1) onNavigate(images[(index + 1) % images.length].id);
    else onClose();
    onChanged();
  };

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black/85 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label="Screenshot">
      <div className="flex items-center justify-between gap-3 px-4 py-3 text-sm text-white">
        <div className="flex min-w-0 items-center gap-3">
          <select
            value={image.kind}
            onChange={(e) => patch({ kind: e.target.value as AttachmentKind })}
            className="rounded-md border border-white/20 bg-white/10 px-2 py-1 text-xs"
            aria-label="Spot"
          >
            {(Object.keys(ATTACHMENT_LABEL) as AttachmentKind[]).map((k) => (
              <option key={k} value={k} className="text-black">
                {ATTACHMENT_LABEL[k]}
              </option>
            ))}
          </select>
          <input
            key={image.id} // a fresh field per image
            defaultValue={image.caption ?? ""}
            onBlur={(e) => e.target.value.trim() !== (image.caption ?? "") && patch({ caption: e.target.value.trim() || null })}
            onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
            placeholder="Add a caption…"
            className="min-w-0 flex-1 rounded-md border border-white/20 bg-white/10 px-2 py-1 text-xs placeholder:text-white/50 sm:w-72"
          />
          <span className="hidden text-xs text-white/60 sm:inline">
            {index + 1} / {images.length} · {new Date(image.createdAt).toLocaleString()}
          </span>
        </div>
        <div className="flex items-center gap-1">
          <a href={imageUrl(accountId, image.id)} target="_blank" rel="noreferrer" className="rounded-md p-2 hover:bg-white/10" aria-label="Open original">
            <ExternalLink className="h-4 w-4" />
          </a>
          <button type="button" onClick={() => setConfirming(true)} className="rounded-md p-2 hover:bg-white/10" aria-label="Delete screenshot">
            <Trash2 className="h-4 w-4" />
          </button>
          <button type="button" onClick={onClose} className="rounded-md p-2 hover:bg-white/10" aria-label="Close">
            <X className="h-5 w-5" />
          </button>
        </div>
      </div>

      <div className="relative flex min-h-0 flex-1 items-center justify-center px-4 pb-4" onClick={onClose}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={imageUrl(accountId, image.id)}
          alt={image.caption ?? ATTACHMENT_LABEL[image.kind]}
          className="max-h-full max-w-full rounded-lg object-contain shadow-2xl"
          onClick={(e) => e.stopPropagation()}
        />
        {images.length > 1 && (
          <>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onNavigate(images[(index - 1 + images.length) % images.length].id);
              }}
              className="absolute left-4 rounded-full bg-white/10 p-2 text-white hover:bg-white/20"
              aria-label="Previous"
            >
              <ChevronLeft className="h-6 w-6" />
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onNavigate(images[(index + 1) % images.length].id);
              }}
              className="absolute right-4 rounded-full bg-white/10 p-2 text-white hover:bg-white/20"
              aria-label="Next"
            >
              <ChevronRight className="h-6 w-6" />
            </button>
          </>
        )}
      </div>

      <ConfirmDialog open={confirming} title="Delete this screenshot?" loading={deleting} onConfirm={remove} onCancel={() => setConfirming(false)}>
        It will be removed from this trade for good.
      </ConfirmDialog>
    </div>
  );
}
