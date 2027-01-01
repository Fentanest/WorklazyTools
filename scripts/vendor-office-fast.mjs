import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import {
  isForbiddenVendorArtifact,
  isSafeRelativePath,
  validateOfficeFastDirectory,
  validateOfficeFastManifest,
} from "./validate-office-fast-vendor.mjs";

const projectRoot = path.resolve(import.meta.dirname, "..");
const version = "1.0.0";
const workspace = path.join(projectRoot, ".cache", "office-fast", "build-workspace");
const manifestPath = path.join(projectRoot, "scripts", "office-fast-manifest.json");
const outputRoot = path.join(projectRoot, "public", "vendor", "office-fast");
const destination = path.join(outputRoot, version);

const DOCX_EN_OVERRIDES = {
  _lang: "en",
  disabledReason: {
    reviewViewOnly: "Comments and tracked changes are view-only in quick editing",
    collaborationLocalOnly: "Realtime collaboration is not available in local quick editing",
  },
  toolbar: {
    exportMarkdownMissing: "Markdown export is not available in quick editing.",
    exportPdfMissing: "PDF export is not available in quick editing.",
    printPdfMissing: "Direct PDF printing is not available in quick editing.",
  },
};

const DOCX_KO_OVERRIDES = {
  _lang: "ko",
  common: {
    cancel: "취소",
    apply: "적용",
    close: "닫기",
    comment: "메모",
    dismiss: "닫기",
  },
  disabledReason: {
    reviewViewOnly: "빠른 편집에서는 메모와 변경 추적을 읽기 전용으로 표시합니다",
    collaborationLocalOnly: "로컬 빠른 편집에서는 실시간 공동 편집을 사용하지 않습니다",
    selectedCellsChanged: "다른 참여자가 선택한 셀을 변경했습니다. 다시 선택하세요.",
    proofingSelectionChanged: "선택 영역을 확인할 수 없습니다. 텍스트를 다시 선택한 뒤 시도하세요.",
    textDragOtherStory: "텍스트를 원래 있던 문서 영역 안에 놓으세요.",
    textDragStale: "끄는 동안 텍스트가 변경되었습니다. 다시 끌어 놓으세요.",
    textDragBodyOnly: "본문 텍스트 영역에서만 텍스트를 끌어 이동할 수 있습니다.",
    textDragTooLarge: "선택 영역이 너무 커서 끌 수 없습니다. 잘라내기와 붙여넣기를 사용하세요.",
    textDragUnsupported: "이 선택 영역은 끌어 이동할 수 없습니다. 잘라내기와 붙여넣기를 사용하세요.",
    noReviewChanges: "검토할 변경 내용이 없습니다.",
    reviewHiddenChanges: "필터로 숨겨진 변경 내용까지 함께 처리됩니다. 먼저 필터를 해제하고 검토하세요.",
    reviewOtherChanges: "선택하지 않은 변경 내용까지 함께 처리됩니다. 각 변경 항목을 개별적으로 결정하세요.",
    reviewUnresolvable: "표시된 변경 항목을 처리할 수 없습니다. 항목을 열어 사유를 확인하세요.",
    reviewSomeUnresolvable: "선택한 일부 변경 항목을 처리할 수 없습니다. 항목을 열어 사유를 확인하거나 개별 처리하세요.",
    reviewLockedChanges: "콘텐츠 컨트롤이 남은 변경 항목을 잠그고 있어 변경할 수 없습니다. 문서 소유자에게 잠금 해제를 요청하세요.",
    reviewBoundChanges: "남은 변경 항목이 외부 데이터에 연결된 콘텐츠 컨트롤 안에 있어 여기서 적용하거나 취소할 수 없습니다.",
    contentLocked: "이 콘텐츠는 잠겨 있습니다",
    indivisibleContent: "콘텐츠 컨트롤, 링크 또는 필드 안에서는 실행할 수 없습니다. 커서를 바깥으로 옮기세요.",
    lockedParagraphFormat: "잠긴 콘텐츠입니다. 정렬, 들여쓰기, 간격, 줄/페이지 나누기만 변경할 수 있습니다",
    boundParagraphFormat: "데이터에 연결된 콘텐츠이므로 변경할 수 없습니다",
    editorNotReady: "편집기가 아직 준비되지 않았습니다",
    notWired: "이 컨트롤은 편집기 명령에 연결되어 있지 않습니다",
    viewing: "문서가 읽기 전용 보기 모드로 열려 있습니다",
    compareCollaboration: "공동 편집 세션에서는 문서 비교를 사용할 수 없습니다.",
    collaborationWaiting: "공동 작업자의 최신 변경 사항을 기다리는 중입니다. 잠시 후 다시 시도하세요.",
    trackedOnly: "이 문서는 변경 추적 모드로만 편집할 수 있습니다",
    noDocument: "열려 있는 문서가 없습니다",
    noReviewAuthors: "이 문서에는 검토 작성자가 없습니다",
    suggestingNeedsAuthor: "변경 제안 모드에는 작성자 정보가 필요합니다. 편집기 설정에서 작성자를 지정하세요.",
    noContentControl: "선택된 콘텐츠 컨트롤이 없습니다",
    noCopiedFormatting: "먼저 복사할 서식을 선택하세요",
    noDrawing: "선택된 이미지가 없습니다",
    groupMemberMove: "그룹 안의 도형은 개별 이동·크기 조절·삭제할 수 없습니다. Esc 키를 눌러 그룹을 선택하세요.",
    groupMemberProperties: "그룹 안의 도형은 배치, 대체 텍스트, 속성을 그룹에서 상속받습니다. Esc 키를 눌러 그룹을 선택하세요.",
    drawingLocked: "이 이미지는 잠겨 있습니다",
    turnedShapeResize: "회전된 도형은 크기를 조절할 수 없습니다",
    commentSelection: "메모를 추가하려면 먼저 범위를 선택하세요",
    noCommentDraftView: "이 위치에는 메모를 추가할 수 없습니다",
    noLinkView: "이 위치에는 링크를 추가할 수 없습니다",
    mergeUnsupported: "셀 병합을 지원하지 않습니다",
    splitUnsupported: "셀 분할을 지원하지 않습니다",
    tableLockedControl: "표의 이 영역에 잠긴 콘텐츠 컨트롤이 있어 변경할 수 없습니다.",
    mergeNeedsRectangle: "병합하려면 직사각형 모양을 이루는 두 개 이상의 셀을 선택하세요",
    mergeNeedsSelection: "병합하려면 두 개 이상의 셀을 선택하세요",
    splitNeedsOneCell: "분할하려면 셀 하나만 선택하세요",
    splitRowsNotDivisor: "병합된 셀은 현재 행 수를 균등하게 나눌 수 있는 행 개수로만 분할할 수 있습니다",
    cellTooNarrow: "셀 너비가 너무 좁아 해당 열 개수로 분할할 수 없습니다",
    splitNeedsGrid: "표 열 격자가 없어 현재 걸친 열 수의 약수로만 분할할 수 있습니다",
    cellHasRevision: "이 셀에 변경 추적 항목이 있습니다. 먼저 변경 내용을 적용하거나 취소하세요.",
    cellStructureSuggesting: "셀을 병합하거나 분할하려면 변경 제안 모드를 끄세요.",
    tableDeleteSuggesting: "표 전체를 삭제하려면 변경 제안 모드를 끄거나 행을 하나씩 삭제하세요.",
    tableMoveSuggesting: "표를 이동하려면 변경 제안 모드를 끄세요.",
    rowsAtTop: "표 위쪽에 더 이동할 위치가 없습니다",
    headerRowsAtTop: "머리글 행은 첫 번째 행부터 시작해야 합니다. 위쪽 행을 먼저 머리글 행으로 지정하세요.",
    headerRowsMerged: "머리글 행과 병합된 셀이 있어 머리글 영역에 유지됩니다",
    headerRowSuggesting: "변경 제안 모드에서는 머리글 행 설정을 바꿀 수 없습니다. 제안을 끄고 변경하세요.",
    rowsAtBottom: "표 아래쪽에 더 이동할 위치가 없습니다",
    bodyRowsAboveHeader: "본문 행은 머리글 행 위로 이동할 수 없습니다",
    rowsIntoHeaderMerge: "다음 표의 머리글 행에 걸친 병합 셀이 있어 그 아래로 이동할 수 없습니다",
    suggestingBelowHeader: "변경 제안 모드에서는 다음 표의 머리글 행 아래로 행을 이동할 수 없습니다",
    headerRowsStayOnTop: "머리글 행은 표 맨 위에 고정됩니다. 이동하려면 머리글 행 반복을 해제하세요",
    columnsAtLeft: "열이 이미 표의 왼쪽 끝에 있습니다",
    columnsAtRight: "열이 이미 표의 오른쪽 끝에 있습니다",
    columnsMergedToEdge: "표 가장자리와 병합된 셀이 있어 이 방향으로 이동할 수 없습니다",
    tableAtTop: "표가 이미 문서 맨 위에 있습니다",
    tableAtBottom: "표가 이미 문서 맨 아래에 있습니다. 표 뒤에는 단락이 하나 남아야 합니다.",
    rowsWrapped: "콘텐츠 컨트롤 안에 포함된 행이 있어 행을 이동할 수 없습니다",
    columnsIrregular: "열 격자를 채우지 않는 행이 있어 열을 이동할 수 없습니다",
    columnMoveSuggesting: "열을 이동하려면 변경 제안 모드를 끄세요.",
    rowMoveSuggesting: "책갈피, 메모, 각주/미주, 필드, 그림, 콘텐츠 컨트롤, 중첩 표 또는 변경 추적이 포함된 행은 제안 모드에서 이동할 수 없습니다.",
    rowDropInMerge: "병합된 셀 내부에는 행을 놓을 수 없습니다",
    columnDropInMerge: "병합된 셀 내부에는 열을 놓을 수 없습니다",
    rowsSplitMerge: "선택 범위 밖의 행과 병합된 셀이 있습니다. 병합된 모든 행을 함께 선택해 이동하세요",
    selectTableRowUnsupported: "표 행 전체 선택을 사용할 수 없습니다",
    selectTableColumnUnsupported: "표 열 전체 선택을 사용할 수 없습니다",
    legacyMerge: "이 표는 여기서 변경할 수 없는 이전 방식의 셀 병합을 사용합니다",
    tableGridUnplaceable: "이 표에 열 격자에 맞지 않는 셀이 있습니다",
    imageSuggesting: "변경 제안 모드에서는 이미지를 수정할 수 없습니다",
    imageTrackedReplace: "변경 제안 모드에서는 이 그림을 바꿀 수 없습니다",
    equationSourceFormatting: "선형 수식 편집을 사용하면 현재 수식 서식이 손실됩니다",
    equationNoLinearForm: "이 수식은 선형 형식으로 변환할 수 없어 텍스트로 바꿀 수 없습니다",
    equationMatrix: "정렬, 간격 또는 자리 표시자 설정이 선형 형식을 지원하지 않아 이 행렬을 선형 수식 입력란에서 편집할 수 없습니다.",
    equationMatrixDelimiter: "선형 수식 입력란에서는 추가 구분 기호 설정 없이 행렬을 감싸는 한 쌍의 괄호만 편집할 수 있습니다.",
    equationMatrixFence: "선형 수식 입력란에서 이 구분 기호를 편집할 수 없습니다. 행렬에는 (), [], || 또는 ‖‖를 사용하세요.",
    equationMatrixCell: "셀 안에 &, @ 또는 짝이 맞지 않는 괄호가 있어 이 행렬을 선형 수식 입력란에서 편집할 수 없습니다.",
    equationMatrixNotationText: "텍스트에 행렬 시작 기호인 ■( 또는 \\matrix(가 포함되어 있어 선형 수식 입력란에서 편집할 수 없습니다.",
    equationMatrixRagged: "행렬의 모든 행에 동일한 셀 개수를 입력하세요.",
    equationTooLarge: "수식이 너무 큽니다. 중첩이나 반복 요소를 줄이세요.",
    equationTextTooLong: "수식이 너무 깁니다. 512자 이하로 입력하세요.",
    equationMatrixTooLarge: "행렬은 최대 64행 64열까지 사용할 수 있습니다.",
    equationTooLargeToEdit: "수식이 너무 커서 선형 수식 입력란에서 편집할 수 없습니다.",
    equationSuggesting: "변경 제안 모드에서는 수식을 편집할 수 없습니다",
    equationSuggestingDisplay: "변경 제안 모드에서는 개별 수식 대신 수식 블록 전체를 삭제하세요",
    pictureSelected: "변경 제안 모드에서 개체가 선택된 상태로는 그림을 삽입할 수 없습니다. 텍스트에 커서를 두세요.",
    pictureInsertForeign: "다른 작성자의 제안 안에는 그림을 넣을 수 없습니다. 커서를 링크나 콘텐츠 컨트롤 밖으로 옮기세요.",
    pictureInsertRefused: "이 위치에는 그림을 삽입할 수 없습니다. 커서를 옮기세요.",
    pictureInvalid: "올바른 PNG, JPEG, GIF, BMP 또는 WebP 이미지가 아닙니다.",
    previewInvalid: "미리보기가 올바른 PNG, JPEG, GIF, BMP 또는 WebP 이미지가 아닙니다.",
    trackedAuthor: "변경 제안 모드에는 작성자 이름이 필요합니다. 작성자를 설정하세요.",
    revisionUnsupported: "여기서 수정할 수 없는 변경 추적 영역과 겹칩니다. 해당 영역 바깥을 편집하세요.",
    editLimit: "편집 범위가 너무 크거나 중첩이 너무 깊습니다. 더 작은 단위로 편집하거나 중첩된 링크·컨텐츠 컨트롤 바깥에서 편집하세요.",
    tocReadOnly: "자동 생성된 목차는 직접 편집할 수 없습니다.",
    tocBlock: "목차 영역 안으로 들어갑니다. 먼저 이 줄 뒤에 새 단락을 추가하세요.",
    staleCaret: "커서가 문서 안에 있지 않습니다. 입력할 위치를 클릭하세요.",
    pictureInsertPosition: "이 위치에는 그림을 넣을 수 없습니다. 필드나 각주 참조에서 커서를 옮기세요.",
    pictureInsertFieldResult: "필드 결과 안에는 그림을 삽입할 수 없습니다. 필드 바깥에 커서를 두세요.",
    pictureInsertTableCell: "표 셀 텍스트 중간에는 그림을 삽입할 수 없습니다. 셀 텍스트의 시작이나 끝으로 커서를 옮기세요.",
    pictureInsertPlaceholder: "자리 표시자 텍스트를 그림으로 바로 바꿀 수 없습니다. 콘텐츠 컨트롤 바깥을 선택하거나 먼저 텍스트를 입력하세요.",
    editingModeChanged: "편집 모드가 변경되었습니다. 명령을 다시 실행하세요.",
    replaceFieldResult: "변경 제안 모드에서는 필드 결과 내부의 교체를 제안할 수 없습니다.",
    replacePosition: "변경 제안 모드에서는 이 위치의 교체를 제안할 수 없습니다.",
    replaceCrowded: "그림·개체가 128개를 넘거나 내용이 너무 많은 단락에서는 변경 제안 모드로 교체할 수 없습니다. 일반 편집 모드에서 바꾸세요.",
    objectLinked: "외부 대상에 연결된 개체는 교체할 수 없습니다.",
    replaceNoPosition: "텍스트 내 고유 위치가 없는 개체이므로 변경 제안 모드에서 교체를 제안할 수 없습니다.",
    replacePictureControl: "그림 콘텐츠 컨트롤은 하나의 그림만 담으므로 변경 제안 모드에서 교체할 수 없습니다.",
    objectOwner: "이 영역의 개체에는 새 데이터 파트를 추가할 수 없습니다.",
    objectTooLarge: "개체 마크업이 너무 크거나 깊게 중첩되어 다시 쓸 수 없습니다.",
    replaceUnresolved: "외부 또는 누락된 파트를 참조하는 개체이므로 변경 제안 모드에서 사본을 제안할 수 없습니다.",
    objectNoPartName: "패키지에 새 데이터 파트 이름을 할당할 수 없습니다.",
    objectRelationships: "이 개체를 포함한 파트의 관계 정보를 기록할 수 없습니다.",
    objectNoParts: "교체할 미리보기 및 데이터가 없는 개체입니다.",
    objectTrackedDeletion: "변경 추적으로 삭제된 개체이므로 교체할 수 없습니다.",
    textComposing: "문자 조합 입력 중입니다. 입력을 마친 뒤 다시 시도하세요.",
    objectMoveSource: "변경 추적 이동의 원본 개체이므로 교체할 수 없습니다.",
    replaceMoveDestination: "변경 추적 이동 대상 내부에서는 교체를 제안할 수 없습니다. 편집 모드에서 바꾸세요.",
    chartDrawing: "차트 개체입니다. 삭제할 수는 있지만 그림으로 편집할 수는 없습니다.",
    chartFrame: "차트 개체입니다. 크기, 위치, 텍스트 배치, 대체 텍스트를 변경할 수 있습니다.",
    diagramFrame: "다이어그램 개체입니다. 크기, 위치, 텍스트 배치, 대체 텍스트를 변경할 수 있습니다.",
    diagramRescale: "저장된 도형 데이터가 다른 다이어그램과 공유되거나 해당 크기로 조정할 수 없어 크기를 바꿀 수 없습니다.",
    chartClipboard: "차트는 다른 내용과 함께가 아닌 단독으로만 복사·잘라내기·붙여넣기할 수 있습니다.",
    chartClipboardStale: "복사한 차트를 더 이상 사용할 수 없습니다. 차트를 다시 복사하세요.",
    drawingClipboardStory: "그리기 개체는 머리글, 바닥글, 각주, 텍스트 상자가 아닌 본문에서만 복사·잘라내기·붙여넣기할 수 있습니다.",
    groupMemberClipboard: "그룹 안의 도형은 그룹 단위로 복사·잘라내기됩니다. Esc 키를 눌러 그룹을 선택하세요.",
    drawingClipboardParts: "다이어그램이나 포함 개체처럼 복사할 수 없는 데이터에 연결된 그리기 개체입니다.",
    linkedTextBoxClipboard: "연결된 텍스트 상자는 복사할 수 없습니다.",
    drawingClipboardSize: "그리기 개체가 너무 커서 복사할 수 없습니다.",
    drawingPasteCells: "그리기 개체를 붙여넣으려면 텍스트 안에 커서를 두세요.",
    shapePasteText: "텍스트를 넣을 수 없는 도형입니다. 본문 텍스트에 커서를 두고 붙여넣으세요.",
    textBoxPaste: "이 텍스트 상자의 텍스트는 편집할 수 없습니다. 본문 텍스트에 커서를 두고 붙여넣으세요.",
    groupMemberPaste: "그룹 안의 도형에는 텍스트를 붙여넣을 수 없습니다. Esc 키를 눌러 그룹을 선택하세요.",
    linkedTextBoxPaste: "연결된 텍스트 상자에는 텍스트를 붙여넣을 수 없습니다. 본문 텍스트에 커서를 두고 붙여넣으세요.",
    textBoxPicturePaste: "텍스트 상자에는 텍스트만 넣을 수 있습니다. 서식 없이 붙여넣기로 텍스트만 붙여넣으세요.",
    invalidValue: "이 명령에 사용할 수 없는 값입니다",
    unavailable: "이 명령을 사용할 수 없습니다",
    bodyOnlySectionBreak: "구역 나누기는 문서 본문에서만 삽입할 수 있습니다.",
    bodyOnlyPageBreak: "페이지 나누기는 문서 본문에서만 삽입할 수 있습니다.",
    bodyOnlyToc: "목차는 문서 본문에서만 삽입할 수 있습니다.",
    bodyOnlyNote: "각주와 미주는 문서 본문에서만 추가할 수 있습니다.",
    furnitureOnlyPageField: "페이지 번호를 삽입하려면 머리글이나 바닥글을 여세요.",
    suggestingSectionBreak: "구역 나누기를 삽입하려면 변경 제안 모드를 끄세요.",
    tableCellSectionBreak: "구역 나누기는 표 바깥에서만 삽입할 수 있습니다.",
    suggestingTablePageBreak: "표를 나누는 페이지 나누기는 제안할 수 없습니다. 변경 제안 모드를 끄고 삽입하세요.",
    lockedSectionBreak: "잠기거나 연결된 콘텐츠 컨트롤이 다음 구역을 포함하고 있어 구역을 나눌 수 없습니다.",
    lockedContentBreak: "콘텐츠 컨트롤이 이 텍스트를 잠그고 있어 여기서 구역을 나눌 수 없습니다.",
    nothingToCopyFormatting: "서식을 복사할 텍스트를 먼저 선택하세요",
    nothingToPaint: "서식을 적용할 텍스트를 선택하세요",
    nothingToUndo: "실행 취소할 작업이 없습니다",
    nothingToRedo: "다시 실행할 작업이 없습니다",
    outermostLevel: "이미 가장 바깥쪽 수준입니다",
    cannotIndentFurther: "더 이상 들여쓸 수 없습니다",
    pageNumberStart: "시작 페이지 번호는 0에서 9999 사이의 정수여야 합니다",
    pageNumberFormat: "지원하지 않는 페이지 번호 형식입니다",
    sectionUnaddressable: "이 구역에는 설정을 변경할 기준 단락이 없습니다",
    noGoToView: "이 화면에서는 이동 기능을 사용할 수 없습니다",
    noBookmarkDialog: "이 위치에는 책갈피를 추가할 수 없습니다",
    dataBound: "데이터에 연결된 콘텐츠입니다.",
    trackedControlOpenRange: "책갈피 등 범위의 한쪽 끝을 포함한 콘텐츠 컨트롤은 제안 모드로 삭제할 수 없습니다. 선택 범위에서 컨트롤을 제외하세요.",
    deletedContentControl: "제안된 변경으로 삭제된 콘텐츠 컨트롤입니다. 컨트롤 옆에 입력하세요.",
    noSectionBreak: "선택 위치에 구역 나누기가 없습니다",
    lockedSectionBreakDelete: "잠기거나 연결된 콘텐츠 안의 구역 나누기는 삭제할 수 없습니다",
    sectionBreakBeforeTable: "구역 나누기 뒤에 단락이 없어 삭제할 수 없습니다",
    suggestingSectionBreakType: "구역 나누기 유형을 변경하려면 변경 제안 모드를 끄세요.",
    suggestingTableJoin: "이 단락을 표와 합치려면 변경 제안 모드를 끄세요.",
    bodyOnlySectionBreakEdit: "구역 나누기는 문서 본문에서만 변경할 수 있습니다",
    cellsCannotShift: "병합된 셀이나 열 수가 다른 행이 있어 셀을 밀어 이동할 수 없습니다.",
    suggestingCellShift: "변경 제안 모드에서는 셀 밀기를 사용할 수 없습니다. 제안을 끄거나 행·열 전체를 삭제하세요.",
    sharedUndoRefused: "다른 참여자가 편집한 내용이므로 실행 취소할 수 없습니다.",
    noFieldAtSelection: "선택 위치에 업데이트할 필드가 없습니다.",
    noFieldInDocument: "문서에 업데이트할 필드가 없습니다.",
    fieldNotComputable: "이 필드의 결과를 계산할 수 없습니다.",
    fieldBookmarkMissing: "책갈피를 찾을 수 없어 기존 필드 결과를 유지합니다.",
    fieldProtected: "보호된 콘텐츠 안에 있는 필드입니다.",
    fieldLocked: "업데이트가 잠긴 필드입니다.",
    fieldUpdateSuggesting: "변경 제안 모드에서는 필드를 업데이트할 수 없습니다. 제안을 끄고 업데이트하세요.",
    tocExists: "문서에 이미 목차가 있습니다. 목차 새로 고침을 사용하세요.",
    noRefreshableToc: "새로 고칠 목차 안에 커서를 두세요.",
    noTocInDocument: "문서에 목차가 없습니다.",
    tocNotRefreshable: "이 목차는 새로 고칠 수 없습니다.",
    listNotNumbered: "커서가 번호 매기기 목록 항목에 있지 않습니다",
    listOneItem: "번호를 변경할 목록 항목 하나를 선택하세요",
    listItemLocked: "목록의 뒤쪽 항목이 잠겨 있습니다",
    listRestartNoOp: "이미 이 번호로 시작하는 목록입니다",
    listRestartHeading: "단일 제목에서 제목 번호 매기기를 다시 시작할 수 없습니다",
    listRestartValue: "시작 번호는 0에서 9999 사이의 정수여야 합니다",
    listContinueNone: "이어서 매길 이전 번호 목록이 없습니다",
    listContinueFirstItem: "목록의 첫 번째 항목만 이전 목록 번호를 이어받을 수 있습니다",
    listContinueValue: "이전 목록의 다음 번호보다 작은 번호는 지정할 수 없습니다",
    listContinueUnknown: "이전 목록의 다음 번호를 확인할 수 없습니다",
    listContinueNextOnly: "9999 이후에는 이전 목록의 바로 다음 번호로만 이어갈 수 있습니다",
    noHyphenationProvider: "이 편집기에서는 자동 하이픈 넣기를 사용할 수 없습니다",
  },
  toolbar: {
    ariaLabel: "서식 도구 모음",
    file: "파일",
    format: "서식",
    insert: "삽입",
    review: "검토",
    open: "열기",
    openShortcut: "Ctrl+O",
    save: "저장",
    saveShortcut: "Ctrl+S",
    print: "인쇄",
    printShortcut: "Ctrl+P",
    pageSetup: "페이지 설정",
    leftToRight: "왼쪽에서 오른쪽 텍스트",
    rightToLeft: "오른쪽에서 왼쪽 텍스트",
    image: "이미지",
    table: "표",
    insertTable: "표 삽입",
    break: "나누기",
    insertFootnote: "각주 삽입",
    insertEndnote: "미주 삽입",
    pageBreak: "페이지 나누기",
    sectionBreakNextPage: "구역 나누기 (다음 페이지)",
    sectionBreakContinuous: "구역 나누기 (연속)",
    tableOfContents: "목차",
    writeLock: {
      refresh: "새로 고치는 중",
      preview: "미리보기 열림",
      readOnly: "읽기 전용",
      viewing: "보기 모드 (편집 불가)",
      protected: "보호됨",
      tableOfContents: "목차 내 커서",
      contentLocked: "잠긴 콘텐츠",
      dataBound: "데이터 연결 콘텐츠",
    },
    watermark: "워터마크",
    insertHeader: "머리글",
    insertFooter: "바닥글",
    pageNumbers: "페이지 번호…",
    help: "도움말",
    reportIssue: "문제 신고",
    export: "내보내기",
    exportMarkdown: "Markdown (.md)",
    exportPdf: "PDF (.pdf)",
    exportFailed: "내보내기 실패: {message}",
    exportMarkdownMissing: "빠른 편집에서는 Markdown 내보내기를 지원하지 않습니다.",
    exportPdfMissing: "빠른 편집에서는 PDF 내보내기를 지원하지 않습니다.",
    exportingMarkdown: "Markdown 내보내는 중…",
    exportingPdf: "PDF 내보내는 중…",
    exportMarkdownFailed: "Markdown 내보내기에 실패했습니다",
    exportPdfFailed: "PDF 내보내기에 실패했습니다",
    exportDownloadHint: "파일이 준비되면 다운로드가 시작됩니다. 내보내는 동안 계속 편집할 수 있습니다.",
    exportContinueEditing: "계속 편집",
    printPreparing: "인쇄 준비 중…",
    printOpenPdf: "PDF 열기",
    printFailed: "인쇄 실패",
    printFailedMessage: "인쇄에 실패했습니다: {message}",
    printLoadFailed: "인쇄용 PDF를 불러오지 못했습니다. PDF 열기를 선택한 뒤 PDF 뷰어에서 인쇄하세요.",
    printRefused: "브라우저에서 페이지 직접 인쇄를 허용하지 않았습니다. PDF 열기를 선택한 뒤 PDF 뷰어에서 인쇄하세요.",
    printNoViewer: "이 브라우저는 페이지 내 PDF 인쇄를 지원하지 않습니다. PDF 열기를 선택한 뒤 PDF 뷰어에서 인쇄하세요.",
    printPdfMissing: "빠른 편집에서는 PDF 변환 인쇄를 지원하지 않습니다.",
    printMarkup: "변경 표시",
    printComments: "메모 인쇄",
    printCommentsNote: "{mode} 외에는 메모가 해당 텍스트의 주석으로 인쇄됩니다.",
    insertTextBox: "텍스트 상자",
    bookmark: "책갈피…",
    bookmarkShortcut: "Ctrl+Shift+F5",
    goToBookmark: "책갈피로 이동…",
    goToBookmarkShortcut: "Ctrl+G",
    goToBookmarkShortcutApple: "Ctrl+Alt+G",
    refreshToc: "목차 새로 고침",
  },
  toc: {
    refresh: "목차 새로 고침",
    refreshPageNumbers: "페이지 번호 새로 고침",
    remove: "목차 제거",
    tabLabel: "목차",
    tabRefresh: "새로 고침",
    emptyHint: "목차가 비어 있습니다.",
    update: "업데이트",
    updatePages: "페이지 번호만 업데이트",
    updateAll: "목차 전체 업데이트",
    customize: "사용자 지정",
    dialogTitle: "목차 사용자 지정",
    hint: "변경 사항은 이 문서의 모든 목차에 적용됩니다.",
    level: "수준",
    font: "글꼴",
    size: "크기 (pt)",
    color: "글자 색",
    bold: "굵게",
    italic: "기울임꼴",
    indent: "왼쪽 들여쓰기 (pt)",
    before: "단락 앞 간격 (pt)",
    after: "단락 뒤 간격 (pt)",
    line: "줄 간격",
    lineRule: "줄 간격 규칙",
    auto: "배수",
    exact: "고정 (pt)",
    atLeast: "최소 (pt)",
    leader: "탭 채움선",
    allLevels: "모든 수준",
    mixed: "혼합",
    dot: "점선",
    hyphen: "파선",
    underscore: "밑줄",
    none: "없음",
    heavy: "굵은 선",
    middleDot: "가운뎃점",
    alignment: "페이지 번호 위치",
    right: "오른쪽",
    left: "왼쪽",
    center: "가운데",
    position: "탭 위치 (pt)",
    stale: "목차 또는 스타일이 변경되었습니다. 창을 닫고 다시 시도하세요.",
    apply: "적용 및 업데이트",
    unavailable: "이 문서에는 스타일 파트가 없습니다. 목차를 사용자 지정하기 전에 스타일을 추가하세요.",
  },
  formattingBar: {
    label: "서식 컨트롤",
    groups: {
      history: "기록",
      zoom: "확대/축소",
      styles: "스타일",
      font: "글꼴",
      textFormatting: "텍스트 서식",
      script: "위/아래 첨자",
      alignment: "정렬",
      direction: "텍스트 방향",
      listFormatting: "목록 서식",
      format: "서식",
      image: "이미지",
      table: "표",
      shape: "도형",
      chart: "차트",
      layout: "레이아웃",
    },
    undo: "실행 취소",
    undoShortcut: "실행 취소 (Ctrl+Z)",
    redo: "다시 실행",
    redoShortcut: "다시 실행 (Ctrl+Y)",
    bold: "굵게",
    boldShortcut: "굵게 (Ctrl+B)",
    italic: "기울임꼴",
    italicShortcut: "기울임꼴 (Ctrl+I)",
    underline: "밑줄",
    underlineShortcut: "밑줄 (Ctrl+U)",
    strikethrough: "취소선",
    fontColor: "글자 색",
    highlightColor: "텍스트 강조 색",
    insertLink: "링크 삽입",
    insertLinkShortcut: "링크 삽입 (Ctrl+K)",
    superscript: "위 첨자",
    superscriptShortcut: "위 첨자 (Ctrl+Shift+=)",
    subscript: "아래 첨자",
    subscriptShortcut: "아래 첨자 (Ctrl+=)",
    imageProperties: "이미지 속성",
    imagePropertiesShortcut: "이미지 속성 (대체 텍스트, 테두리)...",
    imageWrap: "텍스트 줄 바꿈",
    altText: "대체 텍스트",
    clearFormatting: "서식 지우기",
    formatPainter: "서식 복사",
    formatPainterShortcut: "서식 복사 (Ctrl+Alt+C, Ctrl+Alt+V)",
    commentsAndChanges: "메모 및 변경 내용",
    addComment: "메모 추가",
    more: "더 보기",
    unavailableInPreview: "미리보기에서는 사용할 수 없습니다",
    paragraphMarks: "단락 기호 표시",
    showBookmarks: "책갈피 표시",
  },
  alignment: {
    alignLeft: "왼쪽 정렬",
    alignLeftShortcut: "Ctrl+L",
    center: "가운데 정렬",
    centerShortcut: "Ctrl+E",
    alignRight: "오른쪽 정렬",
    alignRightShortcut: "Ctrl+R",
    justify: "양쪽 정렬",
    justifyShortcut: "Ctrl+J",
  },
  lists: {
    ariaLabel: "목록 서식",
    typeAriaLabel: "목록 유형",
    indentationAriaLabel: "목록 들여쓰기",
    bulletList: "글머리 기호 목록",
    numberedList: "번호 매기기 목록",
    decreaseIndent: "들여쓰기 줄이기",
    increaseIndent: "들여쓰기 늘리기",
  },
  lineSpacing: {
    label: "줄 간격",
    single: "1줄 간격",
    double: "2줄 간격",
    lineSpacingTitle: "줄 간격: {label}",
    blockSpacingRules: "단락 간격",
    addSpaceBefore: "단락 앞에 공백 추가",
    removeSpaceBefore: "단락 앞 공백 제거",
    addSpaceAfter: "단락 뒤에 공백 추가",
    removeSpaceAfter: "단락 뒤 공백 제거",
    options: "줄 간격 옵션…",
    exactlyPoints: "고정 {value} pt",
    atLeastPoints: "최소 {value} pt",
  },
  styles: {
    selectAriaLabel: "단락 스타일 선택",
    normalText: "기본 텍스트",
    title: "제목",
    subtitle: "부제목",
    heading1: "제목 1",
    heading2: "제목 2",
    heading3: "제목 3",
    normal: "표준",
    headingLevel: "제목 {level}",
    noSpacing: "간격 없음",
    quote: "인용",
    intenseQuote: "강조 인용",
    listParagraph: "목록 단락",
  },
  font: {
    selectAriaLabel: "글꼴 선택",
    sansSerif: "고딕",
    serif: "명조",
    monospace: "고정폭",
    documentFonts: "문서 글꼴",
    search: "글꼴 검색",
  },
  fontSize: {
    decrease: "글꼴 크기 줄이기",
    decreaseShortcut: "글꼴 크기 줄이기 (Ctrl+Shift+<)",
    increase: "글꼴 크기 늘리기",
    increaseShortcut: "글꼴 크기 늘리기 (Ctrl+Shift+>)",
    label: "글꼴 크기",
    listLabel: "글꼴 크기 목록",
  },
  zoom: {
    ariaLabel: "확대/축소: {label}",
    zoomOut: "축소",
    zoomIn: "확대",
    zoomLevel: "확대/축소 비율",
    automatic: "자동",
    fitWidth: "너비에 맞춤",
  },
  colorPicker: {
    highlightColors: "강조 색",
    customColor: "사용자 지정 색",
    noColor: "색 없음",
    automatic: "자동",
    themeColors: "테마 색",
    theme: {
      background1: "배경 1",
      text1: "텍스트 1",
      background2: "배경 2",
      text2: "텍스트 2",
      accent1: "강조 1",
      accent2: "강조 2",
      accent3: "강조 3",
      accent4: "강조 4",
      accent5: "강조 5",
      accent6: "강조 6",
    },
    standardColors: "표준 색",
    colors: {
      black: "검정",
      darkRed: "진한 빨강",
      red: "빨강",
      orange: "주황",
      yellow: "노랑",
      darkYellow: "진한 노랑",
      green: "초록",
      darkGreen: "진한 초록",
      blue: "파랑",
      darkBlue: "진한 파랑",
      purple: "보라",
      white: "흰색",
      lightGreen: "연한 초록",
      lightBlue: "연한 파랑",
      darkGray: "진한 회색",
      cyan: "청록",
      darkCyan: "진한 청록",
      magenta: "자홍",
      darkMagenta: "진한 자홍",
      lightGray: "연한 회색",
      brightGreen: "밝은 초록",
    },
    apply: "적용",
    lighterPercent: "{color}, {percent}% 더 밝게",
    darkerPercent: "{color}, {percent}% 더 어둡게",
    hexColor: "16진수 색상값",
    invalidHex: "#RRGGBB 형식으로 색상을 입력하세요.",
  },
  dialogs: {
    imageProperties: {
      title: "이미지 속성",
      altText: "대체 텍스트",
      altTextPlaceholder: "접근성을 위해 이미지를 설명하세요...",
      textWrapping: "텍스트 줄 바꿈",
      dimensions: "크기",
      widthLabel: "너비:",
      heightLabel: "높이:",
      lockAspectRatio: "가로세로 비율 고정",
    },
    imagePosition: {
      relativeOptions: {
        page: "페이지",
        column: "단",
        margin: "여백",
        character: "문자",
        paragraph: "단락",
        line: "줄",
      },
    },
    pageSetup: {
      title: "페이지 설정",
      pageSize: "용지 크기",
      sizeLabel: "크기",
      custom: "사용자 지정",
      orientation: "용지 방향",
      portrait: "세로",
      landscape: "가로",
      margins: "여백",
      top: "위쪽",
      bottom: "아래쪽",
      left: "왼쪽",
      right: "오른쪽",
      applyTo: "적용 대상",
      applyToDocument: "문서 전체",
      applyToSection: "현재 구역",
      pageSizes: {
        letter: "Letter (8.5\" × 11\")",
        a4: "A4 (8.27\" × 11.69\")",
        legal: "리갈 (8.5\" × 14\")",
        a3: "A3 (11.69\" × 16.54\")",
        a5: "A5 (5.83\" × 8.27\")",
        b5: "B5 (6.93\" × 9.84\")",
        executive: "이그제큐티브 (7.25\" × 10.5\")",
      },
      pageSizeNames: {
        letter: "Letter",
        a4: "A4",
        legal: "리갈",
        a3: "A3",
        a5: "A5",
        b5: "B5",
        executive: "이그제큐티브",
      },
      pageSizeOption: "{name} ({width} × {height} {unit})",
    },
    watermark: {
      title: "워터마크",
      kind: "워터마크 유형",
      noWatermark: "워터마크 없음",
      picture: "그림 워터마크",
      selectPicture: "그림 선택…",
      noPictureSelected: "(선택된 그림 없음)",
      currentPicture: "(현재 그림)",
      pictureFailed: "그림을 읽지 못했습니다.",
      scale: "배율",
      auto: "자동",
      washout: "희미하게",
      text: "텍스트 워터마크",
      textLabel: "텍스트",
      preset: "미리 설정",
      custom: "사용자 지정",
      font: "글꼴",
      size: "크기",
      bold: "굵게",
      italic: "기울임꼴",
      transparency: "투명도",
      color: "색상",
      layout: "배치",
      horizontal: "가로",
      diagonal: "대각선",
      refused: "워터마크를 적용하지 못했습니다.",
    },
    footnoteProperties: {
      title: "각주 및 미주 속성",
      footnotes: "각주",
      endnotes: "미주",
      position: "위치",
      numberFormat: "번호 서식",
      numbering: "번호 매기기",
      footnotePositions: {
        bottomOfPage: "페이지 아래",
        belowText: "텍스트 아래",
      },
      endnotePositions: {
        endOfDocument: "문서 끝",
        endOfSection: "구역 끝",
      },
      numberingOptions: {
        continuous: "연속",
        restartSection: "구역마다 다시 시작",
        restartPage: "페이지마다 다시 시작",
      },
      formats: {
        decimal: "1, 2, 3, ...",
        lowerRoman: "i, ii, iii, ...",
        upperRoman: "I, II, III, ...",
      },
    },
    paragraph: {
      title: "단락",
      menuRow: "단락…",
      general: "일반",
      alignment: "정렬",
      alignLeft: "왼쪽",
      alignCenter: "가운데",
      alignRight: "오른쪽",
      alignJustify: "양쪽",
      direction: "방향",
      directionLtr: "왼쪽에서 오른쪽",
      directionRtl: "오른쪽에서 왼쪽",
      indentation: "들여쓰기",
      beforeText: "텍스트 앞",
      afterText: "텍스트 뒤",
      special: "특수",
      specialNone: "(없음)",
      specialFirstLine: "첫 줄",
      specialHanging: "내어쓰기",
      by: "값",
      spacing: "간격",
      spaceBefore: "단락 앞",
      spaceAfter: "단락 뒤",
      lineSpacing: "줄 간격",
      ruleMultiple: "배수",
      ruleAtLeast: "최소",
      ruleExactly: "고정",
      at: "값",
      contextualSpacing: "같은 스타일의 단락 사이에 간격을 추가하지 않음",
      pagination: "페이지 매김",
      keepNext: "다음 단락과 함께 유지",
      keepLines: "단락의 줄을 함께 유지",
      widowControl: "외톨이 줄 방지",
      pageBreakBefore: "단락 앞에서 페이지 나누기",
      unitInches: "in",
      unitPoints: "pt",
      ok: "확인",
      cancel: "취소",
      tabStops: "탭 정지 위치",
      tabPosition: "위치",
      tabAlignment: "정렬",
      tabLeader: "채움선",
      tabAdd: "설정",
      tabClearAll: "모두 지우기",
      tabRemove: "지우기",
      tabNone: "없음",
      tabAlignLeft: "왼쪽",
      tabAlignCenter: "가운데",
      tabAlignRight: "오른쪽",
      tabAlignDecimal: "소수점",
      tabAlignBar: "세로선",
      tabLeaderDot: "점선",
      tabLeaderHyphen: "파선",
      tabLeaderUnderscore: "밑줄",
      tabEmpty: "설정된 탭 정지 위치가 없습니다.",
      tabPositionLabel: "{position} in",
      tabPositionLabelCm: "{position} cm",
      tabRemoveAt: "{position}인치의 탭 정지 위치 지우기",
      tabRemoveAtCm: "{position}센티미터의 탭 정지 위치 지우기",
      refused: "이 위치에는 해당 값을 적용할 수 없습니다.",
      tabMixed: "선택한 단락들의 탭 정지 위치가 서로 다릅니다.",
      mixed: "혼합",
      notShown: "여기에 표시되지 않음",
    },
    bookmark: {
      title: "책갈피",
      name: "책갈피 이름",
      list: "책갈피 목록",
      empty: "이 문서에는 책갈피가 없습니다.",
      sortBy: "정렬 기준",
      sortName: "이름",
      sortLocation: "위치",
      showHidden: "숨겨진 책갈피",
      add: "추가",
      delete: "삭제",
      goTo: "이동",
      nameEmpty: "책갈피 이름을 입력하세요.",
      nameTooLong: "책갈피 이름은 최대 40자까지 사용할 수 있습니다.",
      nameInvalidStart: "책갈피 이름은 문자로 시작해야 합니다.",
      nameInvalidCharacter: "문자, 숫자, 밑줄(_)만 사용할 수 있습니다.",
      nameExists: "같은 이름의 책갈피가 이미 있습니다. 추가하면 현재 선택 위치로 옮겨집니다.",
      refused: "책갈피를 변경하지 못했습니다.",
      duplicates: "{count, plural, one {다른 #곳에서도 이 이름을 사용합니다.} other {다른 #곳에서도 이 이름을 사용합니다.}} 링크와 이동은 첫 번째 위치를 사용합니다.",
      keepFirst: "첫 번째만 유지",
    },
    splitCell: {
      columns: "열 개수",
      rows: "행 개수",
      range: "1에서 {max} 사이의 정수를 입력하세요",
      oneCell: "두 개 이상의 셀로 분할하세요",
      submit: "분할",
    },
    pageNumbers: {
      title: "페이지 번호",
      format: "번호 서식",
      formatDecimal: "1, 2, 3",
      formatLowerRoman: "i, ii, iii",
      formatUpperRoman: "I, II, III",
      formatLowerLetter: "a, b, c",
      formatUpperLetter: "A, B, C",
      formatOther: "기타 (현재 서식 유지)",
      numbering: "페이지 번호 매기기",
      continue: "이전 구역에서 계속",
      startAt: "시작 번호",
      range: "0에서 {max} 사이의 정수를 입력하세요",
      scope: "적용 대상",
      scopeSection: "현재 구역",
      scopeDocument: "문서 전체",
    },
    deleteCells: {
      shiftLeft: "셀을 왼쪽으로 밀기",
      shiftUp: "셀을 위로 밀기",
      title: "셀 삭제",
      deleteRows: "행 전체 삭제",
      deleteColumns: "열 전체 삭제",
      ok: "확인",
    },
    numberingValue: {
      title: "번호 값 설정",
      mode: "번호 매기기 방식",
      startNewList: "새 목록 시작",
      continueList: "이전 목록에서 계속",
      value: "설정할 번호 값",
      preview: "미리보기: {value}",
      range: "{min}에서 {max} 사이의 정수를 입력하세요",
      failed: "번호를 설정하지 못했습니다",
      submit: "확인",
    },
  },
  units: {
    inch: "in",
    cm: "cm",
  },
  comments: {
    unknown: "알 수 없음",
    addComment: "메모 추가...",
    replyPlaceholder: "답글을 입력하거나 @로 멘션",
    resolve: "해결",
    reopen: "다시 열기",
    edit: "편집",
    deletedDraft: "이 메모를 더 이상 사용할 수 없습니다. 복사할 수 있도록 작성 중인 초안을 유지했습니다.",
    discardDraft: "초안 버리기",
    recoveredDraft: "저장되지 않은 메모 초안",
    editText: "메모 내용",
    saveEdit: "변경 사항 저장",
    editConflict: "이 메모가 변경되었습니다. 작성 중인 초안은 유지되며 취소하면 최신 내용을 확인할 수 있습니다.",
    editRefused: "메모를 저장하지 못했습니다. 작성 중인 초안은 유지됩니다.",
    editPermission: "본인이 작성한 메모만 편집할 수 있습니다.",
    editEmpty: "저장하기 전에 메모 내용을 입력하세요.",
    actions: "메모 작업",
    replyActions: "답글 작업",
    delete: "삭제",
  },
  revisions: {
    paragraphMarkInserted: "단락 나누기 삽입됨",
    paragraphMarksInserted: "단락 나누기 여러 개 삽입됨",
    paragraphMarkDeleted: "단락 나누기 삭제됨",
    paragraphMarksDeleted: "단락 나누기 여러 개 삭제됨",
    paragraphMarkMovedFrom: "단락 나누기 이동 원본",
    paragraphMarksMovedFrom: "단락 나누기 여러 개 이동 원본",
    paragraphMarkMovedTo: "단락 나누기 이동 대상",
    paragraphMarksMovedTo: "단락 나누기 여러 개 이동 대상",
    runPropertiesChanged: "서식 변경됨",
    formattingDetails: {
      bold: "굵게",
      notBold: "굵게 해제",
      italic: "기울임꼴",
      notItalic: "기울임꼴 해제",
      underline: "밑줄",
      strike: "취소선",
      notStrike: "취소선 해제",
      fontFamily: "글꼴",
      fontSize: "글꼴 크기",
      color: "글자 색",
      highlight: "강조 표시",
      alignment: "정렬",
      leftIndent: "왼쪽 들여쓰기",
      rightIndent: "오른쪽 들여쓰기",
      firstLineIndent: "첫 줄 들여쓰기",
      hangingIndent: "내어쓰기",
      spaceBefore: "단락 앞 간격",
      spaceAfter: "단락 뒤 간격",
      direction: "텍스트 방향",
      default: "기본값",
      points: "pt",
      left: "왼쪽",
      center: "가운데",
      right: "오른쪽",
      both: "양쪽",
      start: "시작",
      end: "끝",
      none: "없음",
      single: "단일",
      double: "이중",
      auto: "자동",
      rtl: "오른쪽에서 왼쪽",
      ltr: "왼쪽에서 오른쪽",
    },
    structuralDetails: {
      rowInsert: "표 행 삽입됨",
      rowDelete: "표 행 삭제됨",
      cellInsert: "표 셀 삽입됨",
      cellDelete: "표 셀 삭제됨",
      cellMerge: "셀 병합 변경됨",
      numberingInsert: "번호 매기기 참조 삽입됨",
    },
  },
  contextMenu: {
    ariaLabel: "컨텍스트 메뉴",
    cut: "잘라내기",
    cutShortcut: "Ctrl+X",
    copy: "복사",
    copyShortcut: "Ctrl+C",
    paste: "붙여넣기",
    pasteShortcut: "Ctrl+V",
    pasteWithoutFormatting: "서식 없이 붙여넣기",
    pasteWithoutFormattingShortcut: "Ctrl+Shift+V",
    copyFormatting: "서식 복사",
    pasteFormatting: "서식 붙여넣기",
    pasteFormattingShortcut: "Ctrl+Alt+V",
    delete: "삭제",
    deleteShortcut: "Del",
    selectAll: "모두 선택",
    selectAllShortcut: "Ctrl+A",
    insertLinkShortcut: "Ctrl+K",
    insertPageBreak: "페이지 나누기 삽입",
    insertPageBreakShortcut: "Ctrl+Enter",
    editCustomNode: "{label} 편집",
    removeCustomNode: "{label} 제거",
    removeSectionBreak: "구역 나누기 삭제",
    sectionBreakToContinuous: "연속 구역 나누기로 변경",
    sectionBreakToNextPage: "다음 페이지 구역 나누기로 변경",
    updateField: "필드 업데이트",
    updateFieldShortcut: "F9",
    updateAllFields: "모든 필드 업데이트",
    restartNumbering: "1부터 다시 시작",
    continueNumbering: "번호 이어 매기기",
    setNumberingValue: "번호 값 설정…",
  },
  documentOutline: {
    ariaLabel: "문서 개요",
    closeAriaLabel: "개요 닫기",
    closeTitle: "개요 닫기",
    title: "개요",
    noHeadings: "제목이 없습니다. 문서에 제목 스타일을 추가하면 여기에 표시됩니다.",
  },
  navigation: {
    ariaLabel: "문서 탐색",
    title: "탐색",
    openAriaLabel: "탐색 열기",
    openTitle: "탐색",
    openShortcutTitle: "탐색 ({shortcut})",
    closeAriaLabel: "탐색 닫기",
    closeTitle: "탐색 닫기",
    tabs: {
      headings: "제목",
      find: "찾기",
      goto: "책갈피",
    },
    headings: {
      noHeadings: "제목이 없습니다. 문서에 제목 스타일을 추가하면 여기에 표시됩니다.",
    },
    find: {
      placeholder: "문서 검색",
      inputAriaLabel: "문서 검색",
      clearAriaLabel: "검색 지우기",
      previousAriaLabel: "이전 결과",
      nextAriaLabel: "다음 결과",
      matchCase: "대/소문자 구분",
      wholeWord: "단어 단위로",
      optionsAriaLabel: "검색 옵션",
      resultsAriaLabel: "검색 결과",
      noResults: "일치 항목 없음",
      searching: "검색 중…",
      counter: "{total}개 중 {current}번째 결과",
      counterTruncated: "{total}+개 중 {current}번째 결과",
      total: "{total, plural, one {결과 #개} other {결과 #개}}",
      totalTruncated: "{total, plural, other {결과 #+개}}",
      replace: {
        toggle: "바꾸기",
        toggleTitle: "바꾸기 ({shortcut})",
        placeholder: "바꿀 내용",
        inputAriaLabel: "바꿀 내용",
        replace: "바꾸기",
        replaceAll: "모두 바꾸기",
        replaced: "{count, plural, =0 {바뀐 항목이 없습니다.} one {#개 항목을 바꿨습니다.} other {#개 항목을 바꿨습니다.}}",
        skipped: "{count, plural, one {#개 항목은 변경할 수 없습니다.} other {#개 항목은 변경할 수 없습니다.}}",
        refused: "이 일치 항목은 바꿀 수 없습니다.",
        refusedAll: "일치 항목을 바꿀 수 없습니다.",
      },
    },
    goTo: {
      tabTitle: "책갈피로 이동 ({shortcut})",
      label: "책갈피",
      placeholder: "책갈피 검색",
      listAriaLabel: "책갈피 목록",
      countFiltered: "{total}개 중 {shown}개 표시",
      enterHint: "Enter 키를 눌러 선택한 책갈피로 이동합니다.",
      notFound: "“{name}” 책갈피가 없습니다.",
      failed: "책갈피 위치를 표시하지 못했습니다.",
      typeName: "책갈피 이름을 입력하거나 목록에서 선택하세요.",
      empty: "이 문서에는 책갈피가 없습니다.",
      emptyHint: "텍스트를 선택한 뒤 책갈피를 추가해 이름을 지정하세요.",
      add: "책갈피 추가…",
      noMatches: "일치하는 책갈피가 없습니다.",
      atCaret: "현재 커서 포함",
      places: {
        header: "머리글",
        footer: "바닥글",
        footnote: "각주",
        endnote: "미주",
      },
      groups: {
        body: "본문",
        header: "머리글",
        footer: "바닥글",
        footnote: "각주",
        endnote: "미주",
      },
    },
  },
  viewer: {
    pageIndicator: "{current} / {total}페이지",
  },
  titleBar: {
    untitled: "제목 없음",
    documentNameAriaLabel: "문서 이름",
    menuBarAriaLabel: "메뉴 모음",
  },
  errors: {
    unableToParse: "문서를 해석할 수 없습니다",
    somethingWentWrong: "문제가 발생했습니다",
    errorDescription: "화면을 표시하는 중 오류가 발생했습니다. 다시 시도해 주세요.",
    errorLabel: "오류:",
    componentStack: "컴포넌트 스택:",
    tryAgain: "다시 시도",
    showDetails: "세부 정보 표시",
    hideDetails: "세부 정보 숨기기",
  },
  table: {
    insertRowAbove: "위에 행 삽입",
    insertRowBelow: "아래에 행 삽입",
    insertColumnLeft: "왼쪽에 열 삽입",
    insertColumnRight: "오른쪽에 열 삽입",
    deleteRow: "행 삭제",
    deleteRows: "행 삭제",
    deleteColumn: "열 삭제",
    deleteColumns: "열 삭제",
    moveRowUp: "행을 위로 이동",
    moveRowDown: "행을 아래로 이동",
    moveColumnLeft: "열을 왼쪽으로 이동",
    moveColumnRight: "열을 오른쪽으로 이동",
    dragRow: "끌어서 행 이동",
    dragColumn: "끌어서 열 이동",
    dragTable: "끌어서 표 이동",
    rowOptions: "행 옵션",
    columnOptions: "열 옵션",
    rowGrip: "끌어서 행을 이동하거나 클릭해 행 옵션을 엽니다.",
    columnGrip: "끌어서 열을 이동하거나 클릭해 열 옵션을 엽니다.",
    tableOptions: "표 옵션",
    deleteTable: "표 삭제",
    selectTable: "표 전체 선택",
    select: "선택",
    rows: "행",
    columns: "열",
    cells: "셀",
    selectCell: "셀 선택",
    selectColumn: "열 선택",
    selectRow: "행 선택",
    mergeCells: "셀 병합",
    splitCell: "셀 분할",
    repeatHeaderRow: "머리글 행 반복",
    editingTools: "표 편집 도구",
    label: "표:",
    cellFillColor: "셀 채우기 색",
    borderColor: "테두리 색",
    borderWidth: "테두리 두께",
    clearCellFill: "셀 채우기 지우기",
    borderStyles: {
      single: "실선",
      dashed: "파선",
      dotted: "점선",
      double: "이중선",
      triple: "삼중선",
      thick: "굵은 선",
    },
    borderWidths: {
      halfPt: "0.5 pt",
      onePt: "1 pt",
      oneHalfPt: "1.5 pt",
      twoPt: "2 pt",
      threePt: "3 pt",
    },
    borders: {
      all: "모든 테두리",
      outside: "바깥쪽 테두리",
      inside: "안쪽 테두리",
      none: "테두리 없음",
      top: "위쪽 테두리",
      bottom: "아래쪽 테두리",
      left: "왼쪽 테두리",
      right: "오른쪽 테두리",
      styleAriaLabel: "테두리 스타일",
      tooltip: "테두리",
    },
    moreOptions: "표 옵션 더 보기",
  },
  tableAdvanced: {
    verticalAlignment: "세로 정렬",
    top: "위쪽",
    middle: "가운데",
    bottom: "아래쪽",
    toggleNoWrap: "줄 바꿈 방지 전환",
    toggleHeaderRow: "머리글 행 전환",
    distributeColumns: "열 너비를 같게",
    autoFit: "내용에 맞게 자동 맞춤",
    tableProperties: "표 속성...",
    tableAlignment: "표 정렬",
    alignTableLeft: "표 왼쪽 정렬",
    alignTableCenter: "표 가운데 정렬",
    alignTableRight: "표 오른쪽 정렬",
  },
  imageTransform: {
    tooltip: "변형",
    rotateClockwise: "시계 방향 회전",
    rotateCounterClockwise: "반시계 방향 회전",
    flipHorizontal: "좌우 대칭",
    flipVertical: "상하 대칭",
  },
  imageWrap: {
    inline: "텍스트 줄 안",
    square: "정사각형",
    tight: "빽빽하게",
    through: "투과하여",
    floatLeft: "정사각형 (왼쪽)",
    floatRight: "정사각형 (오른쪽)",
    topAndBottom: "위아래",
    behindText: "텍스트 뒤",
    inFrontOfText: "텍스트 앞",
    tooltipPrefix: "배치: {label}",
    targets: {
      inline: "텍스트 줄 안",
      square: "정사각형",
      squareLeft: "정사각형 (왼쪽)",
      squareRight: "정사각형 (오른쪽)",
      tight: "빽빽하게",
      through: "투과하여",
      topAndBottom: "위아래",
      behind: "텍스트 뒤",
      inFront: "텍스트 앞",
    },
    menu: {
      inLineWithText: "텍스트 줄 안",
      squareLeft: "정사각형 (왼쪽)",
      squareRight: "정사각형 (오른쪽)",
      ariaLabel: "이미지 배치 옵션",
    },
  },
  drop: {
    errors: {
      readOnly: "이 문서는 읽기 전용입니다.",
      noTarget: "편집 가능한 텍스트 영역에 놓으세요.",
      unsupported: "PNG, JPEG, GIF, TIFF 이미지 또는 텍스트를 놓으세요.",
      locked: "잠긴 콘텐츠 안에는 텍스트를 놓을 수 없습니다.",
      otherStory: "문서 본문 텍스트 영역에 놓으세요.",
    },
  },
  imageInsert: {
    errors: {
      title: "그림을 삽입할 수 없습니다",
      emptyFile: "선택한 파일이 비어 있습니다.",
      invalidSignature: "지원하는 PNG, JPEG, GIF 또는 TIFF 이미지 파일이 아닙니다.",
      unsupportedFormat: "삽입을 지원하지 않는 이미지 형식입니다.",
      oversize: "이미지가 허용된 최대 크기를 초과했습니다.",
      busy: "다른 그림을 삽입하는 중입니다. 삽입이 완료된 뒤 다시 시도하세요.",
      refused: "이미지를 삽입하지 못했습니다.",
      staleTarget: "이미지를 삽입하기 전에 문서가 변경되었습니다. 다시 삽입하세요.",
    },
  },
  clipboard: {
    errors: {
      copyTitle: "복사할 수 없습니다",
      cutTitle: "잘라낼 수 없습니다",
      pasteTitle: "붙여넣을 수 없습니다",
    },
  },
  imageProperties: {
    units: {
      points: "pt",
    },
    hyperlink: "하이퍼링크",
    crop: "자르기",
    cropLeft: "왼쪽 (%)",
    cropTop: "위쪽 (%)",
    cropRight: "오른쪽 (%)",
    cropBottom: "아래쪽 (%)",
    resetNaturalSize: "원래 크기로 복원",
    nonPictureHint: "자르기 및 원래 크기 복원은 그림에만 사용할 수 있습니다.",
    errors: {
      invalidDimensions: "너비와 높이에 양수 값을 입력하세요.",
      invalidCrop: "자르기 값은 0에서 100 사이의 백분율이어야 합니다.",
      invalidPosition: "올바른 가로 및 세로 위치 값을 입력하세요.",
      refused: "속성을 적용하지 못했습니다.",
    },
    position: "위치",
    positionUnavailable: "위치 지정은 텍스트 줄 바깥에 배치된 이미지에만 사용할 수 있습니다.",
    positionLocked: "이 그리기 개체는 이동할 수 없습니다.",
    horizontalOffset: "가로 위치",
    verticalOffset: "세로 위치",
    relativeToHorizontal: "가로 기준",
    relativeToVertical: "세로 기준",
  },
  imageAltText: {
    panelTitle: "대체 텍스트",
    title: "제목",
    description: "설명",
  },
  editor: {
    documentContent: "문서 내용",
    previewContent: "제안된 변경 미리보기",
    documentViewport: "문서 페이지",
    showDocumentOutline: "문서 개요 표시",
    linkCopied: "링크를 클립보드에 복사했습니다",
    fontSubstitutionNotice: "문서의 일부 글꼴을 사용할 수 없어 대체 글꼴로 표시합니다: {fonts}",
    spellingIssueCount: "{count, plural, =0 {맞춤법 문제가 없습니다.} one {맞춤법 문제 #개.} other {맞춤법 문제 #개.}}",
    grammarIssueCount: "{count, plural, =0 {문법 문제가 없습니다.} one {문법 문제 #개.} other {문법 문제 #개.}}",
    fontAccessAllow: "글꼴 접근 허용",
    fontAccessNotice: "이 문서의 줄 바꿈과 페이지 나누기를 유지하려면 기기 글꼴 접근을 허용하세요.",
  },
  hyperlinkPopup: {
    displayTextPlaceholder: "표시할 텍스트",
    urlPlaceholder: "https://example.com",
    urlLabel: "URL",
    copyLink: "링크 복사",
    editLink: "링크 편집",
    removeLink: "링크 제거",
    openLink: "링크 열기",
    apply: "적용",
    cancel: "취소",
    insertTitle: "링크 삽입",
    editTitle: "링크 편집",
    inertTarget: "편집기에서 열지 않는 대상을 가리키는 링크입니다",
    bookmarkTarget: "이 문서 안의 위치로 이동합니다",
    refused: "링크를 적용하지 못했습니다. 주소를 확인하고 다시 시도하세요.",
    refusedMissing: "주소 또는 책갈피 이름을 입력하세요.",
    refusedBookmarkName: "사용할 수 없는 책갈피 이름입니다. # 기호 뒤에 책갈피 이름을 입력하세요.",
    refusedAddress: "사용할 수 없는 주소입니다. 웹, 이메일, 전화번호 또는 FTP 주소를 사용하세요.",
  },
  equationPopup: {
    title: "수식 편집",
    inputLabel: "선형 수식",
    placeholder: "수식을 입력하세요 (예: \\matrix(a&b@c&d))",
    apply: "적용",
    delete: "삭제",
    refused: "수식을 적용하지 못했습니다. 수식 문법을 확인하고 다시 시도하세요.",
  },
  contentControl: {
    group: "콘텐츠 컨트롤",
    showAll: "콘텐츠 컨트롤 경계 표시",
    formFill: "양식 입력 모드",
    inspector: "콘텐츠 컨트롤 속성",
    remove: "콘텐츠 컨트롤 제거",
    inspectorPanel: {
      title: "콘텐츠 컨트롤",
      alias: "제목",
      tag: "태그",
      type: "유형",
      lock: "잠금",
      placeholder: "자리 표시자",
      bound: "데이터 연결",
      empty: "—",
      yes: "예",
      no: "아니요",
      boundNote: "외부 데이터에 연결된 컨트롤이므로 편집할 수 없습니다.",
      lockedNote: "이 컨트롤은 내용 편집이 잠겨 있습니다.",
    },
    types: {
      richText: "서식 있는 텍스트",
      plainText: "일반 텍스트",
      checkbox: "확인란",
      dropdown: "드롭다운 목록",
      comboBox: "콤보 상자",
      date: "날짜",
      picture: "그림",
      buildingBlockGallery: "문서 블록 갤러리",
      repeatingSection: "반복 구역",
    },
    gallery: {
      empty: "이 문서에는 해당 갤러리의 문서 블록이 없습니다.",
    },
    lock: {
      unlocked: "잠금 해제됨",
      sdtLocked: "컨트롤 삭제 잠금",
      contentLocked: "내용 편집 잠금",
      sdtContentLocked: "컨트롤 및 내용 모두 잠금",
    },
    calendar: {
      today: "오늘",
      previousMonth: "이전 달",
      nextMonth: "다음 달",
      month: "월",
      year: "연도",
    },
  },
  headerFooter: {
    chromeAriaLabel: "머리글 및 바닥글 편집",
    header: "머리글",
    footer: "바닥글",
    addHeaderHint: "두 번 클릭해 머리글 추가",
    addFooterHint: "두 번 클릭해 바닥글 추가",
    editHeaderHint: "두 번 클릭해 머리글 편집",
    editFooterHint: "두 번 클릭해 바닥글 편집",
    firstPageHeader: "첫 페이지 머리글",
    firstPageFooter: "첫 페이지 바닥글",
    evenPageHeader: "짝수 페이지 머리글",
    evenPageFooter: "짝수 페이지 바닥글",
    sameAsPrevious: "이전 구역과 같음",
    sameAsPreviousHint: "편집 내용이 이전 구역 페이지에도 함께 적용됩니다.",
    options: "옵션",
    differentFirstPage: "첫 페이지를 다르게 지정",
    differentOddEven: "홀짝 페이지를 다르게 지정",
    differentOddEvenHint: "문서 전체에 적용됩니다.",
    linkToPrevious: "이전 구역에 연결",
    unlinkFromPrevious: "이전 구역과 연결 해제",
    linkConfirmHeader: "이 머리글을 삭제하고 이전 구역의 머리글을 사용할까요?",
    linkConfirmFooter: "이 바닥글을 삭제하고 이전 구역의 바닥글을 사용할까요?",
    linkConfirmYes: "예",
    linkConfirmNo: "아니요",
    headerDistance: "가장자리에서 머리글까지 거리",
    footerDistance: "가장자리에서 바닥글까지 거리",
    removeHeader: "머리글 제거",
    removeFooter: "바닥글 제거",
    insertPageNumber: "현재 페이지 번호 삽입",
    insertTotalPages: "전체 페이지 수 삽입",
    insertSectionPages: "구역 페이지 수 삽입",
    insertPageXofY: "X / Y 형식 페이지 번호 삽입",
  },
  formattingMarks: {
    pageBreak: "페이지 나누기",
    columnBreak: "단 나누기",
    sectionBreakContinuous: "구역 나누기 (연속)",
    sectionBreakNextPage: "구역 나누기 (다음 페이지)",
    sectionBreakEvenPage: "구역 나누기 (짝수 페이지)",
    sectionBreakOddPage: "구역 나누기 (홀수 페이지)",
    sectionBreakNextColumn: "구역 나누기 (새 단)",
    pageBreakBefore: "단락 앞 페이지 나누기",
    keepWithNext: "다음 단락과 함께 유지",
    keepLinesTogether: "줄을 함께 유지",
  },
  image: {
    unsupportedFormat: "지원하지 않는 이미지 형식 ({format})",
    placeholder: {
      chart: "차트를 표시할 수 없음",
      diagram: "지원하지 않는 다이어그램",
      shape: "지원하지 않는 도형",
      group: "지원하지 않는 도형 그룹",
      textbox: "지원하지 않는 텍스트 상자",
      canvas: "지원하지 않는 그리기 캔버스",
      graphic: "지원하지 않는 그래픽",
    },
    missingResource: "이미지 누락",
    externalResource: "외부 이미지를 불러오지 않음",
    invalidResource: "올바르지 않은 이미지",
    contentMismatch: "이미지 데이터가 형식과 일치하지 않음",
    decodeFailed: "이미지를 디코딩하지 못함",
    resourceLimit: "이미지 크기 한도 초과",
    pendingResource: "이미지 불러오는 중",
  },
  imageOverlay: {
    selection: "선택된 이미지",
    selectionShape: "선택된 도형",
    locked: "이 상자는 이동하거나 크기를 조절할 수 없습니다",
    textLocked: "이 상자의 텍스트는 편집할 수 없습니다",
    handle: {
      n: "위쪽 가장자리 크기 조절",
      ne: "오른쪽 위 모서리 크기 조절",
      e: "오른쪽 가장자리 크기 조절",
      se: "오른쪽 아래 모서리 크기 조절",
      s: "아래쪽 가장자리 크기 조절",
      sw: "왼쪽 아래 모서리 크기 조절",
      w: "왼쪽 가장자리 크기 조절",
      nw: "왼쪽 위 모서리 크기 조절",
    },
  },
  ruler: {
    horizontal: "가로 눈금자",
    vertical: "세로 눈금자",
    firstLineIndent: "첫 줄 들여쓰기",
    hangingIndent: "내어쓰기",
    leftIndent: "왼쪽 들여쓰기",
    rightIndent: "오른쪽 들여쓰기",
    topMargin: "위쪽 여백",
    bottomMargin: "아래쪽 여백",
    tabStop: "탭 정지 위치: {alignment}, {position}",
  },
  loading: {
    label: "불러오는 중",
  },
  openFailure: {
    title: "이 파일을 열지 못했습니다",
    reasons: {
      damaged: "파일을 읽을 수 없습니다. 파일이 손상되었거나 다른 형식일 수 있습니다. 워드 프로그램에서 .docx로 다시 저장한 뒤 시도하세요.",
      notDocx: ".docx 문서가 아닙니다. .docx 파일을 선택하거나 워드 프로그램에서 .docx로 저장한 뒤 다시 시도하세요.",
      legacyFormat: "이전 .doc 형식으로 된 파일입니다. 정밀 편집으로 열거나 .docx로 변환한 뒤 다시 시도하세요.",
      passwordProtected: "암호로 보호된 문서입니다. 암호를 해제하고 다시 저장한 뒤 여세요.",
      tooLarge: "파일이 너무 크거나 복잡해 여기서 열 수 없습니다. 페이지나 이미지를 줄인 사본으로 시도하세요.",
      blocked: "보안상 열 수 없는 요소가 포함된 파일입니다. 워드 프로그램에서 .docx로 다시 저장한 뒤 시도하세요.",
      unknown: "파일을 여는 중 문제가 발생했습니다. 다시 시도하거나 다른 사본을 열어 보세요.",
    },
    code: "오류 코드: {code}",
  },
  notes: {
    delete: "각주/미주 삭제",
    convertToEndnote: "미주로 변환",
    convertToFootnote: "각주로 변환",
    scope: "적용 대상",
    scopeDocument: "문서 전체",
    scopeSection: "현재 구역",
    previewFallback: "각주",
    openHint: "두 번 클릭해 열기",
    chromeAriaLabel: "각주/미주 편집",
    menuAriaLabel: "각주/미주 작업",
    editingRegion: "{kind} {number}",
    footnoteKind: "각주",
    endnoteKind: "미주",
    convertAllFootnotes: "모든 각주를 미주로 변환",
    convertAllEndnotes: "모든 미주를 각주로 변환",
    inheritedValue: "(상속됨)",
  },
  reviewers: {
    label: "검토자",
    markupOptions: "변경 표시 옵션",
    all: "전체",
  },
  editingMode: {
    label: "편집 모드",
    editing: "편집",
    editingHint: "문서를 직접 편집합니다",
    suggesting: "변경 제안",
    suggestingHint: "편집 내용을 변경 제안으로 기록합니다",
    viewing: "보기",
    viewingHint: "읽기 전용으로 열람합니다",
  },
  collaboration: {
    participants: "문서 참여자",
    moreParticipants: "{count, plural, one {외 #명} other {외 #명}}",
    status: {
      connecting: "문서에 연결하는 중…",
      offline: "오프라인 상태입니다. 계속 편집할 수 있으며 연결이 복구되면 동기화됩니다.",
      offlinePaused: "오프라인 상태입니다. 연결이 복구되면 편집을 다시 시작합니다.",
      syncing: "최신 변경 사항을 동기화하는 중…",
      waiting: "최신 변경 사항을 기다리는 중…",
      stalled: "최신 변경 사항을 받지 못했습니다. 공유 문서를 다시 불러오려면 재참여하세요.",
      editRefused: "마지막 변경 사항을 공유하지 못해 실행 취소되었습니다.",
      outOfSync: "공유 문서와 동기화 상태가 어긋났습니다.",
      upgrading: "업데이트를 위해 편집이 일시 중지되었습니다. 자동으로 다시 연결되도록 탭을 유지하세요.",
      reloadRequired: "전송되지 않은 변경 사항의 사본을 저장한 뒤 탭을 새로 고쳐 편집을 계속하세요.",
      upgradeRequired: "공유 문서와 버전이 다릅니다. 사본을 저장한 뒤 관리자에게 문의하세요.",
      newRoomRequired: "공유 세션을 계속할 수 없습니다. 사본을 저장하고 다시 공유하세요.",
      rejoin: "다시 참여",
    },
  },
  review: {
    displayForReview: "검토용 표시",
    simpleMarkup: "간단한 변경 표시",
    allMarkup: "모든 변경 표시",
    noMarkup: "변경 표시 없음",
    original: "원본",
    previousChange: "이전 변경",
    nextChange: "다음 변경",
    acceptAllChanges: "표시된 변경 모두 적용",
    rejectAllChanges: "표시된 변경 모두 취소",
    protectDocument: "양식 입력용 문서 보호",
    compareDocuments: "문서 비교",
    ariaLabel: "검토",
    empty: "변경 내용이나 메모가 없습니다",
    emptyInBalloons: "이 창에 표시할 항목이 없습니다. 표시된 변경 추적은 풍선으로 열립니다.",
    accept: "적용",
    reject: "취소",
    deleteComment: "메모 삭제",
    discardChange: "변경 취소",
    reply: "답글",
    inserted: "추가됨",
    deleted: "삭제됨",
    movedFrom: "이동 원본",
    movedTo: "이동 대상",
    structural: "문서 구조 변경됨",
    replyRefused: "답글을 등록하지 못했습니다.",
    refusedRefresh: "문서를 새로 고치는 중입니다. 잠시 후 다시 시도하세요.",
    refusedViewing: "보기 모드로 열려 있습니다. 먼저 편집 또는 변경 제안 모드로 전환하세요.",
    refusedProtected: "문서의 이 영역은 보호되어 있습니다. 문서 소유자에게 보호 해제를 요청하세요.",
    refusedCollaboration: "공유 세션을 기다리는 중입니다. 잠시 후 다시 시도하세요.",
    refusedSessionEnded: "공유 세션이 종료되었습니다. 문서를 다시 불러와 검토를 계속하세요.",
    refusedRetainedStructure: "추적되지 않는 표를 포함한 행이므로 유지됩니다. 삭제하려면 변경 추적을 끄고 행을 삭제하세요.",
    refusedIncompleteGroup: "삭제된 상위 행이나 필터로 숨겨진 변경 등 다른 변경과 함께 처리해야 합니다. 해당 변경을 먼저 처리하거나 필터를 해제하세요.",
    refusedUnsupported: "이 변경 항목은 여기서 처리할 수 없습니다. 그대로 두거나 변경 추적을 끄고 편집하세요.",
    refusedStale: "이미 적용·취소되었거나 변경된 항목입니다. 최신 변경 목록을 확인하세요.",
    refusedLockedContent: "콘텐츠 컨트롤로 잠긴 텍스트이므로 변경할 수 없습니다. 문서 소유자에게 잠금 해제를 요청하세요.",
    refusedBoundContent: "외부 데이터에 연결된 콘텐츠 컨트롤의 변경이므로 여기서 적용하거나 취소할 수 없습니다.",
    actionRefused: "이 변경을 처리하지 못했습니다.",
    showPane: "메모 표시",
    resolved: "해결됨",
    showResolvedComment: "해결된 메모 표시",
    replaced: "바뀜",
    replacedWith: "→",
    commentRefused: "메모를 추가하지 못했습니다.",
    commentTargetLost: "원래 선택 영역이 변경되었습니다. 초안을 복사한 뒤 취소하고 텍스트를 다시 선택하세요.",
    replyCount: "답글 {count}개",
    trackedChange: "변경 추적",
    changeAnnouncement: "{author}님의 {change}: {text}",
    replyTargetResolved: "변경 항목이 이미 처리되어 답글을 등록하지 않았습니다.",
  },
  textFormField: {
    title: "텍스트 양식 필드 옵션",
    defaultText: "기본 텍스트",
    apply: "확인",
    cancel: "취소",
    unavailable: "이 필드는 변경할 수 없습니다.",
    edit: "필드 편집…",
    type: "유형",
    regular: "일반 텍스트",
    number: "숫자",
    date: "날짜",
    preservedType: "보존된 필드 유형",
    maxLength: "최대 길이 (0 = 제한 없음)",
    format: "서식",
    noFormat: "서식 없음",
    enabled: "입력 허용",
    invalidOptions: "기본값, 유형, 서식, 최대 길이를 확인하세요.",
    invalidTitle: "올바르지 않은 필드 값",
    invalidNumber: "유효한 숫자를 입력해야 합니다. 필드 값이 지워집니다.",
    invalidDate: "유효한 날짜를 입력해야 합니다. 필드 값이 지워집니다.",
    invalidValue: "필드를 벗어나기 전에 올바른 값을 입력하세요.",
    selected: "필드 전체가 선택되었습니다. 양식 보호가 해제된 상태에서는 입력 시 필드가 대체됩니다.",
    editing: "텍스트 양식 필드 내부에 커서가 있습니다.",
    uppercase: "모두 대문자",
    lowercase: "모두 소문자",
    firstCapital: "첫 글자만 대문자",
    titleCase: "단어 첫 글자 대문자",
  },
  revisionMarkup: {
    title: "변경 추적 옵션",
    markup: "변경 표시",
    insertions: "삽입",
    deletions: "삭제",
    changedLines: "변경된 줄 표시선",
    moves: "이동",
    movedFrom: "이동 원본",
    movedTo: "이동 대상",
    tableCells: "표 셀 강조 표시",
    formatting: "서식",
    trackMoves: "이동 추적",
    trackFormatting: "서식 추적",
    trackMovesNote: "끄면 이동이 삽입과 삭제로 표시됩니다.",
    trackFormattingNote: "끄면 새 서식 변경은 추적하지 않고 텍스트 편집만 추적합니다.",
    insertedCells: "삽입된 셀",
    deletedCells: "삭제된 셀",
    mergedCells: "병합된 셀",
    splitCells: "분할된 셀",
    preview: "변경 표시선 위치 미리보기",
    reset: "기본값으로 재설정",
    cancel: "취소",
    ok: "확인",
    cells: "셀 색상",
    insertionsBackground: "삽입 배경색",
    deletionsBackground: "삭제 배경색",
    movedFromBackground: "이동 원본 배경색",
    movedToBackground: "이동 대상 배경색",
    formattingBackground: "서식 변경 배경색",
    insertionsColor: "삽입 색상",
    deletionsColor: "삭제 색상",
    changedLinesColor: "변경된 줄 색상",
    movedFromColor: "이동 원본 색상",
    movedToColor: "이동 대상 색상",
    formattingColor: "서식 변경 색상",
    values: {
      none: "없음",
      colorOnly: "색상만",
      bold: "굵게",
      italic: "기울임꼴",
      underline: "밑줄",
      doubleUnderline: "이중 밑줄",
      strikethrough: "취소선",
      doubleStrikethrough: "이중 취소선",
      hidden: "숨김",
      caret: "캐럿 (^)",
      pound: "샵 (#)",
      leftBorder: "왼쪽 테두리",
      rightBorder: "오른쪽 테두리",
      outsideBorder: "바깥쪽 테두리",
      byAuthor: "작성자별",
      auto: "자동",
      black: "검정",
      blue: "파랑",
      turquoise: "청록",
      green: "초록",
      pink: "분홍",
      red: "빨강",
      yellow: "노랑",
      white: "흰색",
      darkBlue: "진한 파랑",
      teal: "록청",
      darkGreen: "진한 초록",
      violet: "보라",
      darkRed: "진한 빨강",
      darkYellow: "진한 노랑",
      gray50: "회색 50%",
      gray25: "회색 25%",
      lightBlue: "연한 파랑",
      lightYellow: "연한 노랑",
      lightOrange: "연한 주황",
      lightPurple: "연한 보라",
      lightGreen: "연한 초록",
      gray: "회색",
    },
  },
  compareDocuments: {
    title: "문서 비교",
    description: "이 문서의 다른 버전을 선택하면 차이점이 변경 추적 항목으로 표시됩니다.",
    trackedChangesAccepted: "열려 있는 문서에 변경 추적이 있어 모두 적용된 것으로 간주하고 비교합니다.",
    trackedChangesKept: "열려 있는 문서의 변경 추적을 유지한 채 그 위에 차이점을 기록합니다.",
    keepTrackedChanges: "열린 문서의 변경 추적 유지",
    revisedFile: "비교할 문서",
    author: "변경 작성자",
    detectFormatting: "서식 변경 포함",
    compare: "비교",
    cancel: "취소",
    comparing: "비교하는 중…",
    noDifferences: "두 문서 사이에 차이점이 없습니다.",
    recorded: "{count, plural, one {비교 결과 변경 #개를 기록했습니다.} other {비교 결과 변경 #개를 기록했습니다.}}",
    recordedNoRevisions: "변경 추적 없이 문서를 업데이트했습니다.",
    phases: {
      reading: "문서를 읽는 중…",
      comparing: "비교하는 중…",
      checking: "결과를 확인하는 중…",
      applying: "변경 사항을 적용하는 중…",
    },
    errors: {
      invalidOptions: "비교 옵션이 올바르지 않습니다.",
      invalidOriginal: "열려 있는 문서를 비교용으로 읽을 수 없습니다.",
      invalidRevised: "선택한 파일은 비교할 수 있는 문서가 아닙니다.",
      tooLarge: "문서가 너무 커서 비교할 수 없습니다.",
      unsupportedContent: "변경 추적으로 표시할 수 없는 영역에 차이가 있습니다.",
      unavailable: "이 문서에서는 문서 비교를 사용할 수 없습니다.",
      protected: "편집이 보호된 문서입니다.",
      collaboration: "공동 편집 세션에서는 문서 비교를 사용할 수 없습니다.",
      viewing: "읽기 전용 보기 모드로 열린 문서입니다.",
      closed: "문서 비교가 취소되었습니다.",
      empty: "선택한 파일이 비어 있습니다.",
      busy: "다른 비교, 미리보기 또는 새로 고침이 실행 중입니다. 완료된 뒤 다시 시도하세요.",
      documentChanged: "비교하는 동안 문서가 변경되었습니다. 다시 비교하세요.",
      failed: "문서를 비교하지 못했습니다.",
    },
    reasons: {
      lockedContent: "잠기거나 데이터에 연결된 콘텐츠 컨트롤 내부에 차이가 있어 검토할 수 없습니다. 잠금이나 연결을 해제한 뒤 다시 비교하세요.",
      unresolvedRevisions: "적용할 수 없는 변경 추적이 포함되어 있습니다. 해당 문서에서 변경 내용을 먼저 처리한 뒤 다시 비교하세요.",
      untrackedContent: "첨부 파일 등 변경 추적으로 표시할 수 없는 콘텐츠에 차이가 있습니다.",
      unrecordedSettings: "비교 대상 문서에 변경 취소로 되돌릴 수 없는 구역 또는 표 설정이 추가되어 있습니다.",
      headerFooter: "다른 문서에 대응하는 구역이 없는 앞쪽 구역의 머리글 또는 바닥글에 차이가 있습니다.",
      packageStructure: "열려 있는 문서 구조에 비교 결과를 담을 수 없습니다.",
      originalRevisions: "열린 문서의 일부 변경 추적(이동된 텍스트, 표 설정 변경, 양쪽 모두 바뀐 서식 등)을 유지할 수 없습니다. 유지를 해제하고 다시 비교하세요.",
      unverified: "비교 결과가 두 문서를 정확히 재현하지 못해 적용하지 않았습니다.",
    },
    readFailed: "선택한 파일을 읽지 못했습니다.",
    fileRequired: "먼저 비교할 문서를 선택하세요.",
  },
  chart: {
    insert: "차트",
    insertType: "{type} 차트 삽입",
    edit: "차트 편집…",
    sample: {
      category: "항목 {number}",
      series: "계열 {number}",
      name: "차트 {number}",
    },
    pane: {
      title: "차트",
      close: "차트 창 닫기",
      emptyTitle: "선택된 차트 없음",
      emptyBody: "편집할 차트를 문서에서 선택하세요.",
      notEditableTitle: "이 차트는 편집할 수 없습니다",
    },
    types: {
      columnClustered: "묶은 세로 막대형",
      columnStacked: "누적 세로 막대형",
      columnPercentStacked: "100% 기준 누적 세로 막대형",
      barClustered: "묶은 가로 막대형",
      barStacked: "누적 가로 막대형",
      barPercentStacked: "100% 기준 누적 가로 막대형",
      line: "꺾은선형",
      lineMarkers: "표식이 있는 꺾은선형",
      area: "영역형",
      areaStacked: "누적 영역형",
      areaPercentStacked: "100% 기준 누적 영역형",
      pie: "원형",
      doughnut: "도넛형",
      radar: "방사형",
      scatter: "분산형",
      scatterLines: "선 있는 분산형",
      other: "기타 유형",
    },
    format: {
      type: "차트 유형",
      elements: "차트 요소",
      showTitle: "제목",
      titleText: "제목 텍스트",
      defaultTitle: "차트 제목",
      legend: "범례",
      legendPositions: {
        none: "없음",
        top: "위쪽",
        bottom: "아래쪽",
        left: "왼쪽",
        right: "오른쪽",
      },
      dataLabels: "데이터 레이블",
      gridlines: "눈금선",
      axes: "축",
      categoryAxisTitle: "항목 축 제목",
      valueAxisTitle: "값 축 제목",
      xAxisTitle: "가로(X) 축 제목",
      yAxisTitle: "세로(Y) 축 제목",
      axisTitleHelp: "축 제목을 표시하지 않으려면 비워 두세요.",
      axesOff: "이 설정을 사용하려면 축 표시를 켜세요.",
      typeChangeRemoved: "이 차트 유형은 지정한 색상이나 축 제목을 유지하지 않습니다. 실행 취소로 되돌릴 수 있습니다.",
      typeChangeHint: "일부 차트 유형은 지정한 색상이나 축 제목을 유지하지 않습니다.",
      pieFirstSeries: "원형 차트는 첫 번째 계열만 표시합니다.",
      colors: "색상",
      seriesColor: "{name} 색상",
      openColors: "{name} 색상 선택",
      colorLighter: "{color}, {percent}% 더 밝게",
      colorDarker: "{color}, {percent}% 더 어둡게",
    },
    data: {
      categories: "항목",
      xValues: "X 값",
      seriesName: "계열 {number} 이름",
      categoryLabel: "항목 {number}",
      xValueLabel: "X 값 {number}",
      cellLabel: "{series}, {category}",
      addCategory: "항목 추가",
      addSeries: "계열 추가",
      help: "Enter 키를 누르거나 입력란을 벗어나면 적용됩니다. 값이 없으면 비워 두세요.",
      workbookKept: "내장 통합 문서의 기존 값은 유지되며 차트에는 입력한 값이 표시됩니다.",
      workbookExternal: "연결된 통합 문서에서 데이터를 가져오던 차트입니다. 입력한 값을 표시하고 외부 연결 갱신을 중단합니다.",
      name: "이름",
      series: "계열",
      unnamed: "이름 없는 계열",
      removeCategoryNamed: "{name} 항목 제거",
      removeSeriesNamed: "{name} 계열 제거",
      fieldErrors: {
        number: "숫자를 입력하거나 셀을 비워 두세요.",
        xNumber: "각 X 값에 숫자를 입력하세요.",
        tooLong: "255자 이하로 입력하세요.",
        limit: "차트에는 최소 1개 계열·1개 항목이 있어야 하며 최대 255개 계열·4,000개 항목까지 지원합니다.",
      },
      removeSeries: "계열 제거",
    },
    errors: {
      noChart: "차트 하나를 선택하세요.",
      noData: "차트에 데이터 계열이 없습니다.",
      combination: "두 가지 이상의 차트 유형이 혼합된 콤보 차트입니다.",
      unsupportedType: "이 차트 유형의 데이터는 편집할 수 없습니다.",
      filtered: "숨겨진 계열이 있는 차트입니다.",
      multiLevel: "다단계 항목이 사용된 차트입니다.",
      mixedCategories: "계열마다 서로 다른 항목을 사용하는 차트입니다.",
      tooLarge: "편집 가능한 데이터 크기를 초과한 차트입니다.",
      empty: "차트에는 최소 하나의 계열과 하나의 항목이 필요합니다.",
      invalidText: "차트에 저장할 수 없는 문자가 이름이나 레이블에 포함되어 있습니다.",
      notNumber: "모든 데이터 값은 숫자여야 합니다.",
      layout: "차트 셀 참조가 단일 표 형태가 아니므로 이름과 값만 변경할 수 있습니다.",
      workbook: "내장 통합 문서에 반영할 수 없습니다. 계열 이름을 서로 다르게 지정하고 데이터 옆 셀을 비워 두세요.",
      noAxes: "축이 없는 차트 유형입니다.",
      sameType: "이미 해당 차트 유형입니다.",
      unsupported: "지원하지 않는 차트 변경입니다.",
      invalidValue: "차트에 사용할 수 없는 값입니다.",
      suggesting: "변경 제안 모드에서는 차트를 수정할 수 없습니다. 편집 모드로 전환하세요.",
    },
  },
  shape: {
    formatShape: "도형 서식…",
    pane: {
      title: "도형 서식",
      close: "도형 서식 창 닫기",
      emptyTitle: "선택된 도형 없음",
      emptyBody: "서식을 지정할 도형, 텍스트 상자 또는 선을 문서에서 선택하세요.",
      fill: "채우기",
      outline: "윤곽선",
      noFill: "채우기 없음",
      noOutline: "선 없음",
      fillColor: "채우기 색",
      outlineColor: "윤곽선 색",
      openFillColors: "채우기 색 선택",
      openOutlineColors: "윤곽선 색 선택",
      fillHex: "채우기 16진수 색상",
      outlineHex: "윤곽선 16진수 색상",
      hexHelp: "#RRGGBB 또는 색상 이름을 입력하고 Enter 키를 누르세요.",
      transparency: "투명도 (%)",
      width: "두께 (pt)",
      widthPreset: "두께 프리셋",
      widthPoints: "{value} pt",
      otherWidth: "기타 두께",
      readOnlyFill: "채우기 유형: {fill}. 바꾸려면 단색 또는 채우기 없음을 선택하세요.",
      mixedOutline: "그룹 안의 도형들이 서로 다른 윤곽선을 사용하고 있습니다.",
      fillTypes: {
        solid: "단색",
        none: "채우기 없음",
        gradient: "그라데이션",
        pattern: "패턴",
        picture: "그림",
        mixed: "혼합",
      },
      errors: {
        color: "#RRGGBB 형식 또는 색상 이름을 입력하세요.",
        transparency: "0에서 100 사이의 숫자를 입력하세요.",
        width: "0.25에서 1584 pt 사이의 두께를 입력하세요.",
        noSolidFill: "먼저 채우기 색을 선택하세요.",
        dash: "목록에서 대시 종류를 선택하세요.",
      },
      dash: "대시 종류",
      dashes: {
        solid: "실선",
        sysDot: "둥근 점선",
        sysDash: "사각 점선",
        dash: "파선",
        dashDot: "일점쇄선",
        lgDash: "긴 파선",
        lgDashDot: "긴 일점쇄선",
        lgDashDotDot: "긴 이점쇄선",
        sysDashDot: "사각 일점쇄선",
        sysDashDotDot: "사각 이점쇄선",
        dot: "점선",
        custom: "사용자 지정",
      },
    },
    errors: {
      noShape: "도형, 텍스트 상자 또는 선 하나를 선택하세요.",
      noSolidFill: "단색 채우기가 없습니다. 먼저 채우기 색을 선택하세요.",
      mixedFill: "그룹 안의 도형들이 서로 다른 채우기를 사용합니다. 색상을 선택하면 일괄 적용됩니다.",
      legacyTransparency: "이전 형식 도형에는 투명도 설정을 지원하지 않습니다.",
      outOfRange: "허용 범위를 벗어난 값입니다.",
      staleSelection: "선택 상태가 변경되었습니다. 도형을 다시 선택하세요.",
    },
  },
  writeLock: {
    refresh: "문서를 새로 고치는 동안 편집이 일시 중지됩니다.",
    preview: "미리보기가 열려 있는 동안 편집이 일시 중지됩니다. 계속하려면 미리보기를 적용하거나 닫으세요.",
    readOnly: "이 문서는 읽기 전용입니다.",
    viewing: "보기 모드로 열려 있습니다. 수정하려면 편집 또는 변경 제안 모드로 전환하세요.",
    protected: "보호된 문서입니다. 허용된 일부 항목만 변경할 수 있습니다.",
    tableOfContents: "목차 항목은 읽기 전용입니다.",
    contentLocked: "잠긴 콘텐츠입니다.",
    dataBound: "데이터에 연결된 콘텐츠이므로 여기서 편집할 수 없습니다.",
  },
  fieldUpdate: {
    message: "이 문서는 필드 업데이트를 요청합니다. 저장된 필드 결과가 최신 상태가 아닐 수 있습니다.",
    update: "필드 업데이트",
    dismiss: "닫기",
    ariaLabel: "필드 업데이트 안내",
  },
  layout: {
    hyphenation: "자동 하이픈 넣기",
  },
  language: {
    label: "언어",
    hyphenates: "하이픈 지원",
  },
};

