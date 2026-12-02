"use client";

import React, { useEffect, useRef, useState } from "react";
import { Share2 } from "lucide-react";
import { browserDevice, shareSite, siteLink } from "@/lib/share/shareSite";
import { useSubmitGuard } from "@/hooks/useSubmitGuard";

// ============================================================================
// ANDROS — BOTÓN DISCRETO «COMPARTIR SITIO» DE LA PORTADA
// ============================================================================

const COPIED_MS = 2500;

export const ShareSiteButton: React.FC<{ isMobile: boolean; disabled?: boolean }> = ({ isMobile, disabled = false }) => {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { run } = useSubmitGuard();

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    []
  );

  const onClick = () =>
    run(async () => {
      const outcome = await shareSite(browserDevice(isMobile));
      if (timer.current) clearTimeout(timer.current);
      setState(outcome === "copied" || outcome === "failed" ? outcome : "idle");
      if (outcome === "copied") timer.current = setTimeout(() => setState("idle"), COPIED_MS);
    });

  return (
    <p className="text-xs leading-relaxed text-andros-muted">
      <button
        type="button"
        onClick={() => void onClick()}
        disabled={disabled}
        className="inline-flex items-center gap-1.5 min-h-[44px] md:min-h-0 text-andros-muted hover:text-andros-primary underline decoration-andros-border-active underline-offset-4 hover:decoration-andros-primary transition-colors active:scale-[0.96]"
      >
        <Share2 className="w-3.5 h-3.5" aria-hidden="true" />
        <span aria-live="polite">{state === "copied" ? "Enlace copiado ✓" : "Compartir sitio"}</span>
      </button>
      {state === "failed" && (
        <span role="status" className="block select-text">
          No se pudo copiar. El enlace es <span className="text-andros-primary">{siteLink(window.location.origin)}</span>
        </span>
      )}
    </p>
  );
};
