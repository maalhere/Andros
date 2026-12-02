// ============================================================================
// ANDROS — ANCHO DE CADA TIPO DE FICHA EN EL LIENZO (px)
// Fuente única para pintarlas, medirlas antes de que existan en pantalla y
// acomodarlas sin que se encimen.
// ============================================================================

import type { NodeArchetype } from "@/types/workspace";

export const DEFAULT_CARD_WIDTH = 320;

const CARD_WIDTHS: Partial<Record<NodeArchetype, number>> = {
  "budget-sheet-node": 920,
  "calendar-node": 640,
};

export function cardWidthOf(type: NodeArchetype): number {
  return CARD_WIDTHS[type] ?? DEFAULT_CARD_WIDTH;
}
