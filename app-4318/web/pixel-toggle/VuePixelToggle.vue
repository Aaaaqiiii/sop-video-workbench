<script setup lang="ts">
import { onMounted, onBeforeUnmount, ref, watchEffect } from 'vue';
import { createMotionRuntime } from './motion-runtime';
import type { PixelToggleOptions } from './PixelToggleEngine.js';
const props = withDefaults(defineProps<PixelToggleOptions>(), {
  checked: undefined, reducedMotion: undefined, sound: true
});
const host = ref<HTMLElement>();
const runtime = createMotionRuntime();
watchEffect(() => runtime.update({ ...props }));
onMounted(() => { if (host.value) runtime.mount(host.value); });
onBeforeUnmount(() => runtime.destroy());
</script>
<template><div ref="host" style="min-width:0"></div></template>
