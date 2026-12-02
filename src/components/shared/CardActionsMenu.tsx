"use client";

import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useShallow } from "zustand/react/shallow";
import { ClipboardPaste, Copy, Lock, Scissors, Trash2 } from "lucide-react";
import { useCardMenuStore, type CardMenuRequest } from "@/store/useCardMenuStore";
import { useWorkspaceStore } from "@/store/useWorkspaceStore";
import { useCanvasReadOnly } from "@/store/useCollabStore";
import { useCardPermissionsStore } from "@/store/useCardPermissionsStore";
import { useCloudStore } from "@/store/useCloudStore";
import { useWorkspaceRole } from "@/lib/access/workspaceRole";
import { canDeleteCard, canEditCard, isRestrictedCard } from "@/lib/access/cardAccess";
import { copyCards, cutCards, pasteClipboard } from "@/lib/canvas/clipboardActions";
import { deleteNodesWithUndo, recolorWithUndo } from "@/lib/canvas/undoable";
import { menuTargets } from "@/lib/canvas/selection";
import { useCommonCardColor } from "@/hooks/useCommonCardColor";
import { CardColorPicker } from "./CardColorPicker";
import { Kbd, useModKey } from "./Kbd";

// ============================================================================
// ANDROS — MENÚ CONTEXTUAL DE FICHAS Y LIENZO (Color · Permisos · Copiar · Cortar · Pegar · Eliminar)
// Flechas para moverse, Esc o un clic fuera para cerrar. En solo lectura solo queda
// «Copiar»; «Pegar» aparece cuando hay algo en el portapapeles. «Eliminar»
// deja el aviso con «Deshacer» (mismo atajo: Supr con la ficha seleccionada).
// «Permisos» solo lo ve el dueño del espacio, sobre una única ficha.
// ============================================================================

const EDGE = 8;

export const CardActionsMenu: React.FC = () => {
  const menu = useCardMenuStore((s) => s.menu);
  if (!menu || typeof document === "undefined") return null;
  return createPortal(<Menu key={`${menu.nodeId}-${menu.x}-${menu.y}`} menu={menu} />, document.body);
};

