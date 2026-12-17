<script lang="ts" setup>
import { i18n } from '@/services/i18n'
import ToggleButton from '@/components/ToggleButton.vue'
import { Settings } from '@/services/settings'
import { OPTIONS } from '@/types/settings'
</script>

<template>
  <section
    id="settings_clipboard"
    class="content-panel-section section"
  >
    <h2 class="section-title">{{ i18n.t('clipboard') }}</h2>
    <p class="section-intro">
      {{ i18n.t('cutAndCopyMoveOrDuplicateItemsToWherever') }}
    </p>
    <div class="section-body">
      <div class="rows">
        <ToggleButton
          :label="i18n.t('includeChildrenWhenCuttingOrCopying')"
          v-model="Settings.values.clipboardIncludeChildren"
          :options="OPTIONS.clipboardIncludeChildren"
          @update="Settings.saveSettingsToStorage()"
        />
        <ToggleButton
          :label="i18n.t('stateOfPastedCopies')"
          :description="
            i18n.t('aPastedCopyCanStartSavedOrOpenWhereTheOriginalIs')
          "
          v-model="Settings.values.pastedCopyState"
          :options="OPTIONS.pastedCopyState"
          @update="Settings.saveSettingsToStorage()"
        />
        <ToggleButton
          :label="i18n.t('positionOfTabsPastedOntoAWindow')"
          v-model="Settings.values.pasteTabsIntoWindowPosition"
          :options="OPTIONS.pasteTabsIntoWindowPosition"
          @update="Settings.saveSettingsToStorage()"
        />
      </div>
    </div>
  </section>
</template>
