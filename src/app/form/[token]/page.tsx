import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { connection } from "next/server";
import { Link2Off, Loader2 } from "lucide-react";
import { AndrosMark } from "@/components/brand/AndrosMark";
import { ThemeToggle } from "@/components/shared/ThemeToggle";
import { SiteFooter } from "@/components/legal/SiteFooter";
import { issueFormStamp, loadPublicForm } from "@/lib/forms/publicFormServer";
import { SUBMIT_MESSAGES } from "@/lib/forms/publicForm";
import { PublicFormClient } from "./PublicFormClient";

// ============================================================================
// ANDROS — FORMULARIO PÚBLICO (/form/<token>)
// La cáscara se sirve al instante; el formulario se lee en el servidor, en cada
// visita, dentro de <Suspense>. Sin cuenta, sin Realtime y sin indexar.
// ============================================================================

export const metadata: Metadata = {
  title: "Formulario",
  description: "Formulario compartido desde un espacio de Andros.",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default function PublicFormPage({ params }: { params: Promise<{ token: string }> }) {
  return (
    <div className="min-h-screen flex flex-col bg-andros-canvas text-andros-primary">
      <header className="border-b border-andros-border">
        <div className="mx-auto max-w-xl px-4 h-14 flex items-center justify-between gap-3">
          <Link href="/" className="flex items-center gap-2 min-h-[44px] text-sm font-semibold" aria-label="Andros: ir al inicio">
            <AndrosMark className="w-6 h-6" />
            Andros
          </Link>
          <ThemeToggle />
        </div>
      </header>
      {/* Clarity: lo que se escribe aquí nunca se graba. */}
      <main id="contenido" data-clarity-mask="true" className="flex-1 mx-auto w-full max-w-xl px-4 py-6 md:py-10">
        <Suspense fallback={<Loading />}>
          <FormLoader params={params} />
        </Suspense>
      </main>
      <div className="border-t border-andros-border">
        <div className="mx-auto max-w-xl px-4 py-5 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
          <SiteFooter compact />
        </div>
      </div>
    </div>
  );
}

const Loading = () => (
  <p role="status" className="flex items-center gap-2 text-sm text-andros-muted">
    <Loader2 className="w-4 h-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
    Cargando formulario…
  </p>
);

async function FormLoader({ params }: { params: Promise<{ token: string }> }) {
  const token = decodeURIComponent((await params).token);
  await connection();
  const result = await loadPublicForm(token);
  if (result.status !== "open") {
    return (
      <div className="space-y-3">
        <Link2Off className="w-6 h-6 text-andros-muted" aria-hidden="true" />
        <h1 className="text-xl font-semibold">Formulario no disponible</h1>
        <p className="text-sm leading-relaxed text-andros-muted">
          {result.status === "unavailable"
            ? "Los formularios no están disponibles ahora mismo. Inténtalo más tarde."
            : `${SUBMIT_MESSAGES[result.status]} Pide un enlace nuevo a quien te lo compartió.`}
          {/* Sin JavaScript, el último envío que cabía vuelve a esta misma página. */}
          {result.status === "full" && " Si acabas de enviar las tuyas, quedaron guardadas."}
        </p>
      </div>
    );
  }
  return <PublicFormClient form={result.form} token={token} stamp={issueFormStamp(token)} />;
}
