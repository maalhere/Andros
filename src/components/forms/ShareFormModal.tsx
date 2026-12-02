"use client";

import React, { useEffect, useId, useState } from "react";
import { ClipboardPen, Copy, Link2Off, Loader2 } from "lucide-react";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { useCloudStore } from "@/store/useCloudStore";
import { useFormShareStore } from "@/store/useFormShareStore";
import { useWorkspaceStore } from "@/store/useWorkspaceStore";
import { toast } from "@/store/useToastStore";
import { useSubmitGuard } from "@/hooks/useSubmitGuard";
import { flushCloudWorkspace } from "@/hooks/useCloudSync";
import { useNowMinute } from "@/hooks/useNow";
import { copyText } from "@/lib/collab/room";
import { createFormLink, listFormLinks, revokeFormLink } from "@/lib/forms/formLinks";
import {
  LINK_DURATIONS,
  LINK_MAX_CHOICES,
  LINK_STATE_LABELS,
  formLinkState,
  type FormLink,
} from "@/lib/forms/publicForm";
import type { FormSheetEngineeringNode } from "@/types/workspace";
import { BUTTON_DANGER, BUTTON_PRIMARY, BUTTON_SECONDARY, SocialDialog } from "@/components/social/SocialDialog";

// ============================================================================
// ANDROS — COMPARTIR UNA FICHA COMO FORMULARIO
// Independiente de «Compartir espacio»: este enlace no da acceso al lienzo, solo
// deja responder los campos de UNA ficha. Caduca, tiene un máximo de respuestas
// y se desactiva cuando se quiera. El enlace completo se ve una sola vez.
// ============================================================================

const SELECT =
  "w-full h-11 md:h-9 px-2 rounded-lg bg-andros-canvas border border-andros-border text-sm text-andros-primary focus:outline-none focus:border-andros-border-active";

export const ShareFormModal: React.FC = () => {
  const nodeId = useFormShareStore((s) => s.nodeId);
  const close = useFormShareStore((s) => s.close);
  const node = useWorkspaceStore((s) => (nodeId ? s.nodes.find((n) => n.id === nodeId) : undefined));
  const sheet = node?.type === "form-sheet-node" ? node : undefined;
  return (
    <SocialDialog
      open={Boolean(sheet)}
      onClose={close}
      title="Compartir formulario"
      titleId="andros-share-form-title"
      icon={<ClipboardPen className="w-4 h-4 text-andros-accent-ink" aria-hidden="true" />}
      description="Quien tenga el enlace responde los campos de esta ficha sin cuenta. No ve el lienzo, ni los datos de la ficha, ni otras respuestas."
    >
      {sheet && <ShareFormBody key={sheet.id} node={sheet} />}
    </SocialDialog>
  );
};

const messageOf = (error: unknown, fallback: string) =>
  error instanceof Error && error.message ? error.message : fallback;

