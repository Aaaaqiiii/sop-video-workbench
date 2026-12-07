/** @jsxImportSource preact */
import { h } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import { createMotionRuntime } from './motion-runtime';
import type { PixelToggleOptions } from './PixelToggleEngine.js';
export function PixelToggle(props: PixelToggleOptions) {
  const host = useRef<HTMLDivElement>(null);
  const runtime = useRef<ReturnType<typeof createMotionRuntime> | null>(null);
  if (!runtime.current) runtime.current = createMotionRuntime(props);
  const control = runtime.current;
  useEffect(() => { if (host.current) control.mount(host.current); return () => control.destroy(); }, [control]);
  useEffect(() => control.update({ checked: props.checked, height: props.height,
    sound: props.sound, reducedMotion: props.reducedMotion, onCheckedChange: props.onCheckedChange }),
    [control, props.checked, props.height, props.sound, props.reducedMotion, props.onCheckedChange]);
  return h('div', { ref: host, style: { minWidth: 0 } });
}
