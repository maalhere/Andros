// ============================================================================
// ANDROS — «COMPARTIR SITIO»
// En el teléfono abre la hoja de compartir del propio sistema; en escritorio
// (o si el sistema no la tiene) copia el enlace. Sin rastreo ni terceros.
// ============================================================================

import { SITE_NAME, SITE_TAGLINE, SITE_URL } from "@/lib/site";

export type ShareOutcome = "shared" | "copied" | "cancelled" | "failed";

/**
 * Dirección que se comparte. En el navegador, SITE_URL solo es fiable si está
 * NEXT_PUBLIC_SITE_URL; sin ella se usa el dominio desde el que se sirve la
 * portada (nunca localhost ni http).
 */
export function siteLink(origin: string, configured = process.env.NEXT_PUBLIC_SITE_URL): string {
  if (configured) return configured.replace(/\/$/, "");
  return /^https:\/\/(?!localhost)/.test(origin) ? origin : SITE_URL;
}

export interface ShareDevice {
  url: string;
  mobile: boolean;
  share?: (data: { title: string; text: string; url: string }) => Promise<void>;
  copy: (text: string) => Promise<void>;
}

export async function shareSite(device: ShareDevice): Promise<ShareOutcome> {
  if (device.mobile && device.share) {
    try {
      await device.share({ title: SITE_NAME, text: SITE_TAGLINE, url: device.url });
      return "shared";
    } catch (error) {
      // La persona cerró la hoja: no es un fallo y no se copia nada a sus espaldas.
      if (error instanceof Error && error.name === "AbortError") return "cancelled";
    }
  }
  try {
    await device.copy(device.url);
    return "copied";
  } catch {
    return "failed";
  }
}

/** Este navegador. `narrow`: la portada ya está en modo móvil. */
export function browserDevice(narrow: boolean): ShareDevice {
  return {
    url: siteLink(window.location.origin),
    mobile: narrow || window.matchMedia("(pointer: coarse)").matches,
    ...(typeof navigator.share === "function" ? { share: (data) => navigator.share(data) } : {}),
    copy: async (text) => {
      if (!navigator.clipboard) throw new Error("sin portapapeles");
      await navigator.clipboard.writeText(text);
    },
  };
}
