import { nextTick, watch } from 'vue'
import { nanoid } from 'nanoid'
import { getLanguage, onLanguageChange, setLanguage } from '@/utils/locale'
import type { UiLanguage } from '@/utils/localeText'

const handlers = new Set<(message: any, respond: (message: any, transfer?: Transferable[]) => void) => void>()
let port: MessagePort | null = null

export function normalizeBytes(value: any): Uint8Array {
  if (value instanceof ArrayBuffer) return new Uint8Array(value.slice(0))
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength))
  }
  throw new TypeError('bytes must be an ArrayBuffer or Uint8Array')
}

function isZip(bytes: Uint8Array) {
  return bytes.byteLength >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04
}

function defaultFileName(lang: UiLanguage = getLanguage()) {
  return lang === 'en' ? 'Presentation.pptx' : '프레젠테이션.pptx'
}

function defaultPresentationTitle(lang: UiLanguage = getLanguage()) {
  return lang === 'en' ? 'Untitled presentation' : '제목 없는 프레젠테이션'
}

function fallbackStemTitle(lang: UiLanguage = getLanguage()) {
  return lang === 'en' ? 'Presentation' : '프레젠테이션'
}

function replyWindow(message: any, transfer?: Transferable[]) {
  window.parent.postMessage(message, '*', transfer || [])
}

function replyPort(message: any, transfer?: Transferable[]) {
  if (!port) return
  port.postMessage(message, transfer || [])
}

function dispatch(data: any, respond: (message: any, transfer?: Transferable[]) => void) {
  if (!data || typeof data !== 'object') return
  if (data.type === 'worklazy:connect') return
  if (data.type === 'worklazy:set-lang') {
    setLanguage(data.lang)
    respond({
      type: 'worklazy:lang',
      lang: data.lang,
      ...(data.requestId ? { requestId: data.requestId, ok: true } : {}),
    })
    return
  }
  for (const handler of handlers) handler(data, respond)
}

export function announceReady() {
  replyWindow({ type: 'worklazy:office-ready', engine: 'pptist' })
  if (port) port.postMessage({ type: 'worklazy:office-ready', engine: 'pptist' })
}

export function sendEvent(message: any) {
  replyWindow(message)
  if (port) port.postMessage(message)
}

let listenerInstalled = false
let lastSaveRequestAt = 0

function requestHostSave() {
  const now = Date.now()
  if (now - lastSaveRequestAt < 150) return
  lastSaveRequestAt = now
  sendEvent({ type: 'worklazy:request-host-save' })
}

function installListener() {
  if (listenerInstalled) return
  listenerInstalled = true
  window.addEventListener('message', (event) => {
    if (event.data?.type === 'worklazy:connect' && event.ports?.[0]) {
      if (port) port.close()
      port = event.ports[0]
      port.onmessage = (portEvent) => dispatch(portEvent.data, replyPort)
      port.start?.()
      port.postMessage({ type: 'worklazy:office-ready', engine: 'pptist' })
      return
    }
    dispatch(event.data, replyWindow)
  })
  window.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && !event.altKey && typeof event.key === 'string' && event.key.toLowerCase() === 's') {
      event.preventDefault()
      requestHostSave()
    }
  }, true)
}

function waitTwoAnimationFrames(): Promise<void> {
  if (typeof requestAnimationFrame !== 'function') {
    return new Promise(resolve => setTimeout(resolve, 32))
  }
  return new Promise((resolve) => {
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      resolve()
    }
    const fallback = setTimeout(finish, 120)
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        clearTimeout(fallback)
        finish()
      })
    })
  })
}

