// ============================================================================
// ANDROS — CLIENTE DE /api/oracle/autofill (solo cliente)
// Dos pasos: 1) pedir a la IA una PROPUESTA (no toca el lienzo) y 2) aplicar lo
// que la persona dejó marcado en la vista previa, con un solo «Deshacer».
//   · Fichas del lienzo → se cambian en su sitio: los campos vacíos marcados de
//     entrada y los que ya tenían dato, solo si la persona los marca.
//   · Plantillas → exactamente 1 ficha nueva por plantilla.
//   · Permisos por ficha (espejo de can_edit_card / fill_card_values): las
//     restringidas no van a la IA y con «Solo llenar contenido» solo entran
//     datos literales (la marca «Sugerido» no se podría guardar).
// ============================================================================

import { getUserAiKey } from "@/store/useAiProvidersStore";
import { checkFreeQuota, recordFreeQuery } from "@/store/useAiQuotaStore";
import { isCanvasReadOnly } from "@/store/useCollabStore";
import { useWorkspaceStore } from "@/store/useWorkspaceStore";
import type { EngineeringNodeData, FormField, FormFieldValue, FormSheetEngineeringNode, FormSheetPayload } from "@/types/workspace";
import type { FormTemplate } from "@/types/forms";
import {
  AUTOFILL_MAX_CONTEXT_CHARS,
  localIsoDate,
  type AutofillFieldSchema,
  type AutofillRequest,
  type AutofillRequestBody,
  type AutofillResponse,
  type AutofillResult,
  type AutofillValue,
} from "./autofill";
import { formatFieldValue, instantiateTemplate, isFieldFilled } from "./formSchema";
import { insertSheetBatch, patchFormSheet } from "./formActions";
import { connectedContextSummary } from "./nodeFill";
import { canEditCard, canFillCard, isFillable, isRestrictedCard, withoutRestricted } from "@/lib/access/cardAccess";
import { currentWorkspaceRole } from "@/lib/access/workspaceRole";
import { applyCardsWithUndo } from "@/lib/canvas/undoable";

export class AutofillError extends Error {
  constructor(
    message: string,
    public code: "quota" | "network" | "service" | "aborted"
  ) {
    super(message);
  }
}

/** Lo que eligió la persona: fichas del lienzo y plantillas, por separado. */
export interface AutofillTargets {
  updateExisting: FormSheetEngineeringNode[];
  createNew: FormTemplate[];
}

export type AutofillCardLevel = "edit" | "fill" | "none";

/** Qué puede hacer la IA, en tu nombre, en ESA ficha. */
export function autofillLevel(node: EngineeringNodeData): AutofillCardLevel {
  if (node.type !== "form-sheet-node" || !isFillable(node) || isRestrictedCard(node) || isCanvasReadOnly()) return "none";
  const role = currentWorkspaceRole();
  return canEditCard(node, role) ? "edit" : canFillCard(node, role) ? "fill" : "none";
}

function fieldSchemas(fields: readonly (Omit<FormField, "value"> & { value?: FormFieldValue })[], withCurrent: boolean): AutofillFieldSchema[] {
  return fields
    .filter((f) => f.type !== "photo")
    .map((f) => ({
      key: f.fieldKey,
      label: f.label,
      type: f.type as AutofillFieldSchema["type"],
      ...(f.unit ? { unit: f.unit } : {}),
      ...(f.type === "select" ? { options: f.options ?? [] } : {}),
      ...(withCurrent && isFieldFilled(f as FormField) ? { current: f.value as string | number | boolean } : {}),
    }));
}

/** Petición: existentes (por `nodeId`, con lo ya escrito) aparte de las nuevas (por `templateId`). */
export function buildAutofillPayload(targets: AutofillTargets): AutofillRequest {
  return {
    updateExisting: targets.updateExisting.map((node, i) => ({
      ref: `C${i + 1}`,
      nodeId: node.id,
      title: node.title,
      category: node.formSheetData.category,
      fields: fieldSchemas(node.formSheetData.fields, true),
    })),
    createNew: targets.createNew.map((template, i) => ({
      ref: `F${i + 1}`,
      templateId: template.id,
      title: template.title,
      category: template.category,
      fields: fieldSchemas(template.fields, false),
    })),
  };
}

