<script setup lang="ts">
import { i18n } from '@/services/i18n'
defineProps<{ searchOpen?: boolean }>()
defineEmits<{
  addNote: []
  addSeparator: []
  newWindow: []
  newTab: []
  search: []
  openSettings: []
}>()
</script>

<template>
  <nav
    class="session-tree-toolbar"
    :aria-label="i18n.t('treeActions')"
    @click.stop
  >
    <button
      class="toolbar-button"
      type="button"
      :aria-label="i18n.t('newTab')"
      :title="i18n.t('newTab')"
      @click="$emit('newTab')"
    >
      <svg
        viewBox="0 0 24 24"
        aria-hidden="true"
      >
        <path d="M3.5 7.5h6l1.5 2h9.5v10h-17zM13 13v4M11 15h4" />
      </svg>
    </button>
    <button
      class="toolbar-button"
      type="button"
      :aria-label="i18n.t('newWindow')"
      :title="i18n.t('newWindow')"
      @click="$emit('newWindow')"
    >
      <svg
        viewBox="0 0 24 24"
        aria-hidden="true"
      >
        <rect
          x="3.5"
          y="4.5"
          width="17"
          height="15"
          rx="1"
        />
        <path d="M3.5 8.5h17M12 11.5v5M9.5 14h5" />
      </svg>
    </button>
    <button
      class="toolbar-button"
      type="button"
      :aria-label="i18n.t('addNote')"
      :title="i18n.t('addNote')"
      @click="$emit('addNote')"
    >
      <svg
        viewBox="0 0 24 24"
        aria-hidden="true"
      >
        <path d="M5 3.5h9l4 4V20.5H5z" />
        <path d="M14 3.5v4h4M8 14h6M11 11v6" />
      </svg>
    </button>
    <button
      class="toolbar-button"
      type="button"
      :aria-label="i18n.t('addSeparator')"
      :title="i18n.t('addSeparator')"
      @click="$emit('addSeparator')"
    >
      <svg
        viewBox="0 0 24 24"
        aria-hidden="true"
      >
        <path d="M3 15h18M12 4v7M8.5 7.5h7" />
      </svg>
    </button>

    <span class="toolbar-spacer"></span>

    <button
      class="toolbar-button search-button"
      :class="{ 'search-button-open': searchOpen }"
      type="button"
      :aria-label="i18n.t(searchOpen ? 'closeSearch' : 'searchTree')"
      :title="i18n.t(searchOpen ? 'closeSearch' : 'searchTree')"
      @click="$emit('search')"
    >
      <svg
        viewBox="0 0 24 24"
        aria-hidden="true"
      >
        <circle
          cx="10.5"
          cy="10.5"
          r="6"
        />
        <path d="M15 15l5.5 5.5" />
      </svg>
    </button>
    <button
      class="toolbar-button settings-button"
      type="button"
      :aria-label="i18n.t('settings')"
      :title="i18n.t('settings')"
      @click="$emit('openSettings')"
    >
      <svg
        viewBox="0 0 24 24"
        aria-hidden="true"
      >
        <circle
          cx="12"
          cy="12"
          r="3"
        />
        <path
          d="M19 12a7 7 0 0 0-.1-1.2l2-1.5-2-3.4-2.4 1a8 8 0 0 0-2-1.2L14.2 3h-4.1l-.3 2.7a8 8 0 0 0-2 1.2l-2.4-1-2 3.4 2 1.5a7 7 0 0 0 0 2.4l-2 1.5 2 3.4 2.4-1a8 8 0 0 0 2 1.2l.3 2.7h4.1l.3-2.7a8 8 0 0 0 2-1.2l2.4 1 2-3.4-2-1.5A7 7 0 0 0 19 12z"
        />
      </svg>
    </button>
  </nav>
</template>

<style scoped>
/* Buttons stretched across the full width read as a tab bar. Grouping the
   creative actions left and pushing settings right separates "add something"
   from "configure", and 34px returns eight pixels to the tree. */
.session-tree-toolbar {
  z-index: 30;
  display: flex;
  flex: 0 0 34px;
  align-items: center;
  gap: 1px;
  width: 100%;
  padding: 0 5px;
  border-top: 1px solid var(--tree-edge);
  background-color: var(--tree-background);
}

.toolbar-button {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 24px;
  min-width: 28px;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: 4px;
  color: var(--list-item-discarded-foreground);
  background: transparent;
  cursor: pointer;
}

/* After .toolbar-button, so its margin reset does not win on source order.
   Holds the settings button clear of the window's resize corner. */
.settings-button {
  margin-inline-end: 10px;
}

.toolbar-spacer {
  flex: 1 1 auto;
  min-width: 0;
}

.toolbar-button:hover {
  color: var(--list-item-active-foreground);
  background-color: var(--list-item-hover-background);
}

.toolbar-button:active {
  background-color: var(--list-item-selected-background);
}

.search-button-open,
.search-button-open:hover {
  color: var(--state-live);
  background-color: var(--list-item-selected-background);
}

.toolbar-button:focus-visible {
  outline: 2px solid var(--state-live);
  outline-offset: -2px;
}

.toolbar-button svg {
  width: 15px;
  height: 15px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.6;
  stroke-linecap: round;
  stroke-linejoin: round;
}
</style>
