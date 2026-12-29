export type PhotoEditorLanguage = "ko" | "en";

export const PHOTO_EDITOR_NAME: Record<PhotoEditorLanguage, string> = {
  ko: "레이어 사진 편집기 (베타)",
  en: "Layered Photo Editor (Beta)",
};

export const PHOTO_EDITOR_PROVIDER: Record<PhotoEditorLanguage, string> = {
  ko: "PhotoCraft 기반",
  en: "Powered by PhotoCraft",
};

export const PHOTO_EDITOR_DOWNLOAD_MB = 45;

export type PhotoEditorNoticeId = "beta" | "download" | "no-autosave" | "local-only" | "desktop" | "screen-reader";

export interface PhotoEditorNoticeCopy {
  id: PhotoEditorNoticeId;
  ko: string;
  en: string;
}

export const PHOTO_EDITOR_NOTICES: readonly PhotoEditorNoticeCopy[] = [
  {
    id: "beta",
    ko: "베타 단계 기능입니다. 편집 결과와 동작이 예고 없이 바뀔 수 있습니다.",
    en: "This feature is in beta. Editing results and behavior may change without notice.",
  },
  {
    id: "download",
    ko: "첫 실행 시 약 45 MB의 편집 파일을 내려받습니다. 다음 실행부터는 브라우저에 저장된 파일을 재사용합니다.",
    en: "The first run downloads about 45 MB of editor files. Later visits reuse the files saved in your browser.",
  },
  {
    id: "no-autosave",
    ko: "자동 저장이 없습니다. 작업 중 탭을 닫으면 편집 내용이 사라지므로 직접 파일로 내보내야 합니다.",
    en: "There is no autosave. Closing the tab while editing loses your work, so you must export it to a file yourself.",
  },
  {
    id: "local-only",
    ko: "모든 처리는 100% 브라우저 안에서 이루어지며 파일을 서버로 업로드하지 않습니다.",
    en: "Everything is processed 100% inside your browser. Files are never uploaded to a server.",
  },
  {
    id: "desktop",
    ko: "큰 화면과 마우스·키보드가 있는 PC에서 가장 편하게 사용할 수 있습니다. 모바일·태블릿에서는 데이터 부담(약 45 MB)을 줄이기 위해 가벼운 이미지 편집기를 먼저 권해 드립니다.",
    en: "Best experienced on a desktop with a larger screen, mouse, and keyboard. On phones and tablets, we recommend starting with the lighter quick image editor to avoid a ~45 MB download.",
  },
  {
    id: "screen-reader",
    ko: "스크린리더를 지원하지 않습니다. 화면 읽기가 필요하면 빠른 이미지 편집 도구를 사용하세요.",
    en: "Screen readers are not supported. If you need screen reading, use the quick image editor.",
  },
];

export interface PhotoEditorMessages {
  title: string;
  provider: string;
  eyebrow: string;
  description: string;
  noticesTitle: string;
  notices: Array<{ id: PhotoEditorNoticeId; text: string }>;
  quickEditorLink: string;
  startTitle: string;
  startDescription: string;
  openApp: string;
  dropHint: string;
  fileTypeHint: string;
  unsupportedFile: string;
  handoffError: string;
  backToOverview: string;
  statusLabel: string;
  statusLoading: string;
  statusReady: string;
  statusError: string;
  statusCancelled: string;
  elapsed: (seconds: number) => string;
  cancel: string;
  retry: string;
  reopen: string;
  reinject: string;
  reinjectPending: string;
  downloadHandoff: string;
  fileInjected: string;
  injectFailed: string;
  navigationRecovered: string;
  bootDownloadError: string;
  bootStoppedError: string;
  iframeTitle: string;
  languageHint: string;
  mobileGateTitle: string;
  mobileGateDescription: string;
  mobileQuickLink: string;
  mobileProceed: string;
  cancelledTitle: string;
  cancelledDescription: string;
  downloadReadyLabel: string;
  storageBlocked: string;
  storageError: string;
  storageCleared: string;
}

