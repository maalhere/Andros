"use client";

import React from "react";
import { Ban, Check } from "lucide-react";
import { CARD_COLORS } from "@/lib/canvas/cardColors";
import type { CardColorId } from "@/types/workspace";

// ============================================================================
// ANDROS — SELECTOR RÁPIDO DE COLOR (menú «⋯» y barra contextual)
// ============================================================================

interface CardColorPickerProps {
  /** Color actual; `undefined` = la selección mezcla varios. */
  value: CardColorId | null | undefined;
  onPick: (color: CardColorId | null) => void;
  /** `menuitemradio` dentro de un menú; `radio` en la barra contextual. */
  itemRole: "menuitemradio" | "radio";
  className?: string;
}

export const CardColorPicker: React.FC<CardColorPickerProps> = ({ value, onPick, itemRole, className = "" }) => (
  <div
    role={itemRole === "radio" ? "radiogroup" : "group"}
    aria-label="Color de la ficha"
    className={`grid grid-cols-4 md:flex ${className}`}
  >
    {[null, ...CARD_COLORS].map((color) => {
      const id = color?.id ?? null;
      const active = value === id;
      const label = color?.label ?? "Sin color";
      return (
        <button
          key={id ?? "none"}
          type="button"
          role={itemRole}
          aria-checked={active}
          aria-label={label}
          title={label}
          onClick={() => onPick(id)}
          className="w-11 h-11 md:w-8 md:h-8 flex items-center justify-center rounded-lg hover:bg-andros-border/60 focus-visible:bg-andros-border/60 active:scale-[0.96] spring-micro"
        >
          <span
            data-card-color={id ?? undefined}
            className={`w-5 h-5 rounded-full flex items-center justify-center ${
              id ? "card-swatch" : "border border-andros-border-active text-andros-muted"
            } ${active ? "ring-2 ring-andros-primary ring-offset-2 ring-offset-andros-card" : ""}`}
          >
            {id === null ? (
              <Ban className="w-3 h-3" aria-hidden="true" />
            ) : (
              active && <Check className="w-3 h-3 text-andros-card" aria-hidden="true" />
            )}
          </span>
        </button>
      );
    })}
  </div>
);
