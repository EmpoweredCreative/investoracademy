/** Limits for journal screenshots, shared by the browser resize and the upload route. */
export const ACCEPTED_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
export const MAX_SOURCE_BYTES = 20 * 1024 * 1024; // what we'll try to decode in the browser
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // stored full image, after resize
export const MAX_THUMB_BYTES = 400 * 1024;

export type ImageType = "image/webp" | "image/png" | "image/jpeg" | "image/gif";

/** The image type from a file's first bytes, so a renamed file can't pass as an image. */
export function sniffImageType(b: Uint8Array): ImageType | null {
  const ascii = (from: number, to: number) => String.fromCharCode(...b.subarray(from, to));
  if (b.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  if (b.length >= 8 && b[0] === 0x89 && ascii(1, 4) === "PNG") return "image/png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 6 && (ascii(0, 6) === "GIF87a" || ascii(0, 6) === "GIF89a")) return "image/gif";
  return null;
}
