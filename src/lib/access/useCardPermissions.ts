"use client";

// ============================================================================
// ANDROS — QUÉ PUEDES HACER EN UNA FICHA (rol del espacio + permisos propios)
// La RLS de Supabase es la que realmente bloquea; esto adapta la interfaz.
// ============================================================================

import type { EngineeringNodeData } from "@/types/workspace";
import { useCanvasReadOnly } from "@/store/useCollabStore";
import { useWorkspaceRole } from "./workspaceRole";
import { canDeleteCard, canEditCard, canFillCard, cardBadge, isFillable } from "./cardAccess";

export interface CardPermissionState {
  /** Sin cambios de estructura, color, posición ni borrado. */
  readOnly: boolean;
  /** Puedes escribir valores (incluye «Solo llenar contenido»). */
  canFill: boolean;
  canDelete: boolean;
  /** Distintivo de la cabecera, o `null` sin reglas propias. */
  badge: string | null;
}

export function useCardPermissions(node: EngineeringNodeData): CardPermissionState {
  const canvasReadOnly = useCanvasReadOnly();
  const role = useWorkspaceRole();
  return {
    readOnly: canvasReadOnly || !canEditCard(node, role),
    canFill: !canvasReadOnly && (canEditCard(node, role) || (isFillable(node) && canFillCard(node, role))),
    canDelete: !canvasReadOnly && canDeleteCard(node, role),
    badge: cardBadge(node.access, role),
  };
}
