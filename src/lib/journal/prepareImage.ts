import { ACCEPTED_IMAGE_TYPES, MAX_IMAGE_BYTES, MAX_SOURCE_BYTES } from "./images";

const FULL_EDGE = 2400; // keeps TradingView text crisp on a retina screen
const THUMB_EDGE = 480;

export interface PreparedImage {
  full: Blob;
  thumb: Blob;
  width: number;
  height: number;
}

/**
 * Shrink a screenshot in the browser before upload: WebP (JPEG where the browser
 * can't encode WebP), longest edge capped, plus a small thumbnail. A 2 MB
 * TradingView PNG typically lands around 200–400 KB.
 */
export async function prepareImage(file: Blob): Promise<PreparedImage> {
  if (!ACCEPTED_IMAGE_TYPES.includes(file.type)) throw new Error("Use a PNG, JPEG, WebP or GIF image.");
  if (file.size > MAX_SOURCE_BYTES) throw new Error("That image is over 20 MB.");
  const bitmap = await createImageBitmap(file);
  try {
    const full = await encode(bitmap, FULL_EDGE, 0.85);
    if (full.blob.size > MAX_IMAGE_BYTES) throw new Error("That image is too large even after shrinking it.");
    const thumb = await encode(bitmap, THUMB_EDGE, 0.75);
    return { full: full.blob, thumb: thumb.blob, width: full.width, height: full.height };
  } finally {
    bitmap.close();
  }
}

async function encode(bitmap: ImageBitmap, maxEdge: number, quality: number) {
  const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
  const width = Math.round(bitmap.width * scale);
  const height = Math.round(bitmap.height * scale);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("This browser can't process images.");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bitmap, 0, 0, width, height);
  const toBlob = (type: string) => new Promise<Blob | null>((res) => canvas.toBlob(res, type, quality));
  // Older Safari silently returns PNG when asked for WebP; JPEG is the smaller fallback.
  let blob = await toBlob("image/webp");
  if (!blob || blob.type !== "image/webp") blob = await toBlob("image/jpeg");
  if (!blob) throw new Error("Couldn't process that image.");
  return { blob, width, height };
}
