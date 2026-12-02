// ============================================================================
// ANDROS — PERMISOS POR FICHA (funciones puras, sin store)
//
// Espejo exacto de private.card_rank() en supabase/schema.sql §24. La base de
// datos es la que manda (RLS); esto decide qué ofrece la interfaz, qué se
// guarda y qué viaja a la sala, a la IA o al portapapeles.
//   · Un permiso de ficha SOLO restringe: nunca da más que el rol del espacio.
//   · «Bloqueo del dueño» no admite excepciones.
//   · Las fichas con reglas propias solo las borra el dueño.
// ============================================================================

import type {
  BudgetSheetPayload,
  CardAccess,
  CardAccessMode,
  CardGrantLevel,
  EngineeringNodeData,
  FormField,
  FormSheetPayload,
  NodeConnection,
} from "@/types/workspace";
import type { WorkspaceRole } from "./permissions";

/** Qué puede hacer quien mira en ESA ficha. */
export type CardLevel = "none" | CardGrantLevel | "owner";

const RANK: Record<CardLevel, number> = { none: 0, view: 1, comment: 2, fill: 3, edit: 4, owner: 5 };
const BY_RANK: CardLevel[] = ["none", "view", "comment", "fill", "edit", "owner"];
const ROLE_RANK: Record<WorkspaceRole, number> = { owner: 5, editor: 4, commenter: 2, viewer: 1 };

export const CARD_ACCESS_MODES: readonly CardAccessMode[] = ["role", "edit", "fill", "comment", "view", "owner"];
export const CARD_GRANT_LEVELS: readonly CardGrantLevel[] = ["view", "comment", "fill", "edit"];

export const DEFAULT_CARD_ACCESS: CardAccess = { visibility: "space", mode: "role", grant: null };

export const CARD_LEVEL_LABELS: Record<CardGrantLevel, string> = {
  view: "Solo ver",
  comment: "Solo comentar",
  fill: "Solo llenar contenido",
  edit: "Editar",
};

export function hasRules(access: CardAccess | undefined): access is CardAccess {
  return access !== undefined && (access.visibility === "restricted" || access.mode !== "role");
}

/** Permisos de una fila de la nube. `undefined` = sin reglas (lo normal). */
export function cardAccessFrom(visibility: unknown, mode: unknown, grant: unknown): CardAccess | undefined {
  const access: CardAccess = {
    visibility: visibility === "restricted" ? "restricted" : "space",
    mode: CARD_ACCESS_MODES.includes(mode as CardAccessMode) ? (mode as CardAccessMode) : "role",
    grant: CARD_GRANT_LEVELS.includes(grant as CardGrantLevel) ? (grant as CardGrantLevel) : null,
  };
  return hasRules(access) ? access : undefined;
}

export function sameAccess(a: CardAccess | undefined, b: CardAccess | undefined): boolean {
  return a?.visibility === b?.visibility && a?.mode === b?.mode && a?.grant === b?.grant;
}

/** Espejo de private.card_rank(). */
export function cardLevel(access: CardAccess | undefined, role: WorkspaceRole): CardLevel {
  const base = ROLE_RANK[role];
  if (base === 5) return "owner";
  if (!hasRules(access)) return BY_RANK[base];
  const grant = access.grant ? RANK[access.grant] : null;
  if (access.visibility === "restricted" && grant === null) return "none";
  if (access.mode === "owner") return BY_RANK[Math.min(base, 2, grant ?? 2)];
  const general = access.mode === "role" ? 4 : RANK[access.mode];
  return BY_RANK[Math.min(base, grant ?? general)];
}

type Card = Pick<EngineeringNodeData, "access">;

const atLeast = (node: Card, role: WorkspaceRole, level: CardLevel) =>
  RANK[cardLevel(node.access, role)] >= RANK[level];

/** Cambiar contenido, estructura, título, color o posición. */
export const canEditCard = (node: Card, role: WorkspaceRole): boolean => atLeast(node, role, "edit");
/** Escribir valores (incluye «Solo llenar contenido»). */
export const canFillCard = (node: Card, role: WorkspaceRole): boolean => atLeast(node, role, "fill");
export const canCommentCard = (node: Card, role: WorkspaceRole): boolean => atLeast(node, role, "comment");
/** Solo el dueño borra o corta una ficha con reglas propias. */
export const canDeleteCard = (node: Card, role: WorkspaceRole): boolean =>
  hasRules(node.access) ? role === "owner" : canEditCard(node, role);

