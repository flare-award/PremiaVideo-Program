/**
 * Декодирование PNG (8 бит, RGB/RGBA, без чересстрочности) и чтение
 * двоичной полосы с номером кадра из кадра видео.
 */

import zlib from 'node:zlib';

export function decodePng(buf) {
  let pos = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idat = [];
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
    pos += 12 + len;
  }
  if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6) || interlace !== 0) {
    throw new Error(`Неподдерживаемый PNG: глубина ${bitDepth}, тип ${colorType}, чересстрочность ${interlace}`);
  }
  const bpp = colorType === 6 ? 4 : 3;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * bpp;
  const out = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = y * (stride + 1) + 1;
    const row = y * stride;
    const prev = y > 0 ? row - stride : -1;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? out[row + x - bpp] : 0;
      const b = prev >= 0 ? out[prev + x] : 0;
      const c = prev >= 0 && x >= bpp ? out[prev + x - bpp] : 0;
      let v = raw[line + x];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      out[row + x] = v & 255;
    }
  }
  return { width, height, bpp, data: out };
}

/** Яркость в точке (усреднение по квадрату side×side). */
export function luminanceAt(img, cx, cy, side = 4) {
  const half = Math.floor(side / 2);
  let sum = 0;
  let n = 0;
  for (let y = Math.max(0, cy - half); y <= Math.min(img.height - 1, cy + half); y++) {
    for (let x = Math.max(0, cx - half); x <= Math.min(img.width - 1, cx + half); x++) {
      const i = (y * img.width + x) * img.bpp;
      sum += 0.2126 * img.data[i] + 0.7152 * img.data[i + 1] + 0.0722 * img.data[i + 2];
      n++;
    }
  }
  return n ? sum / n : 0;
}

/**
 * Геометрия полосы в исходных координатах 1280×720 (см. tests/e2e/lib/media.mjs):
 * 16 блоков 32×32 с шагом 40, начиная с (32, 32); старший бит слева.
 */
export const STRIP_REF = { width: 1280, height: 720, x0: 32, y0: 32, size: 32, pitch: 40, blocks: 16 };

/** Номер кадра, записанный в полосе изображения. */
export function readFrameNumber(img, rect = { left: 0, top: 0, width: img.width, height: img.height }) {
  const sx = rect.width / STRIP_REF.width;
  const sy = rect.height / STRIP_REF.height;
  let frame = 0;
  for (let i = 0; i < STRIP_REF.blocks; i++) {
    const cx = Math.round(rect.left + (STRIP_REF.x0 + i * STRIP_REF.pitch + STRIP_REF.size / 2) * sx);
    const cy = Math.round(rect.top + (STRIP_REF.y0 + STRIP_REF.size / 2) * sy);
    const lum = luminanceAt(img, cx, cy, Math.max(2, Math.round(STRIP_REF.size * sx * 0.4)));
    frame = frame * 2 + (lum > 128 ? 1 : 0);
  }
  return frame;
}

/** Декодирует data URL (PNG/JPEG не поддерживается без декодера — только PNG). */
export function decodeDataUrl(url) {
  const m = /^data:([^;]+);base64,(.*)$/.exec(url);
  if (!m) throw new Error('Некорректный data URL');
  if (m[1] !== 'image/png') throw new Error(`Ожидался PNG, получен ${m[1]}`);
  return decodePng(Buffer.from(m[2], 'base64'));
}
