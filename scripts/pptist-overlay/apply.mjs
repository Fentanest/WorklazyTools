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

async function replaceAllExact(filePath, search, replacement) {
  const content = await fs.readFile(filePath, "utf8");
  if (!content.includes(search)) {
    throw new Error(`PPTist overlay patch target missing in ${filePath}: ${search.slice(0, 100)}`);
  }
  await fs.writeFile(filePath, content.split(search).join(replacement), "utf8");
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
  await replaceOnce(useImport, "import { loadGoogleFonts } from '@/utils/font'\n", "import { getLanguage } from '@/utils/locale'\n");
  await replaceOnce(useImport, "      if (json.usedFonts && json.usedFonts.length) loadGoogleFonts(json.usedFonts)\n\n", "");
  await replaceOnce(
    useImport,
    "  const importPPTXFile = (files: FileList | File[], options?: { cover?: boolean; fixedViewport?: boolean }) => {\n    const defaultOptions = {\n      cover: false,\n      fixedViewport: false, \n    }\n    const { cover, fixedViewport } = { ...defaultOptions, ...options }",
    "  const importPPTXFile = (files: FileList | File[], options?: { cover?: boolean; fixedViewport?: boolean; onDone?: (ok: boolean, error?: string) => void }) => {\n    const defaultOptions = {\n      cover: false,\n      fixedViewport: false,\n    }\n    const { cover, fixedViewport, onDone } = { ...defaultOptions, ...options }",
  );
  await replaceOnce(
    useImport,
    "      let json: Awaited<ReturnType<typeof parse>>\n      try {\n        json = await parse(e.target!.result as ArrayBuffer, {\n          imageMode: 'base64',\n          videoMode: 'blob',\n          audioMode: 'blob',\n          singleLineSpacingFactor: 1.15,\n        })\n      }\n      catch {\n        exporting.value = false\n        message.error('无法正确读取 / 解析该文件')\n        return\n      }",
    "      let json: Awaited<ReturnType<typeof parse>>\n      try {\n        json = await parse(e.target!.result as ArrayBuffer, {\n          imageMode: 'base64',\n          videoMode: 'blob',\n          audioMode: 'blob',\n          singleLineSpacingFactor: 1.15,\n        })\n      }\n      catch {\n        exporting.value = false\n        const errText = getLanguage() === 'en' ? 'Could not read or parse the PPTX file.' : 'PPTX 파일을 해석하지 못했습니다.'\n        message.error(errText)\n        onDone?.(false, errText)\n        return\n      }",
  );
  await replaceAllExact(
    useImport,
    "message.error('无法正确读取 / 解析该文件')",
    "message.error(getLanguage() === 'en' ? 'Could not read or parse the file.' : '파일을 올바르게 읽거나 해석하지 못했습니다.')",
  );
  await replaceAllExact(
    useImport,
    "`坐标${index + 1}`",
    "(getLanguage() === 'en' ? `Point ${index + 1}` : `좌표 ${index + 1}`)",
  );
  await replaceOnce(
    useImport,
    "      else addSlidesFromData(slides)\n\n      exporting.value = false\n    }\n    reader.readAsArrayBuffer(file)\n  }",
    "      else addSlidesFromData(slides)\n\n      exporting.value = false\n      onDone?.(true)\n    }\n    reader.readAsArrayBuffer(file)\n  }",
  );

  const useExport = path.join(workspaceDir, "src/hooks/useExport.ts");
  await replaceOnce(
    useExport,
    "import { createVNode, render, computed, ref } from 'vue'\n",
    "import { createVNode, render, computed, ref } from 'vue'\nimport { getLanguage } from '@/utils/locale'\n",
  );
  await replaceOnce(
    useExport,
    "  const exportPPTX = (_slides: Slide[], masterOverwrite: boolean, ignoreMedia: boolean) => {",
    "  const exportPPTX = (_slides: Slide[], masterOverwrite: boolean, ignoreMedia: boolean, options?: { onBytes?: (bytes: ArrayBuffer | null, error?: string) => void }) => {",
  );
  await replaceOnce(
    useExport,
    "            chartData.push({\n              name: `系列${i + 1}`,\n              labels: el.data.labels,\n              values: item,\n            })",
    "            chartData.push({\n              name: el.data.legends?.[i] || (getLanguage() === 'en' ? `Series ${i + 1}` : `계열 ${i + 1}`),\n              labels: el.data.labels,\n              values: item,\n            })",
  );
  await replaceOnce(
    useExport,
    "    setTimeout(() => {\n      pptx.writeFile({ fileName: `${title.value}.pptx` }).then(() => exporting.value = false).catch(() => {\n        exporting.value = false\n        message.error('导出失败')\n      })\n    }, 200)",
    "    setTimeout(() => {\n      if (options?.onBytes) {\n        pptx.write({ outputType: 'arraybuffer' }).then(data => {\n          exporting.value = false\n          options.onBytes!(data instanceof ArrayBuffer ? data : (data as ArrayBuffer))\n        }).catch(error => {\n          exporting.value = false\n          options.onBytes!(null, error instanceof Error ? error.message : String(error))\n        })\n        return\n      }\n      pptx.writeFile({ fileName: `${title.value}.pptx` }).then(() => exporting.value = false).catch(() => {\n        exporting.value = false\n        message.error(getLanguage() === 'en' ? 'Export failed.' : '내보내지 못했습니다.')\n      })\n    }, 200)",
  );
  await replaceOnce(
    useExport,
    "message.error('导出图片失败')",
    "message.error(getLanguage() === 'en' ? 'Could not export images.' : '이미지를 내보내지 못했습니다.')",
  );
  await replaceOnce(
    useExport,
    "message.error('导出失败')",
    "message.error(getLanguage() === 'en' ? 'Export failed.' : '내보내지 못했습니다.')",
  );
  await replaceAllExact(
    useExport,
    "'微软雅黑'",
    "'NanumGothic'",
  );

  const chartConfig = path.join(workspaceDir, "src/configs/chart.ts");
  await replaceOnce(
    chartConfig,
    "import type { ChartData, ChartType } from '@/types/slides'\n",
    "import type { ChartData, ChartType } from '@/types/slides'\nimport { getLanguage } from '@/utils/locale'\n\nconst defaultCategoryLabels = () => getLanguage() === 'en'\n  ? ['Category 1', 'Category 2', 'Category 3', 'Category 4', 'Category 5']\n  : ['항목 1', '항목 2', '항목 3', '항목 4', '항목 5']\nconst defaultSeriesLegends = () => getLanguage() === 'en'\n  ? ['Series 1', 'Series 2']\n  : ['계열 1', '계열 2']\nconst defaultSingleValueLegend = () => getLanguage() === 'en' ? ['Value'] : ['값']\nconst defaultScatterLabels = () => getLanguage() === 'en'\n  ? ['Point 1', 'Point 2', 'Point 3', 'Point 4', 'Point 5']\n  : ['좌표 1', '좌표 2', '좌표 3', '좌표 4', '좌표 5']\n",
  );
  await replaceOnce(
    chartConfig,
    "export const CHART_DEFAULT_DATA: Record<ChartType, ChartData> = {\n  'bar': {\n    labels: ['类别1', '类别2', '类别3', '类别4', '类别5'],\n    legends: ['系列1', '系列2'],\n    series: [[12, 19, 5, 2, 18], [7, 11, 13, 21, 9]],\n  },\n  'column': {\n    labels: ['类别1', '类别2', '类别3', '类别4', '类别5'],\n    legends: ['系列1', '系列2'],\n    series: [[12, 19, 5, 2, 18], [7, 11, 13, 21, 9]],\n  },\n  'line': {\n    labels: ['类别1', '类别2', '类别3', '类别4', '类别5'],\n    legends: ['系列1', '系列2'],\n    series: [[12, 19, 5, 2, 18], [7, 11, 13, 21, 9]],\n  },\n  'pie': {\n    labels: ['类别1', '类别2', '类别3', '类别4', '类别5'],\n    legends: ['值'],\n    series: [[12, 19, 5, 2, 18]],\n  },\n  'ring': {\n    labels: ['类别1', '类别2', '类别3', '类别4', '类别5'],\n    legends: ['值'],\n    series: [[12, 19, 5, 2, 18]],\n  },\n  'area': {\n    labels: ['类别1', '类别2', '类别3', '类别4', '类别5'],\n    legends: ['系列1', '系列2'],\n    series: [[12, 19, 5, 2, 18], [7, 11, 13, 21, 9]],\n  },\n  'radar': {\n    labels: ['类别1', '类别2', '类别3', '类别4', '类别5'],\n    legends: ['系列1', '系列2'],\n    series: [[12, 19, 5, 2, 18], [7, 11, 13, 21, 9]],\n  },\n  'scatter': {\n    labels: ['坐标1', '坐标2', '坐标3', '坐标4', '坐标5'],\n    legends: ['X', 'Y'],\n    series: [[12, 19, 5, 2, 18], [7, 11, 13, 21, 9]],\n  },\n  'funnel': {\n    labels: ['类别1', '类别2', '类别3', '类别4', '类别5'],\n    legends: ['值'],\n    series: [[1000, 600, 300, 120, 40]],\n  },\n}",
    "export const CHART_DEFAULT_DATA: Record<ChartType, ChartData> = {\n  get bar() {\n    return { labels: defaultCategoryLabels(), legends: defaultSeriesLegends(), series: [[12, 19, 5, 2, 18], [7, 11, 13, 21, 9]] }\n  },\n  get column() {\n    return { labels: defaultCategoryLabels(), legends: defaultSeriesLegends(), series: [[12, 19, 5, 2, 18], [7, 11, 13, 21, 9]] }\n  },\n  get line() {\n    return { labels: defaultCategoryLabels(), legends: defaultSeriesLegends(), series: [[12, 19, 5, 2, 18], [7, 11, 13, 21, 9]] }\n  },\n  get pie() {\n    return { labels: defaultCategoryLabels(), legends: defaultSingleValueLegend(), series: [[12, 19, 5, 2, 18]] }\n  },\n  get ring() {\n    return { labels: defaultCategoryLabels(), legends: defaultSingleValueLegend(), series: [[12, 19, 5, 2, 18]] }\n  },\n  get area() {\n    return { labels: defaultCategoryLabels(), legends: defaultSeriesLegends(), series: [[12, 19, 5, 2, 18], [7, 11, 13, 21, 9]] }\n  },\n  get radar() {\n    return { labels: defaultCategoryLabels(), legends: defaultSeriesLegends(), series: [[12, 19, 5, 2, 18], [7, 11, 13, 21, 9]] }\n  },\n  get scatter() {\n    return { labels: defaultScatterLabels(), legends: ['X', 'Y'], series: [[12, 19, 5, 2, 18], [7, 11, 13, 21, 9]] }\n  },\n  get funnel() {\n    return { labels: defaultCategoryLabels(), legends: defaultSingleValueLegend(), series: [[1000, 600, 300, 120, 40]] }\n  },\n}",
  );

  const chartDataEditor = path.join(workspaceDir, "src/components/ChartDataEditor.vue");
  await replaceOnce(
    chartDataEditor,
    "import { computed, onMounted, onUnmounted, ref } from 'vue'\n",
    "import { computed, onMounted, onUnmounted, ref } from 'vue'\nimport { getLanguage } from '@/utils/locale'\n",
  );
  await replaceOnce(
    chartDataEditor,
    "  for (let rowIndex = 1; rowIndex < row; rowIndex++) {\n    let labelsItem = `类别${rowIndex}`",
    "  for (let rowIndex = 1; rowIndex < row; rowIndex++) {\n    let labelsItem = getLanguage() === 'en' ? `Category ${rowIndex}` : `항목 ${rowIndex}`",
  );
  await replaceOnce(
    chartDataEditor,
    "  for (let colIndex = 1; colIndex < col; colIndex++) {\n    let legendsItem = `系列${colIndex}`",
    "  for (let colIndex = 1; colIndex < col; colIndex++) {\n    let legendsItem = getLanguage() === 'en' ? `Series ${colIndex}` : `계열 ${colIndex}`",
  );

  const latexEditor = path.join(workspaceDir, "src/components/LaTeXEditor/index.vue");
  await replaceOnce(
    latexEditor,
    "          <TextArea v-model:value=\"latex\" placeholder=\"输入 LaTeX 公式\" ref=\"textAreaRef\" />",
    "          <TextArea v-model:value=\"latex\" :placeholder=\"latexPlaceholder\" ref=\"textAreaRef\" />",
  );
  await replaceOnce(
    latexEditor,
    "import { computed, onMounted, ref, useTemplateRef } from 'vue'\n",
    "import { computed, onMounted, onUnmounted, ref, useTemplateRef } from 'vue'\nimport { getLanguage, onLanguageChange } from '@/utils/locale'\n",
  );
  await replaceOnce(
    latexEditor,
    "const latex = ref('')",
    "const uiLang = ref(getLanguage())\nconst latexPlaceholder = computed(() => uiLang.value === 'en' ? 'Enter LaTeX formula' : 'LaTeX 수식 입력')\nconst offLatexLang = onLanguageChange(next => { uiLang.value = next })\nonUnmounted(() => { offLatexLang() })\nconst latex = ref('')",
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

  const prosemirrorEditor = path.join(workspaceDir, "src/views/components/element/ProsemirrorEditor.vue");
  await replaceOnce(
    prosemirrorEditor,
    "const handleInput = debounce(function(isHanldeHistory = false) {\n  if (props.value.replace(/ style=\\\"\\\"/g, '') === editorView.dom.innerHTML.replace(/ style=\\\"\\\"/g, '')) return\n  emit('update', {\n    value: editorView.dom.innerHTML,\n    ignore: isHanldeHistory,\n  })\n}, 300, { trailing: true })",
    "const handleInput = debounce(function(isHanldeHistory = false) {\n  if (!editorView) return\n  if (props.value.replace(/ style=\\\"\\\"/g, '') === editorView.dom.innerHTML.replace(/ style=\\\"\\\"/g, '')) return\n  emit('update', {\n    value: editorView.dom.innerHTML,\n    ignore: isHanldeHistory,\n  })\n}, 300, { trailing: true })\n\nconst notifyLiveInput = () => {\n  if (!editorView) return\n  if (props.value.replace(/ style=\\\"\\\"/g, '') !== editorView.dom.innerHTML.replace(/ style=\\\"\\\"/g, '')) {\n    window.dispatchEvent(new CustomEvent('worklazy-pptist-live-input'))\n  }\n}\n\nconst flushPending = () => {\n  handleInput.flush()\n  if (editorView && props.value.replace(/ style=\\\"\\\"/g, '') !== editorView.dom.innerHTML.replace(/ style=\\\"\\\"/g, '')) {\n    emit('update', {\n      value: editorView.dom.innerHTML,\n      ignore: false,\n    })\n  }\n}",
  );
  await replaceOnce(
    prosemirrorEditor,
    "const handleBlur = () => {\n  mainStore.setDisableHotkeysState(false)\n  emit('blur')\n}",
    "const handleBlur = () => {\n  mainStore.setDisableHotkeysState(false)\n  flushPending()\n  emit('blur')\n}",
  );
  await replaceOnce(
    prosemirrorEditor,
    "  handleInput(isHanldeHistory)\n  handleClick()",
    "  handleInput(isHanldeHistory)\n  queueMicrotask(notifyLiveInput)\n  handleClick()",
  );
  await replaceOnce(
    prosemirrorEditor,
    "  editorView.focus()\n  handleInput()\n  handleClick()",
    "  editorView.focus()\n  handleInput()\n  notifyLiveInput()\n  handleClick()",
  );
  await replaceOnce(
    prosemirrorEditor,
    "onMounted(() => {\n  editorView = initProsemirrorEditor((editorViewRef.value as Element), textContent.value, {\n    handleDOMEvents: {\n      focus: handleFocus,\n      blur: handleBlur,\n      keydown: handleKeydown,\n      click: handleClick,\n      mouseup: handleMouseup,\n    },\n    editable: () => props.editable,\n  }, { paragraphFontsize: props.paragraphFontsize })\n  if (props.autoFocus) editorView.focus()\n})\nonUnmounted(() => {\n  editorView && editorView.destroy()\n})",
    "onMounted(() => {\n  ;((window as any).__WORKLAZY_PPTIST_FLUSHERS__ ??= new Set()).add(flushPending)\n  editorView = initProsemirrorEditor((editorViewRef.value as Element), textContent.value, {\n    handleDOMEvents: {\n      focus: handleFocus,\n      blur: handleBlur,\n      keydown: handleKeydown,\n      input: () => {\n        handleInput(false)\n        notifyLiveInput()\n      },\n      click: handleClick,\n      mouseup: handleMouseup,\n    },\n    editable: () => props.editable,\n  }, { paragraphFontsize: props.paragraphFontsize })\n  if (props.autoFocus) editorView.focus()\n})\nonUnmounted(() => {\n  ;(window as any).__WORKLAZY_PPTIST_FLUSHERS__?.delete(flushPending)\n  handleInput.cancel()\n  editorView && editorView.destroy()\n})",
  );

  const remarkEditor = path.join(workspaceDir, "src/views/Editor/Remark/Editor.vue");
  await replaceOnce(
    remarkEditor,
    "import { onMounted, onUnmounted, ref, useTemplateRef } from 'vue'\n",
    "import { onMounted, onUnmounted, ref, useTemplateRef } from 'vue'\nimport { getLanguage, onLanguageChange } from '@/utils/locale'\n",
  );
  await replaceOnce(
    remarkEditor,
    "const handleInput = debounce(function() {\n  emit('update', editorView.dom.innerHTML)\n}, 300, { trailing: true })\n\nconst handleFocus = () => {\n  mainStore.setDisableHotkeysState(true)\n}\n\nconst handleBlur = () => {\n  mainStore.setDisableHotkeysState(false)\n}",
    "const handleInput = debounce(function() {\n  if (!editorView) return\n  emit('update', editorView.dom.innerHTML)\n}, 300, { trailing: true })\n\nconst notifyLiveInput = () => {\n  if (editorView && props.value !== editorView.dom.innerHTML) {\n    window.dispatchEvent(new CustomEvent('worklazy-pptist-live-input'))\n  }\n}\n\nconst flushPending = () => {\n  handleInput.flush()\n  if (editorView && props.value !== editorView.dom.innerHTML) {\n    emit('update', editorView.dom.innerHTML)\n  }\n}\n\nconst handleFocus = () => {\n  mainStore.setDisableHotkeysState(true)\n}\n\nconst handleBlur = () => {\n  mainStore.setDisableHotkeysState(false)\n  flushPending()\n}",
  );
  await replaceOnce(
    remarkEditor,
    "  editorView.focus()\n  handleInput()\n  attr.value = getTextAttrs(editorView)",
    "  editorView.focus()\n  handleInput()\n  notifyLiveInput()\n  attr.value = getTextAttrs(editorView)",
  );
  await replaceOnce(
    remarkEditor,
    "onMounted(() => {\n  editorView = initProsemirrorEditor((editorViewRef.value as Element), props.value, {\n    handleDOMEvents: {\n      focus: handleFocus,\n      blur: handleBlur,\n      mouseup: handleMouseup,\n      mousedown: () => {\n        window.getSelection()?.removeAllRanges()\n        hideMenuInstance()\n      },\n      keydown: hideMenuInstance,\n      input: handleInput,\n    },\n  }, {\n    placeholder: '点击输入演讲者备注',\n  })",
    "onMounted(() => {\n  ;((window as any).__WORKLAZY_PPTIST_FLUSHERS__ ??= new Set()).add(flushPending)\n  editorView = initProsemirrorEditor((editorViewRef.value as Element), props.value, {\n    handleDOMEvents: {\n      focus: handleFocus,\n      blur: handleBlur,\n      mouseup: handleMouseup,\n      mousedown: () => {\n        window.getSelection()?.removeAllRanges()\n        hideMenuInstance()\n      },\n      keydown: () => {\n        hideMenuInstance()\n        handleInput()\n        queueMicrotask(notifyLiveInput)\n      },\n      input: () => {\n        handleInput()\n        notifyLiveInput()\n      },\n    },\n  }, {\n    placeholder: getLanguage() === 'en' ? 'Click to enter speaker notes' : '클릭해 발표자 메모 입력',\n  })",
  );
  await replaceOnce(
    remarkEditor,
    "onUnmounted(() => {\n  editorView && editorView.destroy()\n})",
    "const offRemarkLang = onLanguageChange((nextLang) => {\n  const text = nextLang === 'en' ? 'Click to enter speaker notes' : '클릭해 발표자 메모 입력'\n  editorViewRef.value?.querySelectorAll('[data-placeholder]').forEach((el) => el.setAttribute('data-placeholder', text))\n})\nonUnmounted(() => {\n  ;(window as any).__WORKLAZY_PPTIST_FLUSHERS__?.delete(flushPending)\n  handleInput.cancel()\n  offRemarkLang()\n  editorView && editorView.destroy()\n})",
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
