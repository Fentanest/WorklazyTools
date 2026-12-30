export const MIN_FONT_SIZE = 8

const FONT_SIZE_STEP_THRESHOLD = 16
export const stepFontSize = (current: number, increase: boolean) => {
  if (current < MIN_FONT_SIZE) return MIN_FONT_SIZE
  if (increase) {
    if (current < FONT_SIZE_STEP_THRESHOLD) return Math.min(current + 1, FONT_SIZE_STEP_THRESHOLD)
    return current + 2
  }
  if (current > FONT_SIZE_STEP_THRESHOLD) return Math.max(current - 2, FONT_SIZE_STEP_THRESHOLD)
  return Math.max(current - 1, MIN_FONT_SIZE)
}

const fontSizes = [
  MIN_FONT_SIZE, 10, 12, 14, 16, 18, 20, 22, 24, 28, 32,
  36, 40, 44, 48, 54, 60, 66, 72, 76, 80, 88, 96, 104, 112, 120,
]
const fontSizeOption = (size: number) => ({ label: `${size}px`, value: `${size}px` })
export const FONT_SIZE_OPTIONS = fontSizes.map(fontSizeOption)
export const TABLE_FONT_SIZE_OPTIONS = fontSizes.filter(size => size <= 32).map(fontSizeOption)

export const FONTS = [
  { label: '기본 글꼴', value: '' },
  { label: '나눔고딕', value: 'NanumGothic' },
  { label: '맑은 고딕', value: 'Malgun Gothic' },
  { label: 'Apple SD 산돌고딕 Neo', value: 'Apple SD Gothic Neo' },
  { label: 'Noto Sans KR', value: 'Noto Sans KR' },
  { label: '돋움', value: 'Dotum' },
  { label: '바탕', value: 'Batang' },
  { label: '굴림', value: 'Gulim' },
  { label: 'Arial', value: 'Arial' },
  { label: 'Times New Roman', value: 'Times New Roman' },
  { label: 'Courier New', value: 'Courier New' },
]
