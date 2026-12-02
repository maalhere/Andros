"use client";

import React, { startTransition, useActionState, useEffect, useId, useRef, useState } from "react";
import { CheckCircle2, Loader2, Send } from "lucide-react";
import { ConsentCheckbox } from "@/components/legal/ConsentCheckbox";
import {
  ANSWER_PREFIX,
  HONEYPOT_FIELD,
  SHORT_TEXT_MAX,
  parseAnswers,
  type PublicForm,
  type PublicFormField,
} from "@/lib/forms/publicForm";
import { FORM_MAX_TEXT_CHARS } from "@/lib/forms/formSchema";
import { submitPublicForm } from "./actions";
import { INITIAL_FORM_STATE } from "./formState";

// ============================================================================
// ANDROS — FORMULARIO PÚBLICO (navegador)
// Valida en línea con las mismas reglas que el servidor y conserva lo escrito
// si algo falla. El campo trampa está fuera de la vista y del teclado.
// ============================================================================

const INPUT =
  "w-full rounded-xl border bg-andros-card px-3 py-2.5 min-h-[44px] text-sm text-andros-primary placeholder:text-andros-muted focus:outline-none focus:border-andros-accent";

export const PublicFormClient: React.FC<{ form: PublicForm; token: string; stamp: string }> = ({ form, token, stamp }) => {
  const [state, action, pending] = useActionState(submitPublicForm, INITIAL_FORM_STATE);
  const [consent, setConsent] = useState(false);
  const [localErrors, setLocalErrors] = useState<Record<string, string>>({});
  const [localMessage, setLocalMessage] = useState<string | null>(null);
  const sending = useRef(false);
  const id = useId();
  const fieldId = (key: string) => `${id}-${key}`;

  useEffect(() => {
    if (!pending) sending.current = false;
  }, [pending]);

  const serverErrors = state.status === "error" ? state.errors : {};
  const errors = Object.keys(localErrors).length > 0 ? localErrors : serverErrors;
  const message = localMessage ?? (state.status === "error" ? state.message : null);

  // Lleva el foco al primer campo con error que devuelva el servidor.
  useEffect(() => {
    if (state.status !== "error") return;
    const first = Object.keys(state.errors)[0];
    if (first) document.getElementById(`${id}-${first}`)?.focus();
  }, [state, id]);

  if (state.status === "ok") {
    return (
      <div role="status" className="rounded-2xl border border-andros-success/40 bg-andros-success/10 p-5">
        <h1 className="flex items-center gap-2 text-lg font-semibold">
          <CheckCircle2 className="w-5 h-5 text-andros-success" aria-hidden="true" />
          Respuestas enviadas
        </h1>
        <p className="mt-1.5 text-sm leading-relaxed text-andros-muted">
          Gracias. Ya las recibió el equipo que te compartió «{form.title}».
        </p>
      </div>
    );
  }

  const onSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (sending.current || pending) return;
    const data = new FormData(e.currentTarget);
    const parsed = parseAnswers(form.fields, (key) => {
      const value = data.get(`${ANSWER_PREFIX}${key}`);
      return typeof value === "string" ? value : null;
    });
    const next = { ...parsed.errors };
    if (!consent) next.consent = "Necesitamos tu aceptación para enviar tus respuestas.";
    setLocalErrors(next);
    setLocalMessage(parsed.formError);
    const first = Object.keys(next)[0];
    if (first) document.getElementById(fieldId(first))?.focus();
    if (first || parsed.formError) return;
    sending.current = true;
    startTransition(() => action(data));
  };

  return (
    <form action={action} onSubmit={onSubmit} noValidate className="space-y-5">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight break-words">{form.title}</h1>
        <p className="mt-1.5 text-sm leading-relaxed text-andros-muted">
          Tus respuestas las leerá el equipo que te compartió este enlace. Ningún campo es obligatorio, pero responde al
          menos uno.
        </p>
      </div>

      <input type="hidden" name="token" value={token} />
      <input type="hidden" name="stamp" value={stamp} />
      <div aria-hidden="true" className="absolute -left-[9999px] top-0 w-px h-px overflow-hidden">
        <label htmlFor={fieldId(HONEYPOT_FIELD)}>No llenes este campo</label>
        <input id={fieldId(HONEYPOT_FIELD)} type="text" name={HONEYPOT_FIELD} tabIndex={-1} autoComplete="off" defaultValue="" />
      </div>

      {form.fields.map((field) => (
        <Field key={field.id} field={field} inputId={fieldId(field.id)} error={errors[field.id]} />
      ))}

      <ConsentCheckbox id={fieldId("consent")} name="consent" checked={consent} onChange={setConsent} error={errors.consent} />

      {message && (
        <p role="alert" className="text-sm text-andros-danger">
          {message}
        </p>
      )}

      <button
        type="submit"
        disabled={pending}
        className="w-full md:w-auto min-h-[44px] px-5 rounded-xl bg-andros-accent-fill text-white text-sm font-semibold inline-flex items-center justify-center gap-2 active:scale-[0.96] spring-micro disabled:opacity-60"
      >
        {pending ? (
          <Loader2 className="w-4 h-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
        ) : (
          <Send className="w-4 h-4" aria-hidden="true" />
        )}
        {pending ? "Enviando…" : "Enviar respuestas"}
      </button>
      <p className="text-[11px] leading-relaxed text-andros-muted">
        No escribas contraseñas ni datos de pago. Solo se guarda lo que escribes aquí y la hora de envío.
      </p>
    </form>
  );
};

const Field: React.FC<{ field: PublicFormField; inputId: string; error?: string }> = ({ field, inputId, error }) => {
  const name = `${ANSWER_PREFIX}${field.id}`;
  const errorId = `${inputId}-error`;
  const common = {
    id: inputId,
    name,
    "aria-invalid": error ? true : undefined,
    "aria-describedby": error ? errorId : undefined,
  };
  const border = error ? "border-andros-danger" : "border-andros-border";

  const control = (() => {
    switch (field.type) {
      case "textarea":
        return <textarea {...common} rows={4} maxLength={FORM_MAX_TEXT_CHARS} className={`${INPUT} ${border} resize-y`} />;
      case "checkbox":
        return (
          <label htmlFor={inputId} className="flex items-center gap-2.5 min-h-[44px] text-sm cursor-pointer">
            <input {...common} type="checkbox" className="w-4 h-4 accent-[var(--accent-fill)]" />
            Sí
          </label>
        );
      case "select":
        return (
          <select {...common} defaultValue="" className={`${INPUT} ${border}`}>
            <option value="">Sin elegir</option>
            {(field.options ?? []).map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </select>
        );
      case "date":
        return <input {...common} type="date" className={`${INPUT} ${border}`} />;
      case "number":
        return (
          <div className="flex items-center gap-2">
            <input {...common} type="text" inputMode="decimal" maxLength={40} className={`${INPUT} ${border}`} />
            {field.unit && <span className="shrink-0 font-mono text-xs text-andros-muted">{field.unit}</span>}
          </div>
        );
      default:
        return <input {...common} type="text" maxLength={SHORT_TEXT_MAX} className={`${INPUT} ${border}`} />;
    }
  })();

  return (
    <div>
      {field.type === "checkbox" ? (
        <p className="text-sm font-medium">{field.label}</p>
      ) : (
        <label htmlFor={inputId} className="block text-sm font-medium mb-1.5">
          {field.label}
        </label>
      )}
      {control}
      {error && (
        <p id={errorId} className="mt-1 text-xs text-andros-danger">
          {error}
        </p>
      )}
    </div>
  );
};