const IRONCALC_KO_TRANSLATIONS = {
  color_picker: {
    add: "새 색상 추가",
    apply: "색상 적용",
    cancel: "취소",
    default: "기본값",
    no_fill: "채우기 없음",
    recent: "최근 사용",
    standard_colors: "표준 색",
    themed_colors: "테마 색",
    title: "색상 선택",
  },
  common: {
    apply: "적용",
    cancel: "취소",
  },
  conditional_formatting: {
    add_new_rule: "새 규칙 추가",
    apply: "변경 사항 적용",
    apply_preset: "프리셋 스타일 적용",
    apply_to: "적용 범위",
    apply_to_placeholder: "예: A1:B10",
    apply_to_range: "범위",
    back_to_list: "목록으로 돌아가기",
    cancel: "취소",
    color_scale_maximum: "최댓값",
    color_scale_midpoint: "중간값",
    color_scale_minimum: "최솟값",
    color_scale_settings: "설정",
    color_scale_type_formula: "수식",
    color_scale_type_max: "최댓값",
    color_scale_type_min: "최솟값",
    color_scale_type_none: "없음",
    color_scale_type_number: "숫자",
    color_scale_type_percent: "백분율",
    color_scale_type_percentile: "백분위수",
    data_bars_gradient_fill: "그라데이션 채우기",
    data_bars_maximum: "최댓값",
    data_bars_minimum: "최솟값",
    data_bars_negative: "음수",
    data_bars_positive: "양수",
    data_bars_preferences: "표시 옵션",
    data_bars_settings: "설정",
    data_bars_show_value: "셀 값 표시",
    data_bars_solid_fill: "단색 채우기",
    data_bars_type_automatic: "자동",
    default_styles: "프리셋",
    delete_rule: "규칙 삭제",
    desc_cell_value: "셀 값 {{op}}",
    desc_cell_value_between: "셀 값이 {{value}} ~ {{value2}} 사이",
    desc_cell_value_not_between: "셀 값이 {{value}} ~ {{value2}} 사이가 아님",
    desc_color_scale: "색조",
    desc_data_bars: "데이터 막대",
    desc_date: "날짜 {{op}}",
    desc_date_between: "날짜가 {{value}} ~ {{value2}} 사이",
    desc_date_not_between: "날짜가 {{value}} ~ {{value2}} 사이가 아님",
    desc_formula: "수식: {{value}}",
    desc_op_begins_with: "시작 문자",
    desc_op_between: "사이",
    desc_op_contains: "포함",
    desc_op_does_not_contain: "미포함",
    desc_op_ends_with: "끝 문자",
    desc_op_equals: "일치",
    desc_op_in_last_7_days: "최근 7일",
    desc_op_in_next_7_days: "다음 7일",
    desc_op_last_month: "지난달",
    desc_op_last_week: "지난주",
    desc_op_last_year: "작년",
    desc_op_next_month: "다음 달",
    desc_op_next_week: "다음 주",
    desc_op_next_year: "내년",
    desc_op_not_between: "사이가 아님",
    desc_op_this_month: "이번 달",
    desc_op_this_week: "이번 주",
    desc_op_this_year: "올해",
    desc_op_today: "오늘",
    desc_op_tomorrow: "내일",
    desc_op_yesterday: "어제",
    desc_text: "텍스트 {{op}}",
    desc_text_value: "텍스트 {{op}} '{{value}}'",
    duplicate_rule: "규칙 복제",
    edit_rule: "규칙 편집",
    empty_message1: "아직 조건부 서식 규칙이 없습니다.",
    empty_message2: "'새로 추가'를 눌러 규칙을 만드세요.",
    filter_label: "표시 대상",
    filter_selection: "선택 영역",
    filter_this_sheet: "현재 시트",
    format_rules: "서식 규칙",
    format_style: "서식 스타일",
    formula_error_invalid: "올바르지 않은 수식입니다",
    formula_error_must_start_with_equals: "수식은 = 기호로 시작해야 합니다",
    formula_placeholder: "예: =A1>0",
    highlight_cells_if: "셀 강조 조건...",
    icon_sets_else: "그 외",
    icon_sets_icons: "아이콘",
    icon_sets_mode_preset: "아이콘 집합",
    icon_sets_ratings: "등급",
    icon_sets_settings: "설정",
    icon_sets_show_value: "셀 값 표시",
    icon_sets_when_value_is: "값 조건",
    move_down: "우선순위 낮추기",
    move_up: "우선순위 높이기",
    new: "새로 추가",
    no_search_results: "검색과 일치하는 규칙이 없습니다.",
    op_begins_with: "다음으로 시작",
    op_between: "다음 값 사이",
    op_contains: "다음을 포함",
    op_does_not_contain: "다음을 포함하지 않음",
    op_does_not_equal: "다음과 같지 않음",
    op_ends_with: "다음으로 끝남",
    op_equals: "다음과 같음",
    op_greater_than: "다음보다 큼",
    op_greater_than_or_equal: "다음보다 크거나 같음",
    op_in_last_7_days: "최근 7일",
    op_in_next_7_days: "다음 7일",
    op_last_month: "지난달",
    op_last_week: "지난주",
    op_last_year: "작년",
    op_less_than: "다음보다 작음",
    op_less_than_or_equal: "다음보다 작거나 같음",
    op_next_month: "다음 달",
    op_next_week: "다음 주",
    op_next_year: "내년",
    op_not_between: "다음 값 사이가 아님",
    op_this_month: "이번 달",
    op_this_week: "이번 주",
    op_this_year: "올해",
    op_today: "오늘",
    op_tomorrow: "내일",
    op_yesterday: "어제",
    rule_type_blanks: "빈 셀",
    rule_type_cell_value: "셀 값...",
    rule_type_date: "날짜...",
    rule_type_duplicate_values: "중복 값",
    rule_type_errors: "오류",
    rule_type_formula: "수식",
    rule_type_no_blanks: "비어 있지 않은 셀",
    rule_type_no_errors: "오류 없음",
    rule_type_text: "텍스트...",
    rule_type_unique_values: "고유 값",
    rule_value_placeholder: "값",
    search_placeholder: "검색...",
    stop_if_true: "참이면 중단",
    tab_classic: "규칙 기반",
    tab_color_scale: "색조",
    tab_data_bars: "데이터 막대",
    tab_icon_sets: "아이콘",
    title: "조건부 서식",
    use_selection: "선택한 범위 사용",
  },
  context_menu: {
    cell: {
      copy: "복사",
      cut: "잘라내기",
      delete: "삭제...",
      delete_column: "'{{column}}' 열 삭제",
      delete_row: "'{{row}}' 행 삭제",
      insert: "삽입...",
      insert_column_left: "왼쪽에 열 삽입",
      insert_column_right: "오른쪽에 열 삽입",
      insert_row_above: "위에 행 삽입",
      insert_row_below: "아래에 행 삽입",
      paste: "붙여넣기",
    },
    column_header: {
      delete_column: "'{{column}}' 열 삭제",
      delete_columns: "{{columnStart}} ~ {{columnEnd}} 열 삭제",
      freeze_columns: "'{{column}}' 열까지 고정",
      hide_column: "'{{column}}' 열 숨기기",
      hide_columns: "{{columnStart}} ~ {{columnEnd}} 열 숨기기",
      insert_columns_after: "오른쪽에 {{count}}개 열 삽입",
      insert_columns_before: "왼쪽에 {{count}}개 열 삽입",
      move_columns_left: "열을 왼쪽으로 이동",
      move_columns_right: "열을 오른쪽으로 이동",
      set_column_width: "열 너비 설정",
      show_hidden_columns: "숨겨진 열 표시",
      unfreeze_columns: "열 고정 해제",
    },
    row_header: {
      delete_row: "'{{row}}' 행 삭제",
      delete_rows: "{{rowStart}} ~ {{rowEnd}} 행 삭제",
      freeze_rows: "'{{row}}' 행까지 고정",
      hide_row: "'{{row}}' 행 숨기기",
      hide_rows: "{{rowStart}} ~ {{rowEnd}} 행 숨기기",
      insert_rows_above: "위에 {{count}}개 행 삽입",
      insert_rows_below: "아래에 {{count}}개 행 삽입",
      move_rows_down: "행을 아래로 이동",
      move_rows_up: "행을 위로 이동",
      set_row_height: "행 높이 설정",
      show_hidden_rows: "숨겨진 행 표시",
      unfreeze_rows: "행 고정 해제",
    },
  },
  error_dialog: {
    error_autofill: "자동 채우기를 할 수 없습니다",
    error_autofill_array: "채우기 영역이 배열 수식의 일부와 겹칠 수 없습니다.",
    error_autofill_merged: "채우기 영역이 병합된 셀의 일부와 겹칠 수 없습니다.",
    error_clipboard_paste: "클립보드 접근이 거부되었습니다. 브라우저에서 클립보드 권한을 허용하거나 단축키를 사용하세요.",
    error_deleting_cells: "셀을 삭제하지 못했습니다",
    error_deleting_columns: "열을 삭제하지 못했습니다",
    error_deleting_rows: "행을 삭제하지 못했습니다",
    error_editing_formula: "수식 편집 오류",
    error_inserting_columns: "열을 삽입하지 못했습니다",
    error_inserting_rows: "행을 삽입하지 못했습니다",
    error_merging_cells: "셀을 병합할 수 없습니다",
    error_merging_cells_content: "선택 영역에서 값이 있는 셀은 하나뿐이어야 합니다.",
    error_moving_columns: "열을 이동하지 못했습니다",
    error_moving_rows: "행을 이동하지 못했습니다",
    error_paste: "붙여넣을 수 없습니다",
    error_paste_merged: "붙여넣기 영역이 병합된 셀의 일부와 겹칠 수 없습니다.",
  },
  formula_bar: {
    manage_named_ranges: "이름 범위 관리",
  },
  link_dialog: {
    body_placeholder: "본문 (선택 사항)",
    cell_reference_placeholder: "셀 참조 (예: Sheet1!A1)",
    close: "닫기",
    delete: "삭제",
    document_tab: "문서 내 링크",
    email_placeholder: "이메일 주소",
    email_tab: "이메일",
    external_tab: "외부 링크",
    invalid_email: "올바른 이메일 주소를 입력하세요",
    invalid_reference: "올바른 셀 참조를 입력하세요",
    invalid_url: "올바른 URL을 입력하세요",
    label_placeholder: "표시 텍스트",
    save: "저장",
    subject_placeholder: "제목 (선택 사항)",
    title_add: "링크 추가",
    title_edit: "링크 편집",
    tooltip_placeholder: "설명 팁 (선택 사항)",
    url_placeholder: "URL",
  },
  link_tooltip: {
    break: "링크 해제",
    copy: "링크 복사",
    edit: "링크 편집",
  },
  name_manager_dialog: {
    add_new_range: "새 이름 범위 추가",
    apply: "변경 사항 적용",
    back_to_list: "목록으로 돌아가기",
    cancel: "취소",
    default_range_prefix: "범위",
    delete: "범위 삭제",
    edit: "범위 편집",
    edit_range: "범위 편집",
    empty_message1: "아직 등록된 이름 범위가 없습니다.",
    empty_message2: "'새로 추가'를 눌러 이름 범위를 만드세요.",
    enter_formula: "수식 또는 참조 입력",
    enter_range_name: "범위 이름 입력",
    global: "(통합 문서 전체)",
    new: "새로 추가",
    new_named_range: "새 이름 범위",
    no_search_results: "검색과 일치하는 이름 범위가 없습니다.",
    range_name: "범위 이름",
    refers_to: "참조 대상",
    scope_filter_all: "전체",
    scope_filter_current: "현재 시트",
    scope_filter_global: "통합 문서 전체",
    scope_helper: "이름 범위의 사용 가능 범위를 결정합니다.",
    scope_label: "사용 범위",
    search_placeholder: "검색...",
    title: "이름 범위 관리",
    use_selection: "선택한 범위 사용",
    workbook: "통합 문서",
  },
  named_styles: {
    accent_1: "강조 색 1",
    accent_2: "강조 색 2",
    accent_3: "강조 색 3",
    accent_4: "강조 색 4",
    accent_5: "강조 색 5",
    accent_6: "강조 색 6",
    add_new_style: "새로 추가",
    alignment_label: "정렬",
    apply: "적용",
    back_to_list: "목록으로 돌아가기",
    background_color_label: "배경색",
    border_label: "테두리",
    cancel: "취소",
    category_data_and_model: "데이터 및 모델",
    category_good_bad_neutral: "좋음, 나쁨 및 보통",
    category_number_format: "숫자 서식",
    category_themed_cell_styles: "테마 셀 스타일",
    category_titles_and_headings: "제목 및 머리글",
    custom_format_placeholder: "예: #,##0.00 또는 \"₩\"#,##0",
    custom_format_required: "사용자 지정 서식을 입력하세요",
    default_name_prefix: "스타일",
    delete_style: "스타일 삭제",
    empty_message1: "아직 사용자 지정 스타일이 없습니다.",
    empty_message2: "'새로 추가'를 눌러 스타일을 만드세요.",
    fill_label: "채우기",
    font_label: "글꼴",
    font_style_label: "글꼴 스타일",
    format_label: "서식",
    horizontal_align_label: "가로 정렬",
    line_style_label: "선 스타일",
    manage_styles: "스타일 관리",
    name_already_exists: "같은 이름의 스타일이 이미 있습니다",
    name_label: "이름",
    name_placeholder: "스타일 이름",
    new_style: "새 스타일",
    number_label: "숫자",
    panel_title: "셀 스타일",
    section_custom: "사용자 지정",
    section_theme: "테마",
    style_properties: "스타일 속성",
    update_style: "스타일 편집",
    vertical_align_label: "세로 정렬",
  },
  navigation: {
    add_sheet: "시트 추가",
    sheet_list: "시트 목록",
  },
  num_fmt: {
    cancel: "취소",
    close: "창 닫기",
    save: "저장",
    title: "사용자 지정 숫자 서식",
  },
  regional_settings: {
    language: {
      display_language: {
        de: "Deutsch",
        en: "English",
        es: "Español",
        fr: "Français",
        it: "Italiano",
      },
    },
    locale: {
      delimiter_comma: "쉼표 (,)",
      delimiter_semicolon: "세미콜론 (;)",
      locale_example1: "숫자",
      locale_example2: "날짜 및 시간",
      locale_example3: "수식 인수 구분자",
      locale_label: "로케일",
      title: "로케일",
    },
    open_regional_settings: "지역 설정 열기",
    timezone: {
      timezone_helper: "시간대를 변경하면 TODAY(), NOW() 등 날짜 및 시간 관련 함수 계산에 반영됩니다.",
      timezone_label: "시간대",
      title: "시간대",
    },
    title: "지역 설정",
  },
  right_drawer: {
    close: "닫기",
    resize_drawer: "패널 크기 조절",
  },
  sheet_delete: {
    cancel: "취소",
    confirm: "예, 시트를 삭제합니다",
    message: "'{{sheetName}}' 시트를 삭제합니다.",
    title: "시트를 삭제할까요?",
  },
  sheet_tab: {
    change_color: "탭 색 변경",
    delete: "삭제",
    duplicate: "복제",
    hide_sheet: "시트 숨기기",
    move_left: "왼쪽으로 이동",
    move_right: "오른쪽으로 이동",
    open_menu: "시트 메뉴 열기",
    rename: "이름 바꾸기",
  },
  themes: {
    accent_color_label: "강조 색 {{n}}",
    apply: "적용",
    back_to_list: "목록으로 돌아가기",
    bg_color_label: "배경",
    cancel: "취소",
    custom_theme_name: "사용자 지정",
    customize_theme: "테마 사용자 지정",
    dark_color_label: "어두운 색",
    fol_hlink_color_label: "열어본 하이퍼링크",
    hlink_color_label: "하이퍼링크",
    light_color_label: "밝은 색",
    manage_themes: "테마 관리",
    panel_title: "테마",
    text_color_label: "텍스트",
  },
  toolbar: {
    add_link: "링크 삽입",
    align_center: "가운데 정렬",
    align_left: "왼쪽 정렬",
    align_right: "오른쪽 정렬",
    bold: "굵게",
    borders: {
      all: "모든 테두리",
      bottom: "아래쪽 테두리",
      clear: "테두리 지우기",
      color: "테두리 색",
      horizontal: "가로 안쪽 테두리",
      inner: "안쪽 테두리",
      left: "왼쪽 테두리",
      outer: "바깥쪽 테두리",
      right: "오른쪽 테두리",
      style: "테두리 스타일",
      title: "테두리",
      top: "위쪽 테두리",
      vertical: "세로 안쪽 테두리",
    },
    clear_formatting: "서식 지우기",
    conditional_formatting: "조건부 서식",
    copy_styles: "서식 복사",
    currency: "통화 서식",
    decimal_places_decrease: "소수 자릿수 줄이기",
    decimal_places_increase: "소수 자릿수 늘리기",
    decrease_font_size: "글꼴 크기 줄이기",
    download_png: "PNG로 다운로드",
    fill_color: "채우기 색",
    font_color: "글자 색",
    font_size: "글꼴 크기",
    format_menu: {
      auto: "자동",
      currency_eur: "유로 (EUR)",
      currency_eur_example: "€",
      currency_gbp: "영국 파운드 (GBP)",
      currency_gbp_example: "£",
      currency_usd: "미국 달러 (USD)",
      currency_usd_example: "$",
      custom: "사용자 지정",
      date_long: "자세한 날짜",
      date_short: "간단한 날짜",
      number: "숫자",
      percentage: "백분율",
      percentage_example: "10%",
    },
    format_number: "숫자 서식",
    increase_font_size: "글꼴 크기 늘리기",
    italic: "기울임꼴",
    merge_cells: "셀 병합",
    merge_menu: {
      merge: "셀 병합",
      merge_across: "가로로 병합",
      merge_center: "병합하고 가운데 맞춤",
      merge_down: "세로로 병합",
      unmerge: "셀 병합 해제",
    },
    named_styles: "셀 스타일",
    percentage: "백분율 서식",
    redo: "다시 실행",
    scroll_left: "왼쪽으로 스크롤",
    scroll_right: "오른쪽으로 스크롤",
    selected_png: "선택 영역을 PNG로 내보내기",
    show_hide_grid_lines: "눈금선 표시/숨기기",
    strike_through: "취소선",
    themes: "테마",
    underline: "밑줄",
    undo: "실행 취소",
    vertical_align_bottom: "아래쪽 맞춤",
    vertical_align_middle: "가운데 맞춤",
    vertical_align_top: "위쪽 맞춤",
    wrap_text: "텍스트 줄 바꿈",
  },
};

