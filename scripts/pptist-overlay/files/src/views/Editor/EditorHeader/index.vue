<template>
  <div class="editor-header">
    <div class="left">
      <Popover trigger="click" placement="bottom-start" v-model:value="mainMenuVisible">
        <template #content>
          <div class="import-section">
            <div class="import-label">{{ isEn ? 'Import file' : '파일 가져오기' }}</div>
            <div class="import-grid">
              <FileInput class="import-block" accept="application/vnd.openxmlformats-officedocument.presentationml.presentation" @change="files => {
                importPPTXFile(files)
                mainMenuVisible = false
              }">
                <span class="icon"><i-custom:file-ppt /></span>
                <span class="label">PPTX</span>
                <span class="sub-label">{{ isEn ? 'Choose file' : '파일 선택' }}</span>
              </FileInput>
              <FileInput class="import-block" accept=".json" @change="files => {
                importJSON(files)
                mainMenuVisible = false
              }">
                <span class="icon"><i-custom:file-jpg /></span>
                <span class="label">JSON</span>
                <span class="sub-label">{{ isEn ? 'Choose file' : '파일 선택' }}</span>
              </FileInput>
              <FileInput class="import-block" accept=".pptist" @change="files => {
                importSpecificFile(files)
                mainMenuVisible = false
              }">
                <span class="icon"><i-custom:file-pptist /></span>
                <span class="label">PPTIST</span>
                <span class="sub-label">{{ isEn ? 'Choose file' : '파일 선택' }}</span>
              </FileInput>
            </div>
          </div>
          <Divider :margin="10" />
          <PopoverMenuItem class="popover-menu-item" @click="setDialogForExport('pptx')"><i-icon-park-outline:download class="icon" /> {{ isEn ? 'Export' : '내보내기' }}</PopoverMenuItem>
          <Divider :margin="10" />
          <PopoverMenuItem class="popover-menu-item" @click="confirmResetSlides()"><i-icon-park-outline:refresh class="icon" /> {{ isEn ? 'Reset slides' : '슬라이드 초기화' }}</PopoverMenuItem>
          <PopoverMenuItem class="popover-menu-item" @click="mainMenuVisible = false; hotkeyDrawerVisible = true"><i-icon-park-outline:command class="icon" /> {{ isEn ? 'Keyboard shortcuts' : '단축키' }}</PopoverMenuItem>
        </template>
        <div class="menu-item"><i-icon-park-outline:hamburger-button class="icon" /></div>
      </Popover>

      <div class="title">
        <Input
          class="title-input"
          ref="titleInputRef"
          v-model:value="titleValue"
          @update:value="handleInputTitle"
          @blur="handleUpdateTitle()"
          v-if="editingTitle"
        ></Input>
        <div
          class="title-text"
          @click="startEditTitle()"
          :title="title"
          v-else
        >{{ title }}</div>
      </div>
    </div>

    <div class="right">
      <div class="group-menu-item">
        <div class="menu-item" v-tooltip="isEn ? 'Slide show (F5)' : '슬라이드 쇼 (F5)'" @click="enterScreening()">
          <i-icon-park-outline:ppt class="icon" />
        </div>
        <Popover trigger="click" center>
          <template #content>
            <PopoverMenuItem class="popover-menu-item" @click="enterScreeningFromStart()"><i-icon-park-outline:slide-two class="icon" /> {{ isEn ? 'From beginning' : '처음부터' }}</PopoverMenuItem>
            <PopoverMenuItem class="popover-menu-item" @click="enterScreening()"><i-icon-park-outline:ppt class="icon" /> {{ isEn ? 'From current slide' : '현재 슬라이드부터' }}</PopoverMenuItem>
          </template>
          <div class="arrow-btn"><i-icon-park-outline:down class="arrow" /></div>
        </Popover>
      </div>
      <div class="menu-item" v-tooltip="isEn ? 'Export' : '내보내기'" @click="setDialogForExport('pptx')">
        <i-icon-park-outline:download class="icon" />
      </div>
    </div>

    <Drawer
      :width="320"
      v-model:visible="hotkeyDrawerVisible"
      placement="right"
    >
      <HotkeyDoc />
      <template v-slot:title>{{ isEn ? 'Keyboard shortcuts' : '단축키' }}</template>
    </Drawer>

    <FullscreenSpin :loading="exporting" :tip="isEn ? 'Importing...' : '가져오는 중...'" />
  </div>
