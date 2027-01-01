<script lang="ts" setup>
import IconChevronRight from '@/assets/chevron-right.svg'
import IconPinned from '@/assets/pinned.svg'
import ContainerRecoveryModal from '@/components/ContainerRecoveryModal.vue'
import CreateContainerModal from '@/components/CreateContainerModal.vue'
import CreateTabGroupModal from '@/components/CreateTabGroupModal.vue'
import DeleteTreeItemsModal from '@/components/DeleteTreeItemsModal.vue'
import EditTextModal from '@/components/EditTextModal.vue'
import SessionRootComposition from '@/components/SessionRootComposition.vue'
import SessionTreeNotification from '@/components/SessionTreeNotification.vue'
import SessionTreeToolbar from '@/components/SessionTreeToolbar.vue'
import TreeItem from '@/components/TreeItem.vue'
import TreeSearch from '@/components/TreeSearch.vue'
import TreeSearchResults from '@/components/TreeSearchResults.vue'
import { ContextMenu } from '@/services/context-menu'
import { DragAndDrop } from '@/services/drag-and-drop'
import { Favicons } from '@/services/favicons'
import * as Messages from '@/services/foreground-messages'
import { SessionTree } from '@/services/foreground-tree'
import { i18n } from '@/services/i18n'
import { closeModal, ModalState } from '@/services/modal-state'
import {
  setTreeUpdateScheduler,
  subscribeTreeUpdates,
} from '@/services/runtime-port-service'
import { Selection } from '@/services/selection'
import { useSessionRowStateStores } from '@/services/session-row-state-stores'
import { collectVisibleTreeItems } from '@/services/session-tree-rows'
import * as ToolbarActions from '@/services/session-tree-toolbar-actions'
import { Settings } from '@/services/settings'
import { setupTreeClipboard } from '@/services/tree-clipboard'
import { setupTreeKeyboard } from '@/services/tree-keyboard'
import {
  toggleTreeSearch,
  TreeSearchView,
  treeSearchVisible,
} from '@/services/tree-search-view'
import { createFrameTreeUpdateScheduler } from '@/services/tree-update-scheduler'
import {
  createTreeItemTally,
  formatStateBreakdown,
  formatTallyLine,
  formatTallyLines,
  tallyTreeItem,
} from '@/services/tree-utils'
import { normalizeEditTextValue } from '@/services/utils'
import '@/styles/variables.css'
import { ContextMenuType } from '@/types/context-menu'
import type { ContainerRecoveryStrategy } from '@/types/messages'
import {
  TreeItem as SessionTreeItem,
  State,
  TreeItemType,
} from '@/types/session-tree'
import { computed, onBeforeUnmount, onMounted, reactive, ref, toRaw } from 'vue'

let unsubscribeFromTreeUpdates: (() => void) | undefined
let removeRuntimeListener: (() => void) | undefined
let removeContextMenuListener: (() => void) | undefined
let removeKeyboardListener: (() => void) | undefined
let removeClipboardListener: (() => void) | undefined
let removeTabAttachedListener: (() => void) | undefined
let isSessionTreeUnmounted = false

// Save Session Tree Window location and size before closing.
window.onbeforeunload = () => {
  const bounds = {
    width: window.outerWidth,
    height: window.outerHeight,
    left: window.screenLeft,
    top: window.screenTop,
  }
  localStorage.setItem('sessionTreeWindowConfig', JSON.stringify(bounds))

  Selection.clearSelection()
  Messages.deselectAllItems()

  unsubscribeFromTreeUpdates?.()
  faviconService.saveCacheToStorage()
}

const faviconService = Favicons
const containerRecoveryPending = ref(false)
const deleteTreeItemsPending = ref(false)
const blockingModalActive = computed(
  () =>
    ModalState.active?.kind === 'createContainer' ||
    ModalState.active?.kind === 'createTabGroup' ||
    ModalState.active?.kind === 'containerRecovery' ||
    ModalState.active?.kind === 'deleteTreeItems',
)

// Persisted here rather than in Settings: this is view state for one window,
// not a preference worth syncing.
const ROOT_COLLAPSED_KEY = 'sessionTreeRootCollapsed'
const rootCollapsed = ref(localStorage.getItem(ROOT_COLLAPSED_KEY) === 'true')

