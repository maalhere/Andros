"use client";

import React, { useEffect, useId, useState } from "react";
import { Loader2, Lock } from "lucide-react";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { useCloudStore } from "@/store/useCloudStore";
import { useCardPermissionsStore } from "@/store/useCardPermissionsStore";
import { useWorkspaceStore } from "@/store/useWorkspaceStore";
import { toast } from "@/store/useToastStore";
import { useSubmitGuard } from "@/hooks/useSubmitGuard";
import { flushCloudWorkspace } from "@/hooks/useCloudSync";
import { listWorkspaceMembers } from "@/lib/social/repository";
import { ROLE_LABELS, type WorkspaceRole } from "@/lib/access/permissions";
import { CARD_LEVEL_LABELS, cardAccessFrom, hasRules, isFillable } from "@/lib/access/cardAccess";
import { readCardGrants, saveCardPermissions } from "@/lib/access/cardAccessRepository";
import { useWorkspaceRole } from "@/lib/access/workspaceRole";
import { emitCardsSaved } from "@/lib/collab/cardSignals";
import type { CardAccessMode, CardGrantLevel, CardVisibility, EngineeringNodeData } from "@/types/workspace";
import type { WorkspaceMember } from "@/types/social";
import { BUTTON_PRIMARY, BUTTON_SECONDARY, ProfileRow, SocialDialog } from "./SocialDialog";

// ============================================================================
// ANDROS — PERMISOS DE UNA FICHA (menú ⋯ → Permisos, solo el dueño)
//   · Quién la ve: todo el equipo o solo las personas elegidas.
//   · Qué puede hacer el equipo: según su rol, solo llenar, solo comentar, solo
//     ver, o bloqueo del dueño.
//   · Excepciones por persona. Nunca dan más que el rol del espacio.
// ============================================================================

type TeamMode = Exclude<CardAccessMode, "edit">;

const TEAM_MODES: { id: TeamMode; label: string; detail: string }[] = [
  { id: "role", label: "Según su rol", detail: "Cada persona hace lo que permite su rol en el espacio." },
  { id: "fill", label: "Solo llenar contenido", detail: "Escriben los datos, sin cambiar campos, columnas ni fórmulas." },
  { id: "comment", label: "Solo comentar", detail: "La ven y la comentan, sin cambiarla." },
  { id: "view", label: "Solo ver", detail: "La ven, sin comentarla ni cambiarla." },
  { id: "owner", label: "Bloqueo del dueño", detail: "Solo tú la cambias, la mueves o la borras, sin excepciones." },
];

/** Niveles que tienen sentido para cada rol (un permiso nunca da más que el rol). */
const LEVELS_BY_ROLE: Record<Exclude<WorkspaceRole, "owner">, CardGrantLevel[]> = {
  editor: ["edit", "fill", "comment", "view"],
  commenter: ["comment", "view"],
  viewer: ["view"],
};

const radioCard = (checked: boolean) =>
  `flex items-start gap-2.5 min-h-11 px-3 py-2 rounded-xl border cursor-pointer spring-micro ${
    checked ? "border-andros-accent bg-andros-accent/5" : "border-andros-border hover:border-andros-border-active"
  }`;

export const CardPermissionsModal: React.FC = () => {
  const nodeId = useCardPermissionsStore((s) => s.nodeId);
  const close = useCardPermissionsStore((s) => s.close);
  const node = useWorkspaceStore((s) => (nodeId ? s.nodes.find((n) => n.id === nodeId) : undefined));
  const role = useWorkspaceRole();
  const open = Boolean(node) && role === "owner";
  return (
    <SocialDialog
      open={open}
      onClose={close}
      title="Permisos de la ficha"
      titleId="andros-card-permissions-title"
      icon={<Lock className="w-4 h-4 text-andros-accent-ink" aria-hidden="true" />}
      description={node ? <span className="break-words">«{node.title}»</span> : undefined}
    >
      {open && node && <PermissionsForm key={node.id} node={node} onClose={close} />}
    </SocialDialog>
  );
};

interface Loaded {
  members: WorkspaceMember[];
  grants: Map<string, CardGrantLevel>;
}

