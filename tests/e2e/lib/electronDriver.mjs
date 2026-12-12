/**
 * Драйвер для проверки настоящего приложения Electron (Windows 10/11).
 * Использует playwright-core (_electron): окна — настоящие BrowserWindow.
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright-core';

const require = createRequire(import.meta.url);

const isPlayer = (page) => page.url().includes('player');
const isControl = (page) => page.url().includes('control');

export class ElectronDriver {
  kind = 'electron';
  controlPage = null;
  playerPage = null;
  fake = null;
  app = null;

  async launch({ userDataDir, dialogScript, recorderScript }) {
    const electronPath = require('electron');
    if (typeof electronPath !== 'string') throw new Error('Electron не установлен: не найден исполняемый файл');
    const scriptFile = path.join(userDataDir, 'dialogs.json');
    fs.writeFileSync(scriptFile, JSON.stringify(dialogScript ?? {}, null, 2), 'utf8');

    this.app = await electron.launch({
      executablePath: electronPath,
      args: [`--user-data-dir=${userDataDir}`, process.cwd()],
      cwd: process.cwd(),
      env: { ...process.env, FLARE_E2E_DIALOGS: scriptFile },
      timeout: 120000,
    });
    const proc = this.app.process();
    proc.stderr?.on('data', (d) => {
      const text = d.toString();
      if (/^\[.*\] \[(ERROR|WARN)\]/.test(text) || text.includes('pageerror')) process.stderr.write(`[electron] ${text}`);
    });
    this.app.context().on('page', (page) => {
      page.on('pageerror', (e) => console.error(`[electron page] pageerror: ${e.message}`));
    });
    if (recorderScript) await this.app.context().addInitScript(recorderScript);

    this.controlPage = await this.app.firstWindow({ timeout: 60000 });
    this.playerPage = this.app.windows().find(isPlayer) ?? null;
    this.app.on('window', (page) => {
      if (isPlayer(page)) this.playerPage = page;
      if (isControl(page)) this.controlPage = page;
    });
  }

  async openControl() {
    this.controlPage = this.app.windows().find(isControl) ?? (await this.app.firstWindow());
    return this.controlPage;
  }

  async openPlayer() {
    if (this.playerPage) return this.playerPage;
    const existing = this.app.windows().find(isPlayer);
    if (existing) {
      this.playerPage = existing;
      return existing;
    }
    await this.app.waitForEvent('window', isPlayer, { timeout: 30000 });
    this.playerPage = this.app.windows().find(isPlayer) ?? null;
    return this.playerPage;
  }

  async closePlayer() {
    await this.app.evaluate(({ BrowserWindow }) => {
      for (const w of BrowserWindow.getAllWindows()) {
        if (w.webContents.getURL().includes('player')) w.close();
      }
    });
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline && this.app.windows().some(isPlayer)) {
      await new Promise((r) => setTimeout(r, 100));
    }
    this.playerPage = null;
  }

  async close() {
    try {
      await this.app?.close();
    } catch {
      // ignore
    }
    this.app = null;
    this.controlPage = null;
    this.playerPage = null;
  }
}