function toggleRootCollapsed() {
  setRootCollapsed(!rootCollapsed.value)
}

function setRootCollapsed(collapsed: boolean) {
  rootCollapsed.value = collapsed
  localStorage.setItem(ROOT_COLLAPSED_KEY, String(rootCollapsed.value))
}

/*
 * The same summary a window row gives, one level up. Items parked at the root
 * are counted alongside the ones inside windows: the row stands for the whole
 * session, so its tally has to as well.
 *
 * Built when the pointer enters the row rather than as a computed.
 */
const sessionHoverDetails = ref('')
function updateSessionHoverDetails() {
  sessionHoverDetails.value = buildSessionHoverDetails()
}
function buildSessionHoverDetails(): string {
  const tally = createTreeItemTally()
  let windowsOpen = 0
  let windowsSaved = 0
  let windows = 0

  for (const item of SessionTree.reactiveItems.value as SessionTreeItem[]) {
    if (item.type !== TreeItemType.WINDOW) {
      tallyTreeItem(tally, item)
      continue
    }
    windows++
    if (item.state === State.OPEN) windowsOpen++
    else if (item.state === State.SAVED) windowsSaved++
    for (const child of item.children) tallyTreeItem(tally, child)
  }

  return [
    i18n.t('session'),
    formatTallyLine(
      i18n.t('windows'),
      windows,
      formatStateBreakdown({
        open: windowsOpen,
        unloaded: 0,
        saved: windowsSaved,
      }),
    ),
    ...formatTallyLines(tally),
  ].join('\n')
}

// Visibility only changes through tree updates, which bump the revision, so
// the scan reads raw items instead of tracking every item through the proxy.
// Rows still get the reactive items: reactive() returns the existing proxy.
const visibleTreeItems = computed<SessionTreeItem[]>(() => {
  if (rootCollapsed.value) return []
  void SessionTree.revision.value
  return collectVisibleTreeItems(
    toRaw(SessionTree.reactiveItems.value) as SessionTreeItem[],
  ).map((item) => reactive(item)) as SessionTreeItem[]
})

const { indentGuideStates, descendantSummaries } = useSessionRowStateStores()

// On component mount
onMounted(async () => {
  await Settings.loadSettingsFromStorage()
  Settings.setupSettingsUpdatedListener()
  removeContextMenuListener = ContextMenu.setupContextMenuLifecycle()
  removeKeyboardListener = setupTreeKeyboard(() => visibleTreeItems.value)
  removeClipboardListener = setupTreeClipboard()

  await faviconService.init().then(async () => {
    const openTabs = await window.browser.tabs.query({})
    faviconService.warmCacheFromTabs(openTabs)
  })

  if (isSessionTreeUnmounted) {
    return
  }
  setTreeUpdateScheduler(createFrameTreeUpdateScheduler())
  unsubscribeFromTreeUpdates = subscribeTreeUpdates({
    replaceTree: (items) => {
      SessionTree.replaceSessionTree(items)
      Selection.reconcileSelection()
    },
    applyDelta: (delta) => {
      const applied = SessionTree.applyDelta(delta)
      Selection.reconcileSelection()
      return applied
    },
    onError: (error) => {
      console.error('Session tree synchronization error', error)
    },
  })

  // Listen for messages from the background script
  const faviconListener = (message: {
    type?: string
    favIconUrl?: string
    pageUrl?: string
    tab?: unknown
  }) => {
    switch (message.type) {
      case 'FAVICON_UPDATED':
        console.log('FaviconUpdated message received')
        if (message.favIconUrl) {
          void faviconService.updateFavicon(
            message.favIconUrl,
            message.tab as browser.tabs.Tab,
          )
        }
        break
      case 'FAVICON_CLEARED':
        if (message.pageUrl) {
          faviconService.markPageWithoutFavicon(message.pageUrl)
        }
        break
      case 'FAVICON_CACHE_UPDATED':
        void faviconService.reloadCacheFromStorage()
        break
    }
  }
  window.browser.runtime.onMessage.addListener(faviconListener)
  removeRuntimeListener = () => {
    window.browser.runtime.onMessage.removeListener(faviconListener)
  }

  const currentWindow = await window.browser.windows.getCurrent()
  if (typeof currentWindow.id === 'number') {
    Messages.registerSessionTreeWindow(currentWindow.id)
  }

  // Moving this tab to another window (e.g. Firefox "Add tab to taskbar")
  // does not reload the page, so register the new window explicitly.
  const currentTab = await window.browser.tabs.getCurrent()
  if (isSessionTreeUnmounted || currentTab?.id === undefined) return
  const attachedListener = (
    tabId: number,
    attachInfo: browser.tabs._OnAttachedAttachInfo,
  ) => {
    if (tabId === currentTab.id) {
      Messages.registerSessionTreeWindow(attachInfo.newWindowId)
    }
  }
  window.browser.tabs.onAttached.addListener(attachedListener)
  removeTabAttachedListener = () => {
    window.browser.tabs.onAttached.removeListener(attachedListener)
  }
})

