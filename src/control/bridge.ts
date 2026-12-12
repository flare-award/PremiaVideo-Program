/**
 * Мост к основному процессу: window.flare предоставляется preload-скриптом.
 */

import type { FlareBridge } from '../shared/ipc';

export const bridge: FlareBridge = window.flare;

export function reportError(scope: string, e: unknown): void {
  const message = e instanceof Error ? e.message : String(e);
  try {
    bridge.log('error', `[${scope}] ${message}`, e instanceof Error ? e.stack : undefined);
  } catch {
    // Журнал не должен ломать интерфейс.
  }
}

export function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
