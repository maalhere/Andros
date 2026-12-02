"use client";

import React from "react";
import { Copy, Move, Scissors, Trash2, X } from "lucide-react";
import { CardColorPicker } from "@/components/shared/CardColorPicker";
import { useCommonCardColor } from "@/hooks/useCommonCardColor";
import { copyCards, cutCards } from "@/lib/canvas/clipboardActions";
import { deleteNodesWithUndo, recolorWithUndo } from "@/lib/canvas/undoable";
import { useModKey } from "@/components/shared/Kbd";
import { useWorkspaceStore } from "@/store/useWorkspaceStore";

// ============================================================================
// ANDROS — BARRA CONTEXTUAL DE LA SELECCIÓN (2 fichas o más, solo escritorio)
// Flota sobre el grupo: mover juntas (arrastrar el asa o flechas), color,
// copiar, cortar y eliminar con «Deshacer». En solo lectura solo queda copiar.
// ============================================================================

const BAR_HALF_WIDTH = 270;
const BAR_HEIGHT = 48;
const GAP = 14;
/** Zonas ocupadas por la barra superior y el dock. */
const TOP_LIMIT = 76;
const BOTTOM_LIMIT = 170;

const ARROWS: Record<string, { x: number; y: number }> = {
  ArrowUp: { x: 0, y: -1 },
  ArrowDown: { x: 0, y: 1 },
  ArrowLeft: { x: -1, y: 0 },
  ArrowRight: { x: 1, y: 0 },
};

interface SelectionBarProps {
  ids: string[];
  /** Rectángulo del grupo en pantalla (px relativos al lienzo). */
  screenRect: { x: number; y: number; width: number; height: number };
  viewport: { width: number; height: number };
  readOnly: boolean;
  onMovePointerDown: (e: React.PointerEvent<HTMLButtonElement>) => void;
  onNudge: (direction: { x: number; y: number }) => void;
}

const buttonClass =
  "w-9 h-9 flex items-center justify-center rounded-lg text-andros-muted hover:text-andros-primary hover:bg-andros-border/50 active:scale-[0.96] spring-micro";

export const SelectionBar: React.FC<SelectionBarProps> = ({
  ids,
  screenRect,
  viewport,
  readOnly,
  onMovePointerDown,
  onNudge,
}) => {
  const color = useCommonCardColor(ids);
  const mod = useModKey();

  const center = screenRect.x + screenRect.width / 2;
  const left = Math.max(BAR_HALF_WIDTH, Math.min(center, viewport.width - BAR_HALF_WIDTH));
  const above = screenRect.y - GAP - BAR_HEIGHT;
  const below = screenRect.y + screenRect.height + GAP;
  const top = Math.max(
    TOP_LIMIT,
    Math.min(above >= TOP_LIMIT ? above : below, viewport.height - BOTTOM_LIMIT)
  );

  return (
    <div
      data-selection-bar
      role="toolbar"
      aria-label={`Acciones para ${ids.length} fichas seleccionadas`}
      onPointerDown={(e) => e.stopPropagation()}
      className="absolute z-40 flex items-center gap-1 p-1.5 rounded-2xl bg-andros-surface backdrop-blur-xl border border-andros-border shadow-hud-light dark:shadow-hud-dark cursor-default"
      style={{ left, top, transform: "translateX(-50%)" }}
    >
      {!readOnly && (
        <button
          type="button"
          onPointerDown={onMovePointerDown}
          onKeyDown={(e) => {
            const direction = ARROWS[e.key];
            if (!direction) return;
            e.preventDefault();
            onNudge(direction);
          }}
          className={`${buttonClass} cursor-grab active:cursor-grabbing touch-none`}
          title="Arrastra para mover juntas (o usa las flechas)"
          aria-label="Mover juntas las fichas seleccionadas"
        >
          <Move className="w-4 h-4" aria-hidden="true" />
        </button>
      )}

      <p aria-live="polite" className="px-1.5 text-xs text-andros-primary whitespace-nowrap">
        <span className="font-mono tabular-nums">{ids.length}</span> fichas
      </p>

      {!readOnly && (
        <CardColorPicker
          itemRole="radio"
          value={color}
          onPick={(next) => recolorWithUndo(ids, next)}
          className="border-x border-andros-border px-1"
        />
      )}

      <button
        type="button"
        onClick={() => copyCards(ids)}
        className={buttonClass}
        title={`Copiar (${mod}+C)`}
        aria-label={`Copiar ${ids.length} fichas`}
      >
        <Copy className="w-4 h-4" aria-hidden="true" />
      </button>
      {!readOnly && (
        <>
          <button
            type="button"
            onClick={() => cutCards(ids)}
            className={buttonClass}
            title={`Cortar (${mod}+X)`}
            aria-label={`Cortar ${ids.length} fichas`}
          >
            <Scissors className="w-4 h-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => deleteNodesWithUndo(ids)}
            className={`${buttonClass} hover:text-andros-danger`}
            title="Eliminar (Supr)"
            aria-label={`Eliminar ${ids.length} fichas`}
          >
            <Trash2 className="w-4 h-4" aria-hidden="true" />
          </button>
        </>
      )}
      <button
        type="button"
        onClick={() => useWorkspaceStore.getState().selectNode(null)}
        className={buttonClass}
        title="Quitar la selección (Esc)"
        aria-label="Quitar la selección"
      >
        <X className="w-4 h-4" aria-hidden="true" />
      </button>
    </div>
  );
};
