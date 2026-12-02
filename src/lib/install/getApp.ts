// ============================================================================
// ANDROS — «DESCARGAR / INSTALAR APP»: QUÉ SE OFRECE EN CADA DISPOSITIVO
// ============================================================================

import type { InstallPlatform } from "@/hooks/useInstallPrompt";
import { requestFileDownload } from "@/lib/downloadWithPermission";
import { DESKTOP_DOWNLOAD_URL } from "@/lib/printer/printerClient";

export interface InstallDevice {
  /** El navegador disparó `beforeinstallprompt`. */
  canPrompt: boolean;
  isInstalled: boolean;
  platform: InstallPlatform;
  windows: boolean;
}

export interface InstallOptions {
  /** prompt: instalador del navegador · guide: pasos a mano · installed: ya está. */
  device: "prompt" | "guide" | "installed";
  /** download: este equipo sirve · other: equipo sin Windows · later: teléfono o tableta. */
  desktop: "download" | "other" | "later";
}

export function installOptions({ canPrompt, isInstalled, platform, windows }: InstallDevice): InstallOptions {
  const handheld = platform === "ios" || platform === "android";
  return {
    device: isInstalled ? "installed" : canPrompt ? "prompt" : "guide",
    desktop: handheld ? "later" : windows ? "download" : "other",
  };
}

/** Instalador de la app de Windows: siempre con el permiso de descarga. */
export function downloadDesktopInstaller(): Promise<boolean> {
  return requestFileDownload({
    filename: "Andros-Setup.exe",
    blobOrUrl: DESKTOP_DOWNLOAD_URL,
    description: "Instalador oficial de la app de escritorio de Andros para Windows.",
  });
}
