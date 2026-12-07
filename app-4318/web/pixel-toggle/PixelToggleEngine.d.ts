export interface PixelToggleOptions {
  /** True selects day. Initial default is night. */
  checked?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  /** Preferred scene height in CSS pixels, default 540. Width shrinks with its container. */
  height?: number;
  sound?: boolean;
  reducedMotion?: boolean;
}
export interface PixelToggleInstance {
  readonly element: HTMLDivElement;
  readonly button: HTMLButtonElement;
  readonly checked: boolean;
  update(options: Partial<PixelToggleOptions>): void;
  destroy(): void;
}
export function createPixelToggle(host: HTMLElement, options?: PixelToggleOptions): PixelToggleInstance;