</template>

<script lang="ts" setup>
import { computed, nextTick, onUnmounted, ref, useTemplateRef } from 'vue'
import { storeToRefs } from 'pinia'
import { useMainStore, useSlidesStore } from '@/store'
import useScreening from '@/hooks/useScreening'
import useImport from '@/hooks/useImport'
import useSlideHandler from '@/hooks/useSlideHandler'
import type { DialogForExportTypes } from '@/types/export'
import modal from '@/utils/modal'
import { getLanguage, onLanguageChange } from '@/utils/locale'
import type { UiLanguage } from '@/utils/localeText'

import HotkeyDoc from './HotkeyDoc.vue'
import FileInput from '@/components/FileInput.vue'
import FullscreenSpin from '@/components/FullscreenSpin.vue'
import Drawer from '@/components/Drawer.vue'
import Input from '@/components/Input.vue'
import Popover from '@/components/Popover.vue'
import PopoverMenuItem from '@/components/PopoverMenuItem.vue'
import Divider from '@/components/Divider.vue'

const mainStore = useMainStore()
const slidesStore = useSlidesStore()
const { title } = storeToRefs(slidesStore)
const { enterScreening, enterScreeningFromStart } = useScreening()
const { importSpecificFile, importPPTXFile, importJSON, exporting } = useImport()
const { resetSlides } = useSlideHandler()

const uiLang = ref<UiLanguage>(getLanguage())
const isEn = computed(() => uiLang.value === 'en')
const offLang = onLanguageChange((nextLang) => {
  uiLang.value = nextLang
})
onUnmounted(() => {
  offLang()
})

const mainMenuVisible = ref(false)
const hotkeyDrawerVisible = ref(false)
const editingTitle = ref(false)
const titleValue = ref('')
const titleInputRef = useTemplateRef<InstanceType<typeof Input>>('titleInputRef')

const confirmResetSlides = () => {
  mainMenuVisible.value = false
  modal.confirm(
    isEn.value ? 'Clear all slides in this presentation?' : '현재 문서의 모든 슬라이드를 비울까요?',
    {
      title: isEn.value ? 'Reset slides' : '슬라이드 초기화',
      okText: isEn.value ? 'Reset' : '초기화',
      cancelText: isEn.value ? 'Cancel' : '취소',
      onOk: resetSlides,
    },
  )
}

const startEditTitle = () => {
  titleValue.value = title.value
  editingTitle.value = true
  nextTick(() => titleInputRef.value?.focus())
}

const handleInputTitle = (val: string) => {
  slidesStore.setTitle(val)
  window.dispatchEvent(new CustomEvent('worklazy-pptist-live-input'))
}

const handleUpdateTitle = () => {
  slidesStore.setTitle(titleValue.value)
  editingTitle.value = false
}

const setDialogForExport = (type: DialogForExportTypes) => {
  mainStore.setDialogForExport(type)
  mainMenuVisible.value = false
}
</script>

<style lang="scss" scoped>
.editor-header {
  background-color: #fff;
  user-select: none;
  border-bottom: 1px solid $borderColor;
  display: flex;
  justify-content: space-between;
  padding: 0 5px;
}
.left, .right {
  display: flex;
  justify-content: center;
  align-items: center;
}
.menu-item {
  height: 30px;
  display: flex;
  justify-content: center;
  align-items: center;
  font-size: 14px;
  padding: 0 10px;
  border-radius: $borderRadius;
  cursor: pointer;

  .icon {
    font-size: 18px;
    color: #666;
  }
  .text {
    width: 18px;
    text-align: center;
    font-size: 17px;
  }

  &:hover {
    background-color: #f1f1f1;
  }
}
.popover-menu-item {
  display: flex;
  padding: 8px 10px;

  .icon {
    font-size: 18px;
    margin-right: 10px;
  }
}
.popover-menu-item {
  cursor: pointer;
}
.import-label {
  font-size: 12px;
  color: #999;
  padding: 4px 10px;
}
.import-grid {
  display: flex;
  gap: 6px;
  padding: 4px 10px 6px;
}
.import-block {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  width: 84px;
  padding: 8px 4px;
  border: 1px solid #eee;
  border-radius: 6px;
  cursor: pointer;
}
.import-block .label {
  font-size: 12px;
  font-weight: 600;
}
.import-block .sub-label {
  font-size: 10px;
  color: #999;
}
</style>
