"use client";

import React from "react";
import { CornerUpRight, Loader2, MessagesSquare, Sparkles } from "lucide-react";
import { useActivityStore } from "@/store/useActivityStore";
import { useCdeStore } from "@/store/useCdeStore";
import { useWorkspaceStore } from "@/store/useWorkspaceStore";
import { loadWhileAway } from "@/lib/activity/whileAwayClient";
import { countsLabel, type WhileAwayPoint } from "@/lib/activity/whileAway";
import { focusNodeOnScreen } from "@/lib/canvas/focusNode";
import { BUTTON_SECONDARY } from "@/components/social/SocialDialog";

// ============================================================================
// ANDROS — «¿QUÉ PASÓ MIENTRAS NO ESTABA?» (arriba del panel Actividad)
// Resume con IA los cambios y mensajes de otras personas desde tu visita
// anterior. Solo al pulsar el botón.
// ============================================================================

export const WhileAwayCard: React.FC = () => {
  const state = useActivityStore((s) => s.whileAway);
  const lastVisit = useActivityStore((s) => s.lastVisit);
  const loading = state.status === "loading";

  return (
    <section aria-labelledby="while-away-title" className="rounded-xl border border-andros-border bg-andros-canvas p-3 space-y-2">
      <h3 id="while-away-title" className="text-xs font-semibold text-andros-primary">
        ¿Qué pasó mientras no estabas?
      </h3>

      {state.status === "ready" ? (
        <div aria-live="polite" className="space-y-2">
          <p className="text-xs leading-relaxed text-andros-primary">{state.summary.headline}</p>
          <ul className="space-y-1.5">
            {state.summary.points.map((point, i) => (
              <Point key={i} point={point} />
            ))}
          </ul>
          <p className="text-[11px] text-andros-muted">
            Resumen hecho con IA a partir de {countsLabel(state.counts)}. Puede omitir detalles: abajo está todo.
          </p>
        </div>
      ) : state.status === "empty" ? (
        <p role="status" className="text-xs text-andros-muted">
          {lastVisit ? "No hay cambios ni mensajes de otras personas que resumir desde tu última visita." : "Es tu primera visita: aún no hay nada que resumir."}
        </p>
      ) : (
        <>
          <p className="text-[11px] leading-relaxed text-andros-muted">
            Resume con IA lo que otras personas cambiaron y escribieron desde tu última visita. Las fichas restringidas no se
            incluyen.
          </p>
          {state.status === "error" && (
            <p role="alert" className="text-xs text-andros-danger">
              {state.message}
            </p>
          )}
          <button type="button" onClick={() => void loadWhileAway()} disabled={loading} className={`${BUTTON_SECONDARY} w-full`}>
            {loading ? (
              <Loader2 className="w-4 h-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
            ) : (
              <Sparkles className="w-4 h-4 text-andros-accent-ink" aria-hidden="true" />
            )}
            {loading ? "Resumiendo…" : state.status === "error" ? "Volver a intentar" : "Resumir con IA"}
          </button>
        </>
      )}
    </section>
  );
};

const Point: React.FC<{ point: WhileAwayPoint }> = ({ point }) => {
  const exists = useWorkspaceStore((s) => point.nodeId !== null && s.nodes.some((n) => n.id === point.nodeId));
  const openChat = () => {
    useActivityStore.getState().closePanel();
    useCdeStore.getState().openPanel("chat");
  };
  return (
    <li className="text-xs leading-relaxed text-andros-primary">
      {point.text}
      {(exists || point.fromChat) && (
        <span className="flex flex-wrap gap-x-3">
          {exists && point.nodeId && (
            <button
              type="button"
              onClick={() => focusNodeOnScreen(point.nodeId as string)}
              className="min-h-11 md:min-h-6 flex items-center gap-1 text-[11px] text-andros-accent-ink hover:underline underline-offset-2"
            >
              <CornerUpRight className="w-3 h-3" aria-hidden="true" />
              Ver la ficha
            </button>
          )}
          {point.fromChat && (
            <button
              type="button"
              onClick={openChat}
              className="min-h-11 md:min-h-6 flex items-center gap-1 text-[11px] text-andros-accent-ink hover:underline underline-offset-2"
            >
              <MessagesSquare className="w-3 h-3" aria-hidden="true" />
              Abrir el chat
            </button>
          )}
        </span>
      )}
    </li>
  );
};
