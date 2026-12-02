// ============================================================================
// ANDROS — CLIENTE DE /api/oracle/autofill (solo cliente)
// Cuota diaria amable (15 gratis, sin tope con clave propia), petición con
// cancelación y aplicación del resultado al lienzo con dos operaciones
// separadas:
//   · `updateExisting` (por `nodeId`) → la ficha del lienzo se actualiza en su
//     sitio; nunca se crea una copia. Lo que el usuario ya escribió se
//     conserva salvo que el mensaje pida cambiarlo explícitamente.
//   · `createNew` (por `templateId`) → 1 ficha nueva por plantilla marcada,
//     colocada sin solapes y cableada por expediente/lote. Sin plantillas
//     marcadas no se crea ninguna ficha.
// ============================================================================

import { getUserAiKey } from "@/store/useAiProvidersStore";
import { checkFreeQuota, recordFreeQuery } from "@/store/useAiQuotaStore";
import { useWorkspaceStore } from "@/store/useWorkspaceStore";
import type { FormField, FormSheetEngineeringNode } from "@/types/workspace";
import type { FormFieldDef, FormTemplate } from "@/types/forms";
import {
  AUTOFILL_MAX_CONTEXT_CHARS,
  localIsoDate,
  type AutofillCreateSchema,
  type AutofillFieldSchema,
  type AutofillResponse,
  type AutofillResult,
  type AutofillUpdateSchema,
  type AutofillValue,
} from "./autofill";
import { instantiateTemplate, isFieldFilled } from "./formSchema";
import { applySheetOperations, type SheetCreateOperation, type SheetUpdateOperation } from "./formActions";
import { connectedContextSummary } from "./nodeFill";

export class AutofillError extends Error {
  constructor(
    message: string,
    public code: "quota" | "network" | "service" | "aborted"
  ) {
    super(message);
  }
}

/** Qué pidió el usuario: fichas existentes a actualizar y plantillas a crear. */
export interface AutofillTargets {
  /** Fichas del lienzo seleccionadas en «Fichas ya existentes». */
  updateExisting: FormSheetEngineeringNode[];
  /** Plantillas marcadas en «Crear fichas nuevas» (vacío = 0 fichas nuevas). */
  createNew: FormTemplate[];
}

function fieldSchemas(fields: readonly (FormField | FormFieldDef)[], existing: boolean): AutofillFieldSchema[] {
  return fields
    .filter((f) => f.type !== "photo")
    .map((f) => ({
      key: f.fieldKey,
      label: f.label,
      type: f.type as Exclude<FormField["type"], "photo">,
      ...(f.unit ? { unit: f.unit } : {}),
      ...(f.type === "select" ? { options: f.options ?? [] } : {}),
      // En una ficha existente se envía lo ya escrito para conservarlo.
      ...(existing && "value" in f && isFieldFilled(f) ? { current: f.value } : {}),
    }));
}

/** Payload de la petición: dos listas separadas. */
export function buildAutofillPayload(targets: AutofillTargets): {
  updateExisting: AutofillUpdateSchema[];
  createNew: AutofillCreateSchema[];
} {
  return {
    updateExisting: targets.updateExisting.map((node, i) => ({
      ref: `C${i + 1}`,
      nodeId: node.id,
      title: node.title,
      category: node.formSheetData.category,
      ...(node.formSheetData.area ? { area: node.formSheetData.area } : {}),
      existing: true as const,
      fields: fieldSchemas(node.formSheetData.fields, true),
    })),
    createNew: targets.createNew.map((template, i) => ({
      ref: `F${i + 1}`,
      templateId: template.id,
      title: template.title,
      category: template.category,
      existing: false as const,
      fields: fieldSchemas(template.fields, false),
    })),
  };
}

/**
 * (Sprint 24) Resumen de los nodos conectados a las fichas del lienzo elegidas,
 * para que la IA complete con datos reales del proyecto. Vacío si no hay.
 */
export function autofillContextFor(existing: readonly FormSheetEngineeringNode[]): string {
  const { nodes, connections } = useWorkspaceStore.getState();
  const parts: string[] = [];
  for (const node of existing) {
    const summary = connectedContextSummary(node.id, nodes, connections);
    if (summary) parts.push(`Ficha «${node.title.slice(0, 80)}» conectada a:\n${summary}`);
  }
  return parts.join("\n\n").slice(0, AUTOFILL_MAX_CONTEXT_CHARS);
}

export interface AutofillOutcome {
  created: number;
  updated: number;
  filledFields: number;
  reviewFields: number;
  notes: string;
}

/**
 * Aplica los valores a los campos de una ficha. En una ficha existente, un
 * campo que ya tiene dato solo cambia con un valor explícito del mensaje
 * (`needsReview: false`); los valores sugeridos solo llenan campos vacíos.
 */
