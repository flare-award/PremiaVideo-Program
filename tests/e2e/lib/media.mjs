/**
 * Генерация тестовых медиафайлов для автоматических проверок.
 *
 * Видео содержит двоичную полосу с номером кадра (16 блоков в левом верхнем углу)
 * и крупный таймкод — по ним тесты определяют, какой именно кадр находится на экране.
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ffmpegPath = require('@ffmpeg-installer/ffmpeg').path;

export const MEDIA_DIR = path.resolve(process.cwd(), 'tests/e2e/.media');
/** Частота кадров часового ролика (15 кадр/с: номер кадра помещается в 16-битную полосу). */
export const LONG_FPS = 15;
/** Число кадров в одном сегменте часового ролика (полоса хранит номер кадра внутри сегмента). */
export const LONG_SEGMENT_FRAMES = 60 * LONG_FPS;

const SRC_W = 320;
const SRC_H = 180;
export const STRIP = { blocks: 16, x: 8, y: 8, size: 8, gap: 10 };

const FONT = {
  0: ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  1: ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  2: ['01110', '10001', '00001', '00010', '00100', '01000', '11111'],
  3: ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  4: ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  5: ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  6: ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
  7: ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  8: ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  9: ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
  ':': ['00000', '00100', '00100', '00000', '00100', '00100', '00000'],
};

function setPixel(buf, x, y, r, g, b) {
  if (x < 0 || y < 0 || x >= SRC_W || y >= SRC_H) return;
  const i = (y * SRC_W + x) * 4;
  buf[i] = r;
  buf[i + 1] = g;
  buf[i + 2] = b;
  buf[i + 3] = 255;
}

function fillRect(buf, x0, y0, w, h, r, g, b) {
  for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) setPixel(buf, x, y, r, g, b);
}

function drawText(buf, text, x0, y0, scale, r, g, b) {
  let cx = x0;
  for (const ch of text) {
    const glyph = FONT[ch];
    if (glyph) {
      for (let row = 0; row < 7; row++) {
        for (let col = 0; col < 5; col++) {
          if (glyph[row][col] === '1') fillRect(buf, cx + col * scale, y0 + row * scale, scale, scale, r, g, b);
        }
      }
    }
    cx += 6 * scale;
  }
}

export function renderFrame(frame, fps) {
  const buf = new Uint8Array(SRC_W * SRC_H * 4);
  // Фон меняется со временем, чтобы кадры отличались друг от друга.
  const r = (frame * 2) % 200;
  const g = 30 + ((frame * 5) % 60);
  const b = 70 + ((frame * 3) % 90);
  for (let y = 0; y < SRC_H; y++) {
    for (let x = 0; x < SRC_W; x++) {
      const i = (y * SRC_W + x) * 4;
      buf[i] = Math.min(255, r + ((x * 40) / SRC_W) | 0);
      buf[i + 1] = g;
      buf[i + 2] = Math.min(255, b + ((y * 40) / SRC_H) | 0);
      buf[i + 3] = 255;
    }
  }
  // Движущийся квадрат.
  const sx = (frame * 3) % (SRC_W + 40) - 20;
  fillRect(buf, sx, 120, 20, 20, 255, 200, 0);

  // Двоичная полоса с номером кадра (старший бит слева).
  for (let i = 0; i < STRIP.blocks; i++) {
    const bit = (frame >> (STRIP.blocks - 1 - i)) & 1;
    const v = bit ? 255 : 0;
    fillRect(buf, STRIP.x + i * STRIP.gap, STRIP.y, STRIP.size, STRIP.size, v, v, v);
  }

  // Крупный таймкод.
  const total = Math.floor(frame / fps);
  const ff = frame % fps;
  const ss = total % 60;
  const mm = Math.floor(total / 60) % 60;
  const hh = Math.floor(total / 3600);
  const p = (n) => String(n).padStart(2, '0');
  drawText(buf, `${p(hh)}:${p(mm)}:${p(ss)}:${p(ff)}`, 44, 56, 4, 255, 255, 255);
  return buf;
}

function run(cmd, args, { input } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['pipe', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (d) => {
      stderr += d.toString();
      if (stderr.length > 200000) stderr = stderr.slice(-100000);
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${path.basename(cmd)} завершился с кодом ${code}: ${stderr.slice(-2000)}`));
    });
    if (input) input(child.stdin);
    else child.stdin.end();
  });
}

async function generateVideo(file, { seconds, fps = 30, gop = 30, outW = 1280, outH = 720, crf = 22 }) {
  const frames = Math.round(seconds * fps);
  await run(
    ffmpegPath,
    [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${SRC_W}x${SRC_H}`, '-r', String(fps), '-i', 'pipe:0',
      '-f', 'lavfi', '-i', `sine=frequency=330:sample_rate=44100:duration=${seconds}`,
      '-vf', `scale=${outW}:${outH}:flags=neighbor,format=yuv420p`,
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', String(crf), '-g', String(gop), '-keyint_min', String(gop), '-sc_threshold', '0',
      '-bf', '2',
      '-c:a', 'aac', '-b:a', '96k',
      '-movflags', '+faststart',
      '-t', String(seconds),
      file,
    ],
    {
      input: async (stdin) => {
        for (let f = 0; f < frames; f++) {
          const buf = renderFrame(f, fps);
          if (!stdin.write(buf)) await new Promise((r) => stdin.once('drain', r));
        }
        stdin.end();
      },
    },
  );
}

