import { createPixelToggle } from './PixelToggleEngine.js';
import type { PixelToggleInstance, PixelToggleOptions } from './PixelToggleEngine.js';

// Framework renders update options without remounting GPU, particles or pointer handlers.
export function createMotionRuntime(initial: PixelToggleOptions = {}) {
  let instance: PixelToggleInstance | undefined;
  let previous = { ...initial };
  return {
    mount(host: HTMLElement) {
      instance?.destroy();
      instance = createPixelToggle(host, previous);
    },
    update(next: PixelToggleOptions) {
      const patch = { ...next };
      if (next.checked === previous.checked) delete patch.checked;
      previous = { ...next };
      instance?.update(patch);
    },
    destroy() {
      instance?.destroy();
      instance = undefined;
    }
  };
}