const BRIDGE_SOURCE = `let port = null;
const handlers = new Set();

export function onMessage(handler) {
  handlers.add(handler);
  return () => handlers.delete(handler);
}

export function normalizeBytes(value) {
  if (value instanceof ArrayBuffer) return new Uint8Array(value.slice(0));
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength));
  throw new TypeError("bytes must be an ArrayBuffer or Uint8Array");
}

function dispatch(data, reply) {
  if (!data || typeof data !== "object") return;
  if (data.type === "worklazy:connect") return;
  for (const handler of handlers) handler(data, reply);
}

function replyToWindow(message, transfer) {
  window.parent.postMessage(message, "*", transfer || []);
}

function replyToPort(message, transfer) {
  if (!port) return;
  port.postMessage(message, transfer || []);
}

window.addEventListener("message", (event) => {
  if (event.data?.type === "worklazy:connect" && event.ports?.[0]) {
    if (port) port.close();
    port = event.ports[0];
    port.onmessage = (portEvent) => dispatch(portEvent.data, replyToPort);
    port.start?.();
    if (window.__WORKLAZY_ENGINE__) port.postMessage({ type: "worklazy:office-ready", engine: window.__WORKLAZY_ENGINE__ });
    return;
  }
  dispatch(event.data, replyToWindow);
});

export function announceReady(engine) {
  window.__WORKLAZY_ENGINE__ = engine;
  replyToWindow({ type: "worklazy:office-ready", engine });
  if (port) port.postMessage({ type: "worklazy:office-ready", engine });
}

export function sendEvent(message) {
  replyToWindow(message);
  if (port) port.postMessage(message);
}
`;

