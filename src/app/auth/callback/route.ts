// ============================================================================
// ANDROS — RETORNO DE GOOGLE OAUTH
//
// Google → Supabase → esta ruta con `?code=...`. Aquí se canjea el código por
// una sesión (cookies) y se devuelve al usuario al lienzo.
// Con `desktop_port` + `desktop_state` (app de Windows) el código se reenvía
// a la app en 127.0.0.1 en lugar de canjearlo aquí.
// ============================================================================

import { NextResponse, type NextRequest } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { getSupabaseEnv } from "@/lib/supabase/client";

/** Solo permite volver a rutas internas (evita redirecciones a otros sitios). */
function safeNextPath(raw: string | null): string {
  if (!raw || !raw.startsWith("/") || raw.startsWith("//") || raw.startsWith("/\\")) {
    return "/";
  }
  return raw;
}

/** Redirección que nunca se guarda en caché (ni en el navegador ni en la CDN). */
function noStoreRedirect(target: URL): NextResponse {
  const response = NextResponse.redirect(target);
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

function redirectWithError(origin: string, message: string): NextResponse {
  const target = new URL("/", origin);
  target.searchParams.set("auth_error", message);
  return noStoreRedirect(target);
}

/**
 * App de Windows: el login ocurrió en el navegador del sistema, que NO tiene
 * el verificador PKCE. El código se reenvía al servidor temporal de la app
 * (127.0.0.1) y es la ventana de Andros la que canjea la sesión.
 */
function desktopHandoff(searchParams: URLSearchParams): NextResponse | null {
  const portRaw = searchParams.get("desktop_port");
  const state = searchParams.get("desktop_state");
  if (portRaw === null && state === null) return null;

  const port = Number(portRaw);
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || !state || !/^[\w-]{16,128}$/.test(state)) {
    return null;
  }

  const target = new URL(`http://127.0.0.1:${port}/auth-callback`);
  target.searchParams.set("state", state);
  for (const key of ["code", "error", "error_description"]) {
    const value = searchParams.get(key);
    if (value) target.searchParams.set(key, value);
  }
  const response = NextResponse.redirect(target);
  response.headers.set("Cache-Control", "no-store");
  response.headers.set("Referrer-Policy", "no-referrer");
  return response;
}

export async function GET(request: NextRequest) {
  const { searchParams, origin } = request.nextUrl;

  const handoff = desktopHandoff(searchParams);
  if (handoff) return handoff;

  const code = searchParams.get("code");
  const nextPath = safeNextPath(searchParams.get("next"));

  // Error devuelto por Google o Supabase (ej. el usuario canceló).
  const providerError =
    searchParams.get("error_description") ?? searchParams.get("error");
  if (providerError) {
    return redirectWithError(origin, providerError);
  }

  const env = getSupabaseEnv();
  if (!env || !code) {
    // Sin claves o sin código: se vuelve al lienzo en modo local, sin pantallas de error.
    return noStoreRedirect(new URL(nextPath, origin));
  }

  const response = noStoreRedirect(new URL(nextPath, origin));

  const supabase = createServerClient(env.url, env.anonKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet, headers) {
        cookiesToSet.forEach(({ name, value, options }) =>
          response.cookies.set(name, value, options)
        );
        Object.entries(headers).forEach(([key, value]) =>
          response.headers.set(key, value)
        );
      },
    },
  });

  const { error } = await supabase.auth.exchangeCodeForSession(code);
  if (error) {
    // TEMP-AUTH-DEBUG (quitar después del pitch): solo el tipo de error, si
    // llegó la cookie del verificador PKCE y el dominio. Nunca tokens, correos
    // ni el código.
    console.warn("[TEMP-AUTH-DEBUG] exchangeCodeForSession falló", {
      errorName: error.name,
      errorCode: (error as { code?: string }).code ?? null,
      errorStatus: (error as { status?: number }).status ?? null,
      hasVerifierCookie: request.cookies
        .getAll()
        .some((c) => c.name.endsWith("-code-verifier")),
      host: request.nextUrl.host,
    });

    // El código es de un solo uso: si el callback se abrió dos veces (doble
    // toque, reintento del navegador), la primera vez ya dejó la sesión en
    // cookies. Si es válida, se entra normalmente en vez de mostrar un error.
    const { data: existing } = await supabase.auth.getUser();
    if (existing.user) return response;

    return redirectWithError(origin, "No se pudo completar el inicio de sesión. Inténtalo de nuevo.");
  }

  return response;
}
