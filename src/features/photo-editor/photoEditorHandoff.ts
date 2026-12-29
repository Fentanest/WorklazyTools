export const PHOTO_EDITOR_IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "webp", "gif", "bmp"]);
export const PHOTO_EDITOR_IMAGE_ACCEPT = ".png,.jpg,.jpeg,.webp,.gif,.bmp";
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

let pendingFile: File | undefined;

export function stagePhotoEditorHandoff(file: File): void {
  pendingFile = file;
}

export async function takePhotoEditorHandoff(): Promise<File | undefined> {
  const file = pendingFile;
  pendingFile = undefined;
  return file;
}

export async function openInPhotoEditor(
  file: File,
  appDocumentPath: string,
  navigate: (href: string) => void = (href) => window.location.assign(href),
): Promise<void> {
  if (!isPhotoEditorImageFile(file)) throw new PhotoEditorHandoffError("unsupported");
  stagePhotoEditorHandoff(file);
  navigate(appDocumentPath);
}
