"use client";

import React, { useMemo, useState } from "react";
import { ArrowRight, Check, Minus, PenLine, Plus, TriangleAlert, X } from "lucide-react";
import { useWorkspaceStore } from "@/store/useWorkspaceStore";
import { useCdeStore } from "@/store/useCdeStore";
import { useOracleStudioStore } from "@/store/useOracleStudioStore";
import { applyOracleActions, defaultAcceptedActions, planOracleActions, type ProposedAction } from "@/lib/oracle/planActions";
import type { DiffLine } from "@/lib/oracle/typedActions";
import { BUTTON_PRIMARY, BUTTON_SECONDARY } from "@/components/social/SocialDialog";

// ============================================================================
// ANDROS — VISTA PREVIA DE LAS ACCIONES DEL ORÁCULO
// Antes y después de cada cambio, con su casilla. Se recalcula si el lienzo
// cambia y, al aplicar, solo entra lo que sigue coincidiendo con lo que se ve.
// ============================================================================

const ICONS: Record<DiffLine["kind"], React.ReactNode> = {
  add: <Plus className="w-3.5 h-3.5 text-andros-success" aria-label="Añade" />,
  change: <PenLine className="w-3.5 h-3.5 text-andros-accent-ink" aria-label="Cambia" />,
  remove: <Minus className="w-3.5 h-3.5 text-andros-danger" aria-label="Quita" />,
  info: <ArrowRight className="w-3.5 h-3.5 text-andros-muted" aria-label="Resultado" />,
};

const Diff: React.FC<{ line: DiffLine }> = ({ line }) => (
  <li className="flex items-start gap-1.5 text-xs leading-relaxed">
    <span className="mt-0.5 shrink-0">{ICONS[line.kind]}</span>
    <span className="min-w-0 break-words whitespace-pre-wrap text-andros-primary">
      <span className="text-andros-muted">{line.label}: </span>
      {line.from && <del className="text-andros-muted">{line.from}</del>}
      {line.from && line.to && <ArrowRight className="inline w-3 h-3 mx-1 -mt-0.5 text-andros-muted" aria-label="pasa a" />}
      {line.to && <ins className="no-underline">{line.to}</ins>}
    </span>
  </li>
);

export const OracleActionReview: React.FC<{ proposed: ProposedAction[] }> = ({ proposed }) => {
  // El plan depende del lienzo y del chat: si cambian, se recalcula.
  const nodes = useWorkspaceStore((s) => s.nodes);
  const scheduled = useCdeStore((s) => s.scheduled);
  const [accepted, setAccepted] = useState<ReadonlySet<string>>(() => defaultAcceptedActions(proposed));
  const [stale, setStale] = useState(false);
  const plan = useMemo(
    () => planOracleActions(proposed, accepted),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [proposed, accepted, nodes, scheduled]
  );
  const ready = plan.filter((p) => accepted.has(p.id) && !p.blocked).length;

  const toggle = (id: string) => {
    setStale(false);
    setAccepted((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  };

  const finish = () => useOracleStudioStore.getState().setPendingActions(null);

  const apply = () => {
    const result = applyOracleActions(proposed, accepted, plan);
    if (result.status === "stale") {
      setStale(true);
      setAccepted(new Set(accepted));
      return;
    }
    const studio = useOracleStudioStore.getState();
    studio.addMessage({
      role: "oracle",
      mode: "canvas",
      text: "Cambios aplicados.",
      log: result.log,
      undo: result.undo,
    });
    const messageId = useOracleStudioStore.getState().messages.at(-1)?.id;
    void result.messages.then((entries) => {
      if (messageId && entries.length > 0) useOracleStudioStore.getState().addToLog(messageId, entries);
    });
    finish();
  };

  return (
    <section
      data-oracle-review
      aria-label="Vista previa de los cambios"
      className="rounded-2xl border border-andros-accent/50 bg-andros-card p-3 space-y-3"
    >
      <div>
        <h3 className="text-[13px] font-semibold text-andros-primary">Vista previa: todavía no se cambió nada</h3>
        <p className="mt-0.5 text-[11px] leading-relaxed text-andros-muted">
          Desmarca lo que no quieras. Al aplicar podrás deshacerlo todo de una vez.
        </p>
      </div>
      {stale && (
        <p role="alert" className="flex items-start gap-1.5 text-xs text-andros-warning">
          <TriangleAlert className="w-3.5 h-3.5 mt-0.5 shrink-0" aria-hidden="true" />
          El lienzo cambió mientras lo revisabas. Esta es la vista previa actualizada: compruébala otra vez.
        </p>
      )}
      <ul className="space-y-2">
        {plan.map((item) => (
          <li key={item.id} className="rounded-xl border border-andros-border bg-andros-canvas p-2.5">
            <label className={`flex items-start gap-2.5 ${item.blocked ? "" : "cursor-pointer"}`}>
              <input
                type="checkbox"
                checked={accepted.has(item.id) && !item.blocked}
                disabled={item.blocked}
                onChange={() => toggle(item.id)}
                className="mt-0.5 w-4 h-4 shrink-0 accent-[var(--accent-fill)]"
              />
              <span className="min-w-0 flex-1 text-xs font-medium text-andros-primary break-words">{item.title}</span>
            </label>
            {item.lines.length > 0 && (
              <ul className="mt-1.5 ml-6 space-y-1 max-h-48 overflow-y-auto">
                {item.lines.map((line, i) => (
                  <Diff key={`${i}-${line.label}`} line={line} />
                ))}
              </ul>
            )}
            {item.problems.map((problem, i) => (
              <p key={i} className="mt-1 ml-6 flex items-start gap-1.5 text-[11px] text-andros-warning">
                <TriangleAlert className="w-3 h-3 mt-0.5 shrink-0" aria-hidden="true" />
                {problem}
              </p>
            ))}
          </li>
        ))}
      </ul>
      <div className="flex gap-2">
        <button type="button" onClick={apply} disabled={ready === 0} className={`${BUTTON_PRIMARY} flex-1`}>
          <Check className="w-4 h-4" aria-hidden="true" />
          {ready === 0 ? "Nada que aplicar" : `Aplicar ${ready} ${ready === 1 ? "cambio" : "cambios"}`}
        </button>
        <button type="button" onClick={finish} className={BUTTON_SECONDARY}>
          <X className="w-4 h-4" aria-hidden="true" />
          Descartar
        </button>
      </div>
    </section>
  );
};
