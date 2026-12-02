"use client";

import React, { useState } from "react";
import { Check, Download, Laptop, MonitorDown, Smartphone } from "lucide-react";
import { BUTTON_PRIMARY, BUTTON_SECONDARY, SocialDialog } from "@/components/social/SocialDialog";
import { useInstallPrompt } from "@/hooks/useInstallPrompt";
import { useSubmitGuard } from "@/hooks/useSubmitGuard";
import { downloadDesktopInstaller, installOptions } from "@/lib/install/getApp";
import { InstallAppModal } from "./InstallAppModal";

// ============================================================================
// ANDROS — «DESCARGAR / INSTALAR APP» (se abre desde la portada)
//   · En este dispositivo: instalador del navegador o, si no lo ofrece, la
//     guía paso a paso del dispositivo.
//   · App de escritorio: Andros-Setup.exe, siempre con permiso de descarga.
// ============================================================================

const ROW = "rounded-xl border border-andros-border bg-andros-canvas p-3.5 flex flex-col gap-3";

export const GetAppDialog: React.FC<{ open: boolean; onClose: () => void }> = ({ open, onClose }) => {
  const { canPrompt, isInstalled, platform, promptInstall } = useInstallPrompt();
  const [guideOpen, setGuideOpen] = useState(false);
  const { pending, run } = useSubmitGuard();
  const options = installOptions({
    canPrompt,
    isInstalled,
    platform,
    windows: typeof navigator !== "undefined" && /Windows/.test(navigator.userAgent),
  });

  const install = () =>
    run(async () => {
      if (options.device === "prompt") {
        const outcome = await promptInstall();
        if (outcome === "accepted") onClose();
        if (outcome !== "unavailable") return;
      }
      onClose();
      setGuideOpen(true);
    });

  const download = () => {
    onClose();
    void downloadDesktopInstaller();
  };

  return (
    <>
      <SocialDialog
        open={open}
        onClose={onClose}
        title="Descargar / Instalar app"
        titleId="get-app-title"
        icon={<MonitorDown className="w-4 h-4 text-andros-accent-ink" aria-hidden="true" />}
        description="Es el mismo Andros, con su propia ventana e icono. Tus espacios son los de tu cuenta."
      >
        <ul className="space-y-2.5">
          <li className={ROW}>
            <Heading icon={platform === "ios" || platform === "android" ? Smartphone : Laptop} title="En este dispositivo">
              {options.device === "installed"
                ? "Andros ya está instalada aquí: ábrela desde su icono."
                : options.device === "prompt"
                  ? "Se instala desde el navegador, sin descargar archivos."
                  : "Se instala desde el menú de tu navegador: son dos pasos."}
            </Heading>
            {options.device === "installed" ? (
              <p role="status" className="flex items-center gap-1.5 text-xs text-andros-success">
                <Check className="w-4 h-4" aria-hidden="true" />
                Instalada
              </p>
            ) : (
              <button type="button" onClick={() => void install()} disabled={pending} className={BUTTON_PRIMARY}>
                {options.device === "prompt" ? "Instalar" : "Ver los pasos"}
              </button>
            )}
          </li>

          <li className={ROW}>
            <Heading icon={MonitorDown} title="App de escritorio para Windows">
              {options.desktop === "later"
                ? "Entra a Andros desde tu computadora con Windows para descargarla."
                : "Archivo Andros-Setup.exe. Incluye, en Modo Experto, el envío directo a tu impresora 3D por Wi-Fi. No lleva firma de editor, así que Windows puede pedir confirmación al abrirlo."}
            </Heading>
            {options.desktop !== "later" && (
              <button type="button" onClick={download} className={options.desktop === "download" ? BUTTON_SECONDARY : `${BUTTON_SECONDARY} border-dashed`}>
                <Download className="w-4 h-4" aria-hidden="true" />
                {options.desktop === "download" ? "Descargar" : "Descargar para otro equipo con Windows"}
              </button>
            )}
          </li>
        </ul>
      </SocialDialog>
      <InstallAppModal open={guideOpen} platform={platform} onClose={() => setGuideOpen(false)} />
    </>
  );
};

const Heading: React.FC<{ icon: React.ComponentType<{ className?: string }>; title: string; children: React.ReactNode }> = ({
  icon: Icon,
  title,
  children,
}) => (
  <div className="flex items-start gap-3">
    <span aria-hidden="true" className="w-9 h-9 shrink-0 rounded-lg border border-andros-border bg-andros-card text-andros-primary flex items-center justify-center">
      <Icon className="w-4 h-4" />
    </span>
    <div className="min-w-0">
      <h3 className="text-sm font-semibold text-andros-primary">{title}</h3>
      <p className="mt-0.5 text-xs leading-relaxed text-andros-muted">{children}</p>
    </div>
  </div>
);
