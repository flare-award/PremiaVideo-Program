/**
 * Журнал работы приложения (для разбора нештатных ситуаций на церемонии).
 * Пишется в userData/logs/flare-player.log с ограничением размера.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { LogLevel } from '../shared/ipc';

const MAX_SIZE = 5 * 1024 * 1024;
const KEEP = 3;

function safeJson(value: unknown): string {
  try {
    if (value instanceof Error) return JSON.stringify({ name: value.name, message: value.message, stack: value.stack });
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export class Logger {
  private readonly file: string;
  private writes = 0;

  constructor(private readonly dir: string) {
    fs.mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, 'flare-player.log');
  }

  get directory(): string {
    return this.dir;
  }

  write(level: LogLevel, scope: string, message: string, meta?: unknown): void {
    try {
      const suffix = meta === undefined ? '' : ` ${safeJson(meta)}`;
      fs.appendFileSync(this.file, `${new Date().toISOString()} [${level.toUpperCase()}] [${scope}] ${message}${suffix}\n`, 'utf8');
      if (++this.writes % 200 === 0) this.rotate();
    } catch {
      // Журнал не должен влиять на работу приложения.
    }
  }

  private rotate(): void {
    try {
      const st = fs.statSync(this.file);
      if (st.size < MAX_SIZE) return;
      for (let i = KEEP - 1; i >= 1; i--) {
        const from = `${this.file}.${i}`;
        if (fs.existsSync(from)) fs.renameSync(from, `${this.file}.${i + 1}`);
      }
      fs.renameSync(this.file, `${this.file}.1`);
    } catch {
      // ignore
    }
  }
}
