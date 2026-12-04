import type { FlareBridge } from './ipc';

declare global {
  interface Window {
    /** API, предоставляемый preload-скриптом. */
    flare: FlareBridge;
  }
}

export {};
