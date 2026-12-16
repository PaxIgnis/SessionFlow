<script lang="ts" setup>
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { i18n } from '@/services/i18n'
import { createTabGroup } from '@/services/foreground-messages'
import {
  TAB_GROUP_COLOR_CODES,
  TAB_GROUP_COLORS,
} from '@/defaults/tab-group-colors'
import type { TabGroupColor } from '@/types/session-tree'

const props = defineProps<{ tabUids: UID[] }>()
const emit = defineEmits<{ close: [] }>()
const title = ref('')
const color = ref<TabGroupColor>('blue')
const pending = ref(false)
const error = ref('')
const dialog = ref<HTMLElement | null>(null)
const titleInput = ref<HTMLInputElement | null>(null)
let previouslyFocused: HTMLElement | null = null

function colorLabel(value: TabGroupColor): string {
  const key =
    `tabGroupColor${value[0].toUpperCase()}${value.slice(1)}` as Parameters<
      typeof i18n.t
    >[0]
  return i18n.t(key) || value
}

async function submit() {
  if (pending.value) return
  error.value = ''
  pending.value = true
  try {
    await createTabGroup(props.tabUids, {
      title: title.value.trim(),
      color: color.value,
    })
    emit('close')
  } catch {
    error.value = i18n.t('tabGroupCreateFailed')
  } finally {
    pending.value = false
  }
}

function handleKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.preventDefault()
    if (!pending.value) emit('close')
  } else if (event.key === 'Tab') {
    const focusable = [
      ...(dialog.value?.querySelectorAll<HTMLElement>(
        'input:not(:disabled), button:not(:disabled)',
      ) ?? []),
    ]
    const first = focusable[0]
    const last = focusable.at(-1)
    if (!first) {
      event.preventDefault()
      dialog.value?.focus()
    } else if (event.shiftKey && document.activeElement === first) {
      event.preventDefault()
      last?.focus()
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault()
      first.focus()
    }
  }
}

onMounted(async () => {
  previouslyFocused =
    document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null
  await nextTick()
  setTimeout(() => titleInput.value?.focus(), 0)
})
onBeforeUnmount(() => {
  void nextTick(() => previouslyFocused?.focus())
})
</script>

<template>
  <div class="create-tab-group-backdrop">
    <form
      ref="dialog"
      class="create-tab-group-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="create-tab-group-title"
      tabindex="-1"
      :aria-busy="pending"
      @submit.prevent="submit"
      @keydown.stop="handleKeydown"
    >
      <h2 id="create-tab-group-title">{{ i18n.t('newTabGroup') }}</h2>
      <label for="tab-group-name">{{ i18n.t('tabGroupName') }}</label>
      <input
        id="tab-group-name"
        ref="titleInput"
        v-model="title"
        :disabled="pending"
        autocomplete="off"
        :aria-invalid="!!error"
        :aria-describedby="error ? 'tab-group-create-error' : undefined"
      />
      <fieldset :disabled="pending">
        <legend>{{ i18n.t('tabGroupColor') }}</legend>
        <div class="tab-group-choices">
          <label
            v-for="choice in TAB_GROUP_COLORS"
            :key="choice"
            class="tab-group-choice"
            :class="{ selected: color === choice }"
            :title="colorLabel(choice)"
          >
            <input
              v-model="color"
              type="radio"
              name="tab-group-color"
              :value="choice"
              :aria-label="colorLabel(choice)"
            />
            <span
              class="color-swatch"
              :style="{ background: TAB_GROUP_COLOR_CODES[choice] }"
              aria-hidden="true"
            ></span>
          </label>
        </div>
      </fieldset>
      <p
        v-if="error"
        id="tab-group-create-error"
        role="alert"
      >
        {{ error }}
      </p>
      <div class="create-tab-group-actions">
        <button
          type="button"
          :disabled="pending"
          @click="emit('close')"
        >
          {{ i18n.t('cancel') }}
        </button>
        <button
          type="submit"
          :disabled="pending"
        >
          {{ i18n.t('createTabGroup') }}
        </button>
      </div>
    </form>
  </div>
</template>

<style scoped>
.create-tab-group-backdrop {
  align-items: center;
  background: rgba(0, 0, 0, 0.42);
  display: flex;
  inset: 0;
  justify-content: center;
  padding: 16px;
  position: fixed;
  z-index: 100;
}
.create-tab-group-modal {
  background: var(--background-color-primary);
  border: 1px solid var(--nav-panel-border-color);
  border-radius: 8px;
  color: var(--text-color-primary);
  max-height: calc(100vh - 32px);
  max-width: 440px;
  overflow-y: auto;
  padding: 18px;
  width: 100%;
}
h2 {
  margin: 0 0 18px;
}
#tab-group-name {
  box-sizing: border-box;
  display: block;
  margin: 6px 0 18px;
  width: 100%;
}
fieldset {
  border: 0;
  margin: 0 0 18px;
  padding: 0;
}
legend {
  margin-bottom: 8px;
}
.tab-group-choices {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.tab-group-choice {
  align-items: center;
  border: 2px solid transparent;
  border-radius: 5px;
  cursor: pointer;
  display: flex;
  height: 34px;
  justify-content: center;
  position: relative;
  width: 34px;
}
.tab-group-choice.selected {
  border-color: var(--text-color-primary);
}
.tab-group-choice:has(input:focus-visible) {
  outline: 2px solid var(--text-color-primary);
  outline-offset: 2px;
}
.tab-group-choice input {
  height: 100%;
  inset: 0;
  margin: 0;
  opacity: 0;
  position: absolute;
  width: 100%;
}
.color-swatch {
  border-radius: 50%;
  height: 22px;
  width: 22px;
}
.create-tab-group-actions {
  display: flex;
  gap: 8px;
  justify-content: flex-end;
}
#tab-group-create-error {
  color: var(--text-color-primary);
}
</style>
