import { classifyOfficeError, type EditorState } from "./officeEditorHelpers.ts";

export function editorError(reason: unknown, language: "ko" | "en") {
  switch (classifyOfficeError(reason)) {
    case "abort":
      return language === "en"
        ? "Preparation was cancelled. Press Try again to restart."
        : "준비를 취소했습니다. 다시 준비하려면 다시 시도를 눌러 주세요.";
    case "insecure-context":
      return language === "en"
        ? "The editor cannot be started in this environment. A secure connection (HTTPS or localhost) is required."
        : "현재 접속 환경에서는 편집기를 실행할 수 없습니다. 신뢰 가능한 HTTPS 환경이나 로컬 접속이 필요합니다.";
    case "isolation-required":
      return language === "en"
        ? "The office editor cannot start under the current browser security settings. Refresh the page in a recent version of Chrome, Edge, or Safari and try again."
        : "현재 브라우저 보안 설정에서는 오피스 편집기를 열 수 없습니다. 최신 Chrome·Edge·Safari에서 새로고침해 다시 시도해 주세요.";
    case "cache-unavailable":
      return language === "en"
        ? "Browser storage is unavailable. Allow site storage and retry."
        : "브라우저 저장 공간을 사용할 수 없습니다. 사이트 저장을 허용한 뒤 다시 시도해 주세요.";
    case "asset-download-failed":
      return language === "en"
        ? "Required editor files could not be downloaded. Check the connection and available storage, then retry."
        : "필요한 편집기 파일을 내려받지 못했습니다. 인터넷 연결과 저장 공간을 확인한 뒤 다시 시도해 주세요.";
    case "office-operation-timeout":
      return language === "en"
        ? "Preparation took longer than expected. Keep this tab open and try again."
        : "준비 시간이 예상보다 길어 중단했습니다. 이 탭을 유지한 채 다시 시도해 주세요.";
    case "office-encrypted":
      return language === "en"
        ? "Password-protected documents cannot be opened directly. Remove the password in the original app and try again with an unlocked copy."
        : "암호가 걸린 문서는 직접 열 수 없습니다. 원래 프로그램에서 암호를 해제한 사본으로 다시 시도해 주세요.";
    case "save-failed":
      return language === "en"
        ? "The changes could not be saved. Keep this page open and try again."
        : "변경 내용을 저장하지 못했습니다. 현재 페이지를 닫지 말고 다시 시도해 주세요.";
    case "office-save-verification-failed":
      return language === "en"
        ? "The saved file could not be verified. Keep the current page open and try saving again."
        : "저장한 파일을 확인하지 못했습니다. 현재 페이지를 닫지 말고 다시 저장해 주세요.";
    case "pdf-failed":
      return language === "en"
        ? "Could not create the PDF. Save the file and try again."
        : "PDF를 만들지 못했습니다. 파일을 저장한 뒤 다시 시도해 주세요.";
    default:
      return language === "en"
        ? "The document could not be opened. Check that the format is supported and the file is not damaged."
        : "문서를 열지 못했습니다. 지원 형식인지, 파일이 손상되지 않았는지 확인해 주세요.";
  }
}

export function officeDropzoneHint(state: EditorState, language: "ko" | "en") {
  if (state === "idle") {
    return language === "en"
      ? "Drop or choose a file, or create a new document to start editing."
      : "파일을 놓거나 새 문서를 만들어 바로 편집을 시작하세요.";
  }
  if (state === "error") {
    return language === "en"
      ? "Please select the file again or check the error below."
      : "파일을 다시 선택하거나 아래 오류 안내를 확인해 주세요.";
  }
  if (state === "ready") {
    return language === "en"
      ? "The editor is ready. Drop or choose a file to edit."
      : "준비가 끝났습니다. 편집할 파일을 놓거나 선택하세요.";
  }
  return language === "en"
    ? "Preparing the editor. Choose a file now to open it automatically when ready."
    : "편집기를 준비하고 있습니다. 파일을 미리 선택하면 준비 후 자동으로 엽니다.";
}