const PermissionsForm: React.FC<{ node: EngineeringNodeData; onClose: () => void }> = ({ node, onClose }) => {
  const user = useCloudStore((s) => s.user);
  const workspaceId = useCloudStore((s) => s.workspaceId);
  const [visibility, setVisibility] = useState<CardVisibility>(node.access?.visibility ?? "space");
  const [mode, setMode] = useState<TeamMode>(
    node.access && node.access.mode !== "edit" ? node.access.mode : "role"
  );
  const [grants, setGrants] = useState<Map<string, CardGrantLevel>>(new Map());
  const [members, setMembers] = useState<WorkspaceMember[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const guard = useSubmitGuard();
  const groupId = useId();
  const fillable = isFillable(node);
  const nodeId = node.id;
  const ownerId = user?.id ?? null;

  useEffect(() => {
    const supabase = getSupabaseBrowserClient();
    if (!supabase || !workspaceId || !ownerId) return;
    let cancelled = false;
    Promise.all([listWorkspaceMembers(supabase, workspaceId, ownerId), readCardGrants(supabase, workspaceId, nodeId)])
      .then(([list, saved]): Loaded => ({ members: list.filter((m) => m.role !== "owner"), grants: saved }))
      .then((loaded) => {
        if (cancelled) return;
        setMembers(loaded.members);
        setGrants(loaded.grants);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : "No se pudieron leer los permisos.");
      });
    return () => {
      cancelled = true;
    };
  }, [workspaceId, ownerId, nodeId]);

  const restricted = visibility === "restricted";
  // Con «solo personas elegidas» el nivel lo pone cada persona.
  const teamModes = restricted
    ? TEAM_MODES.filter((m) => m.id === "role" || m.id === "owner")
    : TEAM_MODES.filter((m) => m.id !== "fill" || fillable);
  const teamMode: TeamMode = teamModes.some((m) => m.id === mode) ? mode : "role";

  const setGrant = (userId: string, level: CardGrantLevel | null) =>
    setGrants((current) => {
      const next = new Map(current);
      if (level) next.set(userId, level);
      else next.delete(userId);
      return next;
    });

  const levelsFor = (member: WorkspaceMember): CardGrantLevel[] =>
    (member.role === "owner" ? [] : LEVELS_BY_ROLE[member.role]).filter(
      (level) => (level !== "fill" || fillable) && (teamMode !== "owner" || level === "comment" || level === "view")
    );

  const save = () =>
    guard.run(async () => {
      const supabase = getSupabaseBrowserClient();
      if (!supabase || !workspaceId || !members) return;
      setError(null);
      const kept = new Map(
        members.flatMap((m) => {
          const level = grants.get(m.userId);
          return level && levelsFor(m).includes(level) ? [[m.userId, level] as const] : [];
        })
      );
      // «Según su rol» con excepciones: la regla general sigue siendo el rol.
      const finalMode: CardAccessMode = !restricted && teamMode === "role" && kept.size > 0 ? "edit" : teamMode;
      try {
        // La ficha debe existir en la nube antes de ponerle permisos.
        await flushCloudWorkspace();
        const access = await saveCardPermissions(supabase, workspaceId, nodeId, {
          visibility,
          mode: finalMode,
          grants: kept,
        });
        useWorkspaceStore.setState((state) => ({
          nodes: state.nodes.map((n) => {
            if (n.id !== nodeId) return n;
            const next = { ...n };
            const rules = cardAccessFrom(access.visibility, access.mode, null);
            if (rules) next.access = rules;
            else delete next.access;
            return next;
          }),
        }));
        // La sala solo avisa del id: cada quien relee con su RLS.
        emitCardsSaved([nodeId]);
        toast({
          message: hasRules(access) ? "Permisos de la ficha guardados." : "La ficha vuelve a ser de todo el equipo.",
          tone: "success",
        });
        onClose();
      } catch (err) {
        setError(err instanceof Error && err.message ? err.message : "No se pudieron guardar los permisos.");
      }
    });

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
      className="space-y-5"
    >
      <fieldset className="space-y-2">
        <legend className="text-xs font-semibold text-andros-primary">Quién la ve</legend>
        {(
          [
            { id: "space", label: "Todo el equipo", detail: "Todas las personas del espacio." },
            {
              id: "restricted",
              label: "Solo personas elegidas",
              detail: "Tampoco sale en la Vista Invitado, la IA, el portapapeles, los calendarios ni las exportaciones.",
            },
          ] as const
        ).map((option) => (
          <label key={option.id} className={radioCard(visibility === option.id)}>
            <input
              type="radio"
              name={`${groupId}-visibility`}
              checked={visibility === option.id}
              onChange={() => setVisibility(option.id)}
              className="mt-0.5 w-4 h-4 accent-[var(--accent-fill)]"
            />
            <span className="min-w-0">
              <span className="block text-sm text-andros-primary">{option.label}</span>
              <span className="block text-[11px] leading-relaxed text-andros-muted">{option.detail}</span>
            </span>
          </label>
        ))}
      </fieldset>

      <fieldset className="space-y-2">
        <legend className="text-xs font-semibold text-andros-primary">
          {restricted ? "Quién la cambia" : "Qué puede hacer el equipo"}
        </legend>
        {teamModes.map((option) => (
          <label key={option.id} className={radioCard(teamMode === option.id)}>
            <input
              type="radio"
              name={`${groupId}-mode`}
              checked={teamMode === option.id}
              onChange={() => setMode(option.id)}
              className="mt-0.5 w-4 h-4 accent-[var(--accent-fill)]"
            />
            <span className="min-w-0">
              <span className="block text-sm text-andros-primary">
                {restricted && option.id === "role" ? "Según el permiso de cada persona" : option.label}
              </span>
              <span className="block text-[11px] leading-relaxed text-andros-muted">
                {restricted && option.id === "role" ? "Lo eliges abajo, persona por persona." : option.detail}
              </span>
            </span>
          </label>
        ))}
      </fieldset>

      <section aria-labelledby={`${groupId}-people`} className="space-y-1">
        <h3 id={`${groupId}-people`} className="text-xs font-semibold text-andros-primary">
          {restricted ? "Personas con acceso" : "Excepciones por persona"}
        </h3>
        <p className="text-[11px] leading-relaxed text-andros-muted">
          {restricted
            ? "Quien no tenga acceso no sabrá que esta ficha existe."
            : "Un permiso de ficha nunca da más que el rol de la persona en el espacio."}
        </p>
        {members === null && !error && (
          <p className="flex items-center gap-2 py-2 text-xs text-andros-muted">
            <Loader2 className="w-4 h-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
            Cargando personas…
          </p>
        )}
        {members?.length === 0 && (
          <p className="py-2 text-xs text-andros-muted">Aún no compartes este espacio con nadie.</p>
        )}
        {members && members.length > 0 && (
          <ul className="divide-y divide-andros-border">
            {members.map((member) => {
              const levels = levelsFor(member);
              const current = grants.get(member.userId);
              return (
                <ProfileRow key={member.userId} profile={member.profile} detail={ROLE_LABELS[member.role]}>
                  <select
                    aria-label={`Permiso de ${member.profile.fullName} en esta ficha`}
                    value={current && levels.includes(current) ? current : ""}
                    onChange={(e) => setGrant(member.userId, (e.target.value || null) as CardGrantLevel | null)}
                    className="h-11 md:h-9 max-w-40 px-2 rounded-lg bg-andros-canvas border border-andros-border text-xs text-andros-primary focus:outline-none focus:border-andros-border-active"
                  >
                    <option value="">{restricted ? "Sin acceso" : "Regla general"}</option>
                    {levels.map((level) => (
                      <option key={level} value={level}>
                        {CARD_LEVEL_LABELS[level]}
                      </option>
                    ))}
                  </select>
                </ProfileRow>
              );
            })}
          </ul>
        )}
      </section>

      {error && (
        <p role="alert" className="text-xs text-andros-danger">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onClose} className={BUTTON_SECONDARY}>
          Cancelar
        </button>
        <button type="submit" disabled={!members || guard.pending} className={BUTTON_PRIMARY}>
          {guard.pending && <Loader2 className="w-4 h-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />}
          Guardar permisos
        </button>
      </div>
    </form>
  );
};
