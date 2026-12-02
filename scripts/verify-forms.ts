// ============================================================================
// ANDROS — VERIFICACIÓN DE LOS FORMULARIOS PÚBLICOS
// Ejecuta: npm run verify:forms
//   1. Estructura pública y validación de respuestas.
//   2. Token, hash y sello de apertura.
//   3. Enlaces y respuestas dentro de la ficha.
//   4. Server Action, ruta y reglas de formularios públicos.
//   5. SQL §27 (la RLS se prueba de verdad con supabase/tests/rls_cards.sql).
// ============================================================================

import fs from "node:fs";
import {
  ANSWER_PREFIX,
  FORM_TOKEN_BYTES,
  FORM_TOKEN_PATTERN,
  HONEYPOT_FIELD,
  LINK_DURATIONS,
  LINK_MAX_CHOICES,
  MAX_FILL_MS,
  MIN_FILL_MS,
  SUBMIT_MESSAGES,
  formLinkState,
  parseAnswers,
  sanitizeFormLink,
  sanitizePublicForm,
  sanitizeSubmission,
  type PublicFormField,
} from "@/lib/forms/publicForm";
import { checkFormStamp, hashFormToken, issueFormStamp } from "@/lib/forms/publicFormServer";
import { buildFormLink, generateFormToken, hashTokenInBrowser } from "@/lib/forms/formLinks";
import { createRateLimiter } from "@/lib/net/rateLimit";

let passed = 0;
let failed = 0;
function check(name: string, condition: boolean, detail?: unknown): void {
  if (condition) {
    passed += 1;
    console.log(`  ✓ ${name}`);
  } else {
    failed += 1;
    console.log(`  ✗ ${name}${detail !== undefined ? ` → ${JSON.stringify(detail)}` : ""}`);
  }
}
const section = (title: string) => console.log(`\n${title}`);
const read = (p: string) => fs.readFileSync(p, "utf8").replace(/\r\n/g, "\n");

