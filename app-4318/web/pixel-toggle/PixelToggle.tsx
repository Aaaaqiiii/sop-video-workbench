import * as React from 'react';
import { createMotionRuntime } from './motion-runtime';
import type { PixelToggleOptions } from './PixelToggleEngine.js';

export function PixelToggle(props: PixelToggleOptions) {
  const host = React.useRef<HTMLDivElement>(null);
  const [runtime] = React.useState(() => createMotionRuntime(props));
  React.useEffect(() => {
    if (host.current) runtime.mount(host.current);
    return () => runtime.destroy();
  }, [runtime]);
  React.useEffect(() => runtime.update({
    checked: props.checked, height: props.height, sound: props.sound,
    reducedMotion: props.reducedMotion, onCheckedChange: props.onCheckedChange
  }), [runtime, props.checked, props.height, props.sound, props.reducedMotion, props.onCheckedChange]);
  return <div ref={host} style={{ minWidth: 0 }} />;
}
