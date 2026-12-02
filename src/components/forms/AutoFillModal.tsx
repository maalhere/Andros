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
import {
  AutofillError,
  applyAutofillProposal,
  autofillContextFor,
  autofillLevel,
  defaultAccepted,
  requestAutofill,
  type AutofillProposal,
} from "@/lib/forms/autofillClient";
import { AUTOFILL_MAX_RAW_CHARS, AUTOFILL_MAX_REQUEST_SHEETS, allowsPlausibleValues, autofillActionLabel } from "@/lib/forms/autofill";
import { isFieldFilled } from "@/lib/forms/formSchema";
import { useWorkspaceRole } from "@/lib/access/workspaceRole";
import { AutofillReview } from "@/components/forms/AutofillReview";
import { findCatalogTemplate } from "@/lib/forms/templateCatalog";
import type { FormTemplate } from "@/types/forms";
import { BUTTON_PRIMARY, BUTTON_SECONDARY, SocialDialog } from "@/components/social/SocialDialog";
import type { FormSheetEngineeringNode } from "@/types/workspace";

// ============================================================================
// ANDROS — «LLENAR FICHAS CON IA» (desde la Librería de fichas y el Oráculo)
// 1. Se eligen, por separado, las fichas del lienzo que se van a completar y las
//    plantillas de las que crear fichas nuevas (nada se marca solo).
// 2. La IA devuelve una propuesta y la persona decide en la vista previa: los
//    campos vacíos y los que ya tienen dato van aparte, y lo inferido dice
//    «Sugerido». Solo entonces cambia el lienzo, con un único «Deshacer».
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

  const role = useWorkspaceRole();
  // Solo las fichas en las que puedes escribir (las restringidas no van a la IA).
  const existingSheets = useMemo(
    () =>
      nodes.filter(
        (n): n is FormSheetEngineeringNode =>
          n.type === "form-sheet-node" && n.formSheetData.fields.some((f) => f.type !== "photo") && autofillLevel(n) !== "none"
      ),
    // `role` y `readOnly` cambian lo que devuelve autofillLevel.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [nodes, role, readOnly]
  );

  const [rawText, setRawText] = useState("");
  const [pickedExisting, setPickedExisting] = useState<ReadonlySet<string>>(
    () => new Set(preselectSheets.slice(0, AUTOFILL_MAX_REQUEST_SHEETS))
  );
  const [pickedNew, setPickedNew] = useState<ReadonlySet<string>>(
    () => new Set(preselect.slice(0, AUTOFILL_MAX_REQUEST_SHEETS))
  );
  const [newOpen, setNewOpen] = useState(() => preselectSheets.length === 0);
  const [suggestMissing, setSuggestMissing] = useState(false);
  const [review, setReview] = useState<{ proposal: AutofillProposal; accepted: ReadonlySet<string> } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { pending, run } = useSubmitGuard();
  const abortRef = useRef<AbortController | null>(null);

  // Solo cuentan las fichas que siguen en el lienzo y las plantillas que existen.
  const selectedExisting = existingSheets.filter((n) => pickedExisting.has(n.id));
  const selectedNew = templates.filter((t) => pickedNew.has(t.id));
  const total = selectedExisting.length + selectedNew.length;
  const health = [...selectedExisting.map((n) => n.formSheetData.category), ...selectedNew.map((t) => t.category)].some(
    (c) => !allowsPlausibleValues(c)
  );

  // Pista local (0 ms, sin IA): plantillas que el texto menciona. Nunca se marcan solas.
  const mentioned = useMemo(() => {
    const text = normalize(rawText);
    if (text.length < 8) return new Set<string>();
    return new Set(templates.filter((t) => titleWords(t.title).some((w) => text.includes(w.slice(0, 6)))).map((t) => t.id));
  }, [rawText, templates]);

  const ownKey = hasOwnGeminiKey();
  const left = freeQueriesLeft();

  const toggleIn = (setter: React.Dispatch<React.SetStateAction<ReadonlySet<string>>>, id: string, active: boolean) => {
    setError(null);
    if (!active && total >= AUTOFILL_MAX_REQUEST_SHEETS) {
      toast({ message: `Puedes llenar hasta ${AUTOFILL_MAX_REQUEST_SHEETS} fichas a la vez.`, tone: "error" });
      return;
    }
    setter((prev) => {
      const next = new Set(prev);
      if (active) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const submit = () =>
    run(async () => {
      setError(null);
      const text = rawText.trim();
      if (total === 0) {
        setError("Elige al menos una ficha del lienzo o una plantilla.");
        return;
      }
      // (Sprint 24) Una ficha conectada a otros nodos puede llenarse solo con ese contexto.
      if (!text && !autofillContextFor(selectedExisting)) {
        setError("Escribe o pega la información que quieres pasar a las fichas.");
        return;
      }
      abortRef.current = new AbortController();
      try {
        const proposal = await requestAutofill(
          text,
          { updateExisting: selectedExisting, createNew: selectedNew },
          { suggestMissing, signal: abortRef.current.signal }
        );
        setReview({ proposal, accepted: defaultAccepted(proposal) });
      } catch (err) {
        if (err instanceof AutofillError && err.code === "aborted") return;
        setError(err instanceof Error ? err.message : "No se pudieron llenar las fichas.");
      } finally {
        abortRef.current = null;
      }
    });

  const apply = () => {
    if (!review) return;
    const outcome = applyAutofillProposal(review.proposal, review.accepted);
    track("form_autofilled", { created: outcome.created, updated: outcome.updated, fields: outcome.filledFields });
    setReview(null);
    setRawText("");
    onDone?.();
  };

  if (readOnly) {
    return (
      <p className="text-xs text-andros-muted">
        La sala está llena: este espacio está en solo lectura y no se pueden crear ni llenar fichas.
      </p>
    );
  }

  if (review) {
    return (
      <AutofillReview
        proposal={review.proposal}
        accepted={review.accepted}
        onToggle={(id) => {
          const accepted = new Set(review.accepted);
          if (!accepted.delete(id)) accepted.add(id);
          setReview({ ...review, accepted });
        }}
        onBack={() => setReview(null)}
        onApply={apply}
      />
    );
  }

  const row = (opts: { id: string; active: boolean; onToggle: () => void; icon: React.ReactNode; label: string; meta?: string }) => (
    <li key={opts.id}>
      <button
        type="button"
        role="checkbox"
        aria-checked={opts.active}
        onClick={opts.onToggle}
        className={`w-full min-h-11 md:min-h-9 px-3 py-1.5 rounded-lg border text-left text-xs flex items-center gap-2 active:scale-[0.96] spring-micro ${
          opts.active
            ? "bg-andros-accent/10 border-andros-accent text-andros-primary"
            : "border-andros-border text-andros-muted hover:text-andros-primary hover:border-andros-border-active"
        }`}
      >
        <span
          className={`w-4 h-4 shrink-0 rounded border flex items-center justify-center ${
            opts.active ? "bg-andros-accent-fill border-andros-accent text-white" : "border-andros-border-active"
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
          rows={6}
          placeholder={`Ejemplo: ${EXAMPLE_TEXT}`}
          aria-describedby="autofill-raw-help"
          aria-invalid={Boolean(error) && !rawText.trim()}
          className="w-full resize-y rounded-xl bg-andros-canvas border border-andros-border focus:border-andros-accent outline-none p-3 text-sm leading-relaxed text-andros-primary placeholder:text-andros-muted"
        />
        <div id="autofill-raw-help" className="flex items-center justify-between gap-2 text-[11px] text-andros-muted">
          <span>Notas rápidas, dictado o transcripción, tal como te llegan.</span>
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

      <section aria-labelledby="autofill-existing-title" className="space-y-2">
        <h3 id="autofill-existing-title" className="text-xs font-medium text-andros-primary">
          Fichas que ya están en el lienzo
        </h3>
        {existingSheets.length === 0 ? (
          <p className="text-xs text-andros-muted">No hay fichas en las que puedas escribir. Crea una nueva abajo.</p>
        ) : (
          <>
            <p className="text-[11px] leading-relaxed text-andros-muted">
              Se completan en su sitio, sin copias. Si una está conectada a otros nodos, la IA recibe también su resumen y puedes
              llenarla aunque no pegues texto.
            </p>
            <ul className="space-y-1.5 max-h-52 overflow-y-auto pr-0.5" aria-label="Fichas del lienzo">
              {existingSheets.map((n) => {
                const empty = emptyCount(n);
                const active = pickedExisting.has(n.id);
                return row({
                  id: n.id,
                  active,
                  onToggle: () => toggleIn(setPickedExisting, n.id, active),
                  icon: <ClipboardList className="w-3.5 h-3.5" />,
                  label: n.title.slice(0, 60),
                  meta: empty > 0 ? plural(empty, "campo vacío", "campos vacíos") : "completa",
                });
              })}
            </ul>
          </>
        )}
      </section>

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
          <ChevronDown className={`w-4 h-4 text-andros-muted ${newOpen ? "rotate-180" : ""}`} aria-hidden="true" />
        </button>
        {newOpen && (
          <div id="autofill-new-panel" className="px-3 pb-3 space-y-2">
            <p className="text-[11px] leading-relaxed text-andros-muted">Se crea exactamente una ficha por cada plantilla que marques.</p>
            {templates.length === 0 ? (
              <p className="text-xs text-andros-muted">Tu librería está vacía. Crea un formato en «Mis formatos».</p>
            ) : (
              <ul className="space-y-1.5 max-h-52 overflow-y-auto pr-0.5" aria-label="Plantillas para crear fichas nuevas">
                {templates.map((t) => {
                  const active = pickedNew.has(t.id);
                  return row({
                    id: t.id,
                    active,
                    onToggle: () => toggleIn(setPickedNew, t.id, active),
                    icon: <FilePlus2 className="w-3.5 h-3.5" />,
                    label: t.title,
                    meta: mentioned.has(t.id) && !active ? "mencionada en tu texto" : t.category,
                  });
                })}
              </ul>
            )}
          </div>
        )}
      </section>

      <label className="min-h-11 md:min-h-0 flex items-start gap-2.5 text-xs text-andros-primary cursor-pointer">
        <input
          type="checkbox"
          checked={suggestMissing}
          onChange={(e) => setSuggestMissing(e.target.checked)}
          className="mt-0.5 w-4 h-4 shrink-0 accent-[var(--accent-fill)]"
        />
        <span>
          Proponer también valores para lo que no diga el texto
          <span className="block text-[11px] leading-relaxed text-andros-muted">
            Siempre marcados «Sugerido».{health ? " En fichas de salud nunca se proponen datos que no estén en tu texto." : ""}
          </span>
        </span>
      </label>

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
        <button type="button" onClick={() => void submit()} disabled={pending} className={`${BUTTON_PRIMARY} flex-1`}>
          {pending ? (
            <Loader2 className="w-4 h-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
          ) : (
            <Sparkles className="w-4 h-4" aria-hidden="true" />
          )}
          {pending ? "Preparando la propuesta…" : autofillActionLabel(selectedExisting.length, selectedNew.length)}
        </button>
        {pending && (
          <button type="button" onClick={() => abortRef.current?.abort()} className={BUTTON_SECONDARY}>
            <X className="w-4 h-4" aria-hidden="true" />
            Cancelar
          </button>
        )}
      </div>
      <p className="text-[11px] leading-relaxed text-andros-muted">
        Verás la propuesta antes de aplicarla. Lo que no esté tal cual en tu información se marca «Sugerido»; lo que ya
        escribiste no cambia si no lo eliges.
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
      description="Pega la información tal como la recibes y elige qué fichas completar o crear. Verás los cambios antes de aplicarlos."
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
