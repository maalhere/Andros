// ============================================================================
// ANDROS — ACCIONES DE LA FICHA «CALENDARIO» (solo cliente)
// Siempre sobre la versión más reciente del store; borrar deja «Deshacer».
// ============================================================================

import { nextUniqueId, useWorkspaceStore } from "@/store/useWorkspaceStore";
import { useCloudStore } from "@/store/useCloudStore";
import { toast } from "@/store/useToastStore";
import { commitWithImpact } from "@/lib/canvas/impactClient";
import { buildWorkspaceLink } from "@/lib/collab/room";
import { requestFileDownload } from "@/lib/downloadWithPermission";
import { CALENDAR_MAX_EVENTS, eventFromDraft, type EventDraft } from "./calendarCard";
import type { CalendarEvent } from "./extractEvents";
import { ICS_MIME, buildIcs, icsFilename } from "./ics";
import type { CalendarCardPayload, CalendarOwnEvent } from "@/types/workspace";

const ws = () => useWorkspaceStore.getState();

function getCalendar(nodeId: string): CalendarCardPayload | null {
  const node = ws().nodes.find((n) => n.id === nodeId);
  return node?.type === "calendar-node" ? node.calendarData : null;
}

const write = (nodeId: string, events: CalendarOwnEvent[]) =>
  commitWithImpact(nodeId, () => ws().updateNodePayload(nodeId, { events }));

/** Crea un evento o reemplaza el existente. Devuelve `false` si no se pudo. */
export function saveCalendarEvent(nodeId: string, draft: EventDraft, eventId: string | null): boolean {
  const data = getCalendar(nodeId);
  if (!data) return false;
  // Si otra persona lo borró mientras lo editabas, se guarda como nuevo.
  if (eventId && data.events.some((e) => e.id === eventId)) {
    write(nodeId, data.events.map((e) => (e.id === eventId ? eventFromDraft(draft, eventId) : e)));
    return true;
  }
  if (data.events.length >= CALENDAR_MAX_EVENTS) {
    toast({ message: `Un calendario admite hasta ${CALENDAR_MAX_EVENTS} eventos propios.`, tone: "error" });
    return false;
  }
  write(nodeId, [...data.events, eventFromDraft(draft, nextUniqueId("evt"))]);
  return true;
}

export function removeCalendarEvent(nodeId: string, eventId: string): void {
  const event = getCalendar(nodeId)?.events.find((e) => e.id === eventId);
  if (!event) return;
  write(nodeId, getCalendar(nodeId)!.events.filter((e) => e.id !== eventId));
  toast({
    message: `«${event.title.slice(0, 40)}» eliminado.`,
    action: {
      label: "Deshacer",
      onAction: () => {
        const current = getCalendar(nodeId);
        if (current && !current.events.some((e) => e.id === eventId)) write(nodeId, [...current.events, event]);
      },
    },
  });
}

/** Descarga un .ics con lo que muestra la ficha. */
export async function downloadCalendarIcs(title: string, events: CalendarEvent[]): Promise<void> {
  if (events.length === 0) return;
  const workspaceId = useCloudStore.getState().workspaceId;
  const ics = buildIcs(events, {
    calendarName: `Andros · ${title}`,
    boardLink: workspaceId ? buildWorkspaceLink(workspaceId) : undefined,
  });
  await requestFileDownload({
    filename: icsFilename(title),
    blobOrUrl: new Blob([ics], { type: ICS_MIME }),
    mimeType: ICS_MIME,
    description: `Calendario con ${events.length} ${events.length === 1 ? "evento" : "eventos"} para tu calendario externo.`,
  });
}