const ShareFormBody: React.FC<{ node: FormSheetEngineeringNode }> = ({ node }) => {
  const workspaceId = useCloudStore((s) => s.workspaceId);
  const [links, setLinks] = useState<FormLink[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [days, setDays] = useState(7);
  const [max, setMax] = useState(100);
  const [fresh, setFresh] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const now = useNowMinute().getTime();
  const guard = useSubmitGuard();
  const id = useId();
  const nodeId = node.id;
  const answerable = node.formSheetData.fields.filter((f) => f.type !== "photo").length;
  const hasPhotos = node.formSheetData.fields.some((f) => f.type === "photo");

  useEffect(() => {
    const supabase = getSupabaseBrowserClient();
    if (!supabase || !workspaceId) return;
    let cancelled = false;
    listFormLinks(supabase, workspaceId, nodeId)
      .then((list) => {
        if (!cancelled) setLinks(list);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(messageOf(err, "No se pudieron leer los enlaces."));
      });
    return () => {
      cancelled = true;
    };
  }, [workspaceId, nodeId, reload]);

  const create = () =>
    guard.run(async () => {
      const supabase = getSupabaseBrowserClient();
      if (!supabase || !workspaceId) return;
      setError(null);
      try {
        // El formulario se lee de la nube: primero se guarda lo pendiente.
        await flushCloudWorkspace();
        setFresh(await createFormLink(supabase, { workspaceId, nodeId, days, maxSubmissions: max }));
        setReload((n) => n + 1);
      } catch (err) {
        setError(messageOf(err, "No se pudo crear el enlace."));
      }
    });

  const copy = async (link: string) => {
    const ok = await copyText(link);
    toast({ message: ok ? "Enlace del formulario copiado." : "No se pudo copiar el enlace.", tone: ok ? "success" : "error" });
  };

  const revoke = (link: FormLink) =>
    guard.run(async () => {
      const supabase = getSupabaseBrowserClient();
      if (!supabase) return;
      setError(null);
      try {
        await revokeFormLink(supabase, link.id);
        setConfirmId(null);
        setReload((n) => n + 1);
        toast({ message: "Enlace desactivado: ya nadie puede responder con él.", tone: "success" });
      } catch (err) {
        setError(messageOf(err, "No se pudo desactivar el enlace."));
      }
    });

  return (
    <div className="space-y-5">
      {answerable === 0 ? (
        <p className="text-xs leading-relaxed text-andros-muted">
          Añade al menos un campo que se pueda responder (texto, número, fecha, casilla o lista) y vuelve aquí.
        </p>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void create();
          }}
          className="space-y-3"
        >
          <div className="grid grid-cols-2 gap-2">
            <label htmlFor={`${id}-days`} className="space-y-1 text-[11px] text-andros-muted">
              Caduca en
              <select id={`${id}-days`} value={days} onChange={(e) => setDays(Number(e.target.value))} className={SELECT}>
                {LINK_DURATIONS.map((d) => (
                  <option key={d.days} value={d.days}>
                    {d.label}
                  </option>
                ))}
              </select>
            </label>
            <label htmlFor={`${id}-max`} className="space-y-1 text-[11px] text-andros-muted">
              Máximo de respuestas
              <select id={`${id}-max`} value={max} onChange={(e) => setMax(Number(e.target.value))} className={SELECT}>
                {LINK_MAX_CHOICES.map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {hasPhotos && (
            <p className="text-[11px] text-andros-muted">Los campos de foto no aparecen en el formulario.</p>
          )}
          <button type="submit" disabled={guard.pending || !workspaceId} className={`${BUTTON_PRIMARY} w-full`}>
            {guard.pending ? (
              <Loader2 className="w-4 h-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
            ) : (
              <ClipboardPen className="w-4 h-4" aria-hidden="true" />
            )}
            Crear enlace
          </button>
        </form>
      )}

      {fresh && (
        <div role="status" className="rounded-xl border border-andros-success/40 bg-andros-success/10 p-3 space-y-2">
          <p className="text-xs leading-relaxed text-andros-primary">
            Cópialo ahora: por seguridad no se vuelve a mostrar. Si lo pierdes, crea otro.
          </p>
          <div className="flex flex-col sm:flex-row gap-2">
            <input
              readOnly
              value={fresh}
              aria-label="Enlace del formulario"
              onFocus={(e) => e.currentTarget.select()}
              className="flex-1 min-w-0 h-11 md:h-9 px-2.5 rounded-lg bg-andros-canvas border border-andros-border font-mono text-[11px] text-andros-muted focus:outline-none focus:border-andros-border-active"
            />
            <button type="button" onClick={() => void copy(fresh)} className={`${BUTTON_SECONDARY} shrink-0`}>
              <Copy className="w-4 h-4" aria-hidden="true" />
              Copiar enlace
            </button>
          </div>
        </div>
      )}

      {error && (
        <p role="alert" className="text-xs text-andros-danger">
          {error}
        </p>
      )}

      <section aria-labelledby={`${id}-links`} className="space-y-1 pt-4 border-t border-andros-border">
        <h3 id={`${id}-links`} className="text-xs font-semibold text-andros-primary">
          Enlaces de esta ficha
        </h3>
        {links === null && !error && (
          <p className="flex items-center gap-2 py-2 text-xs text-andros-muted">
            <Loader2 className="w-4 h-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
            Cargando…
          </p>
        )}
        {links?.length === 0 && <p className="py-2 text-xs text-andros-muted">Aún no has creado ninguno.</p>}
        <ul className="divide-y divide-andros-border">
          {links?.map((link) => {
            const state = formLinkState(link, now);
            return (
              <li key={link.id} className="py-2 space-y-2">
                <div className="flex items-center gap-2">
                  <div className="min-w-0 flex-1 text-xs">
                    <p className={state === "active" ? "text-andros-success font-medium" : "text-andros-muted"}>
                      {LINK_STATE_LABELS[state]}
                    </p>
                    <p className="text-andros-muted">
                      <span className="font-mono tabular-nums">
                        {link.submissionCount}/{link.maxSubmissions}
                      </span>{" "}
                      respuestas · hasta el{" "}
                      {new Date(link.expiresAt).toLocaleDateString("es", { day: "numeric", month: "short", year: "numeric" })}
                    </p>
                  </div>
                  {state === "active" && confirmId !== link.id && (
                    <button type="button" onClick={() => setConfirmId(link.id)} className={BUTTON_SECONDARY}>
                      <Link2Off className="w-4 h-4" aria-hidden="true" />
                      Desactivar
                    </button>
                  )}
                </div>
                {confirmId === link.id && (
                  <div role="alert" className="flex flex-wrap items-center gap-2 text-[11px] text-andros-warning">
                    <span className="flex-1 min-w-[10rem]">Quien tenga este enlace ya no podrá responder. No se puede reactivar.</span>
                    <button type="button" onClick={() => setConfirmId(null)} className={BUTTON_SECONDARY}>
                      Cancelar
                    </button>
                    <button type="button" disabled={guard.pending} onClick={() => void revoke(link)} className={BUTTON_DANGER}>
                      Desactivar enlace
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
};
