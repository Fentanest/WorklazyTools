import { defineStore } from 'pinia'
import type { Slide } from '@/types/slides'

import { useSlidesStore } from './slides'
import { useMainStore } from './main'

export interface ScreenState {
  snapshotCursor: number
  snapshotLength: number
}

interface Snapshot {
  index: number
  slides: Slide[]
}

let snapshots: Snapshot[] = []

export const useSnapshotStore = defineStore('snapshot', {
  state: (): ScreenState => ({
    snapshotCursor: -1,
    snapshotLength: 0,
  }),

  getters: {
    canUndo(state) {
      return state.snapshotCursor > 0
    },
    canRedo(state) {
      return state.snapshotCursor < state.snapshotLength - 1
    },
  },

  actions: {
    setSnapshotCursor(cursor: number) {
      this.snapshotCursor = cursor
    },
    setSnapshotLength(length: number) {
      this.snapshotLength = length
    },

    async initSnapshotDatabase() {
      const slidesStore = useSlidesStore()

      snapshots = [{
        index: slidesStore.slideIndex,
        slides: JSON.parse(JSON.stringify(slidesStore.slides)),
      }]
      this.setSnapshotCursor(0)
      this.setSnapshotLength(1)
    },

    async addSnapshot(previousSlideIndex?: number) {
      const slidesStore = useSlidesStore()
      const snapshot = {
        index: slidesStore.slideIndex,
        slides: JSON.parse(JSON.stringify(slidesStore.slides)),
      }

      if (this.snapshotCursor >= 0 && this.snapshotCursor < snapshots.length - 1) {
        snapshots = snapshots.slice(0, this.snapshotCursor + 1)
      }

      snapshots.push(snapshot)

      const snapshotLengthLimit = 20
      if (snapshots.length > snapshotLengthLimit) {
        snapshots.shift()
      }

      const previousSnapshot = snapshots[this.snapshotCursor]
      if (previousSnapshot && snapshots.length > 1) {
        previousSnapshot.index = previousSlideIndex ?? snapshot.index
      }

      this.setSnapshotCursor(snapshots.length - 1)
      this.setSnapshotLength(snapshots.length)
    },

    async unDo() {
      if (this.snapshotCursor <= 0) return

      const slidesStore = useSlidesStore()
      const mainStore = useMainStore()

      const snapshotCursor = this.snapshotCursor - 1
      const snapshot = snapshots[snapshotCursor]
      if (!snapshot) return
      const { index, slides } = snapshot

      const slideIndex = index > slides.length - 1 ? slides.length - 1 : index

      slidesStore.setSlides(JSON.parse(JSON.stringify(slides)))
      slidesStore.updateSlideIndex(slideIndex)
      this.setSnapshotCursor(snapshotCursor)
      mainStore.setActiveElementIdList([])
    },

    async reDo() {
      if (this.snapshotCursor >= this.snapshotLength - 1) return

      const slidesStore = useSlidesStore()
      const mainStore = useMainStore()

      const snapshotCursor = this.snapshotCursor + 1
      const snapshot = snapshots[snapshotCursor]
      if (!snapshot) return
      const { index, slides } = snapshot

      const slideIndex = index > slides.length - 1 ? slides.length - 1 : index

      slidesStore.setSlides(JSON.parse(JSON.stringify(slides)))
      slidesStore.updateSlideIndex(slideIndex)
      this.setSnapshotCursor(snapshotCursor)
      mainStore.setActiveElementIdList([])
    },
  },
})