async function generateAudio(file, { seconds, frequency, codec }) {
  const args = ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `sine=frequency=${frequency}:sample_rate=44100:duration=${seconds}`];
  if (codec === 'mp3') args.push('-c:a', 'libmp3lame', '-b:a', '128k');
  else args.push('-c:a', 'pcm_s16le');
  args.push(file);
  await run(ffmpegPath, args);
}

/**
 * Копия ролика с изменённой громкостью звука (видеопоток копируется): для
 * проверки выравнивания громкости. Исходный звук — синус амплитудой 1/8
 * (около −19 LUFS); множитель 8 делает его громким, 0,05 — тихим.
 */
async function generateRetunedVideo(file, source, gain) {
  await run(ffmpegPath, [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-i', source,
    '-c:v', 'copy',
    '-af', `volume=${gain}`,
    '-c:a', 'aac', '-b:a', '96k',
    '-movflags', '+faststart',
    file,
  ]);
}

let longPts = null;

/**
 * Метки (PTS) всех кадров часового ролика по возрастанию. Часовой файл собран
 * из минутных сегментов, поэтому сетка кадров неравномерна и номер кадра
 * нельзя вычислить из времени — только по меткам.
 */
export async function longFrameTimes(file) {
  if (longPts) return longPts;
  const ffprobePath = require('@ffprobe-installer/ffprobe').path;
  const out = await new Promise((resolve, reject) => {
    const child = spawn(ffprobePath, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'packet=pts_time', '-of', 'csv=p=0', file], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => {
      stdout += d.toString();
    });
    child.stderr.on('data', (d) => {
      stderr += d.toString();
    });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve(stdout) : reject(new Error(`ffprobe завершился с кодом ${code}: ${stderr.slice(-2000)}`))));
  });
  longPts = out
    .split('\n')
    .filter(Boolean)
    .map(Number)
    .sort((a, b) => a - b);
  return longPts;
}

/** Создаёт все тестовые файлы (если их ещё нет). */
export async function ensureMedia({ force = false, long = true } = {}) {
  fs.mkdirSync(MEDIA_DIR, { recursive: true });
  const files = {
    video: path.join(MEDIA_DIR, 'video-90s.mp4'),
    videoLongGop: path.join(MEDIA_DIR, 'video-90s-gop300.mp4'),
    videoQuiet: path.join(MEDIA_DIR, 'video-90s-quiet.mp4'),
    videoLoud: path.join(MEDIA_DIR, 'video-90s-loud.mp4'),
    video1h: path.join(MEDIA_DIR, 'video-1h.mp4'),
    musicShort: path.join(MEDIA_DIR, 'music-3s.wav'),
    music10s: path.join(MEDIA_DIR, 'music-10s.mp3'),
    musicLong: path.join(MEDIA_DIR, 'music-12min.mp3'),
  };
  const exists = (f) => fs.existsSync(f) && fs.statSync(f).size > 0;
  if (force || !exists(files.video)) await generateVideo(files.video, { seconds: 90, gop: 30 });
  if (force || !exists(files.videoLongGop)) await generateVideo(files.videoLongGop, { seconds: 90, gop: 300, crf: 24 });
  if (force || !exists(files.videoQuiet)) await generateRetunedVideo(files.videoQuiet, files.video, 0.05);
  if (force || !exists(files.videoLoud)) await generateRetunedVideo(files.videoLoud, files.video, 8);
  if (force || !exists(files.musicShort)) await generateAudio(files.musicShort, { seconds: 3, frequency: 440, codec: 'wav' });
  if (force || !exists(files.music10s)) await generateAudio(files.music10s, { seconds: 10, frequency: 523.25, codec: 'mp3' });
  if (force || !exists(files.musicLong)) await generateAudio(files.musicLong, { seconds: 720, frequency: 392, codec: 'mp3' });
  if (long && (force || !exists(files.video1h))) {
    // Часовой ролик собирается из 60-секундных сегментов (копирование потока).
    const seg = path.join(MEDIA_DIR, 'segment-60s.mp4');
    if (force || !exists(seg)) await generateVideo(seg, { seconds: 60, fps: LONG_FPS, gop: LONG_FPS, outW: 640, outH: 360, crf: 26 });
    const list = path.join(MEDIA_DIR, 'concat.txt');
    fs.writeFileSync(list, Array.from({ length: 60 }, () => `file '${seg.replace(/'/g, "'\\''")}'`).join('\n'), 'utf8');
    await run(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', '-movflags', '+faststart', files.video1h]);
  }
  return files;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const t0 = Date.now();
  ensureMedia({ force: process.argv.includes('--force') })
    .then((files) => {
      for (const [k, f] of Object.entries(files)) {
        const size = fs.existsSync(f) ? fs.statSync(f).size : 0;
        console.log(`${k.padEnd(12)} ${(size / 1048576).toFixed(1).padStart(8)} МБ  ${f}`);
      }
      console.log(`Готово за ${((Date.now() - t0) / 1000).toFixed(1)} с`);
    })
    .catch((e) => {
      console.error(e);
      process.exit(1);
    });
}
