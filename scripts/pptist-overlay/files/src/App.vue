<template>
  <template v-if="slides.length">
    <Screen v-if="screening" />
    <Editor v-else />
  </template>
  <FullscreenSpin tip="초기화 중입니다..." v-else loading :mask="false" />

  <div class="ol-license">
    <div v-if="licenseOpen" class="ol-license-panel" role="dialog" aria-label="라이선스 안내">
      <strong>PPTist v2.0.0 (AGPL-3.0)</strong>
      <p>공개 대응 소스: <a href="https://github.com/Fentanest/WorklazyTools/tree/main/scripts/pptist-overlay" target="_blank" rel="noopener noreferrer">github.com/Fentanest/WorklazyTools <code>scripts/pptist-overlay/</code></a></p>
      <button type="button" @click="licenseOpen = false">닫기</button>
    </div>
    <button
      type="button"
      class="ol-license-badge"
      aria-label="PPTist v2.0.0 (AGPL-3.0) 라이선스 안내"
      title="PPTist v2.0.0 (AGPL-3.0)"
      @click="licenseOpen = !licenseOpen"
    >ⓘ</button>
  </div>
</template>

<script lang="ts" setup>
import { onMounted, ref } from 'vue'
import { storeToRefs } from 'pinia'
import { nanoid } from 'nanoid'
import { useScreenStore, useSlidesStore, useSnapshotStore } from '@/store'
import useImport from '@/hooks/useImport'
import useExport from '@/hooks/useExport'
import { announceReady, setupBridge } from '@/bridge'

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

setupBridge({ slidesStore, snapshotStore, importPPTXFile, exportPPTX })

onMounted(async () => {
  slidesStore.updateSlideIndex(0)
  slidesStore.setSlides([{ id: nanoid(10), elements: [] }])
  slidesStore.setTitle('제목 없는 프레젠테이션')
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
