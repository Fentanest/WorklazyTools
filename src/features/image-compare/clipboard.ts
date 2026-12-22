export type PasteSide = "left" | "right";
export type ClipboardReadFailure = "unsupported" | "denied" | "empty";
export type ClipboardReadResult = { ok: true; file: File } | { ok: false; reason: ClipboardReadFailure };

const IMAGE_MIME_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};

export function resolvePasteTarget(params: {
  hasLeft: boolean;
  hasRight: boolean;
  activeTarget: PasteSide;
}): PasteSide {
  if (!params.hasLeft) return "left";
  if (!params.hasRight) return "right";
  return params.activeTarget;
}

function namedImageFile(source: Blob, mime: string, side: PasteSide, prefix: string): File {
  const ext = IMAGE_MIME_EXT[mime] ?? "png";
  const timestamp = Date.now();
  return new File([source], `${prefix}-${side}-${timestamp}.${ext}`, { type: mime, lastModified: timestamp });
}

export function extractClipboardImage(
  clipboardData: DataTransfer | null | undefined,
  side: PasteSide,
  prefix: string,
): File | null {
  if (!clipboardData) return null;
  const items = clipboardData.items;
  if (items && typeof items.length === "number") {
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      if (item.kind !== "file" || !Object.hasOwn(IMAGE_MIME_EXT, item.type)) continue;
      const file = item.getAsFile();
      if (file) return namedImageFile(file, item.type, side, prefix);
    }
  }
  const files = clipboardData.files;
  if (files && typeof files.length === "number") {
    for (let i = 0; i < files.length; i += 1) {
      const file = files[i];
      if (file && Object.hasOwn(IMAGE_MIME_EXT, file.type)) {
        return namedImageFile(file, file.type, side, prefix);
      }
    }
  }
  return null;
}

export async function readClipboardImageFromNavigator(
  side: PasteSide,
  prefix: string,
): Promise<ClipboardReadResult> {
  if (typeof navigator === "undefined" || typeof navigator.clipboard?.read !== "function") {
    return { ok: false, reason: "unsupported" };
  }
  let items: ClipboardItem[];
  try {
    items = await navigator.clipboard.read();
  } catch (error) {
    if (error instanceof DOMException && error.name === "NotFoundError") return { ok: false, reason: "empty" };
    return { ok: false, reason: "denied" };
  }
  for (const item of items) {
    for (const mime of Object.keys(IMAGE_MIME_EXT)) {
      if (!item.types.includes(mime)) continue;
      try {
        const blob = await item.getType(mime);
        return { ok: true, file: namedImageFile(blob, mime, side, prefix) };
      } catch (error) {
        if (error instanceof DOMException && error.name === "NotFoundError") continue;
        return { ok: false, reason: "denied" };
      }
    }
  }
  return { ok: false, reason: "empty" };
}
