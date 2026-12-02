"use client";

import React from "react";
import { ArrowLeft, ArrowRight, Check, Sparkles } from "lucide-react";
import type { AutofillChange, AutofillProposal } from "@/lib/forms/autofillClient";
import { BUTTON_PRIMARY, BUTTON_SECONDARY } from "@/components/social/SocialDialog";

// ============================================================================
// ANDROS — VISTA PREVIA DEL LLENADO CON IA
// Por ficha: los campos vacíos (marcados) aparte de los que ya tienen dato (sin
// marcar). Todo valor inferido dice «Sugerido». Nada se aplica sin este paso.
// ============================================================================

interface Props {
  proposal: AutofillProposal;
  accepted: ReadonlySet<string>;
  onToggle: (id: string) => void;
  onBack: () => void;
  onApply: () => void;
}

export const AutofillReview: React.FC<Props> = ({ proposal, accepted, onToggle, onBack, onApply }) => {
  const created = proposal.sheets.filter((s) => s.target === "new").length;
  const fields = proposal.sheets.reduce((n, s) => n + s.changes.filter((c) => accepted.has(c.id)).length, 0);

  const row = (change: AutofillChange) => {
    const checked = accepted.has(change.id);
    return (
      <li key={change.id}>
        <label className="min-h-11 md:min-h-9 px-2 py-1.5 rounded-lg flex items-start gap-2.5 text-xs text-andros-primary cursor-pointer hover:bg-andros-border/30">
          <input
            type="checkbox"
            checked={checked}
            onChange={() => onToggle(change.id)}
            className="mt-0.5 w-4 h-4 shrink-0 accent-[var(--accent-fill)]"
          />
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-x-2">
              <span className="font-medium">{change.label}</span>
              {change.value.suggested ? (
                <span className="flex items-center gap-1 text-[11px] text-andros-warning">
                  <Sparkles className="w-3 h-3" aria-hidden="true" />
                  Sugerido
                </span>
              ) : change.value.needsReview ? (
                <span className="text-[11px] text-andros-warning">Revisar</span>
              ) : (
                <span className="text-[11px] text-andros-muted">De tu información</span>
              )}
            </span>
            <span className="block break-words text-andros-muted">
              {change.kind === "existing" && (
                <>
                  <del>{change.from.slice(0, 200)}</del>
                  <ArrowRight className="inline w-3 h-3 mx-1 -mt-0.5" aria-label="pasa a" />
                </>
              )}
              <ins className="no-underline text-andros-primary">{change.to.slice(0, 400)}</ins>
            </span>
          </span>
        </label>
      </li>
    );
  };

  return (
    <div className="space-y-4">
      {proposal.notes && <p className="text-xs leading-relaxed text-andros-muted">{proposal.notes}</p>}
      {proposal.sheets.map((sheet) => {
        const empty = sheet.changes.filter((c) => c.kind === "new");
        const existing = sheet.changes.filter((c) => c.kind === "existing");
        const key = sheet.target === "new" ? `t-${sheet.template.id}` : sheet.nodeId;
        return (
          <section key={key} aria-label={sheet.title} className="rounded-xl border border-andros-border p-3 space-y-2">
            <h3 className="text-sm font-semibold text-andros-primary">
              {sheet.title}
              <span className="ml-2 text-[11px] font-normal text-andros-muted">
                {sheet.target === "new" ? "ficha nueva" : "ficha del lienzo"}
              </span>
            </h3>
            {sheet.changes.length === 0 && (
              <p className="text-xs text-andros-muted">
                {sheet.target === "new" ? "Se creará vacía: tu información no trae datos para ella." : "Tu información no trae datos nuevos para ella."}
              </p>
            )}
            {empty.length > 0 && (
              <div>
                {sheet.target === "existing" && <p className="px-2 text-[11px] font-medium text-andros-muted">Campos vacíos</p>}
                <ul>{empty.map(row)}</ul>
              </div>
            )}
            {existing.length > 0 && (
              <div>
                <p className="px-2 text-[11px] font-medium text-andros-muted">
                  Campos que ya tienen dato: márcalos solo si quieres cambiarlos
                </p>
                <ul>{existing.map(row)}</ul>
              </div>
            )}
            {sheet.target === "existing" && sheet.withheld > 0 && (
              <p className="px-2 text-[11px] text-andros-muted">
                Con tu permiso «Solo llenar contenido» solo entran datos literales:{" "}
                <span className="font-mono tabular-nums">{sheet.withheld}</span>{" "}
                {sheet.withheld === 1 ? "valor sugerido quedó fuera" : "valores sugeridos quedaron fuera"}.
              </p>
            )}
          </section>
        );
      })}

      <div className="flex gap-2">
        <button type="button" onClick={onApply} disabled={fields + created === 0} className={`${BUTTON_PRIMARY} flex-1`}>
          <Check className="w-4 h-4" aria-hidden="true" />
          {fields > 0 ? `Aplicar ${fields} ${fields === 1 ? "campo" : "campos"}` : "Crear fichas vacías"}
        </button>
        <button type="button" onClick={onBack} className={BUTTON_SECONDARY}>
          <ArrowLeft className="w-4 h-4" aria-hidden="true" />
          Volver
        </button>
      </div>
      <p className="text-[11px] leading-relaxed text-andros-muted">
        Todavía no se ha cambiado nada. Los «Sugeridos» no están tal cual en tu información: seguirán marcados en la ficha hasta
        que los confirmes. Podrás deshacerlo todo de una vez.
      </p>
    </div>
  );
};