// reset sessionTree to non-ref object to avoid zombie dead object
onBeforeUnmount(() => {
  isSessionTreeUnmounted = true
  unsubscribeFromTreeUpdates?.()
  setTreeUpdateScheduler(undefined)
  removeRuntimeListener?.()
  removeContextMenuListener?.()
  removeKeyboardListener?.()
  removeClipboardListener?.()
  removeTabAttachedListener?.()
})

// Handler functions

// Search results cover the tree without making it inert
function keepFocusOutOfCoveredTree() {
  if (treeSearchVisible.value) {
    document.querySelector<HTMLElement>('.tree-search-input')?.focus()
  }
}

function onClick() {
  Selection.clearSelection()
}

function openPanelContextMenu(event: MouseEvent) {
  ContextMenu.handleContextMenuClick(ContextMenuType.Panel, event)
}

function handleEditWindowTitleConfirm(newTitle: string) {
  if (ModalState.active?.kind === 'editWindowTitle') {
    Messages.updateWindowTitle(
      ModalState.active.window.uid,
      normalizeEditTextValue('window-title', newTitle) ?? '',
    )
  }
  closeModal()
}

function handleEditWindowTitleCancel() {
  closeModal()
}

function handleEditCustomLabelConfirm(label: string) {
  if (ModalState.active?.kind === 'editCustomLabel') {
    Messages.updateCustomLabel(
      ModalState.active.uid,
      normalizeEditTextValue('custom-label', label),
    )
  }
  closeModal()
}

function handleEditNoteConfirm(text: string) {
  if (ModalState.active?.kind === 'editNote') {
    Messages.updateNoteText(
      ModalState.active.note.uid,
      normalizeEditTextValue('note', text) ?? '',
    )
  }
  closeModal()
}

function handleEditNoteCancel() {
  closeModal()
}

function handleEditCustomLabelCancel() {
  closeModal()
}

async function handleContainerRecovery(strategy: ContainerRecoveryStrategy) {
  if (containerRecoveryPending.value) return
  containerRecoveryPending.value = true
  try {
    await Messages.resolveContainerRecoveryModal(strategy)
  } finally {
    containerRecoveryPending.value = false
  }
}

async function handleDeleteTreeItemsConfirm(): Promise<void> {
  if (
    deleteTreeItemsPending.value ||
    ModalState.active?.kind !== 'deleteTreeItems'
  ) {
    return
  }
  const itemUids = [...ModalState.active.itemUids]
  deleteTreeItemsPending.value = true
  try {
    await Messages.deleteTreeItems(itemUids)
  } finally {
    closeModal()
    Selection.clearSelection()
    deleteTreeItemsPending.value = false
  }
}

function runToolbarAction(action: () => void | Promise<void>): void {
  Selection.clearSelection()
  Promise.resolve(action()).catch((error) => {
    console.error('Session tree toolbar action failed:', error)
  })
}
</script>

