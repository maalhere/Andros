"use client";

import React, { useEffect, useId, useMemo } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { ArrowRight, History, Loader2, X } from "lucide-react";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { useActivityStore } from "@/store/useActivityStore";
import { useCloudStore } from "@/store/useCloudStore";
import { useCommentsStore } from "@/store/useCommentsStore";
import { useCdeStore } from "@/store/useCdeStore";
import { useSettingsStore } from "@/store/useSettingsStore";
import { useWorkspaceStore } from "@/store/useWorkspaceStore";
import {
  ACTIVITY_RETENTION_DAYS,
  changeLabel,
  changeValues,
  groupActivity,
  isNewSince,
  type ActivityEntry,
} from "@/lib/activity/activityModel";
import { ACTIVITY_SETUP_HINT, ActivitySetupError, listActivity } from "@/lib/activity/repository";
import { relativeTimeEs } from "@/lib/comments/commentModel";
import { focusNodeOnScreen } from "@/lib/canvas/focusNode";
import { springOrInstant } from "@/lib/motion";
import { WhileAwayCard } from "./WhileAwayCard";
import { ProfileAvatar, SetupNotice } from "@/components/social/SocialDialog";

// ============================================================================
// ANDROS — PANEL «ACTIVIDAD»: qué cambió en cada ficha, quién y cuándo
//   · Las ediciones seguidas de una persona en una ficha son una sola entrada.
//   · «Nuevo» marca lo que otras personas cambiaron desde tu visita anterior.
//   · Se relee al abrirlo, al volver a la pestaña y cada 60 s mientras se ve.
// ============================================================================

const REFRESH_MS = 60_000;
const ICON_BUTTON =
  "w-11 h-11 md:w-8 md:h-8 shrink-0 rounded-lg flex items-center justify-center text-andros-muted hover:text-andros-primary hover:bg-andros-border/40 active:scale-[0.96] spring-micro";

/** Los paneles laterales ocupan el mismo sitio: se abre uno a la vez. */
export function openActivityPanel(): void {
  useCommentsStore.getState().closeDrawer();
  useCdeStore.getState().closePanel();
  useActivityStore.getState().openPanel();
}

export const ActivityPanel: React.FC = () => {
  const open = useActivityStore((s) => s.open);
  const systemReduced = useReducedMotion();
  const reduced = useSettingsStore((s) => s.animations) === "reduced" || Boolean(systemReduced);
  if (typeof document === "undefined") return null;
  return createPortal(
    <AnimatePresence>{open && <Panel key="activity" reduced={reduced} />}</AnimatePresence>,
    document.body
  );
};

async function refresh(workspaceId: string): Promise<void> {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) return;
  const store = useActivityStore.getState();
  if (store.status !== "ready") store.setStatus("loading");
  try {
    const entries = await listActivity(supabase, workspaceId);
    if (useCloudStore.getState().workspaceId === workspaceId) useActivityStore.getState().hydrate(workspaceId, entries);
  } catch (error) {
    if (useCloudStore.getState().workspaceId !== workspaceId) return;
    if (error instanceof ActivitySetupError) useActivityStore.getState().setStatus("setup-missing");
    else
      useActivityStore
        .getState()
        .setStatus("error", error instanceof Error ? error.message : "No se pudo leer la actividad.");
  }
}