export function setupBridge(options: {
  slidesStore: any
  snapshotStore: any
  importPPTXFile: (files: File[], options?: any) => void
  exportPPTX: (slides: any[], masterOverwrite: boolean, ignoreMedia: boolean, options?: any) => void
}) {
  installListener()
  const { slidesStore, snapshotStore, importPPTXFile, exportPPTX } = options
  let suppressDirty = true
  let hasUserInteracted = false
  let isDirty = false
  let changeSeq = 0
  let exportedSeq = 0
  let settleGeneration = 0
  let hasExplicitFile = false
  let currentFileName = defaultFileName()

  const beginLoadSuppression = () => {
    settleGeneration += 1
    suppressDirty = true
    hasUserInteracted = false
    isDirty = false
    changeSeq = 0
    exportedSeq = 0
    return settleGeneration
  }

  const markDirtyNow = () => {
    if (suppressDirty) return
    changeSeq += 1
    if (!isDirty) {
      isDirty = true
      sendEvent({ type: 'worklazy:dirty-change', dirty: true })
    }
  }

  const settleAfterMount = async (generation: number) => {
    await nextTick()
    await waitTwoAnimationFrames()
    await new Promise<void>(resolve => setTimeout(resolve, 300))
    if (generation === settleGeneration) {
      suppressDirty = false
    }
  }

  const initialGeneration = beginLoadSuppression()
  void settleAfterMount(initialGeneration)

  const markInteracted = (event: Event) => {
    if (suppressDirty) return
    if (event.type === 'keydown') {
      const keyEvent = event as KeyboardEvent
      if (['Shift', 'Control', 'Alt', 'Meta'].includes(keyEvent.key)) return
      if ((keyEvent.ctrlKey || keyEvent.metaKey) && !keyEvent.altKey && typeof keyEvent.key === 'string' && keyEvent.key.toLowerCase() === 's') {
        return
      }
    }
    hasUserInteracted = true
  }

  if (typeof window !== 'undefined') {
    for (const eventName of ['pointerdown', 'keydown', 'paste', 'drop', 'input'] as const) {
      window.addEventListener(eventName, markInteracted, true)
    }
    window.addEventListener('worklazy-pptist-live-input', () => {
      if (suppressDirty) return
      hasUserInteracted = true
      markDirtyNow()
    })
  }

  onLanguageChange((nextLang) => {
    if (!hasExplicitFile && !isDirty) {
      currentFileName = defaultFileName(nextLang)
      if (slidesStore.title === '제목 없는 프레젠테이션' || slidesStore.title === 'Untitled presentation') {
        slidesStore.setTitle(defaultPresentationTitle(nextLang))
      }
    }
  })

  watch(
    () => slidesStore.slides,
    () => {
      if (suppressDirty || !hasUserInteracted) return
      markDirtyNow()
    },
    { deep: true },
  )

  const flushPendingInputs = async () => {
    if (typeof window !== 'undefined') {
      const flushers = (window as any).__WORKLAZY_PPTIST_FLUSHERS__ as Set<() => void> | undefined
      if (flushers) {
        for (const flush of [...flushers]) {
          flush()
        }
      }
    }
    await nextTick()
  }

  handlers.add(async (message: any, respond) => {
    if (message.type === 'worklazy:flush-state') {
      await flushPendingInputs()
      respond({ type: 'worklazy:state-flushed', requestId: message.requestId, ok: true, dirty: isDirty })
      return
    }

    if (message.type === 'worklazy:mark-saved') {
      if (changeSeq === exportedSeq) {
        isDirty = false
      }
      else {
        isDirty = true
        sendEvent({ type: 'worklazy:dirty-change', dirty: true })
      }
      if (message.requestId) {
        respond({ type: 'worklazy:saved-marked', requestId: message.requestId, ok: true })
      }
      return
    }

    if (message.type === 'worklazy:load-file') {
      const lang = getLanguage()
      const fileName = message.fileName || defaultFileName(lang)
      const generation = beginLoadSuppression()
      try {
        const bytes = normalizeBytes(message.bytes)
        if (!isZip(bytes)) {
          throw new Error(lang === 'en' ? 'Not a valid PPTX file.' : 'PPTX 파일이 아닙니다.')
        }
        const file = new File(
          [bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)],
          fileName,
          { type: message.mimeType || 'application/vnd.openxmlformats-officedocument.presentationml.presentation' },
        )
        await new Promise<void>((resolve, reject) => {
          importPPTXFile([file], {
            cover: true,
            onDone: (ok: boolean, error?: string) => {
              if (ok) resolve()
              else reject(new Error(error || (getLanguage() === 'en' ? 'Could not open the PPTX file.' : 'PPTX 파일을 열지 못했습니다.')))
            },
          })
        })
        hasExplicitFile = true
        currentFileName = fileName
        slidesStore.setTitle(fileName.replace(/\.pptx$/i, '') || fallbackStemTitle(getLanguage()))
        await settleAfterMount(generation)
        respond({ type: 'worklazy:loaded', requestId: message.requestId, fileName, ok: true })
      }
      catch (error) {
        if (generation === settleGeneration) suppressDirty = false
        respond({ type: 'worklazy:loaded', requestId: message.requestId, ok: false, error: error instanceof Error ? error.message : String(error) })
      }
      return
    }

    if (message.type === 'worklazy:create-blank') {
      const lang = getLanguage()
      const fileName = message.fileName || defaultFileName(lang)
      const generation = beginLoadSuppression()
      try {
        slidesStore.updateSlideIndex(0)
        slidesStore.setSlides([{ id: nanoid(10), elements: [] }])
        slidesStore.setTitle(fileName.replace(/\.pptx$/i, '') || defaultPresentationTitle(lang))
        await snapshotStore.initSnapshotDatabase()
        hasExplicitFile = Boolean(message.fileName)
        currentFileName = fileName
        await settleAfterMount(generation)
        respond({ type: 'worklazy:loaded', requestId: message.requestId, fileName, ok: true })
      }
      catch (error) {
        if (generation === settleGeneration) suppressDirty = false
        respond({ type: 'worklazy:loaded', requestId: message.requestId, ok: false, error: error instanceof Error ? error.message : String(error) })
      }
      return
    }

    if (message.type === 'worklazy:export-request') {
      try {
        await flushPendingInputs()
        exportedSeq = changeSeq
        const bytes = await new Promise<ArrayBuffer>((resolve, reject) => {
          exportPPTX(slidesStore.slides, false, false, {
            onBytes: (data: ArrayBuffer | null, error?: string) => {
              if (data) resolve(data)
              else reject(new Error(error || (getLanguage() === 'en' ? 'Could not export the PPTX file.' : 'PPTX 내보내기에 실패했습니다.')))
            },
          })
        })
        const view = normalizeBytes(bytes)
        if (!isZip(view)) {
          throw new Error(getLanguage() === 'en' ? 'The exported PPTX output is invalid.' : 'PPTX 내보내기 결과가 올바르지 않습니다.')
        }
        const transfer = view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength)
        respond(
          {
            type: 'worklazy:export-result',
            requestId: message.requestId,
            fileName: currentFileName.endsWith('.pptx') ? currentFileName : `${slidesStore.title || 'presentation'}.pptx`,
            mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
            bytes: transfer,
          },
          [transfer],
        )
      }
      catch (error) {
        respond({ type: 'worklazy:export-result', requestId: message.requestId, ok: false, error: error instanceof Error ? error.message : String(error) })
      }
    }
  })
}
