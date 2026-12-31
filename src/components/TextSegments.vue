<script lang="ts" setup>
import type { TextSegment } from '@/services/tree-search-view'

defineProps<{ segments: TextSegment[] }>()
</script>

<template>
  <span
    ><template
      v-for="(segment, index) in segments"
      :key="index"
      ><mark
        v-if="segment.highlighted"
        class="text-segment-match"
        >{{ segment.text }}</mark
      ><template v-else>{{ segment.text }}</template></template
    ></span
  >
</template>

<style scoped>
.text-segment-match {
  background: color-mix(in srgb, var(--state-live) 16%, transparent);
  border-radius: 2px;
  color: var(--state-live);
}
</style>
