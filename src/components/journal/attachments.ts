import { prepareImage } from "@/lib/journal/prepareImage";
import type { AttachmentKind } from "@/lib/journal/labels";

export interface Attachment {
  id: string;
  kind: AttachmentKind;
  caption: string | null;
  mimeType: string;
  width: number;
  height: number;
  size: number;
  createdAt: string;
}

export const imageUrl = (accountId: string, id: string, size: "thumb" | "full" = "full") =>
  `/api/accounts/${accountId}/journal/attachments/${id}?size=${size}`;

/** Shrink a screenshot in the browser and store it in one of the trade's spots. */
export async function uploadImage(accountId: string, tradeKey: string, kind: AttachmentKind, file: Blob, caption?: string): Promise<Attachment> {
  const img = await prepareImage(file);
  const form = new FormData();
  form.set("tradeKey", tradeKey);
  form.set("kind", kind);
  if (caption?.trim()) form.set("caption", caption.trim());
  form.set("width", String(img.width));
  form.set("height", String(img.height));
  form.set("file", img.full, "image");
  form.set("thumb", img.thumb, "thumb");
  const res = await fetch(`/api/accounts/${accountId}/journal/attachments`, { method: "POST", body: form });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? "Upload failed");
  return data as Attachment;
}

/** Image files in a drop or paste, in order. */
export function imageFiles(list: DataTransfer | null): File[] {
  if (!list) return [];
  const fromItems = [...(list.items ?? [])]
    .filter((i) => i.kind === "file" && i.type.startsWith("image/"))
    .map((i) => i.getAsFile())
    .filter((f): f is File => f != null);
  return fromItems.length ? fromItems : [...(list.files ?? [])].filter((f) => f.type.startsWith("image/"));
}
