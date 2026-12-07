<script lang="ts">
  import { onMount } from 'svelte';
  import { createMotionRuntime } from './motion-runtime';
  export let checked: boolean | undefined = undefined;
  export let height: number | undefined = undefined;
  export let sound = true;
  export let reducedMotion: boolean | undefined = undefined;
  export let onCheckedChange: ((checked: boolean) => void) | undefined = undefined;
  let host: HTMLDivElement;
  const runtime = createMotionRuntime();
  $: runtime.update({ checked, height, sound, reducedMotion, onCheckedChange });
  onMount(() => { runtime.mount(host); return () => runtime.destroy(); });
</script>
<div bind:this={host} style="min-width:0"></div>