const EMBEDDED_SOURCES = {
  "docx/index.html": `<!DOCTYPE html>
<html lang="ko">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta
      http-equiv="Content-Security-Policy"
      content="default-src 'self'; connect-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; frame-src 'none'; object-src 'none'; base-uri 'self'; form-action 'none'"
    />
    <title>Word 문서 편집기</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.jsx"></script>
  </body>
</html>
`,
  "docx/vite.config.mjs": `import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

function stripCommercialReferences() {
  return {
    name: "strip-commercial-references",
    enforce: "pre",
    transform(code, id) {
      if (id.includes("@docx-editor.dev/core")) {
        let next = code
          .replaceAll(
            '"comments and tracked changes require the pro review module (@docx-editor.dev/pro)"',
            '"Comments and tracked changes are view-only in quick editing"',
          )
          .replaceAll(
            '"realtime collaboration requires the pro collaboration module (@docx-editor.dev/pro)"',
            '"Realtime collaboration is not available in local quick editing"',
          )
          .replaceAll(
            '"This operation needs the review module. Register reviewModule() from @docx-editor.dev/pro in modules."',
            '"Comments and tracked changes are view-only in quick editing."',
          )
          .replaceAll(
            "Add hyphenationModule() from @docx-editor.dev/pro/hyphenation to the editor modules, or call installHyphenation() on a server.",
            "Automatic hyphenation is not enabled in quick editing.",
          )
          .replaceAll(
            "Add hyphenationModule() from @docx-editor.dev/pro/hyphenation.",
            "Automatic hyphenation is not enabled in quick editing.",
          )
          .replaceAll(
            '\`Install @docx-editor.dev/docx-to-\${n} and configure menu.exporters.\${n}.\`+(n==="pdf"?" PDF conversion requires a Node.js server.":"")',
            '\`\${String(n).toUpperCase()} export is not available in quick editing.\`',
          );
        return next === code ? null : { code: next, map: null };
      }
      if (id.includes("@docx-editor.dev/i18n")) {
        const marker = "var DISABLED_REASON_KEYS=Object.freeze({";
        if (code.includes(marker)) {
          const injected = \`\${marker}"Comments and tracked changes are view-only in quick editing":"disabledReason.reviewViewOnly","Realtime collaboration is not available in local quick editing":"disabledReason.collaborationLocalOnly",\`;
          return { code: code.replace(marker, injected), map: null };
        }
      }
      return null;
    },
    generateBundle(_options, bundle) {
      for (const output of Object.values(bundle)) {
        if (output.type !== "chunk") continue;
        output.code = output.code
          .replaceAll("comments and tracked changes require the pro review module (@docx-editor.dev/pro)", "Comments and tracked changes are view-only in quick editing")
          .replaceAll("comments and tracked changes require the pro review module", "Comments and tracked changes are view-only in quick editing")
          .replaceAll("require the pro review module", "are view-only in quick editing")
          .replaceAll("realtime collaboration requires the pro collaboration module (@docx-editor.dev/pro)", "Realtime collaboration is not available in local quick editing")
          .replaceAll("realtime collaboration requires the pro collaboration module", "Realtime collaboration is not available in local quick editing")
          .replaceAll("@docx-editor.dev/telemetry", "telemetry")
          .replaceAll("@docx-editor.dev/conversion", "conversion")
          .replaceAll("@docx-editor.dev/pro/hyphenation", "local-hyphenation")
          .replaceAll("@docx-editor.dev/pro", "local-review")
          .replaceAll("https://github.com/eigenpal/docx-editor/issues/new", "");
      }
    },
  };
}

export default defineConfig({
  root: "docx",
  base: "./",
  plugins: [stripCommercialReferences(), react()],
  build: {
    outDir: "../dist/docx",
    emptyOutDir: true,
    assetsDir: "assets",
    sourcemap: false,
  },
});
`,
  "docx/src/bridge.js": BRIDGE_SOURCE,
  "docx/src/ko.js": `import { deepMerge } from "@docx-editor.dev/i18n";
import en from "@docx-editor.dev/i18n/en";

export const enOverrides = ${JSON.stringify(DOCX_EN_OVERRIDES, null, 2)};
export const koOverrides = ${JSON.stringify(DOCX_KO_OVERRIDES, null, 2)};

export const enCatalog = deepMerge(en, enOverrides);
export const koCatalog = deepMerge(en, koOverrides);
`,
  "docx/src/main.jsx": `import React, { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { blankDocumentBytes, customFonts } from "@docx-editor.dev/core";
import { DocxEditor, useFonts } from "@docx-editor.dev/react";
import "@docx-editor.dev/core/styles/editor.css";
import { enCatalog, koCatalog } from "./ko.js";
import { announceReady, normalizeBytes, onMessage, sendEvent } from "./bridge.js";
import "./styles.css";

const FONT_URL = "/vendor/fonts/nanumgothic/NanumGothic-Regular.ttf";

const fontSource = customFonts({
  sources: [{ url: FONT_URL, family: "NanumGothic", weight: 400, style: "normal" }],
  substitute: Object.fromEntries(
    [
      "Calibri",
      "Aptos",
      "DengXian",
      "Arial",
      "Times New Roman",
      "Cambria",
      "Segoe UI",
      "Malgun Gothic",
      "맑은 고딕",
      "Batang",
      "바탕",
      "Dotum",
      "돋움",
      "Gulim",
      "굴림",
      "Noto Sans KR",
    ].map((family) => [family, { family: "NanumGothic", match: "similar" }]),
  ),
});

function detectInitialLanguage() {
  if (typeof window === "undefined") return "ko";
  const requested = new URLSearchParams(window.location.search).get("lang");
  return requested === "en" ? "en" : "ko";
}

function applyDocumentLanguage(lang) {
  if (typeof document === "undefined") return;
  document.documentElement.lang = lang;
  document.title = lang === "en" ? "Word Document Editor" : "Word 문서 편집기";
}

function defaultFileNameFor(lang) {
  return lang === "en" ? "Document.docx" : "문서.docx";
}

function blankLocaleFor(lang) {
  return lang === "en" ? "en-US" : "ko-KR";
}

function isDocxPackage(bytes) {
  return bytes.byteLength >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

const initialLanguage = detectInitialLanguage();
applyDocumentLanguage(initialLanguage);

function App() {
  const fonts = useFonts(fontSource);
  const editorRef = useRef(null);
  const [language, setLanguage] = useState(initialLanguage);
  const languageRef = useRef(initialLanguage);
  const [documentState, setDocumentState] = useState(() => ({
    key: 0,
    source: blankDocumentBytes({ language: blankLocaleFor(initialLanguage) }),
  }));
  const [fileName, setFileName] = useState(() => defaultFileNameFor(initialLanguage));
  const fileNameRef = useRef(defaultFileNameFor(initialLanguage));
  const hasExplicitFileRef = useRef(false);
  const dirtyRef = useRef(false);
  const changeSeqRef = useRef(0);
  const lastExportedSeqRef = useRef(0);
  const loadingRef = useRef(true);
  const pendingLoadRef = useRef(null);
  const readyRef = useRef(false);
  const lastSaveRequestAtRef = useRef(0);

  const requestHostSave = useCallback(() => {
    const now = Date.now();
    if (now - lastSaveRequestAtRef.current < 150) return;
    lastSaveRequestAtRef.current = now;
    sendEvent({ type: "worklazy:request-host-save" });
  }, []);

  const requestHostOpen = useCallback(() => {
    sendEvent({ type: "worklazy:request-host-open" });
  }, []);

  useEffect(() => {
    const onKeyDown = (event) => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && typeof event.key === "string" && event.key.toLowerCase() === "s") {
        event.preventDefault();
        requestHostSave();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [requestHostSave]);

  const handleReady = useCallback((editor) => {
    loadingRef.current = false;
    if (!readyRef.current) {
      readyRef.current = true;
      announceReady("docx");
    }
    const pending = pendingLoadRef.current;
    if (!pending) return;
    pendingLoadRef.current = null;
    const failure = editor.snapshot().openFailure;
    if (failure) {
      pending.reply({
        type: "worklazy:loaded",
        requestId: pending.requestId,
        ok: false,
        error: languageRef.current === "en" ? "Could not open the document." : "문서를 열지 못했습니다.",
      });
      return;
    }
    changeSeqRef.current = 0;
    lastExportedSeqRef.current = 0;
    dirtyRef.current = false;
    pending.reply({ type: "worklazy:loaded", requestId: pending.requestId, fileName: pending.fileName, ok: true });
  }, []);

  useEffect(() => {
    const off = onMessage(async (message, respond) => {
      if (message.type === "worklazy:set-lang") {
        const nextLang = message.lang === "en" ? "en" : "ko";
        languageRef.current = nextLang;
        setLanguage(nextLang);
        applyDocumentLanguage(nextLang);
        if (!hasExplicitFileRef.current && !dirtyRef.current) {
          const nextDefaultName = defaultFileNameFor(nextLang);
          fileNameRef.current = nextDefaultName;
          setFileName(nextDefaultName);
        }
        if (message.requestId) {
          respond({ type: "worklazy:lang", requestId: message.requestId, lang: nextLang, ok: true });
        }
        return;
      }
      if (message.type === "worklazy:mark-saved") {
        if (changeSeqRef.current === lastExportedSeqRef.current) {
          dirtyRef.current = false;
        } else {
          dirtyRef.current = true;
          sendEvent({ type: "worklazy:dirty-change", dirty: true });
        }
        if (message.requestId) {
          respond({ type: "worklazy:saved-marked", requestId: message.requestId, ok: true });
        }
        return;
      }
      if (message.type === "worklazy:load-file") {
        try {
          const bytes = normalizeBytes(message.bytes);
          const nextFileName = message.fileName || fileNameRef.current;
          if (!isDocxPackage(bytes)) {
            throw new Error(languageRef.current === "en" ? "Not a valid DOCX file." : "DOCX 파일이 아닙니다.");
          }
          hasExplicitFileRef.current = true;
          fileNameRef.current = nextFileName;
          setFileName(nextFileName);
          changeSeqRef.current = 0;
          lastExportedSeqRef.current = 0;
          dirtyRef.current = false;
          loadingRef.current = true;
          pendingLoadRef.current = { requestId: message.requestId, fileName: nextFileName, reply: respond };
          setDocumentState((previous) => ({ key: previous.key + 1, source: bytes }));
        } catch (error) {
          loadingRef.current = false;
          respond({ type: "worklazy:loaded", requestId: message.requestId, ok: false, error: error instanceof Error ? error.message : String(error) });
        }
        return;
      }
      if (message.type === "worklazy:create-blank") {
        try {
          const nextFileName = message.fileName || defaultFileNameFor(languageRef.current);
          hasExplicitFileRef.current = Boolean(message.fileName);
          fileNameRef.current = nextFileName;
          setFileName(nextFileName);
          changeSeqRef.current = 0;
          lastExportedSeqRef.current = 0;
          dirtyRef.current = false;
          loadingRef.current = true;
          pendingLoadRef.current = { requestId: message.requestId, fileName: nextFileName, reply: respond };
          setDocumentState((previous) => ({
            key: previous.key + 1,
            source: blankDocumentBytes({ language: blankLocaleFor(languageRef.current) }),
          }));
        } catch (error) {
          loadingRef.current = false;
          respond({ type: "worklazy:loaded", requestId: message.requestId, ok: false, error: error instanceof Error ? error.message : String(error) });
        }
        return;
      }
      if (message.type === "worklazy:flush-state") {
        respond({ type: "worklazy:state-flushed", requestId: message.requestId, ok: true, dirty: dirtyRef.current });
        return;
      }
      if (message.type === "worklazy:export-request") {
        try {
          lastExportedSeqRef.current = changeSeqRef.current;
          const saved = editorRef.current?.save ? await editorRef.current.save() : null;
          if (!(saved instanceof ArrayBuffer)) {
            throw new Error(languageRef.current === "en" ? "The editor is not ready." : "편집기가 준비되지 않았습니다.");
          }
          const bytes = normalizeBytes(saved);
          if (!isDocxPackage(bytes)) {
            throw new Error(languageRef.current === "en" ? "The exported DOCX output is invalid." : "DOCX 내보내기 결과가 올바르지 않습니다.");
          }
          const transfer = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
            ? bytes.buffer
            : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
          respond(
            {
              type: "worklazy:export-result",
              requestId: message.requestId,
              fileName: fileNameRef.current,
              mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
              bytes: transfer,
            },
            [transfer],
          );
        } catch (error) {
          respond({ type: "worklazy:export-result", requestId: message.requestId, ok: false, error: error instanceof Error ? error.message : String(error) });
        }
      }
    });
    return off;
  }, []);

  return (
    <div className="docx-host">
      <DocxEditor
        key={documentState.key}
        ref={editorRef}
        document={documentState.source}
        fonts={fonts}
        i18n={language === "en" ? enCatalog : koCatalog}
        mode="edit"
        localFonts="off"
        title={fileName}
        onSave={requestHostSave}
        onOpen={requestHostOpen}
        menu={{ reportIssue: false }}
        onChange={(change) => {
          if (!change || change.source || loadingRef.current) return;
          changeSeqRef.current += 1;
          if (!dirtyRef.current) {
            dirtyRef.current = true;
            sendEvent({ type: "worklazy:dirty-change", dirty: true });
          }
        }}
        onReady={handleReady}
      />
    </div>
  );
}

createRoot(document.getElementById("root")).render(<App />);
`,
  "docx/src/styles.css": `@font-face {
  font-family: "NanumGothic";
  src: url("/vendor/fonts/nanumgothic/NanumGothic-Regular.ttf") format("truetype");
  font-weight: 400;
  font-style: normal;
  font-display: swap;
}

html,
body,
#root {
  margin: 0;
  width: 100%;
  height: 100%;
  overflow: hidden;
}

body {
  font-family: "NanumGothic", "Malgun Gothic", Apple SD Gothic Neo, sans-serif;
  background: #f3f4f6;
}

#root {
  display: flex;
  flex-direction: column;
}

.docx-host {
  flex: 1;
  min-height: 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.docx-host > * {
  min-width: 0;
}

@media (max-width: 640px) {
  html,
  body,
  #root {
    overflow-x: hidden;
  }

  .docx-host {
    font-size: 13px;
  }

  .docx-host [role="toolbar"] {
    flex-wrap: wrap;
    min-height: 0;
    max-width: 100vw;
  }
}
`,
  "sheet/index.html": `<!DOCTYPE html>
<html lang="ko">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta
      http-equiv="Content-Security-Policy"
      content="default-src 'self'; connect-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; frame-src 'none'; object-src 'none'; base-uri 'self'; form-action 'none'"
    />
    <title>스프레드시트 편집기</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.jsx"></script>
  </body>
</html>
`,
  "sheet/vite.config.mjs": `import path from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const koreanTranslations = ${JSON.stringify(IRONCALC_KO_TRANSLATIONS, null, 2)};

function koreanWorkbookPlugin() {
  return {
    name: "ironcalc-korean-locale",
    enforce: "pre",
    transform(code, id) {
      if (!id.endsWith("@ironcalc/workbook/dist/ironcalc.js")) return null;
      let next = code;
      const assertReplace = (search, replacement) => {
        if (!next.includes(search)) throw new Error(\`IronCalc patch target missing: \${search.slice(0, 80)}\`);
        next = next.replace(search, replacement);
      };
      assertReplace(
        'function Pt(e, t) {\\n\\tlet n = Nt[t];\\n\\tif (!n) return null;\\n\\tlet r = e.toLowerCase(), i = r.replace(/[ .]/g, "-"), a = \`https://docs.ironcalc.com/functions/\${n}/\${r}.html\`;\\n\\treturn i === r ? a : \`\${a}#\${i}\`;\\n}',
        "function Pt() {\\n\\treturn null;\\n}",
      );
      assertReplace(
        'window.open(e.target, "_blank", "noopener,noreferrer");',
        "return;",
      );
      assertReplace(
        '}, _s = ft.createInstance({\\n\\tresources: gs,\\n\\tlng: "en-US",\\n\\tinterpolation: { escapeValue: !1 }\\n}),',
        \`}, _s = (globalThis.__WORKLAZY_IRONCALC_I18N__ = ft.createInstance({\\n\\tresources: { ...gs, "ko-KR": { translation: \${JSON.stringify(koreanTranslations)} } },\\n\\tlng: (typeof window !== "undefined" && new URLSearchParams(window.location.search).get("lang") === "en") ? "en-US" : "ko-KR",\\n\\tfallbackLng: "en-US",\\n\\tinterpolation: { escapeValue: !1 }\\n})),\`,
      );
      return { code: next, map: null };
    },
  };
}

export default defineConfig({
  root: "sheet",
  base: "./",
  plugins: [react(), koreanWorkbookPlugin()],
  resolve: {
    alias: [
      {
        find: /^@ironcalc\\/wasm$/,
        replacement: path.resolve(process.cwd(), "node_modules/@ironcalc/wasm-xlsx/wasm.js"),
      },
    ],
  },
  optimizeDeps: {
    exclude: ["@ironcalc/wasm-xlsx"],
  },
  build: {
    outDir: "../dist/sheet",
    emptyOutDir: true,
    assetsDir: "assets",
    sourcemap: false,
  },
});
`,
  "sheet/src/bridge.js": BRIDGE_SOURCE,
  "sheet/src/main.jsx": `import React, { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { IronCalc, init, Model } from "@ironcalc/workbook";
import "@ironcalc/workbook/style.css";
import { announceReady, normalizeBytes, onMessage, sendEvent } from "./bridge.js";
import "./styles.css";

const MODEL_LOCALE = "en";
const MODEL_LANGUAGE = "en";
const MODEL_TIMEZONE = "UTC";

export const MAX_CSV_ROWS = 200_000;
export const MAX_CSV_COLS = 2_000;
export const MAX_CSV_NON_EMPTY_CELLS = 5_000_000;
const LEADING_ZERO_CODE_RE = /^0\\d+$/;

function detectInitialLanguage() {
  if (typeof window === "undefined") return "ko";
  const requested = new URLSearchParams(window.location.search).get("lang");
  return requested === "en" ? "en" : "ko";
}

function applySheetLanguage(lang) {
  const normalized = lang === "en" ? "en" : "ko";
  const targetLocale = normalized === "en" ? "en-US" : "ko-KR";
  const i18nInstance = globalThis.__WORKLAZY_IRONCALC_I18N__;
  if (i18nInstance) {
    if (i18nInstance.isInitialized) {
      if (i18nInstance.language !== targetLocale) {
        void i18nInstance.changeLanguage(targetLocale);
      }
    } else if (i18nInstance.options) {
      i18nInstance.options.lng = targetLocale;
    }
  }
  if (typeof document !== "undefined") {
    document.documentElement.lang = normalized;
    document.title = normalized === "en" ? "Spreadsheet Editor" : "스프레드시트 편집기";
  }
  return normalized;
}

function defaultSheetFileName(lang) {
  return lang === "en" ? "Spreadsheet.xlsx" : "통합문서.xlsx";
}

function isZip(bytes) {
  return bytes.byteLength >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

export function decodeCsvBytes(input) {
  const bytes = input instanceof Uint8Array ? input : normalizeBytes(input);
  if (bytes.byteLength >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    try {
      return {
        text: new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(3)),
        encoding: "UTF-8",
      };
    } catch {
      return {
        text: new TextDecoder("euc-kr").decode(bytes.subarray(3)),
        encoding: "CP949",
      };
    }
  }
  if (bytes.byteLength >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return {
      text: new TextDecoder("utf-16le").decode(bytes.subarray(2)),
      encoding: "UTF-16LE",
    };
  }
  if (bytes.byteLength >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return {
      text: new TextDecoder("utf-16be").decode(bytes.subarray(2)),
      encoding: "UTF-16BE",
    };
  }
  try {
    return {
      text: new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      encoding: "UTF-8",
    };
  } catch {
    return {
      text: new TextDecoder("euc-kr").decode(bytes),
      encoding: "CP949",
    };
  }
}

export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"') {
      quoted = true;
    } else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\\n" || char === "\\r") {
      if (char === "\\r" && text[index + 1] === "\\n") index += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += char;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

export function workbookFromCsv(bytesOrText, name, lang = "ko", ModelCtor = Model) {
  const decoded = typeof bytesOrText === "string"
    ? { text: bytesOrText, encoding: "UTF-8" }
    : decodeCsvBytes(bytesOrText);
  const rows = parseCsv(decoded.text);
  const rowCount = rows.length;
  let colCount = 0;
  let nonEmptyCount = 0;
  for (let r = 0; r < rowCount; r += 1) {
    const row = rows[r];
    if (row.length > colCount) colCount = row.length;
    for (let c = 0; c < row.length; c += 1) {
      if (row[c] !== "") nonEmptyCount += 1;
    }
  }
  if (rowCount > MAX_CSV_ROWS || colCount > MAX_CSV_COLS || nonEmptyCount > MAX_CSV_NON_EMPTY_CELLS) {
    const message = lang === "en"
      ? \`CSV exceeds the quick editor safety limit (\${rowCount.toLocaleString()} rows, \${colCount.toLocaleString()} columns, \${nonEmptyCount.toLocaleString()} non-empty cells; max 200,000 rows, 2,000 columns, 5,000,000 cells).\`
      : \`CSV 크기가 빠른 편집 안전 상한을 초과했습니다 (\${rowCount.toLocaleString()}행 · \${colCount.toLocaleString()}열 · 셀 \${nonEmptyCount.toLocaleString()}개, 상한: 200,000행 · 2,000열 · 5,000,000셀).\`;
    throw new Error(message);
  }

  const model = new ModelCtor(name, MODEL_LOCALE, MODEL_TIMEZONE, MODEL_LANGUAGE);
  let leadingZeroCount = 0;
  model.pauseEvaluation?.();
  try {
    for (let rowIndex = 0; rowIndex < rowCount; rowIndex += 1) {
      const row = rows[rowIndex];
      for (let columnIndex = 0; columnIndex < row.length; columnIndex += 1) {
        const value = row[columnIndex];
        if (value === "") continue;
        if (LEADING_ZERO_CODE_RE.test(value)) {
          leadingZeroCount += 1;
          model.setUserInput(0, rowIndex + 1, columnIndex + 1, \`'\${value}\`);
        } else {
          model.setUserInput(0, rowIndex + 1, columnIndex + 1, value);
        }
      }
    }
  } finally {
    model.resumeEvaluation?.();
    model.evaluate?.();
  }
  model.flushSendQueue?.();

  return {
    model,
    csvMeta: {
      encoding: decoded.encoding,
      rowCount,
      colCount,
      leadingZeroCount,
    },
  };
}

const modelRevisionMap = new WeakMap();
let probeModel = null;

function getProbeModel(targetModel) {
  if (!probeModel) {
    probeModel = new Model("Probe", MODEL_LOCALE, MODEL_TIMEZONE, MODEL_LANGUAGE);
  }
  if (typeof targetModel?.getLocale === "function" && typeof probeModel.setLocale === "function") {
    const locale = targetModel.getLocale();
    if (locale && probeModel.getLocale() !== locale) probeModel.setLocale(locale);
  }
  if (typeof targetModel?.getTimezone === "function" && typeof probeModel.setTimezone === "function") {
    const timezone = targetModel.getTimezone();
    if (timezone && probeModel.getTimezone() !== timezone) probeModel.setTimezone(timezone);
  }
  if (typeof targetModel?.getLanguage === "function" && typeof probeModel.setLanguage === "function") {
    const language = targetModel.getLanguage();
    if (language && probeModel.getLanguage() !== language) probeModel.setLanguage(language);
  }
  return probeModel;
}

function readCellNumFmt(model, sheet, row, column) {
  const cellStyle = model.getCellStyle(sheet, row, column);
  return cellStyle?.style?.num_fmt ?? cellStyle?.num_fmt ?? "";
}

function isTrueNoOpCellInput(targetModel, sheet, row, column, nextStr) {
  if (
    typeof targetModel.getCellContent !== "function" ||
    typeof targetModel.getCellType !== "function" ||
    typeof targetModel.getFormattedCellValue !== "function" ||
    typeof targetModel.getCellStyle !== "function"
  ) {
    return false;
  }
  const existingContent = targetModel.getCellContent(sheet, row, column);
  if (existingContent !== nextStr) return false;
  if (targetModel.getCellType(sheet, row, column) !== 2) return true;
  if (nextStr.startsWith("=")) {
    return targetModel.getFormattedCellValue(sheet, row, column) !== existingContent;
  }
  if (normalizeKoreanDateUserInput(targetModel, sheet, row, column, nextStr)) return false;
  let probe = null;
  try {
    probe = getProbeModel(targetModel);
    probe.rangeClearAll(0, 1, 1, 1, 1);
    const beforeNumFmt = readCellNumFmt(targetModel, sheet, row, column);
    if (beforeNumFmt) {
      probe.updateRangeStyle({ sheet: 0, row: 1, column: 1, width: 1, height: 1 }, "num_fmt", beforeNumFmt);
    }
    probe.setUserInput(0, 1, 1, nextStr);
    return (
      targetModel.getCellType(sheet, row, column) === probe.getCellType(0, 1, 1) &&
      targetModel.getCellContent(sheet, row, column) === probe.getCellContent(0, 1, 1) &&
      targetModel.getFormattedCellValue(sheet, row, column) === probe.getFormattedCellValue(0, 1, 1) &&
      beforeNumFmt === readCellNumFmt(probe, 0, 1, 1)
    );
  } catch {
    return false;
  } finally {
    probe?.flushSendQueue?.();
  }
}

// IronCalc WASM flushSendQueue() bitcode-encodes an empty Vec as Uint8Array([0]).
function readQueuedDiffCount(delta) {
  if (!delta || delta.byteLength <= 1) return 0;
  return delta[0] > 0 && delta[0] < 255 ? delta[0] : 1;
}

function syncModelQueue(activeModel) {
  if (!activeModel) return false;
  const state = modelRevisionMap.get(activeModel);
  if (!state) return false;
  const count = readQueuedDiffCount(activeModel.flushSendQueue?.());
  if (count > 0) {
    if (state.rev < state.savedRev) {
      state.diverged = true;
    }
    if (state.lastExported && state.rev < state.lastExported.rev) {
      state.lastExported.branchedAfterExport = true;
    }
    state.rev += count;
    state.seq += 1;
    return true;
  }
  return false;
}

function isModelDirty(activeModel) {
  if (!activeModel) return false;
  const state = modelRevisionMap.get(activeModel);
  if (!state) return false;
  return state.diverged || state.rev !== state.savedRev;
}

const KO_DATE_ONLY_RE = /^(\\d{4})\\s*년\\s*(\\d{1,2})\\s*월\\s*(\\d{1,2})\\s*일$/;
const KO_DATETIME_COLON_RE = /^(\\d{4})\\s*년\\s*(\\d{1,2})\\s*월\\s*(\\d{1,2})\\s*일\\s+(\\d{1,2}):(\\d{2})(?::(\\d{2}))?$/;
const KO_DATETIME_UNIT_RE = /^(\\d{4})\\s*년\\s*(\\d{1,2})\\s*월\\s*(\\d{1,2})\\s*일\\s+(\\d{1,2})\\s*시\\s*(\\d{1,2})\\s*분(?:\\s*(\\d{1,2})\\s*초)?$/;
const KO_MONTH_DAY_RE = /^(\\d{1,2})\\s*월\\s*(\\d{1,2})\\s*일$/;
const EXCEL_EPOCH_UTC_MS = Date.UTC(1899, 11, 30);
const MS_PER_DAY = 86_400_000;

function isLeapYear(year) {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function isValidCalendarDate(year, month, day) {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (year < 1900 || year > 9999) return false;
  if (month < 1 || month > 12 || day < 1) return false;
  const maxDays = [31, isLeapYear(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= maxDays[month - 1];
}

function isDateNumFmt(numFmt) {
  if (typeof numFmt !== "string") return false;
  const trimmed = numFmt.trim();
  if (!trimmed || trimmed === "@" || trimmed.toLowerCase() === "general") return false;
  const primarySection = trimmed.split(";")[0] ?? "";
  const stripped = primarySection
    .replace(/"[^"]*"/g, "")
    .replace(/\\\\./g, "")
    .replace(/[_*]./g, "")
    .replace(/\\[[^\\]]*\\]/g, "")
    .replace(/\\b(?:am\\/pm|a\\/p)\\b/gi, "");
  if (/[#0?]/.test(stripped)) return false;
  return /[yd]/i.test(stripped);
}

function toExcelDateTimeSerial(year, month, day, hour, minute, second) {
  const days = (Date.UTC(year, month - 1, day) - EXCEL_EPOCH_UTC_MS) / MS_PER_DAY;
  const totalSeconds = hour * 3600 + minute * 60 + second;
  const f64 = new Float64Array([days + totalSeconds / 86_400]);
  const u64 = new BigUint64Array(f64.buffer);
  while ((f64[0] - days) * 86_400 < totalSeconds) {
    u64[0] += 1n;
  }
  return f64[0];
}

function extractExistingCellYear(targetModel, sheet, row, column, beforeNumFmt) {
  if (!targetModel || typeof targetModel.getCellType !== "function") {
    return new Date().getFullYear();
  }
  const cellType = targetModel.getCellType(sheet, row, column);
  const content = typeof targetModel.getCellContent === "function"
    ? targetModel.getCellContent(sheet, row, column)
    : "";
  if (cellType === 1 && content !== "") {
    if (!/\\d{4}/.test(String(beforeNumFmt || ""))) {
      const formatted = typeof targetModel.getFormattedCellValue === "function"
        ? targetModel.getFormattedCellValue(sheet, row, column)
        : content;
      const yearMatch = /(?:^|\\D)(\\d{4})(?:\\D|$)/.exec(String(formatted || content));
      if (yearMatch) {
        const parsedYear = Number(yearMatch[1]);
        if (parsedYear >= 1900 && parsedYear <= 9999) return parsedYear;
      }
    }
    if (typeof targetModel.toBytes === "function" && typeof Model?.fromBytes === "function") {
      let clone = null;
      try {
        clone = Model.fromBytes(targetModel.toBytes(), MODEL_LANGUAGE);
        clone.updateRangeStyle({ sheet, row, column, width: 1, height: 1 }, "num_fmt", "general");
        const serial = Number(clone.getFormattedCellValue(sheet, row, column));
        if (Number.isFinite(serial) && serial >= 1) {
          const year = new Date(EXCEL_EPOCH_UTC_MS + Math.floor(serial) * MS_PER_DAY).getUTCFullYear();
          if (year >= 1900 && year <= 9999) return year;
        }
      } catch {
      } finally {
        clone?.free?.();
      }
    }
    const numericSerial = Number(content);
    if (Number.isFinite(numericSerial) && numericSerial >= 1) {
      const year = new Date(EXCEL_EPOCH_UTC_MS + Math.floor(numericSerial) * MS_PER_DAY).getUTCFullYear();
      if (year >= 1900 && year <= 9999) return year;
    }
  }
  return new Date().getFullYear();
}

export function normalizeKoreanDateUserInput(targetModel, sheet, row, column, rawValue) {
  const rawStr = String(rawValue ?? "");
  if (rawStr.startsWith("=") || rawStr.startsWith("'")) return null;
  const trimmed = rawStr.trim();
  if (!trimmed || trimmed.startsWith("=") || trimmed.startsWith("'")) return null;

  const beforeNumFmt = targetModel && typeof targetModel.getCellStyle === "function"
    ? readCellNumFmt(targetModel, sheet, row, column)
    : "";
  const existingHasDateFmt = isDateNumFmt(beforeNumFmt);

  let year = 0;
  let month = 0;
  let day = 0;
  let hasTime = false;
  let hasSeconds = false;
  let hour = 0;
  let minute = 0;
  let second = 0;

  const dateOnlyMatch = KO_DATE_ONLY_RE.exec(trimmed);
  if (dateOnlyMatch) {
    year = Number(dateOnlyMatch[1]);
    month = Number(dateOnlyMatch[2]);
    day = Number(dateOnlyMatch[3]);
  } else {
    const dtMatch = KO_DATETIME_COLON_RE.exec(trimmed) || KO_DATETIME_UNIT_RE.exec(trimmed);
    if (dtMatch) {
      year = Number(dtMatch[1]);
      month = Number(dtMatch[2]);
      day = Number(dtMatch[3]);
      hour = Number(dtMatch[4]);
      minute = Number(dtMatch[5]);
      hasSeconds = dtMatch[6] !== undefined;
      second = hasSeconds ? Number(dtMatch[6]) : 0;
      if (
        !Number.isInteger(hour) || hour < 0 || hour > 23 ||
        !Number.isInteger(minute) || minute < 0 || minute > 59 ||
        !Number.isInteger(second) || second < 0 || second > 59
      ) {
        return null;
      }
      hasTime = true;
    } else {
      const mdMatch = KO_MONTH_DAY_RE.exec(trimmed);
      if (!mdMatch || !existingHasDateFmt) return null;
      year = extractExistingCellYear(targetModel, sheet, row, column, beforeNumFmt);
      month = Number(mdMatch[1]);
      day = Number(mdMatch[2]);
    }
  }

  if (!isValidCalendarDate(year, month, day)) return null;

  const pad2 = (n) => String(n).padStart(2, "0");
  const isoDate = \`\${String(year).padStart(4, "0")}-\${pad2(month)}-\${pad2(day)}\`;
  const iso = hasTime
    ? \`\${isoDate} \${pad2(hour)}:\${pad2(minute)}\${hasSeconds ? \`:\${pad2(second)}\` : ""}\`
    : isoDate;
  const engineInput = hasTime
    ? String(toExcelDateTimeSerial(year, month, day, hour, minute, second))
    : isoDate;
  const needsKoreanDateFmt =
    !existingHasDateFmt ||
    !beforeNumFmt ||
    beforeNumFmt === "@" ||
    beforeNumFmt.toLowerCase() === "general";
  const defaultNumFmt = hasTime
    ? hasSeconds
      ? 'yyyy"년" m"월" d"일" hh:mm:ss'
      : 'yyyy"년" m"월" d"일" hh:mm'
    : 'yyyy"년" m"월" d"일"';

  return {
    iso,
    engineInput,
    targetNumFmt: needsKoreanDateFmt ? defaultNumFmt : null,
  };
}

function attachModelRevisionTracker(targetModel, onRevisionChanged) {
  if (!targetModel) return targetModel;
  if (modelRevisionMap.has(targetModel)) return targetModel;
  targetModel.flushSendQueue?.();
  const state = { rev: 0, savedRev: 0, seq: 0, diverged: false, lastExported: null };
  modelRevisionMap.set(targetModel, state);

  const origSetUserInput = targetModel.setUserInput;
  if (typeof origSetUserInput === "function") {
    targetModel.setUserInput = function wrappedSetUserInput(sheet, row, column, value) {
      const nextStr = String(value ?? "");
      if (isTrueNoOpCellInput(targetModel, sheet, row, column, nextStr)) return;
      const normalizedKoDate = normalizeKoreanDateUserInput(targetModel, sheet, row, column, nextStr);
      if (normalizedKoDate) {
        const result = origSetUserInput.call(this, sheet, row, column, normalizedKoDate.engineInput);
        if (normalizedKoDate.targetNumFmt && typeof targetModel.updateRangeStyle === "function") {
          targetModel.updateRangeStyle(
            { sheet, row, column, width: 1, height: 1 },
            "num_fmt",
            normalizedKoDate.targetNumFmt,
          );
        }
        return result;
      }
      return origSetUserInput.call(this, sheet, row, column, value);
    };
  }

  const origUndo = targetModel.undo;
  if (typeof origUndo === "function") {
    targetModel.undo = function wrappedUndo(...args) {
      syncModelQueue(targetModel);
      const result = origUndo.apply(this, args);
      const count = readQueuedDiffCount(targetModel.flushSendQueue?.());
      if (count > 0) {
        state.rev -= count;
        state.seq += 1;
        onRevisionChanged?.(targetModel);
      }
      return result;
    };
  }

  const origRedo = targetModel.redo;
  if (typeof origRedo === "function") {
    targetModel.redo = function wrappedRedo(...args) {
      syncModelQueue(targetModel);
      const result = origRedo.apply(this, args);
      const count = readQueuedDiffCount(targetModel.flushSendQueue?.());
      if (count > 0) {
        state.rev += count;
        state.seq += 1;
        onRevisionChanged?.(targetModel);
      }
      return result;
    };
  }

  return targetModel;
}

function readActiveEditorTextarea() {
  if (typeof document === "undefined") return null;
  const active = document.activeElement;
  if (
    active instanceof HTMLTextAreaElement &&
    active.matches(".sheet-host .ic-editor-container textarea")
  ) {
    return active;
  }
  const openEditors = document.querySelectorAll(
    ".sheet-host .ic-editor-container:not(.ic-editor-container--hidden) textarea",
  );
  for (const candidate of openEditors) {
    if (
      candidate instanceof HTMLTextAreaElement &&
      !candidate.closest(".ic-formula-bar-editor-wrapper")
    ) {
      return candidate;
    }
  }
  return null;
}

function App() {
  const [model, setModel] = useState(null);
  const modelRef = useRef(null);
  const initialLang = detectInitialLanguage();
  const languageRef = useRef(initialLang);
  const [fileName, setFileName] = useState(() => defaultSheetFileName(initialLang));
  const fileNameRef = useRef(defaultSheetFileName(initialLang));
  const hasExplicitFileRef = useRef(false);
  const dirtyRef = useRef(false);
  const uncommittedInputDirtyRef = useRef(false);
  const lastExportedStateRef = useRef(null);
  const readyRef = useRef(false);
  const hostRef = useRef(null);
  const lastSaveRequestAtRef = useRef(0);

  useEffect(() => {
    applySheetLanguage(initialLang);
  }, [initialLang]);

  const requestHostSave = useCallback(() => {
    const now = Date.now();
    if (now - lastSaveRequestAtRef.current < 150) return;
    lastSaveRequestAtRef.current = now;
    sendEvent({ type: "worklazy:request-host-save" });
  }, []);

  useEffect(() => {
    const onKeyDown = (event) => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && typeof event.key === "string" && event.key.toLowerCase() === "s") {
        event.preventDefault();
        requestHostSave();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [requestHostSave]);

  const evaluateUncommittedDirty = useCallback((activeModel = modelRef.current) => {
    if (!readyRef.current || !activeModel || modelRef.current !== activeModel) {
      uncommittedInputDirtyRef.current = false;
      return false;
    }
    const editorEl = readActiveEditorTextarea();
    if (!editorEl) {
      uncommittedInputDirtyRef.current = false;
      return false;
    }
    const view = activeModel.getSelectedView();
    const committed = activeModel.getCellContent(view.sheet, view.row, view.column);
    const liveValue =
      typeof document !== "undefined" && document.activeElement === editorEl
        ? editorEl.value
        : editorEl.value || editorEl.parentElement?.firstElementChild?.textContent || "";
    const isUncommitted = liveValue !== committed;
    uncommittedInputDirtyRef.current = isUncommitted;
    return isUncommitted;
  }, []);

  const emitDirtyIfChanged = useCallback((activeModel = modelRef.current) => {
    if (!readyRef.current || !activeModel || modelRef.current !== activeModel) return;
    syncModelQueue(activeModel);
    const nextDirty = uncommittedInputDirtyRef.current || isModelDirty(activeModel);
    if (nextDirty !== dirtyRef.current) {
      dirtyRef.current = nextDirty;
      sendEvent({ type: "worklazy:dirty-change", dirty: nextDirty });
    }
  }, []);

  const handleModelRevisionChanged = useCallback((targetModel) => {
    if (modelRef.current !== targetModel) return;
    evaluateUncommittedDirty(targetModel);
    emitDirtyIfChanged(targetModel);
  }, [emitDirtyIfChanged, evaluateUncommittedDirty]);

  const commitActiveSheetInput = useCallback(() => {
    const activeModel = modelRef.current;
    if (typeof document !== "undefined") {
      const editorBefore = readActiveEditorTextarea();
      const viewBefore = activeModel ? activeModel.getSelectedView() : null;
      const committedBefore =
        activeModel && viewBefore
          ? activeModel.getCellContent(viewBefore.sheet, viewBefore.row, viewBefore.column)
          : null;
      const pendingText = editorBefore
        ? document.activeElement === editorBefore
          ? editorBefore.value
          : editorBefore.value || editorBefore.parentElement?.firstElementChild?.textContent || ""
        : null;

      let didBlurEditor = false;
      const activeEl = document.activeElement;
      if (
        activeEl instanceof HTMLElement &&
        activeEl.closest(".sheet-host") &&
        activeEl.matches('textarea, input, [contenteditable="true"]')
      ) {
        activeEl.blur();
        didBlurEditor = true;
      }
      const openEditor = readActiveEditorTextarea();
      if (openEditor && openEditor !== activeEl) {
        openEditor.blur();
        didBlurEditor = true;
      }
      if (
        activeModel &&
        editorBefore &&
        viewBefore &&
        pendingText !== null &&
        pendingText !== committedBefore &&
        activeModel.getCellContent(viewBefore.sheet, viewBefore.row, viewBefore.column) === committedBefore
      ) {
        editorBefore.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true }),
        );
      }
      if (
        didBlurEditor &&
        (!document.activeElement || document.activeElement === document.body)
      ) {
        const workbookContainer = hostRef.current?.querySelector(".ic-workbook-container");
        if (workbookContainer instanceof HTMLElement) {
          workbookContainer.focus({ preventScroll: true });
        }
      }
    }
    uncommittedInputDirtyRef.current = false;
    if (activeModel) {
      syncModelQueue(activeModel);
      emitDirtyIfChanged(activeModel);
    }
  }, [emitDirtyIfChanged]);

  useEffect(() => {
    let disposed = false;
    (async () => {
      try {
        await init();
        if (disposed) return;
        applySheetLanguage(languageRef.current);
        const initialModel = attachModelRevisionTracker(
          new Model("Workbook1", MODEL_LOCALE, MODEL_TIMEZONE, MODEL_LANGUAGE),
          handleModelRevisionChanged,
        );
        if (disposed) return;
        modelRef.current = initialModel;
        uncommittedInputDirtyRef.current = false;
        dirtyRef.current = false;
        setModel(initialModel);
        readyRef.current = true;
        announceReady("sheet");
      } catch (error) {
        console.error(error);
      }
    })();
    return () => {
      disposed = true;
    };
  }, [handleModelRevisionChanged]);

  useEffect(() => {
    const blockExternalAnchor = (event) => {
      const anchor = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (!anchor) return;
      const href = anchor.getAttribute("href") || "";
      if (/^https?:/i.test(href) || anchor.target === "_blank") {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    document.addEventListener("click", blockExternalAnchor, true);
    document.addEventListener("auxclick", blockExternalAnchor, true);
    return () => {
      document.removeEventListener("click", blockExternalAnchor, true);
      document.removeEventListener("auxclick", blockExternalAnchor, true);
    };
  }, []);

  useEffect(() => {
    let rafId = 0;
    let zeroTimerId = 0;
    const runFullSync = () => {
      const activeModel = modelRef.current;
      if (!activeModel) return;
      syncModelQueue(activeModel);
      evaluateUncommittedDirty(activeModel);
      emitDirtyIfChanged(activeModel);
    };
    const onCaptureInput = () => {
      const activeModel = modelRef.current;
      if (!activeModel) return;
      evaluateUncommittedDirty(activeModel);
      emitDirtyIfChanged(activeModel);
    };
    const onCaptureClipboard = () => {
      queueMicrotask(runFullSync);
    };
    const onCaptureKeyDown = (event) => {
      if (event.key === "Escape") {
        queueMicrotask(() => {
          const activeModel = modelRef.current;
          if (!activeModel) return;
          uncommittedInputDirtyRef.current = false;
          syncModelQueue(activeModel);
          emitDirtyIfChanged(activeModel);
        });
        return;
      }
      queueMicrotask(runFullSync);
      if (!zeroTimerId) {
        zeroTimerId = window.setTimeout(() => {
          zeroTimerId = 0;
          runFullSync();
        }, 0);
      }
      if (!rafId && typeof window.requestAnimationFrame === "function") {
        rafId = window.requestAnimationFrame(() => {
          rafId = 0;
          runFullSync();
        });
      }
    };
    const onFocusIn = () => {
      runFullSync();
    };
    const onFocusOut = () => {
      // React onBlur commits pending editor text into Model before focusout bubbles to document.
      runFullSync();
    };
    const onWindowBlur = () => {
      queueMicrotask(runFullSync);
    };
    const bubbleEvents = ["pointerup", "click", "keyup", "change", "paste", "cut"];

    document.addEventListener("input", onCaptureInput, true);
    document.addEventListener("compositionend", onCaptureInput, true);
    document.addEventListener("keydown", onCaptureKeyDown, true);
    document.addEventListener("paste", onCaptureClipboard, true);
    document.addEventListener("cut", onCaptureClipboard, true);
    document.addEventListener("focusin", onFocusIn, false);
    document.addEventListener("focusout", onFocusOut, false);
    window.addEventListener("blur", onWindowBlur);
    for (const name of bubbleEvents) {
      document.addEventListener(name, runFullSync, false);
    }
    return () => {
      if (zeroTimerId) window.clearTimeout(zeroTimerId);
      if (rafId && typeof window.cancelAnimationFrame === "function") {
        window.cancelAnimationFrame(rafId);
      }
      document.removeEventListener("input", onCaptureInput, true);
      document.removeEventListener("compositionend", onCaptureInput, true);
      document.removeEventListener("keydown", onCaptureKeyDown, true);
      document.removeEventListener("paste", onCaptureClipboard, true);
      document.removeEventListener("cut", onCaptureClipboard, true);
      document.removeEventListener("focusin", onFocusIn, false);
      document.removeEventListener("focusout", onFocusOut, false);
      window.removeEventListener("blur", onWindowBlur);
      for (const name of bubbleEvents) {
        document.removeEventListener(name, runFullSync, false);
      }
    };
  }, [emitDirtyIfChanged, evaluateUncommittedDirty]);

  useEffect(() => {
    const off = onMessage(async (message, respond) => {
      if (message.type === "worklazy:set-lang") {
        const nextLang = applySheetLanguage(message.lang);
        languageRef.current = nextLang;
        if (!hasExplicitFileRef.current && !dirtyRef.current) {
          const nextDefault = defaultSheetFileName(nextLang);
          fileNameRef.current = nextDefault;
          setFileName(nextDefault);
        }
        if (message.requestId) {
          respond({ type: "worklazy:lang", requestId: message.requestId, lang: nextLang, ok: true });
        }
        return;
      }
      if (message.type === "worklazy:flush-state") {
        commitActiveSheetInput();
        respond({
          type: "worklazy:state-flushed",
          requestId: message.requestId,
          ok: true,
          dirty: dirtyRef.current,
        });
        return;
      }
      if (message.type === "worklazy:mark-saved") {
        const activeModel = modelRef.current;
        if (activeModel) {
          syncModelQueue(activeModel);
          evaluateUncommittedDirty(activeModel);
          const state = modelRevisionMap.get(activeModel);
          const exported = lastExportedStateRef.current;
          if (state) {
            if (exported && exported.model === activeModel) {
              state.savedRev = exported.rev;
              state.diverged =
                Boolean(exported.branchedAfterExport) ||
                (state.seq !== exported.seq && state.rev === exported.rev);
            } else {
              state.savedRev = state.rev;
              state.diverged = false;
            }
          }
          const nextDirty = uncommittedInputDirtyRef.current || isModelDirty(activeModel);
          dirtyRef.current = nextDirty;
          if (nextDirty) {
            sendEvent({ type: "worklazy:dirty-change", dirty: true });
          }
        }
        if (message.requestId) {
          respond({ type: "worklazy:saved-marked", requestId: message.requestId, ok: true });
        }
        return;
      }
      if (message.type === "worklazy:load-file") {
        try {
          const bytes = normalizeBytes(message.bytes);
          const nextFileName = message.fileName || fileNameRef.current;
          const lower = nextFileName.toLowerCase();
          let nextModel;
          let csvMeta;
          if (lower.endsWith(".csv") || message.mimeType === "text/csv") {
            const loaded = workbookFromCsv(
              bytes,
              nextFileName.replace(/\\.csv$/i, "") || "Workbook1",
              languageRef.current,
              Model,
            );
            nextModel = loaded.model;
            csvMeta = loaded.csvMeta;
          } else if (isZip(bytes)) {
            nextModel = Model.fromXlsx(
              bytes,
              nextFileName.replace(/\\.xlsx$/i, "") || "Workbook1",
              MODEL_LOCALE,
              MODEL_TIMEZONE,
              MODEL_LANGUAGE,
            );
          } else {
            throw new Error(
              languageRef.current === "en"
                ? "Unsupported spreadsheet format."
                : "지원하지 않는 스프레드시트 형식입니다.",
            );
          }
          attachModelRevisionTracker(nextModel, handleModelRevisionChanged);
          hasExplicitFileRef.current = true;
          fileNameRef.current = nextFileName;
          setFileName(nextFileName);
          modelRef.current = nextModel;
          lastExportedStateRef.current = null;
          uncommittedInputDirtyRef.current = false;
          dirtyRef.current = false;
          setModel(nextModel);
          respond({
            type: "worklazy:loaded",
            requestId: message.requestId,
            fileName: nextFileName,
            ok: true,
            ...(csvMeta ? { csvMeta } : {}),
          });
        } catch (error) {
          respond({
            type: "worklazy:loaded",
            requestId: message.requestId,
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          });
        }
        return;
      }
      if (message.type === "worklazy:create-blank") {
        try {
          const nextFileName = message.fileName || defaultSheetFileName(languageRef.current);
          const nextModel = attachModelRevisionTracker(
            new Model("Workbook1", MODEL_LOCALE, MODEL_TIMEZONE, MODEL_LANGUAGE),
            handleModelRevisionChanged,
          );
          hasExplicitFileRef.current = Boolean(message.fileName);
          fileNameRef.current = nextFileName;
          setFileName(nextFileName);
          modelRef.current = nextModel;
          lastExportedStateRef.current = null;
          uncommittedInputDirtyRef.current = false;
          dirtyRef.current = false;
          setModel(nextModel);
          respond({ type: "worklazy:loaded", requestId: message.requestId, fileName: nextFileName, ok: true });
        } catch (error) {
          respond({
            type: "worklazy:loaded",
            requestId: message.requestId,
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          });
        }
        return;
      }
      if (message.type === "worklazy:export-request") {
        try {
          commitActiveSheetInput();
          const activeModel = modelRef.current;
          if (!activeModel) {
            throw new Error(
              languageRef.current === "en" ? "The editor is not ready." : "편집기가 준비되지 않았습니다.",
            );
          }
          syncModelQueue(activeModel);
          const state = modelRevisionMap.get(activeModel);
          if (state) {
            const snapshot = {
              model: activeModel,
              rev: state.rev,
              seq: state.seq,
              diverged: state.diverged,
              branchedAfterExport: false,
            };
            lastExportedStateRef.current = snapshot;
            state.lastExported = snapshot;
          }
          const output = activeModel.toXlsx();
          const bytes = normalizeBytes(output);
          if (!isZip(bytes)) {
            throw new Error(
              languageRef.current === "en"
                ? "The exported XLSX output is invalid."
                : "XLSX 내보내기 결과가 올바르지 않습니다.",
            );
          }
          const transfer = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
            ? bytes.buffer
            : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
          respond(
            {
              type: "worklazy:export-result",
              requestId: message.requestId,
              fileName: fileNameRef.current,
              mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
              bytes: transfer,
            },
            [transfer],
          );
        } catch (error) {
          respond({
            type: "worklazy:export-result",
            requestId: message.requestId,
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    });
    return off;
  }, []);

  return (
    <div className="sheet-host" ref={hostRef}>
      {model ? <IronCalc model={model} /> : null}
    </div>
  );
}

if (typeof document !== "undefined") {
  const rootEl = document.getElementById("root");
  if (rootEl) createRoot(rootEl).render(<App />);
}
`,
  "sheet/src/styles.css": `@font-face {
  font-family: "NanumGothic";
  src: url("/vendor/fonts/nanumgothic/NanumGothic-Regular.ttf") format("truetype");
  font-weight: 400;
  font-style: normal;
  font-display: swap;
}

html,
body,
#root {
  margin: 0;
  width: 100%;
  height: 100%;
  overflow: hidden;
}

body,
.ic-root,
.ic-widget,
.ic-root * {
  font-family: "NanumGothic", "Malgun Gothic", Apple SD Gothic Neo, sans-serif;
}

#root {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.sheet-host {
  flex: 1;
  min-height: 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.sheet-host > * {
  flex: 1;
  min-height: 0;
  min-width: 0;
}

@media (max-width: 640px) {
  html,
  body,
  #root {
    overflow-x: hidden;
  }

  .ic-toolbar {
    flex-wrap: wrap;
    max-width: 100vw;
  }
}
`,
};

