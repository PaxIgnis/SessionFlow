import { i18n } from '@/services/i18n'
import { State } from '@/types/session-tree'

export interface TreeItemLabels {
  save: string
  delete: string
  windowStates: Partial<Record<State, string>>
}

let labels: TreeItemLabels | undefined

/**
 * Labels every session tree row shows, looked up once per page.
 */
export function treeItemLabels(): TreeItemLabels {
  labels ??= {
    save: i18n.t('save'),
    delete: i18n.t('delete'),
    windowStates: {
      [State.OPEN]: i18n.t('openState'),
      [State.SAVED]: i18n.t('saved'),
      [State.DISCARDED]: i18n.t('unloaded'),
    },
  }
  return labels
}
