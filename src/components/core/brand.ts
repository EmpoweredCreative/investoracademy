"use client";

import { useEffect, useRef, useState } from "react";

export interface Brand {
  logo: string | null;
  /** The logo's main hue and saturation; null until read, or when there's no logo. */
  hue: number | null;
  sat: number | null;
  /** The logo sits on its own solid background (a square tile), not a transparent one. */
  boxed: boolean;
}

const cache = new Map<string, Brand>();
const NONE: Brand = { logo: null, hue: null, sat: null, boxed: false };

/** Opaque corners mean the logo comes on a solid tile. */
function isBoxed(data: Uint8ClampedArray, size: number) {
  const alpha = (x: number, y: number) => data[(y * size + x) * 4 + 3];
  const e = size - 2;
  return [alpha(1, 1), alpha(e, 1), alpha(1, e), alpha(e, e)].filter((a) => a > 200).length >= 3;
}

/**
 * The logo's dominant color: the most common hue among its colored pixels
 * (white, black and grays don't count), weighted by saturation.
 */
function readLogo(img: HTMLImageElement): { hue: number; sat: number; boxed: boolean } | { hue: null; sat: null; boxed: boolean } {
  const size = 48;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return { hue: null, sat: null, boxed: false };
  ctx.drawImage(img, 0, 0, size, size);
  const { data } = ctx.getImageData(0, 0, size, size);
  const boxed = isBoxed(data, size);
  const bins = new Array<number>(36).fill(0);
  const sats = new Array<number>(36).fill(0);
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 128) continue;
    const r = data[i] / 255, g = data[i + 1] / 255, b = data[i + 2] / 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    const l = (max + min) / 2;
    const d = max - min;
    if (d < 0.08 || l < 0.12 || l > 0.92) continue;
    const s = d / (1 - Math.abs(2 * l - 1));
    if (s < 0.25) continue;
    let h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h = (h * 60 + 360) % 360;
    const bin = Math.floor(h / 10);
    bins[bin] += s;
    sats[bin] += s * s;
  }
  const best = bins.indexOf(Math.max(...bins));
  if (bins[best] === 0) return { hue: null, sat: null, boxed };
  return { hue: best * 10 + 5, sat: Math.round(Math.min(85, Math.max(45, (sats[best] / bins[best]) * 100))), boxed };
}

/** A company's logo and brand hue, read once per symbol. */
export function useBrand(symbol: string): Brand {
  const [brand, setBrand] = useState<Brand>(() => cache.get(symbol) ?? NONE);
  useEffect(() => {
    if (cache.has(symbol)) return;
    let live = true;
    const src = `/api/market/logo/${encodeURIComponent(symbol)}`;
    const img = new Image();
    img.onload = () => {
      const found: Brand = { logo: src, ...readLogo(img) };
      cache.set(symbol, found);
      if (live) setBrand(found);
    };
    img.onerror = () => {
      cache.set(symbol, NONE);
      if (live) setBrand(NONE);
    };
    img.src = src;
    return () => {
      live = false;
    };
  }, [symbol]);
  return brand;
}

/** Counts up to a value on first show (instantly when motion is reduced). */
export function useCountUp(value: number, ms = 700): number {
  const [still] = useState(() => typeof window === "undefined" || window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  const [shown, setShown] = useState(still ? value : 0);
  // What's on screen right now, so a new value counts on from there (and a re-run effect resumes).
  const current = useRef(still ? value : 0);
  useEffect(() => {
    const from = current.current;
    if (from === value) return;
    let raf = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / ms);
      const eased = 1 - Math.pow(1 - t, 3);
      current.current = from + (value - from) * eased;
      setShown(current.current);
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value, ms]);
  return still ? value : shown;
}
