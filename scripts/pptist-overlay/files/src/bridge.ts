import { nextTick, watch } from 'vue'
import { nanoid } from 'nanoid'
import { setLanguage } from '@/utils/locale'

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
    respond({ type: 'worklazy:lang', lang: data.lang })
    return
  }
  for (const handler of handlers) handler(data, respond)
}

let listenerInstalled = false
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
}

export function announceReady() {
  replyWindow({ type: 'worklazy:office-ready', engine: 'pptist' })
  if (port) port.postMessage({ type: 'worklazy:office-ready', engine: 'pptist' })
}

export function sendEvent(message: any) {
  replyWindow(message)
  if (port) port.postMessage(message)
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
  let currentFileName = '프레젠테이션.pptx'

  watch(
    () => slidesStore.slides,
    () => {
      if (!suppressDirty) sendEvent({ type: 'worklazy:dirty-change', dirty: true })
    },
    { deep: true },
  )

  handlers.add(async (message: any, respond) => {
    if (message.type === 'worklazy:load-file') {
      const fileName = message.fileName || '프레젠테이션.pptx'
      try {
        const bytes = normalizeBytes(message.bytes)
        if (!isZip(bytes)) throw new Error('PPTX 파일이 아닙니다.')
        const file = new File(
          [bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)],
          fileName,
          { type: message.mimeType || 'application/vnd.openxmlformats-officedocument.presentationml.presentation' },
        )
        suppressDirty = true
        await new Promise<void>((resolve, reject) => {
          importPPTXFile([file], {
            cover: true,
            onDone: (ok: boolean, error?: string) => {
              if (ok) resolve()
              else reject(new Error(error || 'PPTX 파일을 열지 못했습니다.'))
            },
          })
        })
        currentFileName = fileName
        slidesStore.setTitle(fileName.replace(/\.pptx$/i, '') || '프레젠테이션')
        await nextTick()
        suppressDirty = false
        respond({ type: 'worklazy:loaded', requestId: message.requestId, fileName, ok: true })
      }
      catch (error) {
        suppressDirty = false
        respond({ type: 'worklazy:loaded', requestId: message.requestId, ok: false, error: error instanceof Error ? error.message : String(error) })
      }
      return
    }

    if (message.type === 'worklazy:create-blank') {
      const fileName = message.fileName || '프레젠테이션.pptx'
      try {
        suppressDirty = true
        slidesStore.updateSlideIndex(0)
        slidesStore.setSlides([{ id: nanoid(10), elements: [] }])
        slidesStore.setTitle(fileName.replace(/\.pptx$/i, '') || '제목 없는 프레젠테이션')
        await snapshotStore.initSnapshotDatabase()
        currentFileName = fileName
        await nextTick()
        suppressDirty = false
        respond({ type: 'worklazy:loaded', requestId: message.requestId, ok: true })
      }
      catch (error) {
        suppressDirty = false
        respond({ type: 'worklazy:loaded', requestId: message.requestId, ok: false, error: error instanceof Error ? error.message : String(error) })
      }
      return
    }

    if (message.type === 'worklazy:export-request') {
      try {
        const bytes = await new Promise<ArrayBuffer>((resolve, reject) => {
          exportPPTX(slidesStore.slides, false, false, {
            onBytes: (data: ArrayBuffer | null, error?: string) => {
              if (data) resolve(data)
              else reject(new Error(error || 'PPTX 내보내기에 실패했습니다.'))
            },
          })
        })
        const view = normalizeBytes(bytes)
        if (!isZip(view)) throw new Error('PPTX 내보내기 결과가 올바르지 않습니다.')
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