/**
 * (Sprint 24) Resumen de los nodos conectados a las fichas del lienzo elegidas,
 * para que la IA complete con datos reales del proyecto. Vacío si no hay.
 */
export function autofillContextFor(sheets: readonly FormSheetEngineeringNode[]): string {
  const state = useWorkspaceStore.getState();
  const { nodes, connections } = withoutRestricted(state.nodes, state.connections);
  const parts: string[] = [];
  for (const sheet of sheets) {
    const summary = connectedContextSummary(sheet.id, nodes, connections);
    if (summary) parts.push(`Ficha «${sheet.title.slice(0, 80)}» conectada a:\n${summary}`);
  }
  return parts.join("\n\n").slice(0, AUTOFILL_MAX_CONTEXT_CHARS);
}

// ----------------------------------------------------------------------------
// Propuesta (vista previa)
// ----------------------------------------------------------------------------

/** Un valor propuesto para un campo. `id` es estable dentro de la propuesta. */
export interface AutofillChange {
  id: string;
  fieldKey: string;
  label: string;
  /** `existing`: el campo ya tenía dato (nunca se marca solo). */
  kind: "new" | "existing";
  /** Texto visible de antes («» si estaba vacío) y de después, con su unidad. */
  from: string;
  to: string;
  /** Valor que había al proponer: si cambia antes de aplicar, se respeta. */
  previous: FormFieldValue;
  value: AutofillValue;
}

interface ProposalSheetBase {
  title: string;
  group: string;
  changes: AutofillChange[];
}

export type AutofillProposalSheet =
  | (ProposalSheetBase & { target: "existing"; nodeId: string; level: "edit" | "fill"; /** Sugeridos que tu permiso no deja guardar. */ withheld: number })
  | (ProposalSheetBase & { target: "new"; template: FormTemplate });

export interface AutofillProposal {
  sheets: AutofillProposalSheet[];
  notes: string;
}

function shown(field: Pick<FormField, "type" | "unit">, value: FormFieldValue): string {
  const text = formatFieldValue({ ...field, value } as FormField);
  return text && field.unit && field.type === "number" ? `${text} ${field.unit}` : text;
}

/** Cruza el resultado validado con lo PEDIDO y con los permisos de ahora mismo. */
export function buildProposal(result: AutofillResult, targets: AutofillTargets): AutofillProposal {
  const sheets: AutofillProposalSheet[] = [];
  const latest = new Map(useWorkspaceStore.getState().nodes.map((n) => [n.id, n]));
  for (const node of targets.updateExisting) {
    const update = result.updateExisting.find((u) => u.nodeId === node.id);
    const current = latest.get(node.id);
    if (!update || current?.type !== "form-sheet-node") continue;
    const level = autofillLevel(current);
    if (level === "none") continue;
    const changes: AutofillChange[] = [];
    let withheld = 0;
    for (const field of current.formSheetData.fields) {
      // El campo pudo llenarse mientras la IA respondía: manda cómo está AHORA.
      const filled = isFieldFilled(field);
      const value = update.existingValues[field.fieldKey] ?? update.newValues[field.fieldKey];
      if (!value || field.type === "photo" || (filled && value.suggested)) continue;
      if (value.suggested && level === "fill") {
        withheld += 1;
        continue;
      }
      changes.push({
        id: `${node.id}|${field.id}`,
        fieldKey: field.fieldKey,
        label: field.label,
        kind: filled ? "existing" : "new",
        from: filled ? shown(field, field.value) : "",
        to: shown(field, value.value),
        previous: field.value,
        value,
      });
    }
    sheets.push({ target: "existing", nodeId: node.id, level, withheld, title: current.title, group: update.group, changes });
  }
  for (const template of targets.createNew) {
    const create = result.createNew.find((c) => c.templateId === template.id);
    if (!create) continue;
    sheets.push({
      target: "new",
      template,
      title: template.title,
      group: create.group,
      changes: template.fields.flatMap((field) => {
        const value = create.newValues[field.fieldKey];
        return value && field.type !== "photo"
          ? [{ id: `${template.id}|${field.id}`, fieldKey: field.fieldKey, label: field.label, kind: "new" as const, from: "", to: shown(field, value.value), previous: null, value }]
          : [];
      }),
    });
  }
  return { sheets, notes: result.notes };
}

