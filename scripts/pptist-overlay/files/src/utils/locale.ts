import { UI_ENTRIES, type UiLanguage } from './localeText'

const EXACT = new Map<string, [string, string]>()
const PHRASES: Array<[string, string, string]> = []
for (const [source, ko, en] of UI_ENTRIES) {
  if (!EXACT.has(source)) EXACT.set(source, [ko, en])
}
PHRASES.push(...[...UI_ENTRIES].sort((a, b) => b[0].length - a[0].length))

const CJK = /[\u4e00-\u9fff]/
const TEXT_SKIP_SELECTOR = 'script, style, noscript, textarea, input, select, option, [contenteditable="true"], .ProseMirror, .viewport, .thumbnail, .thumbnail-slide, .writing-board'
const ATTR_SKIP_SELECTOR = 'script, style, noscript, [contenteditable="true"], .ProseMirror, .viewport, .thumbnail, .thumbnail-slide, .writing-board'
const TRANSLATED_ATTRIBUTES = ['title', 'placeholder', 'aria-label', 'data-label', 'data-placeholder', 'data-range', 'data-tooltip'] as const

function detectLanguage(): UiLanguage {
  if (typeof window === 'undefined') return 'ko'
  const requested = new URLSearchParams(window.location.search).get('lang')
  if (requested === 'en' || requested === 'ko') return requested
  const navigatorLanguage = typeof navigator !== 'undefined' ? navigator.language.toLowerCase() : 'ko'
  return navigatorLanguage.startsWith('en') ? 'en' : 'ko'
}

let currentLanguage: UiLanguage = detectLanguage()
let installed = false
const textOriginals = new WeakMap<Node, string>()
const attributeOriginals = new WeakMap<Element, Map<string, string>>()
const listeners = new Set<(language: UiLanguage) => void>()
let observer: MutationObserver | undefined
let scheduled = false

function translateCore(source: string, language: UiLanguage): string {
  const exact = EXACT.get(source)
  if (exact) return language === 'en' ? exact[1] : exact[0]
  let result = source
  for (const [from, ko, en] of PHRASES) {
    if (!result.includes(from)) continue
    result = result.split(from).join(language === 'en' ? en : ko)
  }
  return result
}

export function translateUiText(source: string, language: UiLanguage = currentLanguage) {
  const leading = source.match(/^\s*/)?.[0] ?? ''
  const trailing = source.match(/\s*$/)?.[0] ?? ''
  const core = source.slice(leading.length, source.length - trailing.length)
  if (!core || !CJK.test(core)) return source
  return `${leading}${translateCore(core, language)}${trailing}`
}

function isTextSkipped(node: Node) {
  const element = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement
  if (!element) return true
  return Boolean(element.closest(TEXT_SKIP_SELECTOR))
}

function isAttributeSkipped(element: Element) {
  return Boolean(element.closest(ATTR_SKIP_SELECTOR))
}

function translateTextNode(node: Node) {
  if (isTextSkipped(node)) return
  let original = textOriginals.get(node)
  if (original === undefined) {
    if (node.nodeValue && CJK.test(node.nodeValue)) {
      original = node.nodeValue
      textOriginals.set(node, original)
    }
    else {
      return
    }
  }
  const next = translateUiText(original, currentLanguage)
  if (next !== node.nodeValue) node.nodeValue = next
}

function translateElementAttributes(element: Element) {
  if (!(element instanceof Element)) return
  if (isAttributeSkipped(element)) return
  for (const name of TRANSLATED_ATTRIBUTES) {
    const value = element.getAttribute(name)
    let stored = attributeOriginals.get(element)
    let original = stored?.get(name)
    if (original === undefined) {
      if (!value || !CJK.test(value)) continue
      original = value
      if (!stored) {
        stored = new Map()
        attributeOriginals.set(element, stored)
      }
      stored.set(name, original)
    }
    const next = translateUiText(original, currentLanguage)
    if (next !== value) element.setAttribute(name, next)
  }
}

function translateTree(root: Node) {
  if (root.nodeType === Node.TEXT_NODE) {
    translateTextNode(root)
    return
  }
  if (root.nodeType !== Node.ELEMENT_NODE && root.nodeType !== Node.DOCUMENT_NODE) return
  if (root.nodeType === Node.ELEMENT_NODE) {
    const element = root as Element
    if (isAttributeSkipped(element)) return
    translateElementAttributes(element)
  }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
    acceptNode(node) {
      if (node.nodeType === Node.ELEMENT_NODE && isAttributeSkipped(node as Element)) {
        return NodeFilter.FILTER_REJECT
      }
      return NodeFilter.FILTER_ACCEPT
    },
  })
  let node: Node | null = walker.currentNode
  while (node) {
    if (node.nodeType === Node.TEXT_NODE) translateTextNode(node)
    else if (node.nodeType === Node.ELEMENT_NODE) translateElementAttributes(node as Element)
    node = walker.nextNode()
  }
}

function flushMutations() {
  scheduled = false
  if (typeof document === 'undefined') return
  translateTree(document.documentElement)
}

function scheduleFlush() {
  if (scheduled) return
  scheduled = true
  if (typeof queueMicrotask === 'function') queueMicrotask(flushMutations)
  else Promise.resolve().then(flushMutations)
}

function applyDocumentLocale(language: UiLanguage) {
  if (typeof document === 'undefined') return
  document.documentElement.lang = language
  document.title = language === 'en' ? 'Presentation Editor' : '프레젠테이션 편집기'
  const loadingText = document.querySelector('.first-screen-loading-text')
  if (loadingText) {
    loadingText.textContent = language === 'en' ? 'Loading...' : '불러오는 중입니다...'
  }
}

export function getLanguage(): UiLanguage {
  return currentLanguage
}

export function onLanguageChange(listener: (language: UiLanguage) => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function installLocale() {
  if (installed || typeof document === 'undefined') return
  installed = true
  const detected = detectLanguage()
  const changed = detected !== currentLanguage
  currentLanguage = detected
  applyDocumentLocale(currentLanguage)
  translateTree(document.documentElement)
  if (changed) {
    for (const listener of listeners) listener(currentLanguage)
  }
  observer = new MutationObserver((mutations) => {
    let touched = false
    for (const mutation of mutations) {
      if (mutation.type === 'characterData') {
        translateTextNode(mutation.target)
      }
      else if (mutation.type === 'attributes' && mutation.target.nodeType === Node.ELEMENT_NODE) {
        translateElementAttributes(mutation.target as Element)
      }
      else if (mutation.type === 'childList') {
        mutation.addedNodes.forEach(node => translateTree(node))
      }
      else {
        touched = true
      }
    }
    if (touched) scheduleFlush()
  })
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: [...TRANSLATED_ATTRIBUTES],
  })
}

export function setLanguage(language: string) {
  if (language !== 'ko' && language !== 'en') return
  if (!installed) installLocale()
  if (currentLanguage === language) {
    applyDocumentLocale(language)
    return
  }
  currentLanguage = language
  applyDocumentLocale(language)
  translateTree(document.documentElement)
  for (const listener of listeners) listener(language)
}