const Panel: React.FC<{ reduced: boolean }> = ({ reduced }) => {
  const titleId = useId();
  const user = useCloudStore((s) => s.user);
  const workspaceId = useCloudStore((s) => s.workspaceId);
  const entries = useActivityStore((s) => s.entries);
  const status = useActivityStore((s) => s.status);
  const errorMessage = useActivityStore((s) => s.errorMessage);
  const lastVisit = useActivityStore((s) => s.lastVisit);
  const close = () => useActivityStore.getState().closePanel();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      useActivityStore.getState().closePanel();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  // Los comentarios se abren en el mismo sitio.
  const commentsOpen = useCommentsStore((s) => s.drawerOpen);
  useEffect(() => {
    if (commentsOpen) useActivityStore.getState().closePanel();
  }, [commentsOpen]);

  useEffect(() => {
    if (!user || !workspaceId) return;
    void refresh(workspaceId);
    const ifVisible = () => {
      if (document.visibilityState === "visible" && useActivityStore.getState().status !== "setup-missing") {
        void refresh(workspaceId);
      }
    };
    document.addEventListener("visibilitychange", ifVisible);
    const timer = setInterval(ifVisible, REFRESH_MS);
    return () => {
      document.removeEventListener("visibilitychange", ifVisible);
      clearInterval(timer);
    };
  }, [user, workspaceId]);

  const groups = useMemo(() => groupActivity(entries), [entries]);
  const fresh = entries.filter((e) => isNewSince(e, lastVisit, user?.id ?? null)).length;

  return (
    <>
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={reduced ? { duration: 0 } : { duration: 0.15 }}
        onPointerDown={close}
        aria-hidden="true"
        className="md:hidden fixed inset-0 z-[80] bg-black/50"
      />
      <motion.aside
        role="dialog"
        aria-modal="false"
        aria-labelledby={titleId}
        data-clarity-mask="true"
        initial={reduced ? { opacity: 0 } : { opacity: 0, y: 24 }}
        animate={{ opacity: 1, y: 0 }}
        exit={reduced ? { opacity: 0 } : { opacity: 0, y: 16 }}
        transition={springOrInstant(reduced)}
        className="fixed z-[81] inset-x-0 bottom-0 max-h-[85vh] rounded-t-3xl md:inset-x-auto md:right-4 md:top-24 md:bottom-24 md:max-h-none md:w-[380px] md:rounded-2xl bg-andros-card border border-andros-border shadow-sheet-light dark:shadow-sheet-dark flex flex-col pb-[env(safe-area-inset-bottom)]"
      >
        <div className="flex items-start justify-between gap-2 px-4 pt-4 pb-3 border-b border-andros-border">
          <div className="min-w-0">
            <h2 id={titleId} className="text-sm font-semibold text-andros-primary flex items-center gap-2">
              <History className="w-4 h-4 text-andros-accent-ink" aria-hidden="true" />
              Actividad
            </h2>
            <p className="mt-0.5 text-[11px] text-andros-muted">
              {fresh > 0 ? (
                <>
                  <span className="font-mono tabular-nums">{fresh}</span>{" "}
                  {fresh === 1 ? "cambio nuevo" : "cambios nuevos"} desde tu última visita
                </>
              ) : (
                `Cambios de los últimos ${ACTIVITY_RETENTION_DAYS} días`
              )}
            </p>
          </div>
          <button type="button" onClick={close} aria-label="Cerrar la actividad" className={ICON_BUTTON}>
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3 space-y-4">
          {user && workspaceId && status !== "setup-missing" && <WhileAwayCard />}
          {!user || !workspaceId ? (
            <p className="text-xs text-andros-muted">
              Inicia sesión y abre un espacio en la nube para ver qué cambió en sus fichas.
            </p>
          ) : status === "setup-missing" ? (
            <SetupNotice text={ACTIVITY_SETUP_HINT} />
          ) : status === "error" ? (
            <p role="alert" className="text-xs text-andros-danger">
              {errorMessage ?? "No se pudo leer la actividad."}
            </p>
          ) : status !== "ready" ? (
            <p className="flex items-center gap-2 text-xs text-andros-muted">
              <Loader2 className="w-4 h-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
              Cargando la actividad…
            </p>
          ) : groups.length === 0 ? (
            <p className="text-xs leading-relaxed text-andros-muted">
              Aún no hay cambios que mostrar. Aquí verás quién editó cada ficha y qué cambió; mover una ficha no cuenta.
            </p>
          ) : (
            groups.map((group) => (
              <section key={group.label} aria-label={group.label} className="space-y-2">
                <h3 className="text-[11px] font-semibold text-andros-muted">{group.label}</h3>
                <ul className="space-y-2">
                  {group.entries.map((entry) => (
                    <ActivityItem key={entry.id} entry={entry} isNew={isNewSince(entry, lastVisit, user.id)} />
                  ))}
                </ul>
              </section>
            ))
          )}
        </div>
      </motion.aside>
    </>
  );
};

const VISIBLE_CHANGES = 4;

const ActivityItem: React.FC<{ entry: ActivityEntry; isNew: boolean }> = ({ entry, isNew }) => {
  const exists = useWorkspaceStore((s) => s.nodes.some((n) => n.id === entry.nodeId));
  const shown = entry.changes.slice(0, VISIBLE_CHANGES);
  const rest = entry.changes.length - shown.length;
  return (
    <li
      className={`rounded-xl border p-2.5 ${isNew ? "border-andros-accent/50 bg-andros-accent/5" : "border-andros-border bg-andros-card"}`}
    >
      <div className="flex items-start gap-2.5">
        <ProfileAvatar
          size="sm"
          profile={{ id: entry.actorId ?? entry.actorName, username: null, fullName: entry.actorName, avatarUrl: null }}
        />
        <div className="min-w-0 flex-1">
          <p className="flex items-baseline gap-1.5 text-xs text-andros-muted">
            <span className="min-w-0 truncate font-medium text-andros-primary">{entry.actorName}</span>
            <time dateTime={entry.at} className="shrink-0">
              {relativeTimeEs(entry.at)}
            </time>
            {isNew && <span className="ml-auto shrink-0 text-[10px] text-andros-accent-ink">Nuevo</span>}
          </p>
          <button
            type="button"
            disabled={!exists}
            onClick={() => focusNodeOnScreen(entry.nodeId)}
            className="max-w-full min-h-11 md:min-h-0 truncate text-[11px] text-andros-accent-ink hover:underline underline-offset-2 disabled:text-andros-muted disabled:no-underline"
          >
            «{entry.nodeTitle}»
          </button>
          <ul className="mt-1 space-y-0.5 text-xs leading-relaxed text-andros-primary">
            {shown.map((change) => {
              const values = changeValues(change);
              return (
                <li key={change.key} className="break-words">
                  <span className="text-andros-muted">{changeLabel(change)}</span>
                  {change.kind === "add" && " · añadido"}
                  {change.kind === "del" && " · quitado"}
                  {values && (
                    <>
                      <span className="text-andros-muted">: </span>
                      <del className="text-andros-muted">{values.from}</del>
                      <ArrowRight className="inline w-3 h-3 mx-1 -mt-0.5 text-andros-muted" aria-label="pasa a" />
                      <ins className="no-underline">{values.to}</ins>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
          {(rest > 0 || entry.editCount > 1) && (
            <p className="mt-1 text-[11px] text-andros-muted">
              {[
                rest > 0 ? `y ${rest} ${rest === 1 ? "cambio más" : "cambios más"}` : "",
                entry.editCount > 1 ? `${entry.editCount} ediciones seguidas` : "",
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
          )}
        </div>
      </div>
    </li>
  );
};