const buildWorkspacePackage = {
  name: "office-fast-build-workspace",
  private: true,
  type: "module",
  dependencies: {
    "@docx-editor.dev/core": "2.46.0",
    "@docx-editor.dev/i18n": "2.46.0",
    "@docx-editor.dev/react": "2.46.0",
    "@ironcalc/workbook": "0.9.1",
    "@ironcalc/wasm-xlsx": "0.9.1",
    "i18next": "26.4.2",
    "lucide-react": "1.49.0",
    "react": "19.0.0",
    "react-dom": "19.0.0",
    "react-i18next": "17.0.15",
  },
  devDependencies: {
    "@vitejs/plugin-react": "5.0.4",
    vite: "7.1.12",
  },
};

const forbiddenCommercialPackages = [
  "@docx-editor.dev/telemetry",
  "@docx-editor.dev/pro",
  "@docx-editor.dev/conversion",
];

const DOCX_ALLOWED_IDENTICAL_VALUES = new Set([
  "PDF",
  "DOCX",
  "URL",
  "Markdown (.md)",
  "PDF (.pdf)",
  "https://example.com",
  "—",
  "1.0",
  "1.15",
  "1.5",
  "2.0",
  "px",
  "pt",
  "cm",
  "in",
  "mm",
  "0.5 pt",
  "1 pt",
  "1.5 pt",
  "2 pt",
  "3 pt",
  "{value} pt",
  "{position} in",
  "{position} cm",
  "{name} ({width} × {height} {unit})",
  "{kind} {number}",
  "{series}, {category}",
  "A3",
  "A4",
  "A5",
  "B5",
  "Letter",
  'Letter (8.5" × 11")',
  'A4 (8.27" × 11.69")',
  'A3 (11.69" × 16.54")',
  'A5 (5.83" × 8.27")',
  'B5 (6.93" × 9.84")',
  "1, 2, 3",
  "1, 2, 3, ...",
  "i, ii, iii",
  "i, ii, iii, ...",
  "I, II, III",
  "I, II, III, ...",
  "a, b, c",
  "A, B, C",
  "Ctrl+O",
  "Ctrl+S",
  "Ctrl+P",
  "Ctrl+Shift+F5",
  "Ctrl+G",
  "Ctrl+Alt+G",
  "Ctrl+L",
  "Ctrl+E",
  "Ctrl+R",
  "Ctrl+J",
  "Ctrl+X",
  "Ctrl+C",
  "Ctrl+V",
  "Ctrl+Shift+V",
  "Ctrl+Alt+V",
  "Del",
  "Ctrl+A",
  "Ctrl+K",
  "Ctrl+Enter",
  "F9",
]);

