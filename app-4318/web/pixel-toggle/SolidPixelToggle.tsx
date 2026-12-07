/** @jsxImportSource solid-js */
import { createEffect, onMount, onCleanup } from 'solid-js';
import { createMotionRuntime } from './motion-runtime';
import type { PixelToggleOptions } from './PixelToggleEngine.js';
export function PixelToggle(props: PixelToggleOptions) {
  let host!: HTMLDivElement;
  const runtime = createMotionRuntime();
  createEffect(() => runtime.update({ checked: props.checked, height: props.height,
    sound: props.sound, reducedMotion: props.reducedMotion, onCheckedChange: props.onCheckedChange }));
  onMount(() => runtime.mount(host));
  onCleanup(() => runtime.destroy());
  return <div ref={host} style={{ 'min-width': '0' }} />;
}
