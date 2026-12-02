/** Estado del envío de un formulario público (un archivo "use server" solo exporta funciones). */
export type PublicFormState =
  | { status: "idle" }
  | { status: "ok" }
  | { status: "error"; message: string; errors: Record<string, string> };

export const INITIAL_FORM_STATE: PublicFormState = { status: "idle" };
