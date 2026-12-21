<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import {
  CONTEXT_MENU_ACTION_LABELS,
  CONTEXT_MENU_LAYOUT_KEYS,
  defaultContextMenuLayout,
} from '@/defaults/context-menu'
import {
  addContextMenuDivider,
  isContextMenuDivider,
  isDefaultContextMenuLayout,
  moveContextMenuLayoutEntry,
  removeContextMenuLayoutEntry,
} from '@/services/context-menu-layout'
import ToggleButton from '@/components/ToggleButton.vue'
import { i18n } from '@/services/i18n'
import { Settings } from '@/services/settings'
import { OPTIONS } from '@/types/settings'
import type { ContextMenuKind, ContextMenuLayout } from '@/types/context-menu'

type Direction = 'up' | 'down'

const menus: { kind: ContextMenuKind; label: string }[] = [
  { kind: 'tab', label: i18n.t('contextMenuTargetTab') },
  { kind: 'window', label: i18n.t('contextMenuTargetWindow') },
  { kind: 'note', label: i18n.t('contextMenuTargetNote') },
  { kind: 'separator', label: i18n.t('contextMenuTargetSeparator') },
  { kind: 'panel', label: i18n.t('contextMenuTargetEmptySpace') },
]

const kind = ref<ContextMenuKind>('tab')
const list = ref<HTMLOListElement>()
const dragIndex = ref<number>()
const dropIndex = ref<number>()

const layout = computed<ContextMenuLayout>(
  () => Settings.values[CONTEXT_MENU_LAYOUT_KEYS[kind.value]],
)
const isDefault = computed(() =>
  isDefaultContextMenuLayout(kind.value, layout.value),
)
/** The layout's entries with what each row shows, worked out once a render. */
const rows = computed(() =>
  layout.value.map((entry) => ({
    ...entry,
    divider: isContextMenuDivider(entry.id),
    label: label(entry.id),
  })),
)
const allHidden = computed(() =>
  rows.value.every((row) => row.divider || !row.visible),
)

watch(kind, endDrag)

function label(id: string): string {
  if (isContextMenuDivider(id)) return i18n.t('divider')
  const key = CONTEXT_MENU_ACTION_LABELS[id]
  return key ? i18n.t(key) : id
}

/**
 * Stores plain copies: entries read from the settings are reactive proxies,
 * which must not end up inside the stored list.
 */
function save(next: ContextMenuLayout): void {
  Settings.values[CONTEXT_MENU_LAYOUT_KEYS[kind.value]] = next.map(
    ({ id, visible }) => ({ id, visible }),
  )
  void Settings.saveSettingsToStorage()
}

function setVisible(index: number, visible: boolean): void {
  save(
    layout.value.map((entry, i) =>
      i === index ? { id: entry.id, visible } : entry,
    ),
  )
}

async function moveWithButton(index: number, direction: Direction) {
  const id = layout.value[index].id
  save(
    moveContextMenuLayoutEntry(
      layout.value,
      index,
      direction === 'up' ? index - 1 : index + 1,
    ),
  )
  // The row keeps its element when it moves, but its button is disabled once
  // it reaches an end, and a disabled button cannot keep focus.
  await nextTick()
  const row = list.value?.querySelector<HTMLElement>(
    `[data-action-id="${CSS.escape(id)}"]`,
  )
  const same = row?.querySelector<HTMLButtonElement>(
    `[data-direction="${direction}"]`,
  )
  const other = row?.querySelector<HTMLButtonElement>(
    `[data-direction="${direction === 'up' ? 'down' : 'up'}"]`,
  )
  ;(same && !same.disabled ? same : other)?.focus()
}

async function addDivider() {
  save(addContextMenuDivider(layout.value))
  await nextTick()
  // Show the new divider, which is added at the bottom of the list.
  list.value?.lastElementChild?.scrollIntoView({ block: 'nearest' })
}

async function removeDivider(index: number) {
  save(removeContextMenuLayoutEntry(layout.value, index))
  // The removed row took the focused button with it.
  await nextTick()
  const rows = list.value?.querySelectorAll<HTMLElement>('li') ?? []
  rows[Math.min(index, rows.length - 1)]
    ?.querySelector<HTMLElement>('input, .remove-divider')
    ?.focus()
}

