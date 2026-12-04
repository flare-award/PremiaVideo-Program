/**
 * Маршрутизация команд пульта в окно плеера: каждая команда получает
 * идентификатор, а результат возвращается по нему. Если плеер закрыт или
 * не отвечает, вызывающий код получает понятную ошибку, а не зависает.
 */

import type { CommandResult, PlayerCommand } from '../../shared/types';

interface Pending {
  resolve: (result: CommandResult) => void;
  timer: NodeJS.Timeout;
}

export class CommandRouter {
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();

  /**
   * @param deliver функция доставки команды в плеер; false — плеер недоступен
   */
  constructor(
    private readonly deliver: (id: number, cmd: PlayerCommand) => boolean,
    private readonly timeoutMs = 15000,
  ) {}

  send(cmd: PlayerCommand): Promise<CommandResult> {
    const id = this.nextId++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve({ ok: false, error: 'Плеер не отвечает на команду' });
      }, this.timeoutMs);
      timer.unref?.();
      this.pending.set(id, { resolve, timer });
      let delivered = false;
      try {
        delivered = this.deliver(id, cmd);
      } catch {
        delivered = false;
      }
      if (!delivered) {
        clearTimeout(timer);
        this.pending.delete(id);
        resolve({ ok: false, error: 'Окно плеера закрыто' });
      }
    });
  }

  complete(id: number, result: CommandResult): void {
    const p = this.pending.get(id);
    if (!p) return;
    clearTimeout(p.timer);
    this.pending.delete(id);
    p.resolve(result);
  }

  /** Отменяет все ожидающие команды (например, при закрытии окна плеера). */
  cancelAll(error: string): void {
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      this.pending.delete(id);
      p.resolve({ ok: false, error });
    }
  }
}