<template>
  <div
    class="sessiontree"
    @contextmenu.prevent
    @click="onClick"
  >
    <TreeSearch
      v-if="TreeSearchView.barOpen"
      :inert="blockingModalActive"
      :aria-hidden="blockingModalActive"
    />

    <div class="sessiontree-body">
      <!-- Before the tree, so Tab goes from the search bar to the results. -->
      <TreeSearchResults
        v-if="treeSearchVisible"
        :favicon-service="faviconService"
        :inert="blockingModalActive"
        :aria-hidden="blockingModalActive"
        @reveal="setRootCollapsed(false)"
      />

      <div
        class="sessiontree-content"
        tabindex="-1"
        :inert="blockingModalActive"
        :aria-hidden="blockingModalActive || treeSearchVisible"
        @contextmenu.stop="openPanelContextMenu"
        @focusin="keepFocusOutOfCoveredTree"
        @dragend="DragAndDrop.onDragEnd"
        @dragenter.stop.prevent="DragAndDrop.onDragEnter"
        @dragleave="DragAndDrop.onDragLeave"
        @dragover.stop.prevent="DragAndDrop.onDragMove"
        @drop.stop.prevent="DragAndDrop.onDrop"
      >
        <div
          class="hiddenAssets"
          style="display: none"
        >
          <svg>
            <use :xlink:href="`#${IconChevronRight}`" />
            <use :xlink:href="`#${IconPinned}`" />
          </svg>
        </div>

        <div
          class="session-root"
          :title="sessionHoverDetails"
          @mouseenter="updateSessionHoverDetails"
        >
          <div
            class="session-root-toggle"
            role="button"
            tabindex="0"
            :aria-expanded="!rootCollapsed"
            :aria-label="
              rootCollapsed
                ? i18n.t('expandAllWindows')
                : i18n.t('collapseAllWindows')
            "
            :title="
              rootCollapsed
                ? i18n.t('expandAllWindows')
                : i18n.t('collapseAllWindows')
            "
            @click.stop="toggleRootCollapsed()"
            @keydown.enter.prevent="toggleRootCollapsed()"
            @keydown.space.prevent="toggleRootCollapsed()"
          >
            <svg
              class="session-root-arrow"
              :class="{ collapsed: rootCollapsed }"
            >
              <use :xlink:href="'#chevron-right'" />
            </svg>
          </div>
          <span class="session-root-label">{{ i18n.t('session') }}</span>
          <SessionRootComposition />
        </div>

        <template
          v-for="item in visibleTreeItems"
          :key="item.uid"
        >
          <TreeItem
            :item="item"
            :favicon-service="faviconService"
            :indent-guide-states="indentGuideStates"
            :descendant-summaries="descendantSummaries"
          />
        </template>

        <div
          class="tree-end-drop-target drag-and-drop-target"
          drag-and-drop-id="tree-end"
          drag-and-drop-type="tree-end"
          aria-hidden="true"
        ></div>
      </div>
    </div>

    <SessionTreeNotification
      :inert="blockingModalActive"
      :aria-hidden="blockingModalActive"
    />

    <SessionTreeToolbar
      :inert="blockingModalActive"
      :aria-hidden="blockingModalActive"
      :search-open="TreeSearchView.barOpen"
      @add-note="runToolbarAction(ToolbarActions.addRootNote)"
      @add-separator="runToolbarAction(ToolbarActions.addRootSeparator)"
      @new-window="runToolbarAction(ToolbarActions.createNewWindow)"
      @new-tab="runToolbarAction(ToolbarActions.createNewTab)"
      @search="toggleTreeSearch"
      @open-settings="runToolbarAction(ToolbarActions.openSettings)"
    />

    <EditTextModal
      v-if="ModalState.active?.kind === 'editWindowTitle'"
      :title="i18n.t('editWindowTitle')"
      :initial-value="ModalState.active.window.title || ''"
      :max-length="150"
      :placeholder="i18n.t('enterWindowTitle')"
      @confirm="handleEditWindowTitleConfirm"
      @cancel="handleEditWindowTitleCancel"
    />

    <EditTextModal
      v-if="ModalState.active?.kind === 'editCustomLabel'"
      :title="i18n.t('editCustomLabel')"
      :initial-value="ModalState.active.customLabel || ''"
      :max-length="150"
      :placeholder="i18n.t('enterCustomLabel')"
      @confirm="handleEditCustomLabelConfirm"
      @cancel="handleEditCustomLabelCancel"
    />

    <EditTextModal
      v-if="ModalState.active?.kind === 'editNote'"
      :title="i18n.t('editNote')"
      :initial-value="ModalState.active.note.text"
      :max-length="500"
      multiline
      :placeholder="i18n.t('enterNoteText')"
      @confirm="handleEditNoteConfirm"
      @cancel="handleEditNoteCancel"
    />

    <CreateContainerModal
      v-if="ModalState.active?.kind === 'createContainer'"
      :tab-uids="ModalState.active.tabUids"
      @close="closeModal()"
    />

    <CreateTabGroupModal
      v-if="ModalState.active?.kind === 'createTabGroup'"
      :tab-uids="ModalState.active.tabUids"
      @close="closeModal()"
    />

    <ContainerRecoveryModal
      v-if="ModalState.active?.kind === 'containerRecovery'"
      :containers="ModalState.active.missingContainers"
      :pending="containerRecoveryPending"
      @recreate="handleContainerRecovery('recreate')"
      @without-container="handleContainerRecovery('without-container')"
      @cancel="closeModal()"
    />

    <DeleteTreeItemsModal
      v-if="ModalState.active?.kind === 'deleteTreeItems'"
      :counts="ModalState.active.counts"
      :pending="deleteTreeItemsPending"
      @confirm="handleDeleteTreeItemsConfirm"
      @cancel="closeModal()"
    />
  </div>
