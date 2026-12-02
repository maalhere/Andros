"use client";

import { track } from "@/lib/analytics/telemetry";
import React, { useMemo, useRef, useState } from "react";
import { Check, ChevronDown, ClipboardList, FilePlus2, KeyRound, Loader2, ShieldAlert, Sparkles, X } from "lucide-react";
import { useFormsLibraryStore } from "@/store/useFormsLibraryStore";
import { useWorkspaceStore } from "@/store/useWorkspaceStore";
import { useAiProvidersStore } from "@/store/useAiProvidersStore";
import { freeQueriesLeft, hasOwnGeminiKey, useAiQuotaStore } from "@/store/useAiQuotaStore";
import { useCanvasReadOnly } from "@/store/useCollabStore";
import { toast } from "@/store/useToastStore";
import { useSubmitGuard } from "@/hooks/useSubmitGuard";
import { AutofillError, autofillContextFor, runAutofill } from "@/lib/forms/autofillClient";
import { AUTOFILL_MAX_RAW_CHARS, AUTOFILL_MAX_REQUEST_SHEETS, autofillActionLabel } from "@/lib/forms/autofill";
import { isFieldFilled } from "@/lib/forms/formSchema";
import { findCatalogTemplate } from "@/lib/forms/templateCatalog";
import type { FormTemplate } from "@/types/forms";
import { BUTTON_PRIMARY, BUTTON_SECONDARY, SocialDialog } from "@/components/social/SocialDialog";
import type { FormSheetEngineeringNode } from "@/types/workspace";

// ============================================================================
// ANDROS — «LLENAR FICHAS CON IA» (desde la Librería de fichas y el Oráculo)
// Dos secciones separadas:
//   1. Fichas ya existentes en el lienzo (prioritaria): se actualizan en su
//      sitio, sin copias. La ficha abierta o seleccionada llega marcada.
//   2. Crear fichas nuevas: solo las plantillas marcadas aquí crean fichas
//      (exactamente 1 por plantilla). Sin marcas → 0 fichas nuevas.
// La IA coloca primero los datos del texto y completa lo que falte con
// valores plausibles marcados «Revisar».
// ============================================================================

const normalize = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();

const IGNORED_WORDS = new Set(["ficha", "nota", "datos", "registro", "tecnicos", "medicion", "logistica"]);

/** Palabras distintivas del título de un formato («historial», «receta»…). */
function titleWords(title: string): string[] {
  return normalize(title)
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 5 && !IGNORED_WORDS.has(w));
}

const EXAMPLE_TEXT =
  "Paciente María López, 34 años, viene por migraña hace 3 días, PA 120/80, sin alergias, recetar ibuprofeno 400mg cada 8h por 3 días y citar en 1 semana";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const emptyCount = (node: FormSheetEngineeringNode) =>
  node.formSheetData.fields.filter((f) => f.type !== "photo" && !isFieldFilled(f)).length;