const IRONCALC_ALLOWED_IDENTICAL_VALUES = new Set([
  "URL",
  "€",
  "£",
  "$",
  "10%",
  "Deutsch",
  "English",
  "Español",
  "Français",
  "Italiano",
]);

function flattenCatalog(obj, prefix = "") {
  const out = {};
  for (const [key, value] of Object.entries(obj)) {
    const nextKey = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      Object.assign(out, flattenCatalog(value, nextKey));
    } else {
      out[nextKey] = value;
    }
  }
  return out;
}

function extractCurlyPlaceholders(text, doubleCurly = false) {
  const set = new Set();
  if (doubleCurly) {
    for (const m of text.matchAll(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g)) set.add(m[1]);
    return set;
  }
  for (const m of text.matchAll(/\{([A-Za-z0-9_]+)(?:,\s*plural,|\})/g)) set.add(m[1]);
  return set;
}

async function verifyDocxKoreanCatalog() {
  const i18nIndexUrl = pathToFileURL(path.join(workspace, "node_modules", "@docx-editor.dev", "i18n", "dist", "index.mjs")).href;
  const enUrl = pathToFileURL(path.join(workspace, "node_modules", "@docx-editor.dev", "i18n", "dist", "en.mjs")).href;
  const { deepMerge } = await import(i18nIndexUrl);
  const enModule = await import(enUrl);
  const enSource = enModule.default ?? enModule;
  const mergedEn = deepMerge(enSource, DOCX_EN_OVERRIDES);
  const mergedKo = deepMerge(enSource, DOCX_KO_OVERRIDES);

  const flatEn = flattenCatalog(mergedEn);
  const flatKoOverrides = flattenCatalog(DOCX_KO_OVERRIDES);
  const flatKo = flattenCatalog(mergedKo);

  const issues = [];
  for (const [key, enVal] of Object.entries(flatEn)) {
    if (key === "_lang") {
      if (flatKo._lang !== "ko") issues.push(`_lang must be "ko", got ${JSON.stringify(flatKo._lang)}`);
      continue;
    }
    if (!(key in flatKoOverrides)) {
      issues.push(`Missing key in DOCX_KO_OVERRIDES: ${key} (en=${JSON.stringify(enVal)})`);
      continue;
    }
    const koVal = flatKo[key];
    if (typeof koVal !== "string" || koVal.trim().length === 0) {
      issues.push(`Empty translation for ${key}`);
      continue;
    }
    if (koVal === enVal && !DOCX_ALLOWED_IDENTICAL_VALUES.has(enVal)) {
      issues.push(`Untranslated English value at ${key}: ${JSON.stringify(koVal)}`);
      continue;
    }
    if (!DOCX_ALLOWED_IDENTICAL_VALUES.has(enVal) && koVal !== "→" && !/[가-힣]/.test(koVal)) {
      issues.push(`Translation contains no Korean characters at ${key}: ${JSON.stringify(koVal)}`);
    }
    const enVars = extractCurlyPlaceholders(String(enVal), false);
    const koVars = extractCurlyPlaceholders(String(koVal), false);
    for (const v of enVars) {
      if (!koVars.has(v)) issues.push(`Missing placeholder {${v}} at ${key}: ${JSON.stringify(koVal)}`);
    }
    if (/pro review module|@docx-editor\.dev\/pro/i.test(koVal) || /pro review module|@docx-editor\.dev\/pro/i.test(String(enVal))) {
      issues.push(`Commercial pro string leaked in catalog at ${key}`);
    }
  }
  if (issues.length > 0) {
    throw new Error(`Docx Korean i18n verification failed (${issues.length} issues):\n${issues.slice(0, 25).join("\n")}`);
  }
  return Object.keys(flatEn).length;
}

