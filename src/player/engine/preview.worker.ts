/**
 * Кодирование превью вне основного потока плеера.
 *
 * Основной поток только снимает ссылку на текущий кадр видео (createImageBitmap)
 * и передаёт её воркеру. Масштабирование, чтение пикселей и сжатие в JPEG
 * выполняются здесь, поэтому подготовка превью не задерживает обработку кадров
 * и расписание пауз даже на машинах без аппаратного ускорения.
 */

export interface PreviewWorkerRequest {
  id: number;
  /** Снимок кадра видео; null — чёрный кадр. */
  bitmap: ImageBitmap | null;
  black: boolean;
  width: number;
  height: number;
  quality: number;
}

export type PreviewWorkerResponse =
  | { id: number; ok: true; mime: string; buffer: ArrayBuffer }
  | { id: number; ok: false; error: string };

interface WorkerScope {
  onmessage: ((event: MessageEvent<PreviewWorkerRequest>) => void) | null;
  postMessage(message: PreviewWorkerResponse, transfer: Transferable[]): void;
}

const scope = self as unknown as WorkerScope;

let canvas: OffscreenCanvas | null = null;
let ctx: OffscreenCanvasRenderingContext2D | null = null;

scope.onmessage = (event) => {
  const { id, bitmap, black, width, height, quality } = event.data;
  void (async () => {
    try {
      if (!canvas || canvas.width !== width || canvas.height !== height) {
        canvas = new OffscreenCanvas(width, height);
        // Программный холст: без обращения к GPU на каждом кадре.
        ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
      }
      if (!ctx) throw new Error('нет 2D-контекста');
      if (black || !bitmap) {
        ctx.fillStyle = '#000';
        ctx.fillRect(0, 0, width, height);
      } else {
        ctx.drawImage(bitmap, 0, 0, width, height);
      }
      bitmap?.close();
      const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
      const buffer = await blob.arrayBuffer();
      scope.postMessage({ id, ok: true, mime: blob.type || 'image/jpeg', buffer }, [buffer]);
    } catch (e) {
      bitmap?.close();
      scope.postMessage({ id, ok: false, error: e instanceof Error ? e.message : String(e) }, []);
    }
  })();
};
