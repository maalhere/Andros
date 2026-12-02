// ============================================================================
// ANDROS — BORRADOS CON «DESHACER»
// Cada borrado destructivo guarda una copia, muestra un aviso con «Deshacer»
// durante unos segundos y solo libera los archivos locales (blob:) cuando el
// aviso expira sin deshacer.
// ============================================================================

import {
  revokeLocalFileUrl,
  useWorkspaceStore,
  type CanvasSnapshot,
} from "@/store/useWorkspaceStore";
import { toast } from "@/store/useToastStore";
import { useCloudStore } from "@/store/useCloudStore";
import { cardColorOf } from "@/lib/canvas/cardColors";
import { revertPayload } from "@/lib/canvas/cardRevert";
import { payloadOf } from "@/lib/canvas/nodePayload";
import { canDeleteCard, canEditCard, hasRules } from "@/lib/access/cardAccess";
import { currentWorkspaceRole } from "@/lib/access/workspaceRole";
import type { CardColorId, EngineeringNodeData } from "@/types/workspace";

const ws = () => useWorkspaceStore.getState();

const revokeFiles = (nodes: EngineeringNodeData[]) => {
  const alive = new Set(ws().nodes.map((n) => n.id));
  for (const node of nodes) {
    // Si el nodo volvió (deshacer), su archivo sigue en uso.
    if (node.type === "file-node" && !alive.has(node.id)) {
      revokeLocalFileUrl(node.fileData.downloadUrl);
    }
  }
};

const offerUndo = (message: string, snapshot: CanvasSnapshot) =>
  toast({
    message,
    action: { label: "Deshacer", onAction: () => ws().restoreSnapshot(snapshot) },
    onExpire: () => revokeFiles(snapshot.nodes),
  });

/** Borra una o varias fichas (y sus cables) con un solo «Deshacer». */
export function deleteNodesWithUndo(ids: readonly string[]): void {
  const { nodes, connections } = ws();
  const gone = new Set(ids);
  const wanted = nodes.filter((n) => gone.has(n.id));
  // Con permisos propios solo las borra el dueño del espacio.
  const removed = wanted.filter((n) => !hasRules(n.access) || canDeleteCard(n, currentWorkspaceRole()));
  if (removed.length < wanted.length) {
    toast({ message: "Las fichas con permisos propios solo las puede borrar el dueño del espacio.", tone: "error" });
  }
  if (removed.length === 0) return;
  gone.clear();
  for (const node of removed) gone.add(node.id);
  const snapshot: CanvasSnapshot = {
    nodes: removed,
    connections: connections.filter((c) => gone.has(c.fromNodeId) || gone.has(c.toNodeId)),
  };
  ws().removeNodes([...gone], { keepFileUrl: true });
  offerUndo(
    removed.length === 1
      ? `«${removed[0].title.slice(0, 40)}» eliminado.`
      : `${removed.length} fichas eliminadas.`,
    snapshot
  );
}

/** Borra un nodo (y sus cables) con opción de deshacer. */
export function deleteNodeWithUndo(id: string): void {
  deleteNodesWithUndo([id]);
}

/** Cambia el color; en lote, «Deshacer» devuelve a cada ficha el suyo. */
export function recolorWithUndo(ids: readonly string[], color: CardColorId | null): void {
  const wanted = new Set(ids);
  const before = ws()
    .nodes.filter((n) => wanted.has(n.id) && (!hasRules(n.access) || canEditCard(n, currentWorkspaceRole())))
    .map((n) => ({ id: n.id, color: cardColorOf(n) }));
  ws().setCardsColor(ids, color);
  if (before.length < 2) return;
  toast({
    message: `Color cambiado en ${before.length} fichas.`,
    action: {
      label: "Deshacer",
      onAction: () => {
        for (const previous of before) {
          const node = ws().nodes.find((n) => n.id === previous.id);
          // Si alguien la volvió a teñir después, se respeta ese cambio.
          if (node && cardColorOf(node) === color) ws().setCardsColor([previous.id], previous.color);
        }
      },
    },
  });
}

export interface AppliedCards {
  /** Fichas que ya existían y cambiaron. */
  changed: string[];
  /** Fichas creadas. */
  created: string[];
}

/** Parte de un lote que no vive en el lienzo (p. ej. un mensaje programado). */
export interface ExtraUndo {
  undo: () => void;
}

const samePosition = (a: EngineeringNodeData, b: EngineeringNodeData) =>
  a.position.x === b.position.x && a.position.y === b.position.y;

/**
 * Ejecuta un lote de cambios y ofrece UN solo «Deshacer» para todo (contenido,
 * fichas y cables nuevos, posiciones y lo que traiga `extra`). Deshacer devuelve
 * únicamente lo que sigue como se dejó: lo que otra persona cambió después se
 * respeta. `describe` → `null` = sin aviso. `undo` solo actúa una vez y
 * devuelve `false` si aún no puede (otro espacio abierto).
 */
