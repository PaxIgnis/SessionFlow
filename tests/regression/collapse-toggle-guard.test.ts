import { beforeEach, describe, expect, it, vi } from 'vitest'

const sendTreeCommand = vi.hoisted(() => vi.fn())

vi.mock('@/services/runtime-port-service', () => ({ sendTreeCommand }))

/*
 * Expanding a large window renders in proportion to its size, and clicks made
 * during that render wait in the event queue. Each one used to toggle again
 * once it was handled, so 20 quick clicks kept the tree collapsing and
 * expanding for a while after the clicking stopped. Toggles requested while
 * one is being applied, or by input that happened before it finished, are now
 * ignored.
 */
describe('collapse toggle guard', () => {
  let Messages: typeof import('@/services/foreground-messages')

  beforeEach(async () => {
    vi.resetModules()
    sendTreeCommand.mockReset()
    Messages = await import('@/services/foreground-messages')
  })

  function pendingCommand() {
    let resolve!: () => void
    sendTreeCommand.mockReturnValueOnce(
      new Promise<void>((done) => {
        resolve = done
      }),
    )
    return () => resolve()
  }

  async function settle() {
    for (let i = 0; i < 5; i++) await Promise.resolve()
  }

  it('ignores toggles while one is being applied', async () => {
    const finish = pendingCommand()

    Messages.toggleCollapseWindow('window-1' as UID, 10)
    Messages.toggleCollapseWindow('window-1' as UID, 20)
    Messages.toggleCollapseTab('tab-1' as UID, 30)
    expect(sendTreeCommand).toHaveBeenCalledOnce()

    finish()
    await settle()
    sendTreeCommand.mockResolvedValueOnce(undefined)
    Messages.toggleCollapseNote('note-1' as UID, performance.now() + 1)

    expect(sendTreeCommand).toHaveBeenCalledTimes(2)
    expect(sendTreeCommand).toHaveBeenLastCalledWith({
      action: 'toggleCollapseNote',
      noteUid: 'note-1',
    })
  })

  it('ignores clicks that happened before the last toggle finished', async () => {
    sendTreeCommand.mockResolvedValue(undefined)
    const clickedDuringRender = performance.now()

    Messages.toggleCollapseWindow('window-1' as UID, clickedDuringRender - 1)
    await settle()
    Messages.toggleCollapseWindow('window-1' as UID, clickedDuringRender)
    await settle()
    expect(sendTreeCommand).toHaveBeenCalledOnce()

    Messages.toggleCollapseWindow('window-1' as UID, performance.now() + 1)
    expect(sendTreeCommand).toHaveBeenCalledTimes(2)
  })

  it('accepts the next toggle after a failed one', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    sendTreeCommand.mockRejectedValueOnce(new Error('port closed'))

    Messages.toggleCollapseWindow('window-1' as UID)
    await settle()
    sendTreeCommand.mockResolvedValueOnce(undefined)
    Messages.toggleCollapseWindow('window-1' as UID)

    expect(sendTreeCommand).toHaveBeenCalledTimes(2)
  })
})