export const AutoFillPanel: React.FC<{ onDone?: () => void }> = ({ onDone }) => {
  const ownTemplates = useFormsLibraryStore((s) => s.templates);
  const preselect = useFormsLibraryStore((s) => s.preselectTemplateIds);
  const preselectSheets = useFormsLibraryStore((s) => s.preselectSheetIds);
  // (Sprint 23) Una plantilla del catálogo elegida con «Llenar con IA» se suma
  // a la lista sin guardarse en la librería personal.
  const templates = useMemo<FormTemplate[]>(() => {
    const fromCatalog = preselect
      .map(findCatalogTemplate)
      .filter((t): t is NonNullable<typeof t> => Boolean(t) && !ownTemplates.some((o) => o.id === t?.id));
    return [...fromCatalog, ...ownTemplates];
  }, [preselect, ownTemplates]);
  const nodes = useWorkspaceStore((s) => s.nodes);
  const readOnly = useCanvasReadOnly();
  // Se suscribe al contador para refrescar «quedan N consultas».
  useAiQuotaStore((s) => s.used);
  useAiProvidersStore((s) => s.keys);

  // Todas las fichas del espacio actual (incluidas las preestablecidas recién creadas).
  const existingSheets = useMemo(
    () =>
      nodes.filter(
        (n): n is FormSheetEngineeringNode =>
          n.type === "form-sheet-node" && n.formSheetData.fields.some((f) => f.type !== "photo")
      ),
    [nodes]
  );

  const [rawText, setRawText] = useState("");
  // Sección 1: la ficha desde la que se abrió o la seleccionada en el lienzo.
  const [pickedExisting, setPickedExisting] = useState<Set<string>>(() => {
    const { selectedNodeId, nodes: current } = useWorkspaceStore.getState();
    const ids = new Set(preselectSheets);
    const selected = current.find((n) => n.id === selectedNodeId);
    if (selected?.type === "form-sheet-node") ids.add(selected.id);
    return new Set([...ids].slice(0, AUTOFILL_MAX_REQUEST_SHEETS));
  });
  // Sección 2: solo lo que el usuario marque (o la plantilla con la que abrió «Llenar con IA»).
  const [pickedNew, setPickedNew] = useState<Set<string>>(() => new Set(preselect));
  const [newOpen, setNewOpen] = useState(() => preselect.length > 0);
  const [error, setError] = useState<string | null>(null);
  const { pending, run } = useSubmitGuard();
  const abortRef = useRef<AbortController | null>(null);

  // Solo se cuentan las fichas que siguen en el lienzo.
  const selectedExisting = useMemo(
    () => existingSheets.filter((n) => pickedExisting.has(n.id)),
    [existingSheets, pickedExisting]
  );
  const selectedNew = useMemo(() => templates.filter((t) => pickedNew.has(t.id)), [templates, pickedNew]);
  const total = selectedExisting.length + selectedNew.length;

  // Pista local (0 ms, sin IA): plantillas que el texto menciona por su nombre.
  // Solo se resaltan; NUNCA se marcan solas (no se crean fichas sin pedirlo).
  const mentioned = useMemo(() => {
    const text = normalize(rawText);
    if (text.length < 8) return new Set<string>();
    return new Set(templates.filter((t) => titleWords(t.title).some((w) => text.includes(w.slice(0, 6)))).map((t) => t.id));
  }, [rawText, templates]);

  const ownKey = hasOwnGeminiKey();
  const left = freeQueriesLeft();

  const toggleIn = (setter: React.Dispatch<React.SetStateAction<Set<string>>>, id: string) => {
    setError(null);
    setter((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else if (total < AUTOFILL_MAX_REQUEST_SHEETS) next.add(id);
      else toast({ message: `Puedes llenar hasta ${AUTOFILL_MAX_REQUEST_SHEETS} fichas a la vez.`, tone: "error" });
      return next;
    });
  };

  const submit = () =>
    run(async () => {
      setError(null);
      const text = rawText.trim();
      if (total === 0) {
        setError("Elige al menos una ficha existente o marca una plantilla en «Crear fichas nuevas».");
        return;
      }
      // (Sprint 24) Una ficha conectada a otros nodos puede llenarse solo con ese contexto.
      if (!text && !autofillContextFor(selectedExisting)) {
        setError("Escribe o pega la información que quieres pasar a las fichas.");
        return;
      }
      abortRef.current = new AbortController();
      try {
        const outcome = await runAutofill(
          text,
          { updateExisting: selectedExisting, createNew: selectedNew },
          abortRef.current.signal
        );
        track("form_autofilled", { created: outcome.created, updated: outcome.updated, fields: outcome.filledFields });
        const parts = [
          outcome.updated > 0 ? plural(outcome.updated, "ficha actualizada", "fichas actualizadas") : "",
          outcome.created > 0 ? plural(outcome.created, "ficha nueva", "fichas nuevas") : "",
          plural(outcome.filledFields, "campo con dato", "campos con dato"),
          outcome.reviewFields > 0 ? `${outcome.reviewFields} sugerido${outcome.reviewFields === 1 ? "" : "s"} por revisar` : "",
        ].filter(Boolean);
        toast({
          message: `Listo: ${parts.join(" · ")}.${outcome.notes ? ` ${outcome.notes}` : ""}`,
          tone: "success",
          durationMs: 7000,
        });
        setRawText("");
        onDone?.();
      } catch (err) {
        if (err instanceof AutofillError && err.code === "aborted") return;
        setError(err instanceof Error ? err.message : "No se pudieron llenar las fichas.");
      } finally {
        abortRef.current = null;
      }
    });

  if (readOnly) {
    return (
      <p className="text-xs text-andros-muted">
        La sala está llena: este espacio está en solo lectura y no se pueden crear ni llenar fichas.
      </p>
    );
  }

  const row = (opts: {
    id: string;
    active: boolean;
    onToggle: () => void;
    icon: React.ReactNode;
    label: string;
    meta?: string;
    badge?: string;
  }) => (
    <li key={opts.id}>
      <button
        type="button"
        role="checkbox"
        aria-checked={opts.active}
        onClick={opts.onToggle}
        className={`w-full min-h-11 md:min-h-9 px-3 py-1.5 rounded-xl border text-left text-xs flex items-center gap-2 active:scale-[0.96] spring-micro ${
          opts.active
            ? "bg-andros-accent/10 border-andros-accent text-andros-primary"
            : "border-andros-border text-andros-muted hover:text-andros-primary hover:border-andros-border-active"
        }`}
      >
        <span
          className={`w-4 h-4 shrink-0 rounded-[5px] border flex items-center justify-center ${
            opts.active ? "bg-andros-accent-fill border-andros-accent text-white" : "border-andros-border"
          }`}
          aria-hidden="true"
        >
          {opts.active && <Check className="w-3 h-3" />}
        </span>
        <span className={opts.active ? "text-andros-accent-ink" : ""} aria-hidden="true">
          {opts.icon}
        </span>
        <span className="min-w-0 flex-1 truncate font-medium">{opts.label}</span>
        {opts.meta && <span className="shrink-0 text-[11px] text-andros-muted">{opts.meta}</span>}
        {opts.badge && (
          <span className="shrink-0 px-1.5 rounded-md border border-andros-border text-[10px] text-andros-muted">{opts.badge}</span>
        )}
      </button>
    </li>
  );

  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <label htmlFor="autofill-raw" className="block text-xs font-medium text-andros-primary">
          Información en bruto
        </label>
        <textarea
          id="autofill-raw"
          value={rawText}
          onChange={(e) => {
            setRawText(e.target.value.slice(0, AUTOFILL_MAX_RAW_CHARS));
            setError(null);
          }}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void submit();
          }}
          rows={5}
          placeholder={`Ejemplo: ${EXAMPLE_TEXT}`}
          aria-describedby="autofill-raw-help"
          aria-invalid={Boolean(error) && !rawText.trim()}
          className="w-full resize-y rounded-xl bg-andros-canvas border border-andros-border focus:border-andros-accent outline-none p-3 text-sm leading-relaxed text-andros-primary placeholder:text-andros-muted"
        />
        <div id="autofill-raw-help" className="flex items-center justify-between gap-2 text-[11px] text-andros-muted">
          <span>Notas rápidas, dictado o transcripción, tal como te llegan. Aunque sea breve, la IA completa lo que falte.</span>
          <span className="shrink-0 font-mono tabular-nums">
            {rawText.length}/{AUTOFILL_MAX_RAW_CHARS}
          </span>
        </div>
        {!rawText && (
          <button
            type="button"
            onClick={() => setRawText(EXAMPLE_TEXT)}
            className="min-h-11 md:min-h-0 text-[11px] text-andros-accent-ink underline underline-offset-2"
          >
            Usar el texto de ejemplo
          </button>
        )}
      </div>

      {/* Sección 1 — Fichas ya existentes en el lienzo (prioritaria) */}
      <section aria-labelledby="autofill-existing-title" className="space-y-2">
        <div className="flex items-baseline justify-between gap-2">
          <h3 id="autofill-existing-title" className="text-xs font-medium text-andros-primary">
            Fichas ya existentes en el lienzo
          </h3>
          {existingSheets.length > 0 && (
            <span className="text-[11px] text-andros-muted">{plural(selectedExisting.length, "elegida", "elegidas")}</span>
          )}
        </div>
        <p className="text-[11px] leading-relaxed text-andros-muted">
          Solo se actualizarán las fichas que selecciones aquí (no se crearán copias).
        </p>
        {existingSheets.length === 0 ? (
          <p className="text-xs text-andros-muted">Este espacio todavía no tiene fichas. Crea una nueva abajo.</p>
        ) : (
          <ul className="space-y-1.5 max-h-52 overflow-y-auto pr-0.5" aria-label="Fichas ya existentes en el lienzo">
            {existingSheets.map((n) => {
              const empty = emptyCount(n);
              return row({
                id: n.id,
                active: pickedExisting.has(n.id),
                onToggle: () => toggleIn(setPickedExisting, n.id),
                icon: <ClipboardList className="w-3.5 h-3.5" />,
                label: n.title.slice(0, 60),
                meta: n.formSheetData.area ? `@${n.formSheetData.area}` : undefined,
                badge: empty > 0 ? plural(empty, "vacío", "vacíos") : "completa",
              });
            })}
          </ul>
        )}
      </section>

      {/* Sección 2 — Crear fichas nuevas (colapsable) */}
      <section aria-labelledby="autofill-new-title" className="rounded-xl border border-andros-border">
        <button
          type="button"
          onClick={() => setNewOpen((v) => !v)}
          aria-expanded={newOpen}
          aria-controls="autofill-new-panel"
          className="w-full min-h-11 md:min-h-10 px-3 flex items-center gap-2 text-left"
        >
          <FilePlus2 className="w-3.5 h-3.5 text-andros-accent-ink" aria-hidden="true" />
          <span id="autofill-new-title" className="flex-1 text-xs font-medium text-andros-primary">
            Crear fichas nuevas
          </span>
          <span className="text-[11px] text-andros-muted">
            {selectedNew.length > 0 ? plural(selectedNew.length, "marcada", "marcadas") : "ninguna"}
          </span>
          <ChevronDown
            className={`w-4 h-4 text-andros-muted transition-transform motion-reduce:transition-none ${newOpen ? "rotate-180" : ""}`}
            aria-hidden="true"
          />
        </button>
        {newOpen && (
          <div id="autofill-new-panel" className="px-3 pb-3 space-y-2">
            <p className="text-[11px] leading-relaxed text-andros-muted">
              Se crea exactamente 1 ficha por cada plantilla que marques. Si no marcas ninguna, no se crea ninguna ficha nueva.
            </p>
            {templates.length === 0 ? (
              <p className="text-xs text-andros-muted">Tu librería está vacía. Crea un formato en «Mis formatos».</p>
            ) : (
              <ul className="space-y-1.5 max-h-52 overflow-y-auto pr-0.5" aria-label="Plantillas para crear fichas nuevas">
                {templates.map((t) =>
                  row({
                    id: t.id,
                    active: pickedNew.has(t.id),
                    onToggle: () => toggleIn(setPickedNew, t.id),
                    icon: <FilePlus2 className="w-3.5 h-3.5" />,
                    label: t.title,
                    meta: t.category,
                    badge: mentioned.has(t.id) && !pickedNew.has(t.id) ? "mencionada en tu texto" : undefined,
                  })
                )}
              </ul>
            )}
          </div>
        )}
      </section>

      {/* Privacidad y cuota */}
      {ownKey ? (
        <p className="flex items-start gap-2 text-[11px] leading-relaxed text-andros-muted">
          <KeyRound className="w-3.5 h-3.5 mt-0.5 shrink-0 text-andros-success" aria-hidden="true" />
          Se usa tu propia clave de Gemini (sin límite diario de Andros).
        </p>
      ) : (
        <div className="flex items-start gap-2 px-3 py-2.5 rounded-xl border border-andros-border bg-andros-surface text-[11px] leading-relaxed text-andros-muted">
          <ShieldAlert className="w-3.5 h-3.5 mt-0.5 shrink-0 text-andros-warning" aria-hidden="true" />
          <p>
            Se usará la clave compartida del servidor (te quedan{" "}
            <span className="font-mono tabular-nums text-andros-primary">{left}</span> consultas hoy). Evita datos clínicos
            o personales identificables, o{" "}
            <button
              type="button"
              onClick={() => useAiProvidersStore.getState().setKeysModalOpen(true)}
              className="text-andros-accent-ink underline underline-offset-2"
            >
              añade tu propia clave
            </button>
            . Para uso médico regulado, revisa antes la normativa aplicable.
          </p>
        </div>
      )}

      {error && (
        <p role="alert" className="text-xs text-andros-danger">
          {error}
        </p>
      )}

      <div className="flex gap-2">
        <button
          type="button"
          onClick={() => void submit()}
          disabled={pending || total === 0}
          className={`${BUTTON_PRIMARY} flex-1`}
        >
          {pending ? (
            <Loader2 className="w-4 h-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
          ) : (
            <Sparkles className="w-4 h-4" aria-hidden="true" />
          )}
          {pending ? "Llenando fichas…" : autofillActionLabel(selectedExisting.length, selectedNew.length)}
        </button>
        {pending && (
          <button type="button" onClick={() => abortRef.current?.abort()} className={BUTTON_SECONDARY}>
            <X className="w-4 h-4" aria-hidden="true" />
            Cancelar
          </button>
        )}
      </div>
      <p className="text-[11px] leading-relaxed text-andros-muted">
        La IA coloca primero los datos de tu texto y completa los campos que falten con valores plausibles marcados
        «Revisar». En las fichas existentes conserva lo que ya escribiste salvo que pidas cambiarlo. Revisa siempre las
        fichas antes de usarlas.
      </p>
    </div>
  );
};

/** Diálogo independiente (se abre desde el Estudio del Oráculo y la paleta ⌘K). */
export const AutoFillModal: React.FC = () => {
  const open = useFormsLibraryStore((s) => s.autofillOpen);
  const close = () => useFormsLibraryStore.getState().setAutofillOpen(false);
  return (
    <SocialDialog
      open={open}
      onClose={close}
      title="Llenar fichas con IA"
      titleId="andros-autofill-title"
      icon={<Sparkles className="w-4 h-4 text-andros-accent-ink" aria-hidden="true" />}
      description="Elige qué fichas del lienzo actualizar y, si quieres, qué fichas nuevas crear. Solo se toca lo que marques."
      wide
      layer="top"
    >
      {open && (
        <AutoFillPanel
          onDone={() => {
            close();
            // Se vuelve al lienzo para ver las fichas recién llenadas.
            useWorkspaceStore.getState().setOracleModalOpen(false);
          }}
        />
      )}
    </SocialDialog>
  );
};
