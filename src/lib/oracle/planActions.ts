// ============================================================================
// ANDROS — VISTA PREVIA Y APLICACIÓN DE LAS ACCIONES DEL ORÁCULO (solo cliente)
//
//   · `planOracleActions` calcula, contra el lienzo de AHORA, qué haría cada
//     acción y por qué no se puede. No toca nada.
//   · `applyOracleActions` es la ÚNICA puerta: vuelve a planear lo aceptado y,
//     si algo ya no coincide con lo que se enseñó, no aplica nada y devuelve la
//     vista previa nueva. Todo el lote se deshace en un paso (undoable.ts).
//   · Permisos por ficha: sin editar no hay cambios; con «Solo llenar
//     contenido» solo valores; las restringidas no se tocan con IA.
// ============================================================================

import { nextUniqueId, useWorkspaceStore } from "@/store/useWorkspaceStore";
import { isCanvasReadOnly } from "@/store/useCollabStore";
import { useCdeStore } from "@/store/useCdeStore";
import { useCloudStore } from "@/store/useCloudStore";
import { canEditCard, canFillCard, isFillable, isRestrictedCard } from "@/lib/access/cardAccess";
import { canCreateComment } from "@/lib/access/permissions";
import { currentWorkspaceRole } from "@/lib/access/workspaceRole";
import { applyCardsWithUndo } from "@/lib/canvas/undoable";
import { commitWithImpact } from "@/lib/canvas/impactClient";
import { NODE_PAYLOAD_KEYS, payloadOf } from "@/lib/canvas/nodePayload";
import { cancelScheduledMessage, mentionDirectory, scheduleChatMessage } from "@/lib/cde/chatActions";
import { mentionsAi, parseMentions, recipientsOf } from "@/lib/cde/mentions";
import { formatSchedule, parseSchedule } from "@/lib/cde/schedule";
import type { ChatMessage } from "@/lib/cde/chatModel";
import type { EngineeringNodeData } from "@/types/workspace";
import type { OracleAction } from "@/types/oracle";
import { isNodeTypedAction, planNodeAction, type DiffLine } from "./typedActions";

/** Tope de mensajes programados por persona y espacio (schema.sql §26). */
const MAX_SCHEDULED = 20;

export interface ProposedAction {
  id: string;
  action: OracleAction;
}

export interface PlannedAction extends ProposedAction {
  /** Ficha afectada o qué se crea. */
  title: string;
  lines: DiffLine[];
  problems: string[];
  /** No se puede aplicar. */
  blocked: boolean;
}

/** El lote se ejecuta en este orden: contenido, textos, fichas, cables y, al final, la posición. */
const RANK: Record<OracleAction["type"], number> = {
  budget_update: 0,
  calendar_update: 0,
  list_update: 0,
  update_node_note: 1,
  create_text_block: 2,
  create_node: 2,
  annotate_selected: 2,
  connect_nodes: 3,
  schedule_message: 4,
  apply_human_layout: 5,
  auto_layout: 5,
};

export function proposeActions(actions: readonly OracleAction[]): ProposedAction[] {
  return actions
    .map((action) => ({ id: nextUniqueId("act"), action }))
    .sort((a, b) => RANK[a.action.type] - RANK[b.action.type]);
}

const clip = (text: string, max = 400) => (text.length > max ? `${text.slice(0, max)}…` : text);
const READ_ONLY = "Tu permiso no permite cambiar este lienzo.";

/** Qué puede hacer el Oráculo, en tu nombre, en esa ficha. */
export function oracleLevel(node: EngineeringNodeData): "edit" | "fill" | "none" {
  if (isRestrictedCard(node) || isCanvasReadOnly()) return "none";
  const role = currentWorkspaceRole();
  if (canEditCard(node, role)) return "edit";
  return isFillable(node) && canFillCard(node, role) ? "fill" : "none";
}

function levelProblem(node: EngineeringNodeData): string {
  if (isRestrictedCard(node)) return "Las fichas restringidas no se cambian con IA.";
  return isCanvasReadOnly() ? READ_ONLY : "Tu permiso en esta ficha no permite este cambio.";
}

function noteText(node: EngineeringNodeData): string {
  if (node.type === "sketch-note-node") {
    const d = node.sketchNoteData;
    return [...d.textBlocks.map((b) => b.text), ...d.checklistItems.map((c) => `[${c.checked ? "x" : " "}] ${c.text}`)].join("\n");
  }
  return node.type === "calc-latex-node" ? node.calcLatexData.justificationText : node.summary ?? "";
}

/** ¿Puede programar mensajes en el chat de este espacio? */
export function canScheduleMessages(): boolean {
  const { workspaceId, chatStatus } = useCdeStore.getState();
  return Boolean(useCloudStore.getState().user && workspaceId) && chatStatus === "ready" && canCreateComment(currentWorkspaceRole());
}

type Planned = Omit<PlannedAction, "id" | "action" | "blocked"> & { blocked?: boolean; patch?: Record<string, unknown> | null };

