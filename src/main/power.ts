/**
 * Запрет перехода компьютера в спящий режим во время показа.
 * Блокировщики удерживаются, пока видео воспроизводится или активна пауза.
 */

import { powerSaveBlocker } from 'electron';

const TYPES = ['prevent-display-sleep', 'prevent-app-suspension'] as const;

export class PowerGuard {
  private ids: number[] = [];

  get blocked(): boolean {
    return this.ids.length > 0;
  }

  setBlocked(on: boolean): void {
    if (on && this.ids.length === 0) {
      for (const type of TYPES) {
        try {
          this.ids.push(powerSaveBlocker.start(type));
        } catch {
          // ignore
        }
      }
    } else if (!on && this.ids.length > 0) {
      for (const id of this.ids) {
        try {
          powerSaveBlocker.stop(id);
        } catch {
          // ignore
        }
      }
      this.ids = [];
    }
  }
}
