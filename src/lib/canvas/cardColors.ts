// ============================================================================
// ANDROS — COLOR DE LAS FICHAS (paleta editorial sobria)
// El color vive en el `payload` (`cardColor`), así que viaja con la ficha a la
// nube, a la sala en vivo, al portapapeles y al .andros.zip sin columnas nuevas.
// Los tonos reales (claro / oscuro) son variables CSS: ver `[data-card-color]`
// en globals.css. Solo se usan como riel y tinte: el texto mantiene WCAG AA.
// ============================================================================

import type { CardAppearance, CardColorId, EngineeringNodeData } from "@/types/workspace";
import { NODE_PAYLOAD_KEYS, payloadOf } from "@/lib/canvas/nodePayload";

export const CARD_COLORS: readonly { id: CardColorId; label: string }[] = [
  { id: "clay", label: "Arcilla" },
  { id: "ochre", label: "Ocre" },
  { id: "sage", label: "Salvia" },
  { id: "teal", label: "Mar" },
  { id: "slate", label: "Pizarra" },
  { id: "plum", label: "Ciruela" },
  { id: "graphite", label: "Grafito" },
];

const VALID = new Set<unknown>(CARD_COLORS.map((c) => c.id));

export function sanitizeCardColor(value: unknown): CardColorId | null {
  return VALID.has(value) ? (value as CardColorId) : null;
}

/** Lo que cada sanitizador añade a su resultado: `{ cardColor }` o nada. */
export function cardAppearance(raw: unknown): CardAppearance {
  const color = sanitizeCardColor((raw as { cardColor?: unknown } | null | undefined)?.cardColor);
  return color ? { cardColor: color } : {};
}

export function cardColorOf(node: EngineeringNodeData): CardColorId | null {
  return sanitizeCardColor(payloadOf(node).cardColor);
}

/** La misma ficha con otro color (`null` = sin color). */
export function withCardColor(node: EngineeringNodeData, color: CardColorId | null): EngineeringNodeData {
  const payload = { ...payloadOf(node) };
  if (color) payload.cardColor = color;
  else delete payload.cardColor;
  return { ...node, [NODE_PAYLOAD_KEYS[node.type]]: payload } as EngineeringNodeData;
}