function planOne(action: OracleAction, board: Map<string, EngineeringNodeData>, now: number, queued: number): Planned {
  const titleOf = (id: string) => board.get(id)?.title || "Sin título";
  const blocked = (title: string, problem: string): Planned => ({ title, lines: [], problems: [problem], blocked: true });

  if (isNodeTypedAction(action)) {
    const node = board.get(action.nodeId);
    if (!node) return blocked("Ficha", "La ficha ya no está en el lienzo.");
    const level = oracleLevel(node);
    // Con «Solo llenar» el calendario y las listas no se tocan (la base tampoco lo admite).
    if (level === "none" || (level === "fill" && action.type !== "budget_update")) return blocked(node.title, levelProblem(node));
    const plan = planNodeAction(node, action, { fillOnly: level === "fill", newId: () => nextUniqueId(action.type === "calendar_update" ? "evt" : "chk") });
    const problems = plan.lines.length === 0 && plan.problems.length === 0 ? ["No cambia nada: ya está así."] : plan.problems;
    return { title: node.title, lines: plan.lines, problems, patch: plan.patch, blocked: plan.patch === null };
  }

  if (action.type === "schedule_message") {
    const title = "Mensaje programado en el chat";
    if (!canScheduleMessages()) return blocked(title, "Para programar mensajes, inicia sesión y abre un espacio donde puedas escribir en el chat.");
    const schedule = parseSchedule(action.at, now);
    const { mentions } = parseMentions(action.body, mentionDirectory());
    if ("error" in schedule) return blocked(title, schedule.error);
    if (mentionsAi(mentions)) return blocked(title, "Un mensaje programado no puede avisar a @IA.");
    if (useCdeStore.getState().scheduled.length + queued >= MAX_SCHEDULED) {
      return blocked(title, `Ya tienes ${MAX_SCHEDULED} mensajes programados en este espacio.`);
    }
    const people = recipientsOf(mentions, mentionDirectory().users).length;
    return {
      title,
      lines: [
        { kind: "add", label: formatSchedule(schedule.iso), from: "", to: action.body },
        ...(people > 0 ? [{ kind: "info" as const, label: "Avisará a", from: "", to: `${people} ${people === 1 ? "persona" : "personas"} a esa hora` }] : []),
      ],
      problems: [],
    };
  }

  if (isCanvasReadOnly()) return blocked("Lienzo", READ_ONLY);
  switch (action.type) {
    case "update_node_note": {
      const node = board.get(action.nodeId);
      if (!node) return blocked("Ficha", "La ficha ya no está en el lienzo.");
      if (oracleLevel(node) !== "edit") return blocked(node.title, levelProblem(node));
      const before = noteText(node);
      return {
        title: node.title,
        lines: [
          action.mode === "replace" && before
            ? { kind: "change", label: "Reemplaza todo el texto", from: clip(before), to: clip(action.content) }
            : { kind: "add", label: "Añade texto", from: "", to: clip(action.content) },
        ],
        problems: [],
      };
    }
    case "create_text_block":
      return {
        title: action.title,
        lines: [
          { kind: "add", label: "Ficha nueva", from: "", to: clip(action.content) },
          ...(action.linkedNodeId && board.has(action.linkedNodeId)
            ? [{ kind: "add" as const, label: "Cable", from: "", to: `«${titleOf(action.linkedNodeId)}»${action.connectionLabel ? ` (${action.connectionLabel})` : ""}` }]
            : []),
        ],
        problems: [],
      };
    case "create_node":
      return { title: action.title || "Ficha nueva", lines: [{ kind: "add", label: "Ficha nueva", from: "", to: clip(action.summary ?? "Vacía") }], problems: [] };
    case "annotate_selected":
      return { title: "Guía de impresión", lines: [{ kind: "add", label: "Ficha nueva", from: "", to: "Junto a la ficha seleccionada" }], problems: [] };
    case "connect_nodes": {
      const [from, to] = [board.get(action.fromNodeId), board.get(action.toNodeId)];
      if (!from || !to) return blocked("Cable", "Una de las fichas ya no está en el lienzo.");
      if (isRestrictedCard(from) || isRestrictedCard(to)) return blocked("Cable", "Las fichas restringidas no se cambian con IA.");
      return {
        title: "Cable nuevo",
        lines: [{ kind: "add", label: "Une", from: "", to: `«${from.title}» con «${to.title}»${action.label ? ` (${action.label})` : ""}` }],
        problems: [],
      };
    }
    default:
      return {
        title: "Ordenar el lienzo",
        lines: [{ kind: "change", label: "Posición", from: "La actual", to: `${board.size} ${board.size === 1 ? "ficha" : "fichas"} en 3 zonas` }],
        problems: [],
      };
  }
}

/**
 * Plan de cada acción contra el lienzo actual. Las aceptadas se encadenan (una
 * ve lo que dejaría la anterior); las demás solo se enseñan.
 */