export function photoEditorMessages(language: PhotoEditorLanguage): PhotoEditorMessages {
  const ko = language === "ko";
  return {
    title: PHOTO_EDITOR_NAME[language],
    provider: PHOTO_EDITOR_PROVIDER[language],
    eyebrow: "IMAGE TOOL",
    description: ko
      ? "레이어와 마스크, 문자, 필터를 갖춘 사진 편집 화면에서 이미지를 편집하고 직접 파일로 내보내세요."
      : "Edit images with layers, masks, text, and filters in a photo editor workspace, then export directly to a file.",
    noticesTitle: ko ? "사용 전에 확인하세요" : "Before you start",
    notices: PHOTO_EDITOR_NOTICES.map((notice) => ({ id: notice.id, text: notice[language] })),
    quickEditorLink: ko ? "빠른 이미지 편집으로 이동" : "Open quick image editor",
    startTitle: ko ? "레이어 사진 편집기 열기" : "Open the layered photo editor",
    startDescription: ko
      ? "편집 화면은 별도 작업 공간에서 열립니다. 이미지 파일 한 개를 올려 두면 준비가 끝난 뒤 바로 열립니다."
      : "The editor opens in a dedicated workspace. Drop one image file to open it automatically as soon as the editor is ready.",
    openApp: ko ? "편집 화면 열기" : "Open editor workspace",
    dropHint: ko ? "이미지 파일 한 개를 놓거나 선택하세요." : "Drop or choose one image file.",
    fileTypeHint: ko ? "PNG · JPG · WEBP · PSD · 한 파일" : "PNG · JPG · WEBP · PSD · one file",
    unsupportedFile: ko
      ? "PNG, JPG, WEBP 또는 PSD 이미지 파일 한 개를 선택해 주세요."
      : "Choose one PNG, JPG, WEBP, or PSD image file.",
    handoffError: ko
      ? "선택한 이미지를 편집 화면으로 넘기지 못했습니다. 다시 시도해 주세요."
      : "The selected image could not be passed to the editor. Please try again.",
    backToOverview: ko ? "소개로 돌아가기" : "Back to overview",
    statusLabel: ko ? "편집기 상태" : "Editor status",
    statusLoading: ko ? "편집기 준비 중" : "Preparing editor",
    statusReady: ko ? "편집기 준비됨" : "Editor ready",
    statusError: ko ? "편집기 오류" : "Editor error",
    statusCancelled: ko ? "준비 취소됨" : "Preparation cancelled",
    elapsed: (seconds) => ko ? `${seconds}초 경과` : `${seconds}s elapsed`,
    cancel: ko ? "취소" : "Cancel",
    retry: ko ? "다시 시도" : "Try again",
    reopen: ko ? "다시 열기" : "Open again",
    reinject: ko ? "다시 넣기" : "Insert again",
    reinjectPending: ko
      ? "편집기가 준비되면 선택한 이미지를 자동으로 다시 엽니다."
      : "Your image will open automatically once the editor is ready.",
    downloadHandoff: ko ? "내 기기로 내려받기" : "Download to my device",
    fileInjected: ko ? "이미지를 불러왔습니다." : "Image loaded into the editor.",
    injectFailed: ko
      ? "이미지를 바로 열지 못했습니다. [다시 넣기]를 눌러 주세요."
      : "Could not open the image automatically. Press Insert again.",
    navigationRecovered: ko
      ? "다른 페이지로 이동하려 해 편집 화면을 유지했습니다."
      : "Kept you on the editor screen after an unexpected navigation.",
    bootDownloadError: ko
      ? "편집 파일을 내려받지 못했습니다. 인터넷 연결과 저장 공간을 확인한 뒤 다시 시도해 주세요."
      : "The editor files could not be downloaded. Check your connection and storage, then try again.",
    bootStoppedError: ko
      ? "편집기가 중지되었습니다. [다시 시도]를 눌러 새로 여세요. 저장하지 않은 편집 내용은 복구되지 않습니다."
      : "The editor stopped. Press Try again to reopen it. Unsaved edits in this tab cannot be recovered.",
    iframeTitle: ko ? "레이어 사진 편집기 작업 화면" : "Layered photo editor workspace",
    languageHint: ko
      ? "편집기 언어는 편집 화면의 Edit → Preferences에서 바꿀 수 있습니다."
      : "You can change the editor language in Edit → Preferences inside the editor.",
    mobileGateTitle: ko ? "모바일·터치 환경에서는 빠른 편집을 권장합니다" : "Quick editing is recommended on mobile and touch devices",
    mobileGateDescription: ko
      ? "레이어 사진 편집기는 첫 실행 시 약 45 MB를 내려받으며 큰 화면과 마우스·키보드 환경에 최적화되어 있습니다. 모바일에서는 가벼운 빠른 이미지 편집기를 이용해 보세요."
      : "The layered photo editor downloads about 45 MB on first launch and is designed for a larger screen with a mouse and keyboard. On mobile, try the lighter quick image editor first.",
    mobileQuickLink: ko ? "빠른 이미지 편집으로 가기" : "Go to quick image editor",
    mobileProceed: ko ? "그래도 레이어 편집기 열기 (약 45 MB)" : "Open layered editor anyway (about 45 MB)",
    cancelledTitle: ko ? "편집기 준비를 취소했습니다" : "Editor preparation was cancelled",
    cancelledDescription: ko
      ? "편집 파일 내려받기를 멈추고 화면을 닫았습니다. 다시 열면 준비를 처음부터 시작합니다."
      : "The editor file download was stopped and the screen was closed. Opening it again starts preparation from the beginning.",
    downloadReadyLabel: ko ? "편집 화면 준비 완료" : "Editor workspace ready",
    storageBlocked: ko
      ? "다른 탭에서 레이어 사진 편집기를 사용 중입니다. 다른 탭을 닫은 뒤 다시 시도해 주세요."
      : "The layered photo editor is open in another tab. Close the other tab and try again.",
    storageError: ko
      ? "브라우저 저장 공간을 지우지 못했습니다. 브라우저 설정에서 이 사이트의 저장 공간을 직접 지워 주세요."
      : "Browser storage could not be cleared. Clear this site's stored data in your browser settings.",
    storageCleared: ko
      ? "레이어 사진 편집기의 브라우저 저장 공간을 지웠습니다."
      : "The layered photo editor's browser storage was cleared.",
  };
}

export function shouldShowPhotoCraftLanguageHint(pathLanguage: PhotoEditorLanguage, navigatorLanguage: string): boolean {
  const base = navigatorLanguage.trim().toLowerCase().split("-")[0];
  return base.length > 0 && base !== pathLanguage;
}
