// ============================================================================
// ANDROS — DÓNDE VIVE EL `payload` DE CADA TIPO DE FICHA (fuente única)
// La nube, el portapapeles y los archivos .andros.zip usan este mismo mapa.
// ============================================================================

import type { EngineeringNodeData, NodeArchetype } from "@/types/workspace";

export const NODE_PAYLOAD_KEYS = {
  "file-node": "fileData",
  "sketch-note-node": "sketchNoteData",
  "calc-latex-node": "calcLatexData",
  "resource-link-node": "resourceLinkData",
  "code-lab-node": "codeLabData",
  "ai-chat-node": "aiChatData",
  "form-sheet-node": "formSheetData",
  "formula-sheet-node": "formulaSheetData",
  "budget-sheet-node": "budgetSheetData",
  "calendar-node": "calendarData",
} as const satisfies Record<NodeArchetype, string>;

/** Todos los tipos de ficha que existen. */
export const NODE_ARCHETYPES = Object.keys(NODE_PAYLOAD_KEYS) as NodeArchetype[];

export function isNodeArchetype(value: unknown): value is NodeArchetype {
  return (NODE_ARCHETYPES as unknown[]).includes(value);
}

/** Contenido de la ficha, sea del tipo que sea. */
export function payloadOf(node: EngineeringNodeData): Record<string, unknown> {
  const payload = (node as unknown as Record<string, unknown>)[NODE_PAYLOAD_KEYS[node.type]];
  return payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
}