export function planOracleActions(
  proposed: readonly ProposedAction[],
  accepted: ReadonlySet<string>,
  now = Date.now()
): (PlannedAction & { patch?: Record<string, unknown> | null })[] {
  const board = new Map(useWorkspaceStore.getState().nodes.map((n) => [n.id, n]));
  let queued = 0;
  return proposed.map(({ id, action }) => {
    const plan = planOne(action, board, now, queued);
    if (accepted.has(id) && !plan.blocked) {
      if (action.type === "schedule_message") queued += 1;
      if (plan.patch && isNodeTypedAction(action)) {
        const node = board.get(action.nodeId)!;
        board.set(node.id, { ...node, [NODE_PAYLOAD_KEYS[node.type]]: { ...payloadOf(node), ...plan.patch } } as EngineeringNodeData);
      }
    }
    return { id, action, ...plan, blocked: plan.blocked === true };
  });
}

/** De entrada, marcado todo lo que se puede aplicar. */
export function defaultAcceptedActions(proposed: readonly ProposedAction[]): Set<string> {
  const all = new Set(proposed.map((p) => p.id));
  return new Set(planOracleActions(proposed, all).filter((p) => !p.blocked).map((p) => p.id));
}

const signature = (plan: readonly PlannedAction[], accepted: ReadonlySet<string>) =>
  JSON.stringify(plan.filter((p) => accepted.has(p.id)).map((p) => [p.id, p.blocked, p.lines]));

export type ApplyResult =
  | { status: "stale"; plan: PlannedAction[] }
  | { status: "applied"; log: string[]; undo: () => boolean; messages: Promise<string[]> };

/** Aplica lo aceptado si sigue siendo lo que se enseñó. */
export function applyOracleActions(
  proposed: readonly ProposedAction[],
  accepted: ReadonlySet<string>,
  shown: readonly PlannedAction[],
  now = Date.now()
): ApplyResult {
  const plan = planOracleActions(proposed, accepted, now);
  if (signature(plan, accepted) !== signature(shown, accepted)) return { status: "stale", plan };
  const run = plan.filter((p) => accepted.has(p.id) && !p.blocked);
  const log: string[] = [];
  const ws = () => useWorkspaceStore.getState();
  const messages = run.filter((p) => p.action.type === "schedule_message");
  let sent: Promise<(ChatMessage | null)[]> = Promise.resolve([]);

  const { undo } = applyCardsWithUndo(
    () => {
      for (const { action, title, lines, patch } of run) {
        switch (action.type) {
          case "budget_update":
          case "calendar_update":
          case "list_update": {
            if (!patch) break;
            commitWithImpact(action.nodeId, () => ws().updateNodePayload(action.nodeId, patch));
            const n = lines.filter((l) => l.kind !== "info").length;
            log.push(`«${title}»: ${n} ${n === 1 ? "cambio" : "cambios"}`);
            break;
          }
          case "update_node_note":
            if (ws().aiUpdateNodeNote(action.nodeId, action.content, action.mode)) {
              log.push(`${action.mode === "replace" ? "Texto reemplazado" : "Texto añadido"} en «${title}»`);
            }
            break;
          case "create_text_block":
            ws().aiCreateTextBlock({
              title: action.title,
              content: action.content,
              linkedNodeId: action.linkedNodeId,
              connectionLabel: action.connectionLabel,
            });
            log.push(`Ficha «${action.title}» creada`);
            break;
          case "create_node":
            ws().aiCreateNode({ type: action.nodeType, title: action.title, summary: action.summary });
            log.push(`Ficha «${title}» creada`);
            break;
          case "annotate_selected":
            ws().aiAnnotateSelected();
            log.push("Guía de impresión 3D creada");
            break;
          case "connect_nodes":
            ws().aiConnectNodes(action.fromNodeId, action.toNodeId, action.label);
            log.push(`Cable ${lines[0]?.to ?? ""}`);
            break;
          case "apply_human_layout":
          case "auto_layout":
            ws().aiApplyHumanLayout(action.type === "apply_human_layout" ? action.assignments : undefined);
            log.push("Lienzo ordenado en 3 zonas");
            break;
        }
      }
      sent = Promise.all(
        messages.map(({ action }) => {
          const schedule = action.type === "schedule_message" ? parseSchedule(action.at, now) : null;
          return action.type === "schedule_message" && schedule && "iso" in schedule
            ? scheduleChatMessage(action.body, schedule.iso)
            : Promise.resolve(null);
        })
      );
    },
    () => (run.length === 0 ? null : `Oráculo: ${run.length} ${run.length === 1 ? "acción aplicada" : "acciones aplicadas"}.`),
    { undo: () => void sent.then((list) => list.forEach((message) => message && cancelScheduledMessage(message))) }
  );

  return {
    status: "applied",
    log,
    undo,
    messages: sent.then((list) =>
      list.map((m) => (m ? `Mensaje programado para el ${formatSchedule(m.visibleAt)}` : "Un mensaje no se pudo programar"))
    ),
  };
}
