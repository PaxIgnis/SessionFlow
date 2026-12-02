import { SessionSnapshotService } from '@/services/background-session-snapshots'
import { Tree } from '@/services/background-tree'
import { serializeSessionFlowBackup } from '@/services/backup-codec'
import { i18n } from '@/services/i18n'
import {
  captureSessionSnapshot,
  validateSessionSnapshotPayload,
} from '@/services/session-snapshot-codec'
import type { SessionSnapshotPayload } from '@/types/session-snapshots'
import { State } from '@/types/session-tree'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { installFakeBrowser } from '../helpers/fake-browser'
import { MemoryRepository } from '../helpers/memory-snapshot-repository'
import {
  createNote,
  createSeparator,
  createTab,
  createWindow,
  resetTree,
} from '../helpers/tree-fixtures'

/*
 * An automatic backup blocked the session tree for a short period of time on
 * large sessions. The background and the session tree share Firefox's main thread,
 * and the backup:
 * - translated an error message for every optional field of every item it
 *   validated, through browser.i18n, even when nothing was wrong.
 * - validated each stored snapshot twice, on reading and again on export.
 * - serialized the large sections twice, for the file and for its digest.
 */
describe('backup main-thread work', () => {
  beforeEach(() => {
    installFakeBrowser()
    resetTree()
    vi.restoreAllMocks()
  })

  async function samplePayload(): Promise<SessionSnapshotPayload> {
    const parent = createTab('parent' as UID, { isParent: true })
    const child = createTab('child' as UID, {
      parentUid: parent.uid,
      indentLevel: 2,
      customLabel: 'Label',
    })
    const note = createNote('note' as UID, { indentLevel: 1 })
    const separator = createSeparator('separator' as UID, { indentLevel: 1 })
    createWindow('window' as UID, [parent, child, note, separator], {
      id: -1,
      state: State.SAVED,
      title: 'Window',
    })
    Tree.recomputeSessionTree(false)
    const { payload } = await captureSessionSnapshot(Tree.Items, {
      includePrivateWindows: true,
    })
    return payload
  }

  it('validates a valid snapshot without translating any message', async () => {
    const payload = await samplePayload()
    const translate = vi.spyOn(i18n, 't')

    validateSessionSnapshotPayload(payload)

    expect(translate).not.toHaveBeenCalled()
  })

  it('still reports an invalid field with its message', async () => {
    const payload = structuredClone(await samplePayload())
    const window = payload.items[0] as { children: Array<{ pinned: unknown }> }
    window.children[0].pinned = 'yes'

    expect(() => validateSessionSnapshotPayload(payload)).toThrow(
      i18n.t('invalidSnapshotTab'),
    )
  })

  it('exports stored snapshots without validating them again', async () => {
    const repository = new MemoryRepository()
    const service = new SessionSnapshotService({
      repository,
      getTreeItems: () => Tree.Items,
      now: () => 1_000,
      createId: () => 'snapshot-1',
      persistRestoreItems: async () => undefined,
    })
    service.markTreeInitialized()
    await samplePayload()
    await service.capture('manual')
    const stored = await repository.get('snapshot-1')

    const [exported] = await service.exportAll()

    // The repository already returns a validated payload; validating again
    // would build a copy.
    expect(exported.payload).toBe(stored.payload)
  })

  it('serializes a backup and its digest input like JSON.stringify', async () => {
    const backup = {
      format: 'session-flow-backup' as const,
      version: 1 as const,
      exportedAt: 5_000,
      extensionVersion: '9.9.9',
      sections: { sessionTree: await samplePayload() },
    }

    const { json, sectionsJson } = serializeSessionFlowBackup(backup)

    expect(json).toBe(JSON.stringify(backup))
    expect(
      `{"folder":${JSON.stringify('Session Flow')},"sections":${sectionsJson}}`,
    ).toBe(
      JSON.stringify({ folder: 'Session Flow', sections: backup.sections }),
    )
  })
})
