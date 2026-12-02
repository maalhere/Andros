"use client";

import React, { useCallback, useState } from "react";
import { MonitorDown } from "lucide-react";
import { GetAppDialog } from "@/components/pwa/GetAppDialog";
import { getDesktopBridge } from "@/lib/printer/printerClient";

// ============================================================================
// ANDROS — ACCESO «DESCARGAR / INSTALAR APP» DE LA PORTADA
// Dentro de la app de escritorio no se muestra: ya está instalada.
// ============================================================================

export const GetAppButton: React.FC<{ disabled?: boolean }> = ({ disabled = false }) => {
  // La portada solo se monta en el navegador: se puede leer aquí.
  const [inDesktopApp] = useState(() => getDesktopBridge() !== null);
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  if (inDesktopApp) return null;

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        disabled={disabled}
        aria-haspopup="dialog"
        className="inline-flex items-center gap-1.5 min-h-[44px] md:min-h-0 text-xs leading-relaxed text-andros-accent-ink underline decoration-andros-border-active underline-offset-4 hover:decoration-andros-accent-ink transition-colors active:scale-[0.96]"
      >
        <MonitorDown className="w-3.5 h-3.5" aria-hidden="true" />
        Descargar / Instalar app
      </button>
      <GetAppDialog open={open} onClose={close} />
    </>
  );
};
