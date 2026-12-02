// ============================================================================
// ANDROS — METADATOS DE UN G-CODE (tiempo, gramos, capas, modelo)
// Lee los comentarios que escriben OrcaSlicer, PrusaSlicer y derivados. Un dato
// ausente es `null`: nunca se inventa una estimación. Módulo puro.
// ============================================================================

import type { GcodeMetadata } from "../printer/slicerShared";

/** «1d 2h 3m 4s» → segundos. `null` si no hay ninguna unidad reconocible. */
export function parseSlicerDuration(text: string): number | null {
  const unitSeconds: Record<string, number> = { d: 86400, h: 3600, m: 60, s: 1 };
  let total = 0;
  let found = false;
  for (const [, value, unit] of text.matchAll(/(\d+(?:\.\d+)?)\s*([dhms])(?![a-z])/gi)) {
    found = true;
    total += Number(value) * unitSeconds[unit.toLowerCase()];
  }
  return found ? Math.round(total) : null;
}

/** Suma «12.3, 0.5» (un valor por extrusor). */
function sumList(text: string): number | null {
  const values = text
    .split(/[,;]/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map(Number);
  if (values.length === 0 || values.some((n) => !Number.isFinite(n) || n < 0)) return null;
  return values.reduce((a, b) => a + b, 0);
}

function first(sample: string, patterns: RegExp[]): string | null {
  for (const pattern of patterns) {
    const value = pattern.exec(sample)?.[1]?.trim();
    if (value) return value;
  }
  return null;
}

export function parseGcodeMetadata(sample: string): GcodeMetadata {
  const time = first(sample, [
    /^;\s*estimated printing time \(normal mode\)\s*=\s*(.+)$/im,
    /^;.*\btotal estimated time:\s*([^;\r\n]+)/im,
    /^;\s*estimated printing time\s*[=:]\s*(.+)$/im,
  ]);
  const grams = first(sample, [
    /^;\s*total filament used \[g\]\s*=\s*(.+)$/im,
    /^;\s*filament used \[g\]\s*=\s*(.+)$/im,
    /^;\s*total filament weight \[g\]\s*[=:]\s*(.+)$/im,
  ]);
  const millimeters = first(sample, [
    /^;\s*filament used \[mm\]\s*=\s*(.+)$/im,
    /^;\s*total filament length \[mm\]\s*[=:]\s*(.+)$/im,
  ]);
  const layers = first(sample, [
    /^;\s*total layer number:\s*(\d+)/im,
    /^;\s*total layers count\s*=\s*(\d+)/im,
    /^;\s*LAYER_COUNT:\s*(\d+)/im,
  ]);
  const layerHeight = first(sample, [/^;\s*layer_height\s*=\s*([\d.]+)/im]);
  const model = first(sample, [/^;\s*printer_model\s*=\s*(.+)$/im]);
  const mm = millimeters ? sumList(millimeters) : null;
  const gramsTotal = grams ? sumList(grams) : null;
  const height = layerHeight ? Number(layerHeight) : NaN;
  return {
    printerModel: model ? model.replace(/["']/g, "").trim().slice(0, 80) : null,
    printTimeSec: time ? parseSlicerDuration(time) : null,
    filamentGrams: gramsTotal === null ? null : Math.round(gramsTotal * 100) / 100,
    filamentMeters: mm === null ? null : Math.round(mm / 10) / 100,
    layers: layers ? Number(layers) : null,
    layerHeightMm: Number.isFinite(height) && height > 0 ? height : null,
  };
}
