// ============================================================================
// ANDROS — AVISO «ESTAS FICHAS YA ESTÁN GUARDADAS» (sin dependencias)
// Las fichas con permisos propios no mandan su contenido por la sala: cuando la
// nube confirma el guardado (o el dueño cambia sus permisos), la sala emite solo
// su id y cada persona la vuelve a leer con su propia RLS.
// ============================================================================

type Listener = (ids: readonly string[]) => void;

const listeners = new Set<Listener>();

export function onCardsSaved(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function emitCardsSaved(ids: Iterable<string>): void {
  const list = [...new Set(ids)];
  if (list.length === 0) return;
  for (const listener of listeners) listener(list);
}