function applyValues(fields: FormField[], values: Record<string, AutofillValue>, existing: boolean) {
  let filled = 0;
  let review = 0;
  const next = fields.map((field) => {
    const v = values[field.fieldKey];
    if (!v || field.type === "photo") return field;
    const hasValue = v.value !== null && v.value !== "";
    if (existing && isFieldFilled(field) && (v.needsReview || !hasValue)) return field;
    if (hasValue) filled += 1;
    if (v.needsReview) review += 1;
    return {
      ...field,
      ...(hasValue ? { value: v.value } : {}),
      ...(v.needsReview ? { needsReview: true } : { needsReview: undefined }),
    };
  });
  return { fields: next, filled, review };
}

export async function runAutofill(
  rawText: string,
  targets: AutofillTargets,
  signal?: AbortSignal
): Promise<AutofillOutcome> {
  const quota = checkFreeQuota();
  if (!quota.ok) throw new AutofillError(quota.message, "quota");

  const payload = buildAutofillPayload(targets);
  const sendable = {
    updateExisting: payload.updateExisting.filter((s) => s.fields.length > 0),
    createNew: payload.createNew.filter((s) => s.fields.length > 0),
  };
  if (sendable.updateExisting.length + sendable.createNew.length === 0) {
    throw new AutofillError("Las fichas elegidas no tienen campos que la IA pueda llenar.", "service");
  }

  const context = autofillContextFor(targets.updateExisting);
  const apiKey = getUserAiKey("gemini");
  let res: Response;
  try {
    res = await fetch("/api/oracle/autofill", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        rawText,
        ...sendable,
        ...(context ? { context } : {}),
        today: localIsoDate(),
        ...(apiKey ? { apiKey } : {}),
      }),
      signal,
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
  return applyAutofillResult(data, targets);
}

/**
 * Aplica la respuesta respetando lo que el usuario pidió (y nada más):
 *   · solo se actualizan los `nodeId` de `targets.updateExisting`;
 *   · solo se crean fichas para las plantillas de `targets.createNew`.
 * Un resultado con otro `nodeId` o `templateId` se ignora.
 */
export function applyAutofillResult(result: AutofillResult, targets: AutofillTargets): AutofillOutcome {
  const outcome: AutofillOutcome = { created: 0, updated: 0, filledFields: 0, reviewFields: 0, notes: result.notes };
  const allowedNodes = new Set(targets.updateExisting.map((n) => n.id));
  const templates = new Map(targets.createNew.map((t) => [t.id, t] as const));
  const existingByGroup = new Map<string, string>();

  const updates: SheetUpdateOperation[] = [];
  for (const r of result.updateExisting) {
    if (!allowedNodes.has(r.nodeId)) continue;
    updates.push({
      nodeId: r.nodeId,
      patch: (latest) => {
        const applied = applyValues(latest.fields, r.values, true);
        outcome.filledFields += applied.filled;
        outcome.reviewFields += applied.review;
        return {
          fields: applied.fields,
          aiFilled: true,
          ...(r.group && r.group !== "Lote" && !latest.batchLabel ? { batchLabel: r.group } : {}),
        };
      },
    });
    if (!existingByGroup.has(r.group)) existingByGroup.set(r.group, r.nodeId);
  }

  const creates: SheetCreateOperation[] = [];
  for (const r of result.createNew) {
    const template = templates.get(r.templateId);
    if (!template) continue;
    const { title, data } = instantiateTemplate(template);
    const applied = applyValues(data.fields, r.values, false);
    outcome.filledFields += applied.filled;
    outcome.reviewFields += applied.review;
    const label = r.group && r.group !== "Lote" ? r.group : "";
    creates.push({
      templateId: template.id,
      title: label ? `${title} · ${label}`.slice(0, 120) : title,
      data: { ...data, fields: applied.fields, aiFilled: true, ...(label ? { batchLabel: label } : {}) },
      group: r.group,
    });
  }

  const ops = applySheetOperations(updates, creates, new Set(templates.keys()));
  outcome.updated = ops.updated.length;
  outcome.created = ops.created.length;

  // Una ficha que ya estaba en el lienzo se cablea con las nuevas de su mismo expediente.
  const ws = useWorkspaceStore.getState();
  const linked = new Set<string>();
  const createdByTemplate = new Map(ops.createdTemplateIds.map((id, i) => [id, ops.created[i]] as const));
  for (const sheet of creates) {
    const newId = createdByTemplate.get(sheet.templateId);
    const existingId = existingByGroup.get(sheet.group);
    if (!newId || !existingId || linked.has(sheet.group) || !ops.updated.includes(existingId)) continue;
    linked.add(sheet.group);
    ws.aiConnectNodes(existingId, newId, sheet.group.length <= 40 ? `Expediente: ${sheet.group}` : "Mismo expediente");
  }
  return outcome;
}
