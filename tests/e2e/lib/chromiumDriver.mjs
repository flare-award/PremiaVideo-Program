/**
 * Драйвер тестового стенда на headless Chromium (@sparticuz/chromium + puppeteer-core).
 * Основной процесс заменяет FakeMain, окна — вкладки браузера.
 */

import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import chromium from '@sparticuz/chromium';
import puppeteer from 'puppeteer-core';
import { BRIDGE_SCRIPT, FakeMain } from './fakeMain.mjs';
import { startServer } from './server.mjs';

const require = createRequire(import.meta.url);
const { isAllowedMediaPath } = require(path.resolve(process.cwd(), 'out/main/core/mediaFiles.js'));

export class ChromiumDriver {
  kind = 'chromium';
  controlPage = null;
  playerPage = null;
  playerOpening = null;
  consoleMuted = false;
  fake = null;
  browser = null;
  server = null;

  async launch({ userDataDir, dialogScript, controlViewport, recorderScript }) {
    this.recorderScript = recorderScript;
    if (process.platform !== 'linux') throw new Error('Драйвер Chromium предназначен для Linux');
    const libPath = path.join(os.tmpdir(), 'al2023', 'lib');
    process.env.AWS_LAMBDA_JS_RUNTIME ??= 'nodejs22.x';
    const executablePath = await chromium.executablePath();
    const args = chromium.args.filter((a) => a !== '--disable-web-security' && a !== '--allow-running-insecure-content');
    this.browser = await puppeteer.launch({
      executablePath,
      headless: true,
      args: [
        ...args,
        '--autoplay-policy=no-user-gesture-required',
        '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding',
        '--disable-backgrounding-occluded-windows',
        '--force-device-scale-factor=1',
      ],
      env: {
        ...process.env,
        LD_LIBRARY_PATH: [libPath, process.env.LD_LIBRARY_PATH].filter(Boolean).join(':'),
        FONTCONFIG_PATH: path.join(os.tmpdir(), 'fonts'),
      },
      defaultViewport: controlViewport ?? { width: 1600, height: 1000 },
      protocolTimeout: 900000,
    });

    this.fake = new FakeMain({ userDataDir, dialogScript });
    this.server = await startServer({ isAllowedMedia: (p) => isAllowedMediaPath(this.fake.project, p) });
    this.fake.openPlayerHandler = () => {
      void this.openPlayer(this.recorderScript);
    };
    this.fake.closePlayerHandler = () => {
      void this.closePlayer();
    };
    // Как и настоящее приложение: при наличии видео и настройки «открывать плеер
    // при запуске» окно плеера открывается без участия пульта.
    if (this.fake.project.video && this.fake.project.settings.openPlayerOnStart) {
      this.fake.openPlayerAtStartup();
    }
  }

  async openControl() {
    if (this.controlPage) return this.controlPage;
    const page = await this.openPage('control', `${this.server.base}/control/index.html`, this.recorderScript);
    this.controlPage = page;
    return page;
  }

  async openPlayer(recorderScript) {
    if (this.playerPage) return this.playerPage;
    // Повторный вызов, пока окно ещё открывается, не должен создавать вторую вкладку.
    this.playerOpening ??= (async () => {
      const page = await this.openPage('player', `${this.server.base}/player/index.html`, recorderScript ?? this.recorderScript);
      await page.setViewport({ width: 1280, height: 720 });
      this.playerPage = page;
      page.on('close', () => {
        if (this.playerPage === page) this.playerPage = null;
      });
      return page;
    })();
    try {
      return await this.playerOpening;
    } finally {
      this.playerOpening = null;
    }
  }

  async closePlayer() {
    const page = this.playerPage;
    if (!page) return;
    this.playerPage = null;
    await page.close();
  }

  async openPage(role, url, recorderScript) {
    const page = await this.browser.newPage();
    await page.evaluateOnNewDocument(BRIDGE_SCRIPT);
    if (recorderScript) await page.evaluateOnNewDocument(recorderScript);
    await this.fake.attach(role, page);
    page.on('pageerror', (e) => console.error(`[${role}] pageerror: ${e.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error' && !this.consoleMuted) console.error(`[${role}] console.error: ${msg.text()}`);
    });
    await page.goto(url, { waitUntil: 'load', timeout: 60000 });
    return page;
  }

  async close() {
    try {
      await this.browser?.close();
    } catch {
      // ignore
    }
    try {
      await this.server?.close();
    } catch {
      // ignore
    }
    this.browser = null;
    this.server = null;
    this.fake = null;
    this.controlPage = null;
    this.playerPage = null;
  }
}
