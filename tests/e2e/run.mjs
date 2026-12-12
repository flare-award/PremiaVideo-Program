#!/usr/bin/env node
/**
 * Автоматические сквозные проверки FLARE Player на реальном видео и музыке.
 *
 *   npm run test:e2e                 — стенд на headless Chromium (основной процесс подменён)
 *   npm run test:e2e:electron        — настоящее приложение Electron (нужен установленный Electron)
 *   node tests/e2e/run.mjs --only=smoke,first-pause
 *   node tests/e2e/run.mjs --skip=long-video
 */

import fs from 'node:fs';
import path from 'node:path';
import { ChromiumDriver } from './lib/chromiumDriver.mjs';
import { ElectronDriver } from './lib/electronDriver.mjs';
import { ensureMedia } from './lib/media.mjs';
import { Checks, makeProject } from './lib/util.mjs';
import { scenarios } from './scenarios/index.mjs';

const args = new Map();
for (const a of process.argv.slice(2)) {
  const m = /^--([^=]+)(?:=(.*))?$/.exec(a);
  if (m) args.set(m[1], m[2] ?? '1');
}
const driverKind = args.get('driver') ?? 'chromium';
const only = args.get('only') ? args.get('only').split(',') : null;
const skip = args.get('skip') ? args.get('skip').split(',') : [];
const verbose = args.has('verbose');

if (!fs.existsSync(path.resolve(process.cwd(), 'out/main/index.js'))) {
  console.error('Не найдена сборка (out/). Сначала выполните: npm run build');
  process.exit(2);
}

const GREEN = '\u001b[32m';
const RED = '\u001b[31m';
const YELLOW = '\u001b[33m';
const DIM = '\u001b[2m';
const RESET = '\u001b[0m';
const mark = (ok) => (ok ? `${GREEN}✓${RESET}` : `${RED}✗${RESET}`);

console.log('Подготовка тестовых медиафайлов…');
const media = await ensureMedia({ long: !args.has('no-long') });
const ctx = {
  media,
  driverKind,
  makeProject,
  makeDriver: () => (driverKind === 'electron' ? new ElectronDriver() : new ChromiumDriver()),
};

const selected = scenarios.filter((sc) => (!only || only.includes(sc.id)) && !skip.includes(sc.id));
const results = [];
const startedAll = Date.now();

for (const sc of selected) {
  const { id, title } = sc;
  process.stdout.write(`\n▶ ${title} ${DIM}[${id}]${RESET}\n`);
  const t0 = Date.now();
  let checks;
  try {
    checks = await sc.run(ctx);
  } catch (e) {
    checks = new Checks(id, title);
    let message = e instanceof Error ? `${e.message}\n${e.stack ?? ''}` : String(e);
    // Журнал команд и событий плеера помогает понять, на каком шаге сценарий разошёлся с ожиданиями.
    try {
      const log = (await ctx.lastSession?.debug())?.commands ?? [];
      if (log.length) {
        message += `\nЖурнал плеера: ${log.map((x) => `${x.type}[${x.before}→${x.after} @${x.pos}${x.note ? ` ${x.note}` : ''}]`).join(' ')}`;
      }
    } catch {
      /* плеер уже закрыт */
    }
    checks.ok(false, 'сценарий завершился ошибкой', message);
  }
  const seconds = (Date.now() - t0) / 1000;
  for (const item of checks.items) {
    if (item.info && !verbose) {
      console.log(`  ${DIM}• ${item.title}: ${item.detail}${RESET}`);
      continue;
    }
    console.log(`  ${mark(item.pass)} ${item.title}${item.detail ? ` ${DIM}— ${item.detail}${RESET}` : ''}`);
  }
  const failed = checks.failed;
  console.log(`  ${failed.length ? RED : GREEN}${failed.length ? `Провалено проверок: ${failed.length} из ${checks.items.length}` : `Все проверки пройдены (${checks.items.filter((i) => !i.info).length})`}${RESET} ${DIM}за ${seconds.toFixed(1)} с${RESET}`);
  results.push({ id, title, seconds, items: checks.items, failed: failed.length });
}

const totalFailed = results.reduce((n, r) => n + r.failed, 0);
const totalChecks = results.reduce((n, r) => n + r.items.filter((i) => !i.info).length, 0);
console.log(`\n${'─'.repeat(70)}`);
for (const r of results) {
  console.log(`${mark(r.failed === 0)} ${r.title} ${DIM}(${r.seconds.toFixed(1)} с)${RESET}`);
}
console.log(`\nДрайвер: ${driverKind}. Сценариев: ${results.length}. Проверок: ${totalChecks}. Провалено: ${totalFailed}. Время: ${((Date.now() - startedAll) / 1000).toFixed(1)} с.`);
if (totalFailed > 0) console.log(`${YELLOW}Есть неуспешные проверки.${RESET}`);

const reportDir = path.resolve(process.cwd(), '.test-artifacts');
fs.mkdirSync(reportDir, { recursive: true });
fs.writeFileSync(
  path.join(reportDir, `e2e-report-${driverKind}.json`),
  JSON.stringify({ driver: driverKind, date: new Date().toISOString(), results }, null, 2),
  'utf8',
);
process.exit(totalFailed > 0 ? 1 : 0);
