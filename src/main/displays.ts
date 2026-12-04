/**
 * Мониторы: список, поиск по идентификатору, реакция на изменения.
 */

import { screen, type Display } from 'electron';
import type { DisplayInfo } from '../shared/types';

export function listDisplays(): DisplayInfo[] {
  const primary = screen.getPrimaryDisplay();
  return screen.getAllDisplays().map((d, index) => ({
    id: d.id,
    label: d.label?.trim() || `Монитор ${index + 1}`,
    bounds: { x: d.bounds.x, y: d.bounds.y, width: d.bounds.width, height: d.bounds.height },
    scaleFactor: d.scaleFactor,
    primary: d.id === primary.id,
    internal: Boolean(d.internal),
  }));
}

/** Монитор по идентификатору; если его нет — основной. */
export function findDisplay(id: number | null | undefined): Display {
  const all = screen.getAllDisplays();
  if (id !== null && id !== undefined) {
    const found = all.find((d) => d.id === id);
    if (found) return found;
  }
  return screen.getPrimaryDisplay();
}

export function displayExists(id: number | null | undefined): boolean {
  if (id === null || id === undefined) return false;
  return screen.getAllDisplays().some((d) => d.id === id);
}
