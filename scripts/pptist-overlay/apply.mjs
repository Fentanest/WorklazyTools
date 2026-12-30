import fs from "node:fs/promises";
import path from "node:path";

async function replaceOnce(filePath, search, replacement) {
  const content = await fs.readFile(filePath, "utf8");
  const first = content.indexOf(search);
  if (first === -1) throw new Error(`PPTist overlay patch target missing in ${filePath}: ${search.slice(0, 100)}`);
  if (content.indexOf(search, first + search.length) !== -1) {
    throw new Error(`PPTist overlay patch target is not unique in ${filePath}: ${search.slice(0, 100)}`);
  }
  await fs.writeFile(filePath, content.slice(0, first) + replacement + content.slice(first + search.length), "utf8");
}

async function removeIfExists(target) {
  await fs.rm(target, { recursive: true, force: true });
}

export async function applyPptistOverlay(workspaceDir, overlayDir) {
  const filesDir = path.join(overlayDir, "files");

  async function copyTree(source, destination) {
    const entries = await fs.readdir(source, { withFileTypes: true });
    for (const entry of entries) {
      const from = path.join(source, entry.name);
      const to = path.join(destination, entry.name);
      if (entry.isDirectory()) {
        await fs.mkdir(to, { recursive: true });
        await copyTree(from, to);
      } else {
        await fs.mkdir(path.dirname(to), { recursive: true });
        await fs.copyFile(from, to);
      }
    }
  }

  await copyTree(filesDir, workspaceDir);

  for (const relative of [
    "src/views/Mobile",
    "src/assets/fonts",
    "src/views/Editor/AIPPTDialog.vue",
    "src/views/Editor/ImageLibPanel.vue",
    "src/hooks/useAIPPT.ts",
    "src/types/AIPPT.ts",
    "src/services/axios.ts",
    "src/services/fetch.ts",
    "src/utils/database.ts",
    "src/configs/storage.ts",
    "src/views/Editor/Thumbnails/Templates.vue",
    "public/mocks",
    "public/imgs",
  ]) {
    await removeIfExists(path.join(workspaceDir, relative));
  }

  const useImport = path.join(workspaceDir, "src/hooks/useImport.ts");
  await replaceOnce(useImport, "import { loadGoogleFonts } from '@/utils/font'\n", "");
  await replaceOnce(useImport, "      if (json.usedFonts && json.usedFonts.length) loadGoogleFonts(json.usedFonts)\n\n", "");
  await replaceOnce(
    useImport,
    "  const importPPTXFile = (files: FileList | File[], options?: { cover?: boolean; fixedViewport?: boolean }) => {\n    const defaultOptions = {\n      cover: false,\n      fixedViewport: false, \n    }\n    const { cover, fixedViewport } = { ...defaultOptions, ...options }",
    "  const importPPTXFile = (files: FileList | File[], options?: { cover?: boolean; fixedViewport?: boolean; onDone?: (ok: boolean, error?: string) => void }) => {\n    const defaultOptions = {\n      cover: false,\n      fixedViewport: false,\n    }\n    const { cover, fixedViewport, onDone } = { ...defaultOptions, ...options }",
  );
  await replaceOnce(
    useImport,
    "      let json: Awaited<ReturnType<typeof parse>>\n      try {\n        json = await parse(e.target!.result as ArrayBuffer, {\n          imageMode: 'base64',\n          videoMode: 'blob',\n          audioMode: 'blob',\n          singleLineSpacingFactor: 1.15,\n        })\n      }\n      catch {\n        exporting.value = false\n        message.error('无法正确读取 / 解析该文件')\n        return\n      }",
    "      let json: Awaited<ReturnType<typeof parse>>\n      try {\n        json = await parse(e.target!.result as ArrayBuffer, {\n          imageMode: 'base64',\n          videoMode: 'blob',\n          audioMode: 'blob',\n          singleLineSpacingFactor: 1.15,\n        })\n      }\n      catch {\n        exporting.value = false\n        message.error('无法正确读取 / 解析该文件')\n        onDone?.(false, 'PPTX 파일을 해석하지 못했습니다.')\n        return\n      }",
  );
  await replaceOnce(
    useImport,
    "      else addSlidesFromData(slides)\n\n      exporting.value = false\n    }\n    reader.readAsArrayBuffer(file)\n  }",
    "      else addSlidesFromData(slides)\n\n      exporting.value = false\n      onDone?.(true)\n    }\n    reader.readAsArrayBuffer(file)\n  }",
  );

  const useExport = path.join(workspaceDir, "src/hooks/useExport.ts");
  await replaceOnce(
    useExport,
    "  const exportPPTX = (_slides: Slide[], masterOverwrite: boolean, ignoreMedia: boolean) => {",
    "  const exportPPTX = (_slides: Slide[], masterOverwrite: boolean, ignoreMedia: boolean, options?: { onBytes?: (bytes: ArrayBuffer | null, error?: string) => void }) => {",
  );
  await replaceOnce(
    useExport,
    "    setTimeout(() => {\n      pptx.writeFile({ fileName: `${title.value}.pptx` }).then(() => exporting.value = false).catch(() => {\n        exporting.value = false\n        message.error('导出失败')\n      })\n    }, 200)",
    "    setTimeout(() => {\n      if (options?.onBytes) {\n        pptx.write({ outputType: 'arraybuffer' }).then(data => {\n          exporting.value = false\n          options.onBytes!(data instanceof ArrayBuffer ? data : (data as ArrayBuffer))\n        }).catch(error => {\n          exporting.value = false\n          options.onBytes!(null, error instanceof Error ? error.message : String(error))\n        })\n        return\n      }\n      pptx.writeFile({ fileName: `${title.value}.pptx` }).then(() => exporting.value = false).catch(() => {\n        exporting.value = false\n        message.error('导出失败')\n      })\n    }, 200)",
  );

  const richText = path.join(workspaceDir, "src/views/Editor/Toolbar/common/RichTextBase.vue");
  await replaceOnce(
    richText,
    "    <ButtonGroup class=\"row\" passive>\n      <Popover trigger=\"click\" v-model:value=\"AIPopoverVisible\" style=\"width: 25%;\">\n        <template #content>\n          <PopoverMenuItem center @click=\"execAI('美化改写')\">美化</PopoverMenuItem>\n          <PopoverMenuItem center @click=\"execAI('扩写丰富')\">扩写</PopoverMenuItem>\n          <PopoverMenuItem center @click=\"execAI('精简提炼')\">精简</PopoverMenuItem>\n        </template>\n        <CheckboxButton\n          first\n          style=\"width: 100%;\"\n          v-tooltip=\"'AI辅助'\"\n        ><span :class=\"{ 'ai-loading': isAIWriting }\">{{ isAIWriting ? '' : 'AI' }}</span></CheckboxButton>\n      </Popover>\n      <CheckboxButton\n        style=\"flex: 1;\"\n        v-tooltip=\"'清除格式'\"",
    "    <ButtonGroup class=\"row\" passive>\n      <CheckboxButton\n        style=\"flex: 1;\"\n        v-tooltip=\"'清除格式'\"",
  );
  await replaceOnce(richText, "import api from '@/services'\n", "");
  await replaceOnce(richText, "import { htmlToText } from '@/utils/common'\n", "");
  await replaceOnce(richText, "const AIPopoverVisible = ref(false)\nconst isAIWriting = ref(false)\n\n", "");
  await replaceOnce(
    richText,
    "watch(handleElementId, () => {\n  if (isAIWriting.value) isAIWriting.value = false\n})\n",
    "",
  );
  await replaceOnce(
    richText,
    "const execAI = async (command: string) => {\n  AIPopoverVisible.value = false\n\n  if (!handleElement.value) return\n\n  let content = ''\n  if (handleElement.value.type === 'text' && handleElement.value.content) {\n    content = handleElement.value.content\n  }\n  if (handleElement.value.type === 'shape' && handleElement.value.text && handleElement.value.text.content) {\n    content = handleElement.value.text.content\n  }\n\n  if (!content) return message.error('没有可以执行的文本内容')\n\n  let resultText = ''\n\n  const stream = await api.AI_Writing({\n    content: htmlToText(content),\n    command,\n  })\n  if (typeof stream === 'object' && stream.state === -1) {\n    return message.error('该模型API的并发数过高，请更换其他模型重试')\n  }\n\n  isAIWriting.value = true\n\n  const reader: ReadableStreamDefaultReader = stream.body.getReader()\n  const decoder = new TextDecoder('utf-8')\n  \n  const readStream = () => {\n    reader.read().then(({ done, value }) => {\n      if (!isAIWriting.value) return\n      if (done) {\n        isAIWriting.value = false\n        return\n      }\n\n      const chunk = decoder.decode(value, { stream: true })\n      resultText += chunk\n      emitRichTextCommand('replace', resultText)\n\n      readStream()\n    })\n  }\n  readStream()\n}\n",
    "",
  );

  const canvasTool = path.join(workspaceDir, "src/views/Editor/CanvasTool/index.vue");
  await replaceOnce(
    canvasTool,
    "            <PopoverMenuItem center @click=\"openImageLibPanel(); imageMenuVisible = false\"><i-icon-park-outline:picture class=\"icon\" /> 在线图库</PopoverMenuItem>\n",
    "",
  );
  await replaceOnce(
    canvasTool,
    "\n// 打开图库面板\nconst openImageLibPanel = () => {\n  mainStore.setImageLibPanelState(true)\n}\n",
    "\n",
  );

  const screenElement = path.join(workspaceDir, "src/views/Screen/ScreenElement.vue");
  await replaceOnce(
    screenElement,
    "  if (link.type === 'web') {\n    props.manualExitFullscreen()\n    window.open(link.target)\n  }",
    "  if (link.type === 'web') {\n    props.manualExitFullscreen()\n    return\n  }",
  );

  const writingBoard = path.join(workspaceDir, "src/views/Screen/WritingBoardTool.vue");
  await replaceOnce(writingBoard, "import { db } from '@/utils/database'\n", "");
  await replaceOnce(
    writingBoard,
    "const AUDIENCE_SYNC_CHANNEL = 'pptist-audience-sync'",
    "const AUDIENCE_SYNC_CHANNEL = 'pptist-audience-sync'\nconst writingBoardImgs = new Map<string, string>()",
  );
  await replaceOnce(
    writingBoard,
    "watch(currentSlide, () => {\n  db.writingBoardImgs.where('id').equals(currentSlide.value.id).toArray().then(ret => {\n    const currentImg = ret[0]\n    const dataURL = currentImg?.dataURL || ''\n    writingBoardRef.value!.setImageDataURL(dataURL)\n    broadcastWritingBoard(dataURL)\n  })\n}, { immediate: true })",
    "watch(currentSlide, () => {\n  const dataURL = writingBoardImgs.get(currentSlide.value.id) || ''\n  writingBoardRef.value!.setImageDataURL(dataURL)\n  broadcastWritingBoard(dataURL)\n}, { immediate: true })",
  );
  await replaceOnce(
    writingBoard,
    "  db.writingBoardImgs.where('id').equals(currentSlide.value.id).toArray().then(ret => {\n    const currentImg = ret[0]\n    if (currentImg) db.writingBoardImgs.update(currentImg, { dataURL })\n    else db.writingBoardImgs.add({ id: currentSlide.value.id, dataURL })\n  })",
    "  writingBoardImgs.set(currentSlide.value.id, dataURL)",
  );

  const mediaInput = path.join(workspaceDir, "src/views/Editor/CanvasTool/MediaInput.vue");
  await replaceOnce(
    mediaInput,
    "const videoSrc = ref('https://videos.pexels.com/video-files/29261597/12623866_640_360_24fps.mp4')\nconst audioSrc = ref('https://freesound.org/data/previews/614/614107_11861866-lq.mp3')",
    "const videoSrc = ref('')\nconst audioSrc = ref('')",
  );

  const remarkEditor = path.join(workspaceDir, "src/views/Editor/Remark/Editor.vue");
  await replaceOnce(
    remarkEditor,
    "import { onMounted, onUnmounted, ref, useTemplateRef } from 'vue'\n",
    "import { onMounted, onUnmounted, ref, useTemplateRef } from 'vue'\nimport { getLanguage } from '@/utils/locale'\n",
  );
  await replaceOnce(
    remarkEditor,
    "    placeholder: '点击输入演讲者备注',",
    "    placeholder: getLanguage() === 'en' ? 'Click to enter speaker notes' : '클릭해 발표자 메모 입력',",
  );

  const variableScss = path.join(workspaceDir, "src/assets/styles/variable.scss");
  await replaceOnce(
    variableScss,
    "$textElementFont: -apple-system, BlinkMacSystemFont,",
    "$textElementFont: 'NanumGothic', 'Malgun Gothic', -apple-system, BlinkMacSystemFont,",
  );
  const globalScss = path.join(workspaceDir, "src/assets/styles/global.scss");
  await replaceOnce(
    globalScss,
    "font-family: -apple-system, BlinkMacSystemFont, 'PingFang SC',",
    "font-family: 'NanumGothic', 'Malgun Gothic', -apple-system, BlinkMacSystemFont, 'PingFang SC',",
  );

  const mainStore = path.join(workspaceDir, "src/store/main.ts");
  await replaceOnce(mainStore, "  showImageLibPanel: boolean\n  showAIPPTDialog: boolean | 'running'\n", "");
  await replaceOnce(mainStore, "    showImageLibPanel: false, // 打开图片库面板\n    showAIPPTDialog: false, // 打开AIPPT创建窗口\n", "");
  await replaceOnce(mainStore, "\n    setImageLibPanelState(show: boolean) {\n      this.showImageLibPanel = show\n    },\n\n    setAIPPTDialogState(show: boolean | 'running') {\n      this.showAIPPTDialog = show\n    },", "");

  const colorPicker = path.join(workspaceDir, "src/components/ColorPicker/index.vue");
  await replaceOnce(
    colorPicker,
    "onMounted(() => {\n  const recentColorsCache = localStorage.getItem(RECENT_COLORS)\n  if (recentColorsCache) recentColors.value = JSON.parse(recentColorsCache)\n})\n\nwatch(recentColors, () => {\n  const recentColorsCache = JSON.stringify(recentColors.value)\n  localStorage.setItem(RECENT_COLORS, recentColorsCache)\n})\n",
    "",
  );

  const thumbnails = path.join(workspaceDir, "src/views/Editor/Thumbnails/index.vue");
  await replaceOnce(
    thumbnails,
    "      <Popover trigger=\"click\" placement=\"bottom-start\" v-model:value=\"presetLayoutPopoverVisible\" center>\n        <template #content>\n          <Templates \n            @select=\"slide => { createSlideByTemplate(slide); presetLayoutPopoverVisible = false }\"\n            @selectAll=\"({ slides, theme }) => { insertAllTemplates({ slides, theme }); presetLayoutPopoverVisible = false }\"\n          />\n        </template>\n        <div class=\"select-btn\" :class=\"{ 'active': presetLayoutPopoverVisible }\" v-tooltip=\"'预置模板'\">\n          <i-icon-park-outline:page class=\"layout-icon\" />\n          <i-icon-park-outline:down class=\"arrow\" />\n        </div>\n      </Popover>\n",
    "",
  );
  await replaceOnce(thumbnails, "import Templates from './Templates.vue'\n", "");
}