</template>

<style scoped>
.sessiontree {
  display: flex;
  flex-direction: column;
  min-width: 200px;
  width: 100%;
  max-width: 100%;
  overflow-x: hidden;
  overflow-y: hidden;
  height: 100vh;
  position: relative;
  margin: 0;
  background-color: var(--tree-background);
}

/* The one row every top-level item hangs from. Collapsing it reduces the
   whole session to a single line and its composition bar. */
.session-root {
  align-items: center;
  background-color: var(--tree-background);
  border-bottom: 1px solid var(--tree-edge);
  display: flex;
  position: sticky;
  top: 0;
  z-index: 25;
  gap: 5px;
  margin-bottom: 4px;
  min-height: 24px;
  padding: 0 16px 2px 8px;
}

.session-root-toggle {
  align-items: center;
  cursor: pointer;
  display: flex;
  flex: 0 0 12px;
  height: 12px;
  justify-content: center;
}

.session-root-toggle:focus-visible {
  outline: 2px solid var(--state-live);
  outline-offset: 2px;
}

.session-root-arrow {
  height: 12px;
  stroke: var(--list-icon-foreground);
  transform: rotate(90deg);
  transition: transform 0.2s linear;
  width: 12px;
}

.session-root-arrow.collapsed {
  transform: rotate(0deg);
}

.session-root-label {
  color: var(--list-item-discarded-foreground);
  font-family: var(--font-mono);
  font-size: var(--font-size-xxs);
  letter-spacing: 0.12em;
  text-transform: uppercase;
}

/* Lets the search results cover exactly the area the tree takes up. */
.sessiontree-body {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-height: 0;
  position: relative;
}

.sessiontree-content {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  overflow-x: hidden;
  overflow-y: auto;
  scrollbar-gutter: stable;
}

.tree-end-drop-target {
  position: relative;
  min-height: calc(95vh - 34px);
}
</style>

<style>
html,
body,
#sessiontree {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
  padding: 0;
  margin: 0;
}

/* Always present and only recoloured, like the row markers in
   tree-item.css, so showing it does not reflow the tree. */
.tree-end-drop-target::before {
  background: transparent;
  border-radius: 2px;
  content: '';
  height: 2px;
  left: calc(
    16px + var(--tree-root-step) + var(--prepend-width, 16px) *
      (var(--drop-indent-level, 0) + 1)
  );
  pointer-events: none;
  position: absolute;
  right: 8px;
  top: -1px;
  z-index: 20;
}

.tree-end-drop-target.drag-over-tree-end::before {
  background: var(--drag-and-drop-foreground);
}
</style>