export function applyCardsWithUndo(
  run: () => void,
  describe: (applied: AppliedCards) => string | null,
  extra?: ExtraUndo
): AppliedCards & { undo: () => boolean } {
  const space = useCloudStore.getState().workspaceId;
  const before = new Map(ws().nodes.map((n) => [n.id, n]));
  const cablesBefore = new Set(ws().connections.map((c) => c.id));
  run();
  const after = new Map(ws().nodes.map((n) => [n.id, n]));
  const kept = [...after.keys()].filter((id) => before.has(id));
  const changed = kept.filter((id) => payloadOf(before.get(id)!) !== payloadOf(after.get(id)!) || before.get(id)!.summary !== after.get(id)!.summary);
  const moved = kept.filter((id) => !samePosition(before.get(id)!, after.get(id)!));
  const created = [...after.keys()].filter((id) => !before.has(id));
  const newCables = ws().connections.filter((c) => !cablesBefore.has(c.id)).map((c) => c.id);

  let done = false;
  const undo = (): boolean => {
    if (done) return true;
    if (useCloudStore.getState().workspaceId !== space) {
      toast({ message: "Para deshacerlo, vuelve al espacio donde lo aplicaste.", tone: "error" });
      return false;
    }
    done = true;
    let respected = 0;
    const current = (id: string) => ws().nodes.find((n) => n.id === id);
    for (const id of changed) {
      const node = current(id);
      if (!node) continue;
      const [was, made] = [before.get(id)!, after.get(id)!];
      const result = revertPayload(payloadOf(was), payloadOf(made), payloadOf(node));
      respected += result.kept;
      if (Object.keys(result.patch).length > 0) ws().updateNodePayload(id, result.patch);
      if (was.summary !== made.summary) {
        if (node.summary === made.summary) ws().updateNodeMeta(id, { summary: was.summary });
        else respected += 1;
      }
    }
    const back = moved.filter((id) => {
      const node = current(id);
      return node !== undefined && samePosition(node, after.get(id)!);
    });
    if (back.length > 0) ws().updateNodePositions(back.map((id) => ({ id, ...before.get(id)!.position })));
    for (const id of newCables) if (ws().connections.some((c) => c.id === id)) ws().removeConnection(id);
    const untouched = created.filter((id) => {
      const node = current(id);
      if (!node) return false;
      const same = JSON.stringify(payloadOf(node)) === JSON.stringify(payloadOf(after.get(id)!));
      if (!same) respected += 1;
      return same;
    });
    if (untouched.length > 0) ws().removeNodes(untouched);
    extra?.undo();
    if (respected > 0) toast({ message: "Deshecho, salvo lo que alguien cambió después.", tone: "neutral" });
    return true;
  };

  const message = describe({ changed, created });
  if (message !== null) {
    toast({ message, tone: "success", durationMs: 10_000, action: { label: "Deshacer", onAction: () => void undo() } });
  }
  return { changed, created, undo };
}

/** Borra todos los trazos de tinta; «Deshacer» usa el propio historial de tinta. */
export function clearInkWithUndo(): number {
  const count = ws().clearInkStrokes();
  if (count === 0) return 0;
  const entry = ws().inkHistory.at(-1);
  toast({
    message: `${count} trazo(s) borrado(s).`,
    action: {
      label: "Deshacer",
      onAction: () => {
        // Solo si nadie ha dibujado después: así no se deshace otra cosa.
        if (ws().inkHistory.at(-1) === entry) ws().undoCanvasInk();
      },
    },
  });
  return count;
}

/** Elimina los nodos sin cables, con opción de deshacer. */
export function removeOrphansWithUndo(): number {
  const { nodes, connections } = ws();
  const connected = new Set(connections.flatMap((c) => [c.fromNodeId, c.toNodeId]));
  const orphans = nodes.filter(
    (n) => !connected.has(n.id) && (!hasRules(n.access) || canDeleteCard(n, currentWorkspaceRole()))
  );
  const count = ws().removeOrphanNodes({ keepFileUrl: true });
  if (count > 0) offerUndo(`${count} nodo(s) desconectado(s) eliminado(s).`, { nodes: orphans, connections: [] });
  return count;
}

/** Vacía el lienzo entero (nodos, cables y tinta) con opción de deshacer. */
export function resetWorkspaceWithUndo(): void {
  const { nodes, connections, canvasStrokes, inkHistory } = ws();
  if (nodes.length === 0 && canvasStrokes.length === 0) return;
  ws().resetWorkspace({ keepFileUrl: true });
  offerUndo("Lienzo vaciado.", { nodes, connections, canvasStrokes, inkHistory });
}
