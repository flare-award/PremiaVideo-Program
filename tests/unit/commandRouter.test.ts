import { describe, expect, it, vi } from 'vitest';
import { CommandRouter } from '../../src/main/core/commandRouter';
import type { CommandResult, PlayerCommand } from '../../src/shared/types';

const cmd = (type: PlayerCommand['type']): PlayerCommand => ({ type }) as PlayerCommand;
const ok: CommandResult = { ok: true };

describe('CommandRouter', () => {
  it('доставляет команду в плеер и возвращает результат по идентификатору', async () => {
    const deliver = vi.fn(() => true);
    const router = new CommandRouter(deliver);
    const pending = router.send(cmd('play'));
    expect(deliver).toHaveBeenCalledTimes(1);
    const [id, sent] = deliver.mock.calls[0] as unknown as [number, PlayerCommand];
    expect(sent).toEqual({ type: 'play' });
    router.complete(id, ok);
    await expect(pending).resolves.toEqual(ok);
  });

  it('выдаёт разные идентификаторы разным командам', () => {
    const ids: number[] = [];
    const router = new CommandRouter((id) => {
      ids.push(id);
      return true;
    });
    void router.send(cmd('play'));
    void router.send(cmd('pause'));
    expect(ids[1]).toBe(ids[0] + 1);
  });

  it('возвращает ошибку, если плеер не ответил вовремя', async () => {
    const router = new CommandRouter(() => true, 20);
    await expect(router.send(cmd('play'))).resolves.toEqual({ ok: false, error: 'Плеер не отвечает на команду' });
  });

  it('возвращает ошибку, если окно плеера закрыто', async () => {
    const router = new CommandRouter(() => false);
    await expect(router.send(cmd('play'))).resolves.toEqual({ ok: false, error: 'Окно плеера закрыто' });
  });

  it('не зависает, если доставка выбросила исключение', async () => {
    const router = new CommandRouter(() => {
      throw new Error('сбой IPC');
    });
    await expect(router.send(cmd('play'))).resolves.toEqual({ ok: false, error: 'Окно плеера закрыто' });
  });

  it('cancelAll завершает все ожидающие команды', async () => {
    const router = new CommandRouter(() => true, 10_000);
    const a = router.send(cmd('play'));
    const b = router.send(cmd('pause'));
    router.cancelAll('Плеер закрыт');
    await expect(a).resolves.toEqual({ ok: false, error: 'Плеер закрыт' });
    await expect(b).resolves.toEqual({ ok: false, error: 'Плеер закрыт' });
  });

  it('игнорирует ответы для неизвестных и уже завершённых команд', async () => {
    const router = new CommandRouter(() => true, 10_000);
    const pending = router.send(cmd('play'));
    const [id] = [1];
    router.complete(id + 100, ok);
    router.complete(id, { ok: false, error: 'отказ' });
    router.complete(id, ok);
    await expect(pending).resolves.toEqual({ ok: false, error: 'отказ' });
  });

  it('после таймаута ответ плеера не вызывает ошибку', async () => {
    const router = new CommandRouter(() => true, 10);
    const pending = router.send(cmd('play'));
    await expect(pending).resolves.toEqual({ ok: false, error: 'Плеер не отвечает на команду' });
    expect(() => router.complete(1, ok)).not.toThrow();
  });
});
