<template>
  <template v-if="slides.length">
    <Screen v-if="screening" />
    <Editor v-else />
  </template>
  <FullscreenSpin :tip="isEn ? 'Initializing...' : '초기화 중입니다...'" v-else loading :mask="false" />

  <div class="ol-license">
    <div v-if="licenseOpen" class="ol-license-panel" role="dialog" :aria-label="isEn ? 'License notice' : '라이선스 안내'">
      <strong>PPTist v2.0.0 (AGPL-3.0)</strong>
      <p>{{ isEn ? 'Corresponding source: ' : '공개 대응 소스: ' }}<a href="https://github.com/Fentanest/WorklazyTools/tree/main/scripts/pptist-overlay" target="_blank" rel="noopener noreferrer">github.com/Fentanest/WorklazyTools <code>scripts/pptist-overlay/</code></a></p>
      <button type="button" @click="licenseOpen = false">{{ isEn ? 'Close' : '닫기' }}</button>
    </div>
    <button
      type="button"
      class="ol-license-badge"
      :aria-label="isEn ? 'PPTist v2.0.0 (AGPL-3.0) license notice' : 'PPTist v2.0.0 (AGPL-3.0) 라이선스 안내'"
      title="PPTist v2.0.0 (AGPL-3.0)"
      @click="licenseOpen = !licenseOpen"
    >ⓘ</button>
  </div>
</template>

<script lang="ts" setup>
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { storeToRefs } from 'pinia'
import { nanoid } from 'nanoid'
import { useScreenStore, useSlidesStore, useSnapshotStore } from '@/store'
import useImport from '@/hooks/useImport'
import useExport from '@/hooks/useExport'
import { announceReady, setupBridge } from '@/bridge'
import { getLanguage, onLanguageChange } from '@/utils/locale'
import type { UiLanguage } from '@/utils/localeText'

import Editor from './views/Editor/index.vue'
import Screen from './views/Screen/index.vue'
import FullscreenSpin from '@/components/FullscreenSpin.vue'

const slidesStore = useSlidesStore()
const snapshotStore = useSnapshotStore()
const screenStore = useScreenStore()
const { slides } = storeToRefs(slidesStore)
const { screening } = storeToRefs(screenStore)
const { importPPTXFile, exporting } = useImport()
const { exportPPTX } = useExport()

const licenseOpen = ref(false)
const uiLang = ref<UiLanguage>(getLanguage())
const isEn = computed(() => uiLang.value === 'en')

const offLang = onLanguageChange((nextLang) => {
  uiLang.value = nextLang
  if (slidesStore.title === '제목 없는 프레젠테이션' || slidesStore.title === 'Untitled presentation') {
    slidesStore.setTitle(nextLang === 'en' ? 'Untitled presentation' : '제목 없는 프레젠테이션')
  }
})

onUnmounted(() => {
  offLang()
})

setupBridge({ slidesStore, snapshotStore, importPPTXFile, exportPPTX })

onMounted(async () => {
  slidesStore.updateSlideIndex(0)
  slidesStore.setSlides([{ id: nanoid(10), elements: [] }])
  slidesStore.setTitle(getLanguage() === 'en' ? 'Untitled presentation' : '제목 없는 프레젠테이션')
  await snapshotStore.initSnapshotDatabase()
  announceReady()
})

void exporting
</script>

<style lang="scss">
#app {
  height: 100%;
}
</style>
