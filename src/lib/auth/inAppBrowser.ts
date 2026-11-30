// ============================================================================
// ANDROS — ¿ESTAMOS DENTRO DEL NAVEGADOR INTERNO DE OTRA APP?
//
// El proveedor de inicio de sesión bloquea los navegadores embebidos (vistas
// web dentro de apps de redes sociales, mensajería o lectores de QR) y, aunque
// no lo hiciera, sus cookies viven separadas del navegador del teléfono. Si se
// detecta uno, la portada pide abrir el enlace en el navegador del sistema.
//
// Heurística por User-Agent (sin red ni permisos):
//   · Firmas conocidas de apps con navegador propio.
//   · Android WebView: lleva «; wv)».
//   · iOS WKWebView: iPhone/iPad sin el token «Safari/» (Safari y los demás
//     navegadores de iOS sí lo llevan).
// ============================================================================

const KNOWN_IN_APP = /FBAN|FBAV|FB_IAB|FBIOS|Instagram|Line\/|MicroMessenger|musical_ly|BytedanceWebview|Snapchat|LinkedInApp|Twitter/i;
const ANDROID_WEBVIEW = /Android.*;\s*wv\)/i;
const IOS_DEVICE = /iPhone|iPad|iPod/i;
const IOS_SAFARI_TOKEN = /Safari\//i;

export function isInAppBrowser(userAgent: string | undefined | null): boolean {
  if (!userAgent) return false;
  if (KNOWN_IN_APP.test(userAgent)) return true;
  if (ANDROID_WEBVIEW.test(userAgent)) return true;
  return IOS_DEVICE.test(userAgent) && !IOS_SAFARI_TOKEN.test(userAgent);
}
