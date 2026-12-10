export interface DetectedColorBox {
  x: number;
  y: number;
  w: number;
  h: number;
  pixelCount: number;
}

export interface ColorScanOptions {
  /** Minimum matched pixels required to treat a detection as a valid box (filters 1–3px noise). */
  minPixels?: number;
  /**
   * Optional per-channel tolerance (L∞ distance) used ONLY for targets that had zero exact-RGB
   * hits (e.g. if a renderer rounds 8-bit PDF colors by ±1). Only applied when all marker colors
   * are separated by strictly more than `2 * tolerance`.
   */
  tolerance?: number;
}

interface RawBounds {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  n: number;
}

export function parseHexRgb(hex: string): number {
  const clean = hex.trim().replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) {
    throw new Error(`Invalid 6-digit hex color: ${hex}`);
  }
  return Number.parseInt(clean, 16);
}

/**
 * Scans an RGBA pixel buffer (e.g. from `CanvasRenderingContext2D.getImageData`) for pixels
 * matching each target's unique marker hex color and returns per-target bounding boxes.
 */
export function scanImageDataForColorBoxes(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  colorMap: Record<string, string>,
  options: ColorScanOptions = {},
): Record<string, DetectedColorBox> {
  const minPixels = options.minPixels ?? 4;
  const tolerance = options.tolerance ?? 1;

  const entries = Object.entries(colorMap);
  if (!entries.length || width <= 0 || height <= 0) return {};

  const exactLookup = new Map<number, string>();
  const parsedEntries: Array<{ id: string; rgb: number; r: number; g: number; b: number }> = [];
  for (const [id, hex] of entries) {
    const rgb = parseHexRgb(hex);
    exactLookup.set(rgb, id);
    parsedEntries.push({
      id,
      rgb,
      r: (rgb >> 16) & 0xff,
      g: (rgb >> 8) & 0xff,
      b: rgb & 0xff,
    });
  }

  const rawBoxes: Record<string, RawBounds> = {};
  const record = (id: string, x: number, y: number) => {
    const existing = rawBoxes[id];
    if (!existing) {
      rawBoxes[id] = { x0: x, y0: y, x1: x, y1: y, n: 1 };
    } else {
      if (x < existing.x0) existing.x0 = x;
      if (x > existing.x1) existing.x1 = x;
      if (y < existing.y0) existing.y0 = y;
      if (y > existing.y1) existing.y1 = y;
      existing.n += 1;
    }
  };

  // Pass 1: O(1) exact RGB lookup
  for (let y = 0; y < height; y += 1) {
    const rowOffset = y * width * 4;
    for (let x = 0; x < width; x += 1) {
      const idx = rowOffset + x * 4;
      const key = (rgba[idx] << 16) | (rgba[idx + 1] << 8) | rgba[idx + 2];
      const id = exactLookup.get(key);
      if (id !== undefined) record(id, x, y);
    }
  }

  // Pass 2 (only if any target had fewer than minPixels exact hits and tolerance > 0):
  // verify pairwise color separation > 2 * tolerance so fuzzy matching stays collision-free.
  if (tolerance > 0) {
    const missing = parsedEntries.filter((e) => (rawBoxes[e.id]?.n ?? 0) < minPixels);
    if (missing.length > 0 && isPaletteSeparated(parsedEntries, tolerance * 2 + 1)) {
      const fuzzyLookup = new Map<number, string>();
      for (const item of missing) {
        for (let dr = -tolerance; dr <= tolerance; dr += 1) {
          const r = item.r + dr;
          if (r < 0 || r > 255) continue;
          for (let dg = -tolerance; dg <= tolerance; dg += 1) {
            const g = item.g + dg;
            if (g < 0 || g > 255) continue;
            for (let db = -tolerance; db <= tolerance; db += 1) {
              const b = item.b + db;
              if (b < 0 || b > 255) continue;
              const key = (r << 16) | (g << 8) | b;
              if (!exactLookup.has(key)) fuzzyLookup.set(key, item.id);
            }
          }
        }
      }
      if (fuzzyLookup.size > 0) {
        for (let y = 0; y < height; y += 1) {
          const rowOffset = y * width * 4;
          for (let x = 0; x < width; x += 1) {
            const idx = rowOffset + x * 4;
            const key = (rgba[idx] << 16) | (rgba[idx + 1] << 8) | rgba[idx + 2];
            const id = fuzzyLookup.get(key);
            if (id !== undefined) record(id, x, y);
          }
        }
      }
    }
  }

  const result: Record<string, DetectedColorBox> = {};
  for (const [id, b] of Object.entries(rawBoxes)) {
    if (b.n < minPixels) continue;
    result[id] = {
      x: b.x0,
      y: b.y0,
      w: b.x1 - b.x0 + 1,
      h: b.y1 - b.y0 + 1,
      pixelCount: b.n,
    };
  }
  return result;
}

function isPaletteSeparated(
  entries: Array<{ r: number; g: number; b: number }>,
  minDistance: number,
): boolean {
  for (let i = 0; i < entries.length; i += 1) {
    const a = entries[i];
    for (let j = i + 1; j < entries.length; j += 1) {
      const b = entries[j];
      const dist = Math.max(Math.abs(a.r - b.r), Math.abs(a.g - b.g), Math.abs(a.b - b.b));
      if (dist < minDistance) return false;
    }
  }
  return true;
}
