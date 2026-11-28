import type { TreeUpdateScheduler } from '@/services/runtime-port-service'
import { nextTick } from 'vue'

/** During a burst, the gap between the end of one render and the next flush. */
export const TREE_UPDATE_BURST_INTERVAL_MS = 100
/* Animation frames stop while the view is hidden. This timer keeps queued
   deltas from piling up until the view is shown again. */
const HIDDEN_VIEW_FALLBACK_MS = 250

/**
 * Applies queued tree updates on the next animation frame. While updates keep
 * arriving, it waits until `burstIntervalMs` after the previous render has
 * finished, so a long burst (such as Firefox creating a hundred tabs) leaves
 * the view responsive instead of re-rendering back to back.
 *
 * @param burstIntervalMs - Minimum idle time after a render before the next flush.
 */
export function createFrameTreeUpdateScheduler(
  burstIntervalMs = TREE_UPDATE_BURST_INTERVAL_MS,
): TreeUpdateScheduler {
  let lastRenderEnd = Number.NEGATIVE_INFINITY

  return (flush) => {
    let frame: number | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    let settled = false

    const cancel = () => {
      settled = true
      if (frame !== undefined) cancelAnimationFrame(frame)
      if (timer !== undefined) clearTimeout(timer)
    }
    const run = () => {
      if (settled) return
      cancel()
      flush()
      // Vue renders after the flush; measure the gap from when that is done.
      void nextTick(() => {
        lastRenderEnd = performance.now()
      })
    }

    const wait = lastRenderEnd + burstIntervalMs - performance.now()
    if (wait > 0) {
      timer = setTimeout(run, wait)
    } else {
      frame = requestAnimationFrame(run)
      timer = setTimeout(run, HIDDEN_VIEW_FALLBACK_MS)
    }
    return cancel
  }
}