function reset(): void {
  save(defaultContextMenuLayout(kind.value))
}

function startDrag(event: DragEvent, index: number): void {
  dragIndex.value = index
  if (!event.dataTransfer) return
  event.dataTransfer.effectAllowed = 'move'
  // Firefox starts a drag only when it carries data.
  event.dataTransfer.setData('text/plain', layout.value[index].id)
}

/** The gap the dragged row would drop into: before row `index` or after it. */
function dragOver(event: DragEvent, index: number): void {
  if (dragIndex.value === undefined) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
  const row = event.currentTarget as HTMLElement
  const { top, height } = row.getBoundingClientRect()
  dropIndex.value = event.clientY < top + height / 2 ? index : index + 1
}

function drop(event: DragEvent): void {
  event.preventDefault()
  const from = dragIndex.value
  const gap = dropIndex.value
  endDrag()
  if (from === undefined || gap === undefined) return
  const to = gap > from ? gap - 1 : gap
  if (to !== from) save(moveContextMenuLayoutEntry(layout.value, from, to))
}

function endDrag(): void {
  dragIndex.value = undefined
  dropIndex.value = undefined
}
</script>

<template>
  <div class="context-menu-items">
    <p class="eyebrow">{{ i18n.t('contextMenuItems') }}</p>
    <p class="row-desc">{{ i18n.t('contextMenuItemsDescription') }}</p>
    <ToggleButton
      class="unavailable-actions"
      :label="i18n.t('unavailableActions')"
      :description="i18n.t('unavailableActionsDescription')"
      v-model="Settings.values.contextMenuHideUnavailableItems"
      :options="OPTIONS.contextMenuHideUnavailableItems"
      @update="Settings.saveSettingsToStorage()"
    />
    <div class="menu-items-toolbar">
      <div
        class="segmented"
        role="group"
        :aria-label="i18n.t('contextMenuItemsMenu')"
      >
        <button
          v-for="menu in menus"
          :key="menu.kind"
          type="button"
          :class="{ active: kind === menu.kind }"
          :aria-pressed="kind === menu.kind"
          @click="kind = menu.kind"
        >
          {{ menu.label }}
        </button>
      </div>
      <div class="menu-items-actions">
        <button
          type="button"
          class="options-button"
          @click="addDivider()"
        >
          {{ i18n.t('addDivider') }}
        </button>
        <button
          type="button"
          class="options-button"
          :disabled="isDefault"
          @click="reset()"
        >
          {{ i18n.t('resetMenu') }}
        </button>
      </div>
    </div>
    <ol
      ref="list"
      class="menu-items"
      :aria-label="menus.find((menu) => menu.kind === kind)?.label"
      @dragleave.self="dropIndex = undefined"
    >
      <li
        v-for="(row, index) in rows"
        :key="row.id"
        :data-action-id="row.id"
        :class="[
          'menu-item',
          {
            'menu-item-divider': row.divider,
            'menu-item-hidden': !row.visible,
            'menu-item-dragging': dragIndex === index,
            'drop-before': dropIndex === index,
            'drop-after':
              dropIndex === rows.length && index === rows.length - 1,
          },
        ]"
        draggable="true"
        @dragstart="startDrag($event, index)"
        @dragover="dragOver($event, index)"
        @drop="drop($event)"
        @dragend="endDrag()"
      >
        <span
          class="drag-handle"
          :title="i18n.t('dragToReorder')"
          aria-hidden="true"
        ></span>
        <div
          v-if="row.divider"
          class="menu-item-toggle"
        >
          <span class="divider-label">{{ row.label }}</span>
          <span
            class="divider-line"
            aria-hidden="true"
          ></span>
          <button
            type="button"
            class="icon-button remove-divider"
            :aria-label="i18n.t('removeDivider')"
            :title="i18n.t('removeDivider')"
            @click="removeDivider(index)"
          >
            <span aria-hidden="true">×</span>
          </button>
        </div>
        <label
          v-else
          class="menu-item-toggle"
        >
          <input
            type="checkbox"
            :checked="row.visible"
            @change="
              setVisible(index, ($event.target as HTMLInputElement).checked)
            "
          />
          <span>{{ row.label }}</span>
        </label>
        <div class="menu-item-move">
          <button
            type="button"
            class="icon-button"
            data-direction="up"
            :disabled="index === 0"
            :aria-label="i18n.t('moveActionUp', [row.label])"
            :title="i18n.t('moveActionUp', [row.label])"
            @click="moveWithButton(index, 'up')"
          >
            <span aria-hidden="true">↑</span>
          </button>
          <button
            type="button"
            class="icon-button"
            data-direction="down"
            :disabled="index === rows.length - 1"
            :aria-label="i18n.t('moveActionDown', [row.label])"
            :title="i18n.t('moveActionDown', [row.label])"
            @click="moveWithButton(index, 'down')"
          >
            <span aria-hidden="true">↓</span>
          </button>
        </div>
      </li>
    </ol>
    <p
      v-if="allHidden"
      class="row-desc menu-items-empty"
      role="status"
    >
      {{ i18n.t('contextMenuItemsEmpty') }}
    </p>
  </div>