/** Lo que sale marcado en la vista previa: campos vacíos sí; con dato, nunca. */
export function defaultAccepted(proposal: AutofillProposal): Set<string> {
  return new Set(proposal.sheets.flatMap((s) => s.changes.filter((c) => c.kind === "new").map((c) => c.id)));
}

export async function requestAutofill(
  rawText: string,
  requested: AutofillTargets,
  options: { suggestMissing?: boolean; signal?: AbortSignal } = {}
): Promise<AutofillProposal> {
  // Una ficha restringida (o en la que no puedes escribir) no se manda a la IA ni siquiera vacía.
  const targets: AutofillTargets = {
    updateExisting: requested.updateExisting.filter((n) => autofillLevel(n) !== "none"),
    createNew: isCanvasReadOnly() ? [] : requested.createNew,
  };
  if (targets.updateExisting.length + targets.createNew.length === 0) {
    throw new AutofillError(
      requested.updateExisting.some(isRestrictedCard)
        ? "Las fichas restringidas no se llenan con IA."
        : "Tu permiso no permite llenar las fichas elegidas.",
      "service"
    );
  }
  const quota = checkFreeQuota();
  if (!quota.ok) throw new AutofillError(quota.message, "quota");

  const payload = buildAutofillPayload(targets);
  const context = autofillContextFor(targets.updateExisting);
  const apiKey = getUserAiKey("gemini");
  const body: AutofillRequestBody = {
    rawText,
    updateExisting: payload.updateExisting.filter((s) => s.fields.length > 0),
    createNew: payload.createNew.filter((s) => s.fields.length > 0),
    today: localIsoDate(),
    suggestMissing: options.suggestMissing === true,
    ...(context ? { context } : {}),
    ...(apiKey ? { apiKey } : {}),
  };
  let res: Response;
  try {
    res = await fetch("/api/oracle/autofill", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: options.signal,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw new AutofillError("Cancelado.", "aborted");
    throw new AutofillError("No hay conexión con Andros. Comprueba tu Internet (o que el servidor esté en marcha).", "network");
  }

  let data: AutofillResponse | null = null;
  try {
    data = (await res.json()) as AutofillResponse;
  } catch {
    data = null;
  }
  if (!data) {
    throw new AutofillError(
      res.status === 408 || res.status === 504
        ? "El servidor tardó demasiado en responder."
        : `El servidor respondió ${res.status}. Inténtalo de nuevo.`,
      "service"
    );
  }
  if (!data.ok) {
    throw new AutofillError(
      data.issue.message,
      data.issue.code === "daily_limit" ? "quota" : data.issue.code === "network" ? "network" : "service"
    );
  }
  recordFreeQuery();
  return buildProposal(data, targets);
}

// ----------------------------------------------------------------------------
// Aplicar lo aceptado
// ----------------------------------------------------------------------------

export interface AutofillOutcome {
  created: number;
  updated: number;
  filledFields: number;
  suggestedFields: number;
  /** Campos que alguien cambió entre la vista previa y «Aplicar»: se respetan. */
  conflicts: number;
}

const withValue = (field: FormField, value: AutofillValue): FormField => ({
  ...field,
  value: value.value,
  needsReview: value.needsReview ? true : undefined,
  suggested: value.suggested ? true : undefined,
});

export function applyAutofillProposal(proposal: AutofillProposal, accepted: ReadonlySet<string>): AutofillOutcome {
  const outcome: AutofillOutcome = { created: 0, updated: 0, filledFields: 0, suggestedFields: 0, conflicts: 0 };
  const count = (value: AutofillValue) => {
    outcome.filledFields += 1;
    if (value.suggested) outcome.suggestedFields += 1;
  };

  applyCardsWithUndo(
    () => {
      const toCreate: { title: string; data: FormSheetPayload; group: string }[] = [];
      const existingByGroup = new Map<string, string>();
      for (const sheet of proposal.sheets) {
        const picks = sheet.changes.filter((c) => accepted.has(c.id));
        const label = sheet.group !== "Lote" ? sheet.group : "";
        if (sheet.target === "new") {
          const { title, data } = instantiateTemplate(sheet.template);
          const fields = data.fields.map((field) => {
            const pick = picks.find((c) => c.fieldKey === field.fieldKey);
            if (!pick) return field;
            count(pick.value);
            return withValue(field, pick.value);
          });
          toCreate.push({
            title: label ? `${title} · ${label}`.slice(0, 120) : title,
            data: { ...data, fields, ...(picks.length > 0 ? { aiFilled: true } : {}), ...(label ? { batchLabel: label } : {}) },
            group: sheet.group,
          });
          continue;
        }
        if (picks.length === 0) continue;
        // El permiso se vuelve a mirar al aplicar (pudo cambiar con la vista previa abierta).
        const node = useWorkspaceStore.getState().nodes.find((n) => n.id === sheet.nodeId);
        const level = node ? autofillLevel(node) : "none";
        if (level === "none") {
          outcome.conflicts += picks.length;
          continue;
        }
        const ok = patchFormSheet(sheet.nodeId, (data) => {
          let touched = 0;
          const fields = data.fields.map((field) => {
            const pick = picks.find((c) => c.id === `${sheet.nodeId}|${field.id}`);
            if (!pick || field.type === "photo") return field;
            if (field.value !== pick.previous || (level === "fill" && pick.value.suggested)) {
              outcome.conflicts += 1;
              return field;
            }
            count(pick.value);
            touched += 1;
            return withValue(field, pick.value);
          });
          if (touched === 0) return null;
          return { fields, aiFilled: true, ...(label && !data.batchLabel ? { batchLabel: label } : {}) };
        });
        if (!ok) continue;
        outcome.updated += 1;
        if (!existingByGroup.has(sheet.group)) existingByGroup.set(sheet.group, sheet.nodeId);
      }

      const newIds = insertSheetBatch(toCreate);
      outcome.created = newIds.length;
      // Una ficha que ya estaba en el lienzo se cablea con la primera nueva de su mismo expediente.
      const linked = new Set<string>();
      toCreate.forEach((sheet, i) => {
        const existingId = existingByGroup.get(sheet.group);
        if (!existingId || sheet.group === "Lote" || linked.has(sheet.group)) return;
        linked.add(sheet.group);
        useWorkspaceStore.getState().aiConnectNodes(
          existingId,
          newIds[i],
          sheet.group.length <= 40 ? `Expediente: ${sheet.group}` : "Mismo expediente"
        );
      });
    },
    () => {
      if (outcome.created + outcome.updated === 0) return null;
      const plural = (n: number, one: string, many: string) => (n > 0 ? `${n} ${n === 1 ? one : many}` : "");
      return `Listo: ${[
        plural(outcome.updated, "ficha actualizada", "fichas actualizadas"),
        plural(outcome.created, "ficha nueva", "fichas nuevas"),
        plural(outcome.filledFields, "campo con dato", "campos con dato"),
        plural(outcome.suggestedFields, "sugerido por confirmar", "sugeridos por confirmar"),
        plural(outcome.conflicts, "respetado porque cambió", "respetados porque cambiaron"),
      ]
        .filter(Boolean)
        .join(" · ")}.`;
    }
  );
  return outcome;
}