/** Su contenido no sale de la ficha: sala, IA, portapapeles, calendarios ni exportaciones. */
export const isRestrictedCard = (node: Card): boolean => node.access?.visibility === "restricted";
/** Con reglas propias: por la sala solo viaja su id y cada quien la relee con su RLS. */
export const isGuardedCard = (node: Card): boolean => hasRules(node.access);

/** El lienzo sin fichas restringidas ni sus cables (`keepId` se conserva). */
export function withoutRestricted(
  nodes: EngineeringNodeData[],
  connections: NodeConnection[],
  keepId?: string
): { nodes: EngineeringNodeData[]; connections: NodeConnection[] } {
  const hidden = new Set(nodes.filter((n) => n.id !== keepId && isRestrictedCard(n)).map((n) => n.id));
  if (hidden.size === 0) return { nodes, connections };
  return {
    nodes: nodes.filter((n) => !hidden.has(n.id)),
    connections: connections.filter((c) => !hidden.has(c.fromNodeId) && !hidden.has(c.toNodeId)),
  };
}

/** Texto corto del distintivo de la cabecera (o `null` sin reglas). */
export function cardBadge(access: CardAccess | undefined, role: WorkspaceRole): string | null {
  if (!hasRules(access)) return null;
  if (access.mode === "owner") return "Bloqueada por el dueño";
  if (role === "owner") return access.visibility === "restricted" ? "Restringida" : "Con permisos propios";
  const level = cardLevel(access, role);
  if (level === "view" || level === "comment" || level === "fill") return CARD_LEVEL_LABELS[level];
  return access.visibility === "restricted" ? "Restringida" : null;
}

// ----------------------------------------------------------------------------
// «Solo llenar contenido»
// ----------------------------------------------------------------------------

/** Tipos que admiten «Solo llenar contenido». */
export function isFillable(node: EngineeringNodeData): boolean {
  return node.type === "budget-sheet-node" || (node.type === "form-sheet-node" && !node.formSheetData.resolution);
}

/**
 * Deja pasar de un cambio solo los VALORES (los que acepta la RPC
 * fill_card_values). `null` = el cambio no trae nada permitido.
 */
export function fillOnlyPatch(
  node: EngineeringNodeData,
  patch: Record<string, unknown>
): Record<string, unknown> | null {
  if (node.type === "form-sheet-node" && !node.formSheetData.resolution) {
    if (!Array.isArray(patch.fields)) return null;
    const byId = new Map((patch.fields as FormField[]).map((f) => [f.id, f]));
    let changed = false;
    const fields = node.formSheetData.fields.map((field) => {
      const incoming = byId.get(field.id);
      if (!incoming || field.type === "photo" || incoming.value === field.value) return field;
      changed = true;
      return { ...field, value: incoming.value, needsReview: undefined, suggested: undefined };
    });
    return changed ? { fields } : null;
  }
  if (node.type === "budget-sheet-node" && patch.gridCells) return { gridCells: patch.gridCells };
  return null;
}

export type FillValues = Record<string, string | number | boolean | null>;

/** Diferencia de valores entre lo guardado y lo actual, lista para la RPC. */
export function fillValues(type: EngineeringNodeData["type"], saved: unknown, current: unknown): FillValues {
  const out: FillValues = {};
  if (type === "form-sheet-node") {
    const before = new Map(((saved as FormSheetPayload | null)?.fields ?? []).map((f) => [f.id, f.value]));
    for (const field of (current as FormSheetPayload | null)?.fields ?? []) {
      if (field.type === "photo" || !before.has(field.id) || before.get(field.id) === field.value) continue;
      out[field.id] = field.value;
    }
  } else if (type === "budget-sheet-node") {
    const before = (saved as BudgetSheetPayload | null)?.gridCells ?? {};
    const after = (current as BudgetSheetPayload | null)?.gridCells ?? {};
    for (const address of new Set([...Object.keys(before), ...Object.keys(after)])) {
      const raw = after[address]?.raw ?? "";
      if (raw !== (before[address]?.raw ?? "")) out[address] = raw;
    }
  }
  return out;
}

/** Copia de la ficha sin reglas (lo que se pega es una ficha nueva). */
export function withoutAccess<T extends EngineeringNodeData>(node: T): T {
  if (!node.access) return node;
  const copy = { ...node };
  delete copy.access;
  return copy;
}