</template>

<style scoped>
.context-menu-items {
  margin-top: 30px;
}

.context-menu-items .eyebrow {
  margin-bottom: 4px;
}

.unavailable-actions {
  margin-top: 10px;
  border-top: 1px solid var(--options-hairline);
}

.menu-item-divider .menu-item-toggle {
  cursor: default;
}

.menu-items-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin: 14px 0 10px;
}

.menu-items-actions {
  display: inline-flex;
  gap: 8px;
}

.icon-button:focus-visible,
.menu-item-toggle input:focus-visible {
  outline: 2px solid var(--options-focus);
  outline-offset: 2px;
}

.menu-items {
  margin: 0;
  padding: 0;
  border-top: 1px solid var(--options-hairline);
  list-style: none;
}

.menu-item {
  position: relative;
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 10px;
  padding: 5px 0;
  border-bottom: 1px solid var(--options-hairline);
  -moz-user-select: none;
  user-select: none;
}

.menu-item:hover {
  background: rgba(255, 255, 255, 0.022);
}

.menu-item-dragging {
  opacity: 0.4;
}

.menu-item.drop-before::before,
.menu-item.drop-after::after {
  position: absolute;
  right: 0;
  left: 0;
  height: 2px;
  background: var(--button-active-background);
  content: '';
  pointer-events: none;
}

.menu-item.drop-before::before {
  top: -1.5px;
}

.menu-item.drop-after::after {
  bottom: -1.5px;
}

.drag-handle {
  width: 10px;
  height: 16px;
  margin-left: 4px;
  background-image: radial-gradient(
    circle,
    var(--options-text-faint) 1.2px,
    transparent 1.4px
  );
  background-size: 5px 5px;
  cursor: grab;
}

.menu-item-toggle {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  color: var(--text-color-primary);
  font-size: 0.875rem;
  cursor: pointer;
}

.menu-item-toggle input {
  flex: 0 0 auto;
  margin: 0;
  accent-color: var(--button-active-background);
  cursor: pointer;
}

.divider-label {
  color: var(--options-text-muted);
  font-size: 0.8125rem;
}

.divider-line {
  flex: 1 1 auto;
  border-top: 1px solid var(--options-hairline-strong);
}

.icon-button.remove-divider {
  width: 24px;
  font-size: 1rem;
}

.menu-item-hidden .menu-item-toggle span {
  color: var(--options-text-faint);
}

.menu-item-move {
  display: inline-flex;
  gap: 2px;
}

.icon-button {
  width: 26px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--options-text-muted);
  font: inherit;
  font-size: 0.875rem;
  line-height: 1;
  cursor: pointer;
}

.icon-button:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.06);
  color: var(--header-text-color);
}

.icon-button:disabled {
  opacity: 0.3;
}

.menu-items-empty {
  margin-top: 8px;
}
</style>
