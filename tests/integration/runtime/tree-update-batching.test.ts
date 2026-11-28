import { describe, expect, it, vi } from 'vitest'
import type { SessionTreeDelta } from '@/types/runtime-port-service'
import { flushMicrotasks, installFakeBrowser } from '../../helpers/fake-browser'

async function settle() {
  for (let i = 0; i < 6; i += 1) await flushMicrotasks()
}

/*
 * Each background delta message used to be applied as it arrived, so a view
 * re-rendered once per message. With a scheduler installed, deltas queue and
 * are applied together as one batch.
 */
async function setup(dispatchCommand: () => void = vi.fn()) {
  vi.resetModules()
  const browser = installFakeBrowser()
  const treeModule = await import('@/services/background-tree')
  treeModule.Tree.initialized = true
  const runtime = await import('@/services/runtime-port-service')
  runtime.initializeSessionTreePort({ dispatchCommand, getSnapshot: () => [] })

  let pendingFlush: (() => void) | undefined
  const scheduler = vi.fn((flush: () => void) => {
    pendingFlush = flush
    return () => {
      pendingFlush = undefined
    }
  })
  runtime.setTreeUpdateScheduler(scheduler)

  const applyDelta = vi.fn((_delta: SessionTreeDelta) => true)
  const replaceTree = vi.fn()
  const onError = vi.fn()
  const unsubscribe = runtime.subscribeTreeUpdates({
    replaceTree,
    applyDelta,
    onError,
  })
  await settle()

  return {
    browser,
    runtime,
    scheduler,
    applyDelta,
    replaceTree,
    onError,
    unsubscribe,
    runPendingFlush: () => pendingFlush?.(),
    hasPendingFlush: () => pendingFlush !== undefined,
  }
}

const removed = (uid: string) => ({
  op: 'windowRemoved' as const,
  windowUid: uid as UID,
})

describe('tree update batching', () => {
  it('applies deltas from separate messages as one batch when the scheduler fires', async () => {
    const ctx = await setup()

    ctx.runtime.emitTreeDelta(removed('w-1'))
    await settle()
    ctx.runtime.emitTreeDelta({
      op: 'batch',
      deltas: [removed('w-2'), removed('w-3')],
    })
    await settle()

    expect(ctx.applyDelta).not.toHaveBeenCalled()
    expect(ctx.scheduler).toHaveBeenCalledTimes(1)

    ctx.runPendingFlush()

    expect(ctx.applyDelta).toHaveBeenCalledTimes(1)
    expect(ctx.applyDelta).toHaveBeenCalledWith({
      op: 'batch',
      deltas: [removed('w-1'), removed('w-2'), removed('w-3')],
    })
    ctx.unsubscribe()
  })

  it('applies queued deltas before a command response resolves', async () => {
    let emit: (() => void) | undefined
    const ctx = await setup(() => emit?.())
    emit = () => ctx.runtime.emitTreeDelta(removed('w-1'))

    await ctx.runtime.sendTreeCommand({ action: 'printSessionTree' })

    expect(ctx.applyDelta).toHaveBeenCalledWith(removed('w-1'))
    expect(ctx.hasPendingFlush()).toBe(false)
    ctx.unsubscribe()
  })

  it('resynchronizes when a queued delta skips a version', async () => {
    const ctx = await setup()
    expect(ctx.replaceTree).toHaveBeenCalledTimes(1)

    ctx.browser.__ports.servers[0].postMessage({
      type: 'delta',
      version: 5,
      delta: removed('w-1'),
    })
    await settle()
    ctx.runPendingFlush()
    await settle()

    expect(ctx.applyDelta).not.toHaveBeenCalled()
    expect(ctx.onError).toHaveBeenCalledWith(
      expect.objectContaining({
        message: 'Session tree delta sequence requires resynchronization',
      }),
    )
    expect(ctx.replaceTree).toHaveBeenCalledTimes(2)
    ctx.unsubscribe()
  })

  it('applies queued deltas when the scheduler is removed', async () => {
    const ctx = await setup()
    ctx.runtime.emitTreeDelta(removed('w-1'))
    await settle()

    ctx.runtime.setTreeUpdateScheduler(undefined)

    expect(ctx.applyDelta).toHaveBeenCalledWith(removed('w-1'))
    ctx.runtime.emitTreeDelta(removed('w-2'))
    await settle()
    expect(ctx.applyDelta).toHaveBeenLastCalledWith(removed('w-2'))
    ctx.unsubscribe()
  })

  it('drops queued deltas when the view unsubscribes', async () => {
    const ctx = await setup()
    ctx.runtime.emitTreeDelta(removed('w-1'))
    await settle()

    ctx.unsubscribe()

    expect(ctx.hasPendingFlush()).toBe(false)
    expect(ctx.applyDelta).not.toHaveBeenCalled()
  })
})