async function main(): Promise<void> {
  // --------------------------------------------------------------------------
  section("1) Estructura y validación");
  // --------------------------------------------------------------------------
  const raw = {
    status: "open",
    title: "  Inscripción   2026 ",
    fields: [
      { id: "n", label: "Nombre", type: "text", value: "SECRETO" },
      { id: "e", label: "Edad", type: "number", unit: "años" },
      { id: "t", label: "Turno", type: "select", options: ["Mañana", "Tarde"] },
      { id: "d", label: "Fecha", type: "date" },
      { id: "c", label: "Acepto", type: "checkbox" },
      { id: "x", label: "Notas", type: "textarea" },
      { id: "f", label: "Foto", type: "photo", photos: [{ src: "data:image/png;base64,QUJD" }] },
      { id: "", label: "", type: "text" },
      null,
    ],
  };
  const opened = sanitizePublicForm(raw);
  const fields: PublicFormField[] = opened.status === "open" ? opened.form.fields : [];
  check("solo campos que se pueden responder, sin valores ni fotos", fields.map((f) => f.id).join() === "n,e,t,d,c,x" && !JSON.stringify(opened).includes("SECRETO") && !JSON.stringify(opened).includes("base64"));
  check("título limpio", opened.status === "open" && opened.form.title === "Inscripción 2026");
  check("lo que no es un formulario abierto queda cerrado", [null, "x", {}, { status: "open" }, { status: "open", fields: [] }, { status: "raro" }].every((r) => sanitizePublicForm(r).status === "closed"));
  check("caducado y completo se distinguen", sanitizePublicForm({ status: "expired" }).status === "expired" && sanitizePublicForm({ status: "full" }).status === "full");

  const answer = (values: Record<string, string>) => parseAnswers(fields, (id) => values[id] ?? null);
  const good = answer({ n: " Ana ", e: "31,5", t: "Tarde", d: "2026-12-24", c: "on", x: "hola" });
  check("respuesta válida, con los tipos de la ficha", JSON.stringify(good.values) === JSON.stringify({ n: "Ana", e: 31.5, t: "Tarde", d: "2026-12-24", c: true, x: "hola" }) && Object.keys(good.errors).length === 0 && good.formError === null, good);
  check("nada es obligatorio, pero vacío no se envía", answer({}).formError !== null && answer({ n: "   " }).formError !== null && answer({ n: "Ana" }).formError === null && answer({ c: "on" }).formError === null);
  const bad = answer({ e: "doce", t: "Noche", d: "2026-02-31", n: "x".repeat(401), x: "x".repeat(4001) });
  check("cada error, en su campo", Object.keys(bad.errors).sort().join() === "d,e,n,t,x", bad.errors);
  check("una casilla solo se marca con «on»", answer({ n: "a", c: "true" }).values.c === false);
  check("campos que no existen se ignoran", !("zzz" in answer({ n: "a", zzz: "x" }).values));
  check("no se cuela marcado: es texto y se guarda como texto", answer({ n: "<script>alert(1)</script>" }).values.n === "<script>alert(1)</script>" && !/dangerouslySetInnerHTML/.test(read("src/components/forms/FormResponses.tsx") + read("src/app/form/[token]/PublicFormClient.tsx")));

  // --------------------------------------------------------------------------
  section("2) Token, hash y sello");
  // --------------------------------------------------------------------------
  const token = generateFormToken();
  check("token de 32 bytes o más, en base64url", FORM_TOKEN_BYTES >= 32 && FORM_TOKEN_PATTERN.test(token) && token.length === 43);
  check("nunca se repite", new Set(Array.from({ length: 500 }, generateFormToken)).size === 500);
  check("el navegador y el servidor calculan el mismo SHA-256", (await hashTokenInBrowser(token)) === hashFormToken(token) && /^[0-9a-f]{64}$/.test(hashFormToken(token)));
  check("tokens cortos o con símbolos se rechazan", ["", "abc", "a".repeat(42), `${"a".repeat(43)}/`, "../".repeat(20)].every((t) => !FORM_TOKEN_PATTERN.test(t)));
  check("el enlace lleva el token y nada más", buildFormLink(token) === `/form/${token}`);

  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  check("sin clave de servidor no hay sello ni se acepta ninguno", issueFormStamp(token, 1) === "" && checkFormStamp(token, "1234567890123.x", 1) === "invalid");
  process.env.SUPABASE_SERVICE_ROLE_KEY = "clave-de-prueba-solo-para-este-script";
  const t0 = 1_800_000_000_000;
  const stamp = issueFormStamp(token, t0);
  check("el sello no contiene la clave ni el token", stamp.length > 40 && !stamp.includes(token) && !stamp.includes("clave-de-prueba"));
  check("menos de 3 s: demasiado rápido", checkFormStamp(token, stamp, t0 + MIN_FILL_MS - 1) === "too-fast" && MIN_FILL_MS >= 3000);
  check("a partir de 3 s vale", checkFormStamp(token, stamp, t0 + MIN_FILL_MS) === "ok");
  check("un día después caduca", checkFormStamp(token, stamp, t0 + MAX_FILL_MS + 1) === "stale");
  check("no se adelanta la hora a mano", checkFormStamp(token, stamp.replace(String(t0), String(t0 - 60_000)), t0) === "invalid");
  check("no sirve para otro formulario", checkFormStamp(generateFormToken(), stamp, t0 + 10_000) === "invalid");
  check("con otra clave no vale", (() => {
    process.env.SUPABASE_SERVICE_ROLE_KEY = "otra-clave-de-prueba-distinta-000";
    const result = checkFormStamp(token, stamp, t0 + 10_000);
    process.env.SUPABASE_SERVICE_ROLE_KEY = "clave-de-prueba-solo-para-este-script";
    return result === "invalid";
  })());
  check("basura en el sello", ["", "x", "1.2", `${t0}.`, `${t0}.${"A".repeat(43)}`].every((s) => checkFormStamp(token, s, t0 + 10_000) === "invalid"));
  const limiter = createRateLimiter({ max: 5, windowMs: 60_000 });
  check("límite de tasa: 5 por minuto", Array.from({ length: 6 }, () => limiter.take("k", t0)).join() === "true,true,true,true,true,false" && limiter.take("k", t0 + 61_000));

  // --------------------------------------------------------------------------
  section("3) Enlaces y respuestas");
  // --------------------------------------------------------------------------
  const link = (over: Record<string, unknown> = {}) =>
    sanitizeFormLink({ id: "l", expires_at: new Date(t0 + 1000).toISOString(), max_submissions: 2, submission_count: 0, revoked_at: null, created_at: new Date(t0).toISOString(), ...over })!;
  check("estados del enlace", formLinkState(link(), t0) === "active" && formLinkState(link(), t0 + 2000) === "expired" && formLinkState(link({ submission_count: 2 }), t0) === "full" && formLinkState(link({ revoked_at: "2026-01-01" }), t0) === "revoked");
  check("enlace deforme se descarta", sanitizeFormLink({}) === null && sanitizeFormLink(null) === null);
  const submission = sanitizeSubmission({ id: "s", submitted_at: "2026-12-01T10:00:00Z", answers: [{ id: "n", label: "Nombre", type: "text", value: "Ana" }, { id: "f", label: "Foto", type: "photo", value: "x" }, { label: "" }, 3] });
  check("respuestas saneadas: sin fotos ni basura", submission?.answers.length === 1 && submission.answers[0].value === "Ana");
  check("respuesta deforme se descarta", sanitizeSubmission({ id: "s", submitted_at: "ayer" }) === null);
  check("las opciones ofrecidas caben en los límites de la base", LINK_DURATIONS.every((d) => d.days >= 1 && d.days <= 365) && LINK_MAX_CHOICES.every((n) => n >= 1 && n <= 1000));

  // --------------------------------------------------------------------------
  section("4) Ruta, Server Action e interfaz");
  // --------------------------------------------------------------------------
  const action = read("src/app/form/[token]/actions.ts");
  const order = ["FORM_TOKEN_PATTERN.test(token)", "text(HONEYPOT_FIELD)", "checkFormStamp(", ".take(", "loadPublicForm(token)", "parseAnswers(", 'text("consent")', "savePublicAnswer("];
  const positions = order.map((s) => action.lastIndexOf(s));
  check("la acción comprueba todo, en orden, antes de guardar", positions.every((p, i) => p > 0 && (i === 0 || p > positions[i - 1])), positions);
  check("el campo trampa responde como si hubiera funcionado", /if \(text\(HONEYPOT_FIELD\) !== ""\) return \{ status: "ok" \}/.test(action));
  check("el archivo «use server» solo exporta la acción", action.startsWith('"use server";') && (action.match(/^export /gm) ?? []).length === 1);
  const server = read("src/lib/forms/publicFormServer.ts");
  check("los registros no incluyen token, hash ni respuestas", !/console\.\w+\([^)]*(token|hash|values|data)\b(?! falló)/.test((action + server).replace(/`\[Andros[^`]*`/g, "")) && !/formData\)/.test(action.match(/console[^;]*/)?.[0] ?? ""));
  check("no se guarda la IP: solo una huella en memoria", !/x-forwarded-for|x-real-ip/.test(server) && !/ip\b/i.test(read("supabase/schema.sql").match(/create table if not exists public\.form_submissions[\s\S]*?\);/)?.[0].replace(/--.*/g, "").replace(/submi\w+|descript\w+/gi, "") ?? "ip"));
  const page = read("src/app/form/[token]/page.tsx");
  check("no se indexa ni filtra la dirección", /robots: \{ index: false, follow: false \}/.test(page) && page.includes('referrer: "no-referrer"') && read("src/app/robots.ts").includes('"/form/"'));
  check("se lee en cada visita, dentro de Suspense", page.includes("await connection();") && page.includes("<Suspense"));
  check("la clave de servicio no llega al navegador", !/supabase\/server|publicFormServer|SERVICE_ROLE/.test(read("src/app/form/[token]/PublicFormClient.tsx") + read("src/components/forms/ShareFormModal.tsx") + read("src/components/forms/FormResponses.tsx") + read("src/lib/forms/formLinks.ts") + read("src/lib/forms/publicForm.ts")));
  const client = read("src/app/form/[token]/PublicFormClient.tsx");
  check("consentimiento sin marcar, errores por campo y confirmación visible", client.includes("useState(false)") && client.includes("<ConsentCheckbox") && client.includes("aria-invalid") && client.includes('role="status"') && action.includes('errors.consent'));
  check("campo trampa fuera de la vista, del teclado y del autocompletado", /aria-hidden="true" className="absolute -left-\[9999px\]/.test(client) && client.includes("tabIndex={-1}") && client.includes('autoComplete="off"') && HONEYPOT_FIELD.length > 0 && ANSWER_PREFIX.length > 0);
  check("lo que se escribe no se graba en la analítica", page.includes('data-clarity-mask="true"'));
  check("«Compartir formulario» es independiente de «Compartir espacio»", !/form_links|ShareForm|Compartir formulario/.test(read("src/components/social/ShareWorkspaceModal.tsx")) && read("src/components/nodes/FormSheetNode.tsx").includes("Compartir formulario"));
  check("las respuestas se ven dentro de la ficha", read("src/components/nodes/FormSheetNode.tsx").includes("<FormResponses nodeId={node.id} />"));
  check("guardar el lienzo no toca las respuestas", !/form_submissions|form_links/.test(read("src/hooks/useCloudSync.ts")));
  const links = read("src/lib/forms/formLinks.ts");
  check("a la base solo viaja el hash", /hash: await hashTokenInBrowser\(token\)/.test(links) && !/rpc\([^)]*token[^H)]/.test(links) && !links.includes("token_hash"));
  check("todos los resultados tienen mensaje", Object.keys(SUBMIT_MESSAGES).sort().join() === "closed,expired,full,invalid");
  check("declarado en /privacidad", read("src/app/privacidad/page.tsx").includes("Formularios públicos"));

  // --------------------------------------------------------------------------
  section("5) SQL §27");
  // --------------------------------------------------------------------------
  const schema = read("supabase/schema.sql");
  const sql = schema.slice(schema.indexOf("-- 27. (Bloque 3")).replace(/--.*/g, "");
  check("solo se guarda el hash del token", /token_hash\s+text not null unique check \(token_hash ~ '\^\[0-9a-f\]\{64\}\$'\)/.test(sql) && !/\btoken\s+text/.test(sql));
  check("caducidad, máximo y revocación", ["expires_at", "max_submissions", "revoked_at"].every((c) => sql.includes(c)));
  check("el hash no se puede leer desde el navegador", !(sql.match(/grant select \(([\s\S]*?)\) on public\.form_links/)?.[1] ?? "token_hash").includes("token_hash"));
  check("cero permisos para anon", ["form_links", "form_submissions"].every((t) => sql.includes(`revoke all on public.${t} from anon, authenticated;`)) && !/to anon|anon,? ?authenticated to|to [^;]*\banon\b/.test(sql.replace(/from [^;]*;/g, ";")));
  check("leer y responder por token: solo service_role", ["read_form(text)", "submit_form(text, jsonb)"].every((f) => ["private", "public"].every((s) => sql.includes(`revoke all on function ${s}.${f} from public, anon, authenticated;`) && sql.includes(`grant execute on function ${s}.${f} to service_role;`))));
  check("nadie inserta ni edita respuestas desde el navegador", /grant select, delete on public\.form_submissions to authenticated;/.test(sql) && !/form_submissions\s+for (insert|update)/.test(sql));
  check("cuota atómica en la misma sentencia", /set submission_count = l\.submission_count \+ 1\s+where l\.id = form\.link_id and l\.revoked_at is null and l\.expires_at > now\(\)\s+and l\.submission_count < l\.max_submissions;/.test(sql));
  check("las respuestas no cuelgan de la ficha (deshacer no las pierde)", !/references public\.workspace_nodes/.test(sql));
  check("la estructura pública no lleva valores ni fotos", !/'value', e|'photos'/.test(sql.match(/function private\.read_form[\s\S]*?\$\$;/)?.[0] ?? "'value', e"));
  check("funciones con privilegios solo en private y con search_path fijo", [...sql.matchAll(/create or replace function (\w+)\.[\s\S]*?as \$\$/g)].every((m) => m[0].includes("set search_path = ''") && (m[1] === "private" || !m[0].includes("security definer"))));
  check("rls_cards.sql lo cubre", ["create_form_link", "revoke_form_link", "read_form", "submit_form", "login_anon", "login_service"].every((t) => read("supabase/tests/rls_cards.sql").includes(t)));

  console.log(`\n${passed} correctas · ${failed} fallidas\n`);
  if (failed > 0) process.exit(1);
}

void main();
