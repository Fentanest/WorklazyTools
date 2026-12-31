import { reactive } from 'vue'
import { getLanguage, onLanguageChange } from '@/utils/locale'
import type { UiLanguage } from '@/utils/localeText'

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

interface LocalizedFontSpec {
  ko: string
  en: string
  value: string
}

const FONT_SPECS: LocalizedFontSpec[] = [
  { ko: '기본 글꼴', en: 'Default font', value: '' },
  { ko: '나눔고딕', en: 'Nanum Gothic', value: 'NanumGothic' },
  { ko: '맑은 고딕', en: 'Malgun Gothic', value: 'Malgun Gothic' },
  { ko: 'Apple SD 산돌고딕 Neo', en: 'Apple SD Gothic Neo', value: 'Apple SD Gothic Neo' },
  { ko: 'Noto Sans KR', en: 'Noto Sans KR', value: 'Noto Sans KR' },
  { ko: '돋움', en: 'Dotum', value: 'Dotum' },
  { ko: '바탕', en: 'Batang', value: 'Batang' },
  { ko: '굴림', en: 'Gulim', value: 'Gulim' },
  { ko: 'Arial', en: 'Arial', value: 'Arial' },
  { ko: 'Times New Roman', en: 'Times New Roman', value: 'Times New Roman' },
  { ko: 'Courier New', en: 'Courier New', value: 'Courier New' },
]

function buildFontsFor(lang: UiLanguage) {
  return FONT_SPECS.map(item => ({
    label: lang === 'en' ? item.en : item.ko,
    value: item.value,
  }))
}

export const FONTS = reactive(buildFontsFor(getLanguage()))

onLanguageChange((lang) => {
  for (let i = 0; i < FONT_SPECS.length; i += 1) {
    FONTS[i].label = lang === 'en' ? FONT_SPECS[i].en : FONT_SPECS[i].ko
  }
})
