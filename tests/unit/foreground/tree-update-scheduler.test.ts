import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createFrameTreeUpdateScheduler } from '@/services/tree-update-scheduler'

const FRAME_MS = 16

describe('frame tree update scheduler', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) =>
      setTimeout(() => callback(performance.now()), FRAME_MS),
    )
    vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id))
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('flushes an isolated update on the next frame', async () => {
    const schedule = createFrameTreeUpdateScheduler(100)
    const flush = vi.fn()

    schedule(flush)
    await vi.advanceTimersByTimeAsync(FRAME_MS - 1)
    expect(flush).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)

    expect(flush).toHaveBeenCalledTimes(1)
  })

  it('waits the burst interval after a render before flushing again', async () => {
    const schedule = createFrameTreeUpdateScheduler(100)
    const first = vi.fn()
    const second = vi.fn()

    schedule(first)
    await vi.advanceTimersByTimeAsync(FRAME_MS)
    expect(first).toHaveBeenCalledTimes(1)

    schedule(second)
    await vi.advanceTimersByTimeAsync(99)
    expect(second).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)

    expect(second).toHaveBeenCalledTimes(1)
  })

  it('flushes on a timer when animation frames are paused', async () => {
    vi.stubGlobal('requestAnimationFrame', () => 0)
    const schedule = createFrameTreeUpdateScheduler(100)
    const flush = vi.fn()

    schedule(flush)
    await vi.advanceTimersByTimeAsync(250)

    expect(flush).toHaveBeenCalledTimes(1)
  })

  it('flushes once even when both the frame and the fallback fire', async () => {
    const schedule = createFrameTreeUpdateScheduler(100)
    const flush = vi.fn()

    schedule(flush)
    await vi.advanceTimersByTimeAsync(1_000)

    expect(flush).toHaveBeenCalledTimes(1)
  })

  it('does not flush after being cancelled', async () => {
    const schedule = createFrameTreeUpdateScheduler(100)
    const flush = vi.fn()

    const cancel = schedule(flush)
    cancel()
    await vi.advanceTimersByTimeAsync(1_000)

    expect(flush).not.toHaveBeenCalled()
  })
})
