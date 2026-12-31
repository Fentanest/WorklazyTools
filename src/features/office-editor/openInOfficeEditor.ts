import type { NavigateFunction } from "react-router-dom";

import { hasAdScriptPresent } from "../../app/adEligibility";
import { navigateWithDocumentHandoff, stageDocumentHandoff } from "../../app/documentHandoff";
import { stageHandoff } from "../../app/memoryHandoff";
import { PersistentHandoffError } from "../../app/persistentHandoff";

export const OFFICE_EDITOR_APP_PATH = "/tools/office-editor/app";
export const OFFICE_EXTENSIONS = new Set([
  "docx",
  "doc",
  "odt",
  "rtf",
  "xlsx",
  "csv",
  "xls",
  "xlsb",
  "ods",
  "pptx",
  "ppt",
  "potx",
  "ppsx",
]);

export interface OfficeEditorHandoffOptions {
  navigate?: NavigateFunction;
  routePath?: string;
  source?: string;
}

let opening = false;

export async function openInOfficeEditor(
  file: File,
  appDocumentPath: string,
  options?: OfficeEditorHandoffOptions,
): Promise<void> {
  const extension = file?.name?.split(".").pop()?.toLowerCase() ?? "";
  if (opening || !OFFICE_EXTENSIONS.has(extension)) {
    throw new PersistentHandoffError("unavailable");
  }
  opening = true;
  try {
    if (hasAdScriptPresent() || !options?.navigate) {
      const destinationUrl = new URL(appDocumentPath, window.location.href).href;
      const staged = await stageDocumentHandoff("office-editor", destinationUrl, { file }, () => true);
      if (!staged) throw new PersistentHandoffError("unavailable");
      navigateWithDocumentHandoff("office-editor", () => window.location.assign(destinationUrl));
      return;
    }
    const token = stageHandoff({
      receiverId: "office-editor",
      entryPath: OFFICE_EDITOR_APP_PATH,
      files: [file],
      origin: "user-input",
      source: options.source ?? "office-editor",
    });
    options.navigate(options.routePath ?? appDocumentPath, { state: { wlHandoff: token } });
  } finally {
    opening = false;
  }
}
