<script lang="ts" setup>
import { i18n } from '@/services/i18n'
import ToggleButton from '@/components/ToggleButton.vue'
import { Settings } from '@/services/settings'
import { OPTIONS } from '@/types/settings'
import { computed } from 'vue'

const formatHasHierarchy = computed(() =>
  ['markdown', 'html'].includes(Settings.values.systemClipboardFormat),
)

/** Turning on a setting that needs clipboard access asks for it first. */
async function onClipboardAccessUpdate(
  setting: 'copyToSystemClipboard' | 'pasteFromSystemClipboard',
  permission: 'clipboardWrite' | 'clipboardRead',
  value: string | number | boolean,
) {
  if (value === true) {
    // Firefox only allows permissions.request() from the click itself, so it
    // comes before anything else is awaited.
    const granted = await browser.permissions.request({
      permissions: [permission],
    })
    if (!granted) Settings.values[setting] = false
  }
  await Settings.saveSettingsToStorage()
}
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
        <ToggleButton
          :label="i18n.t('pasteLinksFromTheSystemClipboard')"
          :description="i18n.t('pasteAddsLinksCopiedInOtherApps')"
          v-model="Settings.values.pasteFromSystemClipboard"
          :options="OPTIONS.boolean"
          @update="
            onClipboardAccessUpdate(
              'pasteFromSystemClipboard',
              'clipboardRead',
              $event,
            )
          "
        />
        <ToggleButton
          :label="i18n.t('alsoCopyToTheSystemClipboard')"
          :description="i18n.t('letsYouPasteCutOrCopiedItemsIntoOtherApps')"
          v-model="Settings.values.copyToSystemClipboard"
          :options="OPTIONS.boolean"
          @update="
            onClipboardAccessUpdate(
              'copyToSystemClipboard',
              'clipboardWrite',
              $event,
            )
          "
        />
        <ToggleButton
          :label="i18n.t('systemClipboardFormat')"
          :description="i18n.t('alsoUsedByCopyAllUrls')"
          v-model="Settings.values.systemClipboardFormat"
          :options="OPTIONS.systemClipboardFormat"
          @update="Settings.saveSettingsToStorage()"
        />
      </div>
    </div>
    <div
      class="dependents"
      :data-disabled="!formatHasHierarchy"
      :inert="!formatHasHierarchy"
    >
      <ToggleButton
        :label="i18n.t('indentToShowTheHierarchy')"
        :description="i18n.t('markdownAndHtmlOnly')"
        v-model="Settings.values.systemClipboardKeepHierarchy"
        :disabled="!formatHasHierarchy"
        :options="OPTIONS.boolean"
        @update="Settings.saveSettingsToStorage()"
      />
    </div>
  </section>
</template>
