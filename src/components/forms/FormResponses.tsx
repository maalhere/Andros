"use client";

import React, { useCallback, useEffect, useId, useState } from "react";
import { ChevronDown, Inbox, Loader2, RefreshCw, Trash2 } from "lucide-react";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { useCloudStore } from "@/store/useCloudStore";
import { toast } from "@/store/useToastStore";
import { deleteSubmission, listSubmissions } from "@/lib/forms/formLinks";
import type { FormAnswer, FormSubmission } from "@/lib/forms/publicForm";
import { formatFieldValue } from "@/lib/forms/formSchema";

// ============================================================================
// ANDROS — RESPUESTAS DEL FORMULARIO, DENTRO DE LA FICHA
// Viven en su propia tabla (`form_submissions`): guardar, mover o deshacer la
// ficha no las toca, y responder nunca cambia los datos de la ficha. Solo las
// ve quien puede editarla. Se leen al desplegarlas.
// ============================================================================

const answerText = (answer: FormAnswer): string => {
  const value = formatFieldValue({ ...answer, fieldKey: "campo" });
  if (!value) return "—";
  return answer.unit && answer.type === "number" ? `${value} ${answer.unit}` : value;
};

export const FormResponses: React.FC<{ nodeId: string }> = ({ nodeId }) => {
  const workspaceId = useCloudStore((s) => s.workspaceId);
  const signedIn = useCloudStore((s) => Boolean(s.user));
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<{ total: number; list: FormSubmission[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [hidden, setHidden] = useState<string[]>([]);
  const [reload, setReload] = useState(0);
  const panelId = useId();

  useEffect(() => {
    const supabase = getSupabaseBrowserClient();
    if (!open || !supabase || !workspaceId) return;
    let cancelled = false;
    listSubmissions(supabase, workspaceId, nodeId)
      .then((next) => {
        if (cancelled) return;
        setData(next);
        setError(null);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : "No se pudieron leer las respuestas.");
      });
    return () => {
      cancelled = true;
    };
  }, [open, workspaceId, nodeId, reload]);

  const remove = useCallback((id: string) => {
    setHidden((list) => [...list, id]);
    const restore = () => setHidden((list) => list.filter((x) => x !== id));
    toast({
      message: "Respuesta eliminada.",
      action: { label: "Deshacer", onAction: restore },
      onExpire: () => {
        const supabase = getSupabaseBrowserClient();
        if (!supabase) return;
        void deleteSubmission(supabase, id)
          .then(() => setReload((n) => n + 1))
          .catch((err: unknown) => {
            restore();
            toast({ message: err instanceof Error ? err.message : "No se pudo borrar la respuesta.", tone: "error" });
          });
      },
    });
  }, []);

  if (!signedIn || !workspaceId) return null;
  const visible = (data?.list ?? []).filter((s) => !hidden.includes(s.id));
  const total = data ? Math.max(0, data.total - hidden.filter((id) => data.list.some((s) => s.id === id)).length) : null;

  return (
    <div data-no-drag className="rounded-xl border border-andros-border">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((v) => !v)}
        className="w-full min-h-11 md:min-h-8 px-3 flex items-center gap-1.5 text-xs font-medium text-andros-primary hover:bg-andros-border/30 rounded-xl spring-micro"
      >
        <Inbox className="w-3.5 h-3.5 text-andros-accent-ink" aria-hidden="true" />
        Respuestas del formulario
        {total !== null && <span className="font-mono tabular-nums text-andros-muted">({total})</span>}
        <ChevronDown className={`ml-auto w-3.5 h-3.5 text-andros-muted spring-micro ${open ? "rotate-180" : ""}`} aria-hidden="true" />
      </button>
      {open && (
        <div id={panelId} className="px-3 pb-3 space-y-2">
          {error ? (
            <p role="alert" className="text-xs text-andros-danger">
              {error}
            </p>
          ) : data === null ? (
            <p className="flex items-center gap-2 text-xs text-andros-muted">
              <Loader2 className="w-3.5 h-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
              Cargando respuestas…
            </p>
          ) : visible.length === 0 ? (
            <p className="text-xs leading-relaxed text-andros-muted">
              Aún no hay respuestas. Comparte la ficha como formulario para recibirlas.
            </p>
          ) : (
            <ul className="max-h-72 overflow-y-auto space-y-2 pr-1 -mr-1">
              {visible.map((submission) => (
                <li key={submission.id} className="rounded-lg border border-andros-border bg-andros-canvas p-2">
                  <div className="flex items-center justify-between gap-2">
                    <time dateTime={submission.submittedAt} className="text-[11px] text-andros-muted">
                      {new Date(submission.submittedAt).toLocaleString("es", {
                        day: "numeric",
                        month: "short",
                        year: "numeric",
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </time>
                    <button
                      type="button"
                      onClick={() => remove(submission.id)}
                      aria-label="Eliminar respuesta"
                      title="Eliminar respuesta"
                      className="w-11 h-11 md:w-7 md:h-7 shrink-0 rounded-lg flex items-center justify-center text-andros-muted hover:text-andros-danger hover:bg-andros-danger/10 active:scale-[0.96] spring-micro"
                    >
                      <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </div>
                  <dl className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-x-2 gap-y-0.5 text-[11px] leading-relaxed">
                    {submission.answers.map((answer) => (
                      <React.Fragment key={answer.id}>
                        <dt className="text-andros-muted break-words">{answer.label}</dt>
                        <dd className="text-andros-primary whitespace-pre-wrap break-words">{answerText(answer)}</dd>
                      </React.Fragment>
                    ))}
                  </dl>
                </li>
              ))}
            </ul>
          )}
          {data && data.total > data.list.length && (
            <p className="text-[11px] text-andros-muted">Se muestran las {data.list.length} más recientes.</p>
          )}
          {(data || error) && (
            <button
              type="button"
              onClick={() => setReload((n) => n + 1)}
              className="min-h-11 md:min-h-8 px-2 rounded-lg text-[11px] text-andros-muted hover:text-andros-primary hover:bg-andros-border/40 flex items-center gap-1.5 active:scale-[0.96] spring-micro"
            >
              <RefreshCw className="w-3 h-3" aria-hidden="true" />
              Actualizar
            </button>
          )}
        </div>
      )}
    </div>
  );
};