async function verifyIronCalcKoreanCatalog() {
  const ironcalcPath = path.join(workspace, "node_modules", "@ironcalc", "workbook", "dist", "ironcalc.js");
  const code = await fs.readFile(ironcalcPath, "utf8");
  const hsIdx = code.indexOf("hs = {");
  if (hsIdx === -1) throw new Error("Unable to locate IronCalc English resource table (hs)");
  let depth = 0;
  let endIdx = -1;
  for (let i = hsIdx; i < code.length; i += 1) {
    if (code[i] === "{") depth += 1;
    else if (code[i] === "}") {
      depth -= 1;
      if (depth === 0) {
        endIdx = i + 1;
        break;
      }
    }
  }
  if (endIdx === -1) throw new Error("Unable to parse IronCalc English resource table (hs)");
  const enUs = new Function(`return (${code.slice(hsIdx + 5, endIdx)});`)();
  const flatEn = flattenCatalog(enUs);
  const flatKo = flattenCatalog(IRONCALC_KO_TRANSLATIONS);

  const issues = [];
  for (const [key, enVal] of Object.entries(flatEn)) {
    if (!(key in flatKo)) {
      issues.push(`Missing IronCalc Korean translation key: ${key} (en=${JSON.stringify(enVal)})`);
      continue;
    }
    const koVal = flatKo[key];
    if (typeof koVal !== "string" || koVal.trim().length === 0) {
      issues.push(`Empty IronCalc Korean translation at ${key}`);
      continue;
    }
    if (koVal === enVal && !IRONCALC_ALLOWED_IDENTICAL_VALUES.has(enVal)) {
      issues.push(`Untranslated IronCalc English value at ${key}: ${JSON.stringify(koVal)}`);
      continue;
    }
    const enVars = extractCurlyPlaceholders(String(enVal), true);
    const koVars = extractCurlyPlaceholders(String(koVal), true);
    for (const v of enVars) {
      if (!koVars.has(v)) issues.push(`Missing IronCalc placeholder {{${v}}} at ${key}: ${JSON.stringify(koVal)}`);
    }
  }
  if (issues.length > 0) {
    throw new Error(`IronCalc Korean i18n verification failed (${issues.length} issues):\n${issues.slice(0, 25).join("\n")}`);
  }
  return Object.keys(flatEn).length;
}

