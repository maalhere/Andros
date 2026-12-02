// ============================================================================
// ANDROS — SELECCIÓN MÚLTIPLE (funciones puras: lienzo, store y scripts)
//   · Shift + clic suma o quita una ficha; Shift + arrastrar el fondo traza un
//     recuadro. No hay tecla suelta: las letras siguen libres.
//   · Las fichas normales entran con que el recuadro las toque. Las grandes
//     exigen ~90 % de cobertura: si no, un recuadro trazado encima de un
//     Presupuesto o un Calendario los arrastraría sin querer.
// ============================================================================

import type { EngineeringNodeData, NodeArchetype } from "@/types/workspace";

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Parte de una ficha grande que debe quedar dentro del recuadro. */
export const LARGE_CARD_COVERAGE = 0.9;
/** Superficie (px² del lienzo) desde la que cualquier ficha cuenta como grande. */
export const LARGE_CARD_AREA = 240_000;
/** Fichas grandes por naturaleza, midan lo que midan. */
export const LARGE_CARD_TYPES: ReadonlySet<NodeArchetype> = new Set<NodeArchetype>(["budget-sheet-node", "calendar-node"]);

export function rectFromPoints(a: { x: number; y: number }, b: { x: number; y: number }): Rect {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(a.x - b.x),
    height: Math.abs(a.y - b.y),
  };
}

/** Parte de `card` cubierta por `marquee`, de 0 a 1. */
export function coverageOf(marquee: Rect, card: Rect): number {
  const area = card.width * card.height;
  if (area <= 0) return 0;
  const w = Math.min(marquee.x + marquee.width, card.x + card.width) - Math.max(marquee.x, card.x);
  const h = Math.min(marquee.y + marquee.height, card.y + card.height) - Math.max(marquee.y, card.y);
  return w > 0 && h > 0 ? (w * h) / area : 0;
}

export function isLargeCard(type: NodeArchetype, size: { width: number; height: number }): boolean {
  return LARGE_CARD_TYPES.has(type) || size.width * size.height >= LARGE_CARD_AREA;
}

/** Ids de las fichas que atrapa el recuadro, en el orden del lienzo. */
export function nodesInMarquee(
  marquee: Rect,
  nodes: readonly EngineeringNodeData[],
  sizeOf: (id: string) => { width: number; height: number }
): string[] {
  return nodes
    .filter((node) => {
      const size = sizeOf(node.id);
      const covered = coverageOf(marquee, { ...node.position, ...size });
      return isLargeCard(node.type, size) ? covered >= LARGE_CARD_COVERAGE : covered > 0;
    })
    .map((node) => node.id);
}

/** Suma las que faltan conservando el orden (la última es la principal). */
export function addToSelection(current: readonly string[], ids: readonly string[]): string[] {
  return [...new Set([...current, ...ids])];
}

export function toggleInSelection(current: readonly string[], id: string): string[] {
  return current.includes(id) ? current.filter((x) => x !== id) : [...current, id];
}

/**
 * Quita de la selección las fichas que ya no existen. Devuelve el MISMO arreglo
 * si no cambia nada, para no repintar a quien lo observa.
 */
export function pruneSelection(current: string[], isGone: (id: string) => boolean): string[] {
  return current.some(isGone) ? current.filter((id) => !isGone(id)) : current;
}

/**
 * Ficha principal: la última elegida. La usan las funciones que trabajan con
 * una sola (chat, comentarios, Oráculo).
 */
export function primarySelectedId(state: { selectedNodeIds: readonly string[] }): string | null {
  return state.selectedNodeIds.at(-1) ?? null;
}

/**
 * Fichas sobre las que actúa un menú abierto en `nodeId`: toda la selección si
 * la ficha pertenece a ella; si no, solo esa ficha.
 */
export function menuTargets(selected: readonly string[], nodeId: string): string[] {
  return selected.length > 1 && selected.includes(nodeId) ? [...selected] : [nodeId];
}

/** Rectángulo que encierra las fichas indicadas. */
export function boundsOf(
  ids: readonly string[],
  nodes: readonly EngineeringNodeData[],
  sizeOf: (id: string) => { width: number; height: number }
): Rect | null {
  const wanted = new Set(ids);
  const rects = nodes.filter((n) => wanted.has(n.id)).map((n) => ({ ...n.position, ...sizeOf(n.id) }));
  if (rects.length === 0) return null;
  const x = Math.min(...rects.map((r) => r.x));
  const y = Math.min(...rects.map((r) => r.y));
  return {
    x,
    y,
    width: Math.max(...rects.map((r) => r.x + r.width)) - x,
    height: Math.max(...rects.map((r) => r.y + r.height)) - y,
  };
}

/**
 * Nueva posición de cada ficha al mover el grupo. Con cuadrícula, se ajusta la
 * ficha `anchorId` y el resto conserva su distancia exacta con ella.
 */
export function moveGroup(
  starts: ReadonlyMap<string, { x: number; y: number }>,
  delta: { x: number; y: number },
  anchorId: string,
  grid: number | null
): { id: string; x: number; y: number }[] {
  const anchor = starts.get(anchorId);
  let { x: dx, y: dy } = delta;
  if (grid && anchor) {
    dx = Math.round((anchor.x + dx) / grid) * grid - anchor.x;
    dy = Math.round((anchor.y + dy) / grid) * grid - anchor.y;
  }
  return [...starts].map(([id, start]) => ({ id, x: start.x + dx, y: start.y + dy }));
}
