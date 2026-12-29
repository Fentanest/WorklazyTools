import type { NavigateFunction } from "react-router-dom";

import { hasAdScriptPresent } from "../../app/adEligibility";
import { navigateWithDocumentHandoff, stageDocumentHandoff } from "../../app/documentHandoff";
import { stageHandoff } from "../../app/memoryHandoff";

export const PHOTO_EDITOR_IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "webp", "psd"]);
export const PHOTO_EDITOR_IMAGE_ACCEPT = ".png,.jpg,.jpeg,.webp,.psd";
export const PHOTO_EDITOR_APP_PATH = "/tools/photo-editor/app";

export type PhotoEditorHandoffErrorCode = "unsupported" | "unavailable";

export class PhotoEditorHandoffError extends Error {
  constructor(public readonly code: PhotoEditorHandoffErrorCode) {
    super(code);
    this.name = "PhotoEditorHandoffError";
  }
}

export function isPhotoEditorImageFile(file: File): boolean {
  if (!file || typeof file.name !== "string") return false;
  return PHOTO_EDITOR_IMAGE_EXTENSIONS.has(file.name.split(".").pop()?.toLowerCase() ?? "");
}

export interface PhotoEditorHandoffOptions {
  navigate: NavigateFunction;
  source: string;
}

export async function openInPhotoEditor(
  file: File,
  appRoutePath: string,
  appDocumentUrl: string,
  options: PhotoEditorHandoffOptions,
): Promise<void> {
  if (!isPhotoEditorImageFile(file)) throw new PhotoEditorHandoffError("unsupported");
  if (hasAdScriptPresent()) {
    const destinationUrl = new URL(appDocumentUrl, window.location.href).href;
    await stageDocumentHandoff("photo-editor", destinationUrl, { file }, () => true);
    navigateWithDocumentHandoff("photo-editor", () => window.location.assign(destinationUrl));
    return;
  }
  const token = stageHandoff({
    receiverId: "photo-editor",
    entryPath: PHOTO_EDITOR_APP_PATH,
    files: [file],
    origin: "user-input",
    source: options.source,
  });
  options.navigate(appRoutePath, { state: { wlHandoff: token } });
}