async function verifyDocxCommercialZero(docxDistDir) {
  const commercialPattern = /pro review module|pro collaboration module|@docx-editor\.dev\/pro/i;
  const visit = async (dir) => {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await visit(fullPath);
        continue;
      }
      if (!/\.(?:js|html|css)$/.test(entry.name)) continue;
      const content = await fs.readFile(fullPath, "utf8");
      const match = content.match(commercialPattern);
      if (match) {
        throw new Error(`Forbidden commercial reference "${match[0]}" found in ${path.relative(docxDistDir, fullPath)}`);
      }
    }
  };
  await visit(docxDistDir);
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

async function writeWorkspaceSources() {
  await fs.mkdir(workspace, { recursive: true });
  for (const dir of ["docx", "sheet"]) {
    await fs.rm(path.join(workspace, dir), { recursive: true, force: true });
    await fs.mkdir(path.join(workspace, dir), { recursive: true });
  }
  await fs.writeFile(path.join(workspace, "package.json"), `${JSON.stringify(buildWorkspacePackage, null, 2)}\n`, "utf8");
  for (const [relative, content] of Object.entries(EMBEDDED_SOURCES)) {
    const target = path.join(workspace, relative);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, content, "utf8");
  }
}

async function verifyInstalledDependencies() {
  const docxScope = path.join(workspace, "node_modules", "@docx-editor.dev");
  const installed = await fs.readdir(docxScope);
  const allowed = new Set(["core", "i18n", "react"]);
  for (const entry of installed) {
    if (!allowed.has(entry)) throw new Error(`Forbidden @docx-editor.dev package installed: ${entry}`);
  }
  for (const name of forbiddenCommercialPackages) {
    const packagePath = path.join(workspace, "node_modules", ...name.split("/"));
    const exists = await fs.stat(packagePath).then(() => true, (error) => {
      if (error.code === "ENOENT") return false;
      throw error;
    });
    if (exists) throw new Error(`Forbidden commercial package installed: ${name}`);
  }
  const expected = {
    "@docx-editor.dev/core": "2.46.0",
    "@docx-editor.dev/i18n": "2.46.0",
    "@docx-editor.dev/react": "2.46.0",
    "@ironcalc/workbook": "0.9.1",
    "@ironcalc/wasm-xlsx": "0.9.1",
    react: "19.0.0",
    "react-dom": "19.0.0",
  };
  const installedVersions = {};
  for (const [name, expectedVersion] of Object.entries(expected)) {
    const packageJson = JSON.parse(await fs.readFile(path.join(workspace, "node_modules", name, "package.json"), "utf8"));
    if (packageJson.version !== expectedVersion) {
      throw new Error(`Unexpected ${name} version: ${packageJson.version} (expected ${expectedVersion})`);
    }
    installedVersions[name] = packageJson.version;
  }
  return installedVersions;
}

export function sanitizedSubprocessEnv(env = process.env) {
  return Object.fromEntries(Object.entries(env).filter(([key]) => !key.startsWith("VITE_")));
}

function runVite(config) {
  const viteBin = path.join(workspace, "node_modules", "vite", "bin", "vite.js");
  execFileSync(process.execPath, [viteBin, "build", "--config", config], {
    cwd: workspace,
    env: sanitizedSubprocessEnv(process.env),
    stdio: "inherit",
  });
}

async function collectFiles(root) {
  const files = {};
  const visit = async (directory) => {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const absolute = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) throw new Error(`Office-fast output contains a symbolic link: ${absolute}`);
      if (entry.isDirectory()) {
        await visit(absolute);
        continue;
      }
      if (!entry.isFile()) throw new Error(`Office-fast output contains an unsupported entry: ${absolute}`);
      const relative = path.relative(root, absolute).split(path.sep).join("/");
      if (!isSafeRelativePath(relative)) throw new Error(`Office-fast output path is unsafe: ${relative}`);
      if (isForbiddenVendorArtifact(relative)) throw new Error(`Office-fast output contains a forbidden service worker/manifest file: ${relative}`);
      const bytes = await fs.readFile(absolute);
      files[relative] = { bytes: bytes.byteLength, sha256: sha256(bytes) };
    }
  };
  await visit(root);
  return Object.fromEntries(Object.entries(files).sort(([left], [right]) => left.localeCompare(right)));
}

async function main() {
  const updateManifest = process.argv.includes("--update-manifest");
  const force = process.argv.includes("--force");
  if (!updateManifest && !force) {
    const existingManifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
    validateOfficeFastManifest(existingManifest);
    const existingResult = await validateOfficeFastDirectory(destination, existingManifest).catch(() => null);
    if (existingResult) {
      console.log(`Office-fast ${version} already verified (${existingResult.fileCount} files, ${existingResult.totalBytes} bytes, max ${existingResult.maxFileBytes} bytes).`);
      return;
    }
  }
  await writeWorkspaceSources();
  execFileSync("npm", ["install", "--no-audit", "--no-fund", "--ignore-scripts"], {
    cwd: workspace,
    env: sanitizedSubprocessEnv(process.env),
    stdio: "inherit",
  });
  const packageVersions = await verifyInstalledDependencies();
  const docxKeyCount = await verifyDocxKoreanCatalog();
  const sheetKeyCount = await verifyIronCalcKoreanCatalog();
  console.log(`Verified Korean i18n catalogs (docx=${docxKeyCount} leaf keys, sheet=${sheetKeyCount} leaf keys).`);

  runVite("docx/vite.config.mjs");
  runVite("sheet/vite.config.mjs");

  const distRoot = path.join(workspace, "dist");
  await verifyDocxCommercialZero(path.join(distRoot, "docx"));
  const stagedFiles = await collectFiles(distRoot);

  const builtManifest = {
    schema: 1,
    version,
    outputDir: `public/vendor/office-fast/${version}`,
    buildWorkspace: ".cache/office-fast/build-workspace",
    maxFileBytes: 20 * 1024 * 1024,
    engines: ["docx", "sheet"],
    packages: {
      "docx": {
        "@docx-editor.dev/core": packageVersions["@docx-editor.dev/core"],
        "@docx-editor.dev/react": packageVersions["@docx-editor.dev/react"],
        "@docx-editor.dev/i18n": packageVersions["@docx-editor.dev/i18n"],
        react: packageVersions.react,
        "react-dom": packageVersions["react-dom"],
      },
      "sheet": {
        "@ironcalc/workbook": packageVersions["@ironcalc/workbook"],
        "@ironcalc/wasm-xlsx": packageVersions["@ironcalc/wasm-xlsx"],
        react: packageVersions.react,
        "react-dom": packageVersions["react-dom"],
      },
    },
    files: stagedFiles,
  };
  const manifest = updateManifest
    ? builtManifest
    : JSON.parse(await fs.readFile(manifestPath, "utf8"));
  validateOfficeFastManifest(manifest);
  const stagedResult = await validateOfficeFastDirectory(distRoot, manifest);

  await fs.mkdir(outputRoot, { recursive: true });
  const stageRoot = await fs.mkdtemp(path.join(outputRoot, ".office-fast-stage-"));
  try {
    const tree = path.join(stageRoot, "tree");
    await fs.rename(distRoot, tree);
    const backup = path.join(stageRoot, "previous");
    const hadPrevious = await fs.stat(destination).then(() => true, (error) => {
      if (error.code === "ENOENT") return false;
      throw error;
    });
    try {
      if (hadPrevious) await fs.rename(destination, backup);
      await fs.rename(tree, destination);
    } catch (error) {
      if (hadPrevious) {
        await fs.rm(destination, { recursive: true, force: true });
        await fs.rename(backup, destination);
      }
      throw error;
    }
    const finalResult = await validateOfficeFastDirectory(destination, manifest);
    if (updateManifest) {
      await fs.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    }
    console.log(`Office-fast ${version} verified and vendored (${finalResult.fileCount} files, ${finalResult.totalBytes} bytes, max ${finalResult.maxFileBytes} bytes).`);
    if (stagedResult.totalBytes !== finalResult.totalBytes) throw new Error("Staged and installed Office-fast byte totals differ");
  } finally {
    await fs.rm(stageRoot, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await main();
}