const Menu: React.FC<{ menu: CardMenuRequest }> = ({ menu }) => {
  const close = useCardMenuStore((s) => s.closeMenu);
  const readOnly = useCanvasReadOnly();
  const hasClipboard = useWorkspaceStore((s) => s.clipboard !== null);
  const nodeExists = useWorkspaceStore((s) => s.nodes.some((n) => n.id === menu.nodeId));
  // Sobre una ficha de la selección, el menú actúa en toda la selección.
  const [targets] = useState(() =>
    menu.nodeId ? menuTargets(useWorkspaceStore.getState().selectedNodeIds, menu.nodeId) : []
  );
  const role = useWorkspaceRole();
  const inCloud = useCloudStore((s) => Boolean(s.user && s.workspaceId));
  const cards = useWorkspaceStore(useShallow((s) => s.nodes.filter((n) => targets.includes(n.id))));
  const canCopy = cards.some((n) => !isRestrictedCard(n));
  const canRemove = !readOnly && cards.every((n) => canDeleteCard(n, role));
  const canRecolor = !readOnly && cards.every((n) => canEditCard(n, role));
  const color = useCommonCardColor(targets);
  const suffix = targets.length > 1 ? ` ${targets.length} fichas` : "";
  const mod = useModKey();
  const ref = useRef<HTMLDivElement>(null);

  const { nodeId, pasteAt } = menu;
  // `keys`: combinación que se muestra junto a la acción (estilo Linear).
  const items = [
    ...(nodeId && nodeExists
      ? [
          ...(canCopy
            ? [{ id: "copy", label: `Copiar${suffix}`, keys: [mod, "C"], Icon: Copy, danger: false, run: () => copyCards(targets) }]
            : []),
          ...(!canRemove || !canCopy
            ? []
            : [{ id: "cut", label: `Cortar${suffix}`, keys: [mod, "X"], Icon: Scissors, danger: false, run: () => cutCards(targets) }]),
        ]
      : []),
    ...(!readOnly && hasClipboard
      ? [{ id: "paste", label: "Pegar", keys: [mod, "V"], Icon: ClipboardPaste, danger: false, run: () => pasteClipboard(pasteAt) }]
      : []),
    ...(nodeId && nodeExists && role === "owner" && inCloud && targets.length === 1
      ? [{ id: "access", label: "Permisos", keys: [], Icon: Lock, danger: false, run: () => useCardPermissionsStore.getState().openFor(nodeId) }]
      : []),
    ...(nodeId && nodeExists && canRemove
      ? [{ id: "delete", label: `Eliminar${suffix}`, keys: ["Supr"], Icon: Trash2, danger: true, run: () => deleteNodesWithUndo(targets) }]
      : []),
  ];

  // Se mantiene dentro de la ventana.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.left = `${Math.max(EDGE, Math.min(menu.x, window.innerWidth - el.offsetWidth - EDGE))}px`;
    el.style.top = `${Math.max(EDGE, Math.min(menu.y, window.innerHeight - el.offsetHeight - EDGE))}px`;
  }, [menu]);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const el = ref.current;
    el?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus({ preventScroll: true });
    const outside = (e: Event) => {
      if (!el?.contains(e.target as Node)) close();
    };
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("wheel", outside, true);
    window.addEventListener("resize", close);
    window.addEventListener("blur", close);
    const unsubscribe = useWorkspaceStore.subscribe((state, prev) => {
      // Cambió la ficha bajo el menú (borrada o se abrió otro espacio).
      if (state.nodes !== prev.nodes && nodeId && !state.nodes.some((n) => n.id === nodeId)) close();
    });
    return () => {
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("wheel", outside, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("blur", close);
      unsubscribe();
      const active = document.activeElement;
      if (active === document.body || el?.contains(active)) previous?.focus?.({ preventScroll: true });
    };
  }, [close, nodeId]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape" || e.key === "Tab") {
      e.preventDefault();
      e.stopPropagation();
      close();
      return;
    }
    const forward = e.key === "ArrowDown" || e.key === "ArrowRight";
    if (!forward && e.key !== "ArrowUp" && e.key !== "ArrowLeft") return;
    e.preventDefault();
    const buttons = [...(ref.current?.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]') ?? [])];
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const step = forward ? 1 : -1;
    buttons[(current + step + buttons.length) % buttons.length]?.focus();
  };

  if (items.length === 0) return null;

  return (
    <div
      ref={ref}
      role="menu"
      aria-label={nodeId ? "Acciones de la ficha" : "Acciones del lienzo"}
      onKeyDown={onKeyDown}
      onContextMenu={(e) => e.preventDefault()}
      className="fixed z-[95] min-w-44 p-1 rounded-xl bg-andros-card border border-andros-border shadow-hud-light dark:shadow-hud-dark"
      style={{ left: menu.x, top: menu.y }}
    >
      {items.map(({ id, label, keys, Icon, danger, run }) => (
        <button
          key={id}
          type="button"
          role="menuitem"
          onClick={() => {
            close();
            run();
          }}
          className={`w-full min-h-11 md:min-h-9 px-2.5 flex items-center gap-2.5 rounded-lg text-[13px] hover:bg-andros-border/60 focus-visible:bg-andros-border/60 active:scale-[0.96] spring-micro ${
            danger ? "text-andros-danger" : "text-andros-primary"
          }`}
        >
          <Icon className={`w-4 h-4 ${danger ? "text-andros-danger" : "text-andros-muted"}`} aria-hidden="true" />
          <span className="flex-1 text-left">{label}</span>
          <span className="hidden md:flex items-center gap-1">
            {keys.map((k) => (
              <Kbd key={k}>{k}</Kbd>
            ))}
          </span>
        </button>
      ))}
      {nodeId && nodeExists && canRecolor && (
        <CardColorPicker
          itemRole="menuitemradio"
          value={color}
          onPick={(next) => {
            close();
            recolorWithUndo(targets, next);
          }}
          className="mt-1 pt-1 border-t border-andros-border"
        />
      )}
    </div>
  );
};
