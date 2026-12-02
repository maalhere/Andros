"use client";

import React, { useDeferredValue, useEffect, useId, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { ChevronLeft, ChevronRight, CornerUpRight, Download, Pencil, Plus, X } from "lucide-react";
import { useCanvasReadOnly } from "@/store/useCollabStore";
import { useCalendarView, useCalendarViewStore } from "@/store/useCalendarViewStore";
import { useWorkspaceStore } from "@/store/useWorkspaceStore";
import { useNowMinute } from "@/hooks/useNow";
import { focusNodeOnScreen } from "@/lib/canvas/focusNode";
import {
  CALENDAR_EVENT_TYPES,
  extractCalendarEvents,
  formatEventDate,
  formatEventTime,
  type CalendarEvent,
} from "@/lib/calendar/extractEvents";
import {
  CALENDAR_CARD_LIMIT,
  EVENT_NOTES_MAX,
  EVENT_TITLE_MAX,
  WEEKDAYS,
  agenda,
  draftFromEvent,
  eventsByDay,
  isoDayOf,
  monthLabel,
  monthOf,
  monthWeeks,
  ownEventOf,
  shiftMonth,
  validateEventDraft,
  type EventDraft,
  type EventDraftErrors,
} from "@/lib/calendar/calendarCard";
import { downloadCalendarIcs, removeCalendarEvent, saveCalendarEvent } from "@/lib/calendar/calendarCardActions";
import type { CalendarEngineeringNode } from "@/types/workspace";

// ============================================================================
// ANDROS — FICHA «CALENDARIO» (mes y agenda)
//   · Reúne sola las fechas de todas las fichas del espacio y les suma los
//     eventos propios de esta ficha. Los derivados se editan en su ficha.
//   · Mes, día y modo son locales a tu sesión (también en solo lectura).
// ============================================================================

const CHIPS_PER_DAY = 2;

const iconButton =
  "pointer-events-auto w-11 h-11 md:w-8 md:h-8 flex items-center justify-center rounded-lg text-andros-muted hover:text-andros-primary hover:bg-andros-border/40 active:scale-[0.96] spring-micro";
const fieldClass =
  "w-full h-11 md:h-8 px-2 rounded-lg border border-andros-border bg-andros-card text-xs text-andros-primary outline-none focus:border-andros-accent placeholder:text-andros-muted";

interface FormState {
  eventId: string | null;
  draft: EventDraft;
}

export const CalendarNodeView: React.FC<{ node: CalendarEngineeringNode; variant: "canvas" | "stack" }> = ({
  node,
}) => {
  const data = node.calendarData;
  const readOnly = useCanvasReadOnly();
  const view = useCalendarView(node.id);
  const setView = useCalendarViewStore((s) => s.setView);
  const [form, setForm] = useState<FormState | null>(null);
  const [showPast, setShowPast] = useState(false);
  const panelId = useId();

  const today = isoDayOf(useNowMinute());
  // Solo las fichas que pueden aportar fechas: mover una imagen no recalcula nada.
  const sources = useDeferredValue(
    useWorkspaceStore(useShallow((s) => s.nodes.filter((n) => CALENDAR_EVENT_TYPES.has(n.type))))
  );
  const events = useMemo(
    () => extractCalendarEvents(sources, new Date(`${today}T12:00:00`), CALENDAR_CARD_LIMIT),
    [sources, today]
  );
  const byDay = useMemo(() => eventsByDay(events), [events]);

  const day = view.day ?? today;
  const month = view.month ?? monthOf(today);
  const openForm = (date: string) =>
    setForm({ eventId: null, draft: { title: "", date, startTime: "", endTime: "", notes: "" } });

  const renderEvent = (event: CalendarEvent) => {
    const own = ownEventOf(event, node.id, data);
    return (
      <EventRow
        key={event.id}
        event={event}
        isOwn={own !== null}
        readOnly={readOnly}
        onEdit={() => own && setForm({ eventId: own.id, draft: draftFromEvent(own) })}
        onRemove={() => own && removeCalendarEvent(node.id, own.id)}
      />
    );
  };

  const groups = view.mode === "agenda" ? agenda(events, today, showPast) : [];

  return (
    <div data-no-drag className="py-3 space-y-2.5 cursor-default">
      {/* Barra: mes, modo y exportación */}
      <div className="flex flex-wrap items-center gap-1">
        {view.mode === "month" && (
          <>
            <button
              type="button"
              className={iconButton}
              aria-label="Mes anterior"
              onClick={() => setView(node.id, { month: shiftMonth(month, -1) })}
            >
              <ChevronLeft className="w-4 h-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              className={iconButton}
              aria-label="Mes siguiente"
              onClick={() => setView(node.id, { month: shiftMonth(month, 1) })}
            >
              <ChevronRight className="w-4 h-4" aria-hidden="true" />
            </button>
          </>
        )}
        <p aria-live="polite" className="px-1 text-sm font-semibold text-andros-primary">
          {view.mode === "month" ? monthLabel(month) : showPast ? "Anteriores" : "Próximos eventos"}
        </p>
        {view.mode === "month" && (month !== monthOf(today) || day !== today) && (
          <button
            type="button"
            onClick={() => setView(node.id, { month: null, day: null })}
            className="pointer-events-auto h-11 md:h-8 px-2.5 rounded-lg text-xs text-andros-muted hover:text-andros-primary hover:bg-andros-border/40 active:scale-[0.96] spring-micro"
          >
            Hoy
          </button>
        )}
        <span className="flex-1" />
        <div role="group" aria-label="Vista del calendario" className="pointer-events-auto flex p-0.5 rounded-xl border border-andros-border">
          {(["month", "agenda"] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              aria-pressed={view.mode === mode}
              onClick={() => setView(node.id, { mode })}
              className={`h-10 md:h-7 px-2.5 rounded-[10px] text-xs spring-micro active:scale-[0.96] ${
                view.mode === mode
                  ? "bg-andros-border/70 text-andros-primary font-medium"
                  : "text-andros-muted hover:text-andros-primary"
              }`}
            >
              {mode === "month" ? "Mes" : "Agenda"}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={() => void downloadCalendarIcs(node.title, events)}
          disabled={events.length === 0}
          title="Descargar .ics para tu calendario externo"
          className="pointer-events-auto h-11 md:h-8 px-2.5 rounded-lg text-xs text-andros-muted hover:text-andros-primary hover:bg-andros-border/40 disabled:opacity-40 flex items-center gap-1.5 active:scale-[0.96] spring-micro"
        >
          <Download className="w-3.5 h-3.5" aria-hidden="true" />
          .ics
        </button>
      </div>

      {/* El formulario ocupa el lugar del mes: la ficha no crece fuera de la vista. */}
      {form && !readOnly ? (
        <EventForm
          key={form.eventId ?? "nuevo"}
          initial={form.draft}
          isNew={form.eventId === null}
          onCancel={() => setForm(null)}
          onSave={(draft) => {
            if (!saveCalendarEvent(node.id, draft, form.eventId)) return;
            setForm(null);
            setView(node.id, { day: draft.date, month: monthOf(draft.date) });
          }}
        />
      ) : view.mode === "month" ? (
        <>
          <table className="w-full table-fixed border-separate border-spacing-0 rounded-xl border border-andros-border overflow-hidden">
            <caption className="sr-only">{monthLabel(month)}</caption>
            <thead>
              <tr>
                {WEEKDAYS.map((weekday) => (
                  <th
                    key={weekday.short}
                    scope="col"
                    abbr={weekday.long}
                    className="h-7 bg-andros-canvas text-[11px] font-medium text-andros-muted"
                  >
                    {weekday.short}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {monthWeeks(month).map((week) => (
                <tr key={week[0]}>
                  {week.map((date, index) => {
                    const list = byDay.get(date) ?? [];
                    const inMonth = monthOf(date) === month;
                    const isToday = date === today;
                    const selected = date === day;
                    return (
                      <td
                        key={date}
                        className={`p-0 border-t border-andros-border ${index > 0 ? "border-l" : ""}`}
                      >
                        <button
                          type="button"
                          aria-pressed={selected}
                          aria-current={isToday ? "date" : undefined}
                          aria-controls={panelId}
                          aria-label={`${formatEventDate(date)}, ${
                            list.length === 0 ? "sin eventos" : list.length === 1 ? "1 evento" : `${list.length} eventos`
                          }`}
                          onClick={() => setView(node.id, { day: date, month: inMonth ? month : monthOf(date) })}
                          onDoubleClick={() => !readOnly && openForm(date)}
                          className={`pointer-events-auto w-full h-14 md:h-[4.25rem] p-1 flex flex-col items-stretch gap-0.5 text-left hover:bg-andros-border/30 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-andros-accent ${
                            selected ? "bg-andros-accent/10" : ""
                          }`}
                        >
                          <span
                            className={`self-start min-w-5 h-5 px-1 flex items-center justify-center rounded-full font-mono tabular-nums text-[11px] ${
                              isToday
                                ? "bg-andros-accent-fill text-white font-semibold"
                                : inMonth
                                  ? "text-andros-primary"
                                  : "text-andros-muted"
                            }`}
                          >
                            {Number(date.slice(8))}
                          </span>
                          {/* Teléfono: puntos; escritorio: títulos. */}
                          <span className="md:hidden flex flex-wrap gap-0.5 px-0.5" aria-hidden="true">
                            {list.slice(0, 4).map((event) => (
                              <span key={event.id} className={`w-1.5 h-1.5 rounded-full ${dotClass(event, node.id)}`} />
                            ))}
                          </span>
                          <span className="hidden md:block space-y-0.5" aria-hidden="true">
                            {list.slice(0, list.length > CHIPS_PER_DAY ? 1 : CHIPS_PER_DAY).map((event) => (
                              <span key={event.id} className="flex items-center gap-1 text-[10px] leading-tight text-andros-primary">
                                <span className={`w-1.5 h-1.5 shrink-0 rounded-full ${dotClass(event, node.id)}`} />
                                <span className="truncate">{event.title}</span>
                              </span>
                            ))}
                            {list.length > CHIPS_PER_DAY && (
                              <span className="block text-[10px] leading-tight text-andros-muted">
                                y <span className="font-mono tabular-nums">{list.length - 1}</span> más
                              </span>
                            )}
                          </span>
                        </button>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>

          <section id={panelId} aria-label={`Eventos del ${formatEventDate(day)}`} className="space-y-1">
            <div className="flex items-center gap-2 min-h-8">
              <p className="flex-1 text-xs font-medium text-andros-primary">{formatEventDate(day)}</p>
              {!readOnly && <AddButton onClick={() => openForm(day)} />}
            </div>
            {(byDay.get(day) ?? []).length === 0 && (
              <p className="text-xs text-andros-muted">Sin eventos este día.</p>
            )}
            <ul className="max-h-40 overflow-y-auto space-y-1">{(byDay.get(day) ?? []).map(renderEvent)}</ul>
          </section>
        </>
      ) : (
        <section aria-label="Agenda" className="space-y-2">
          <div className="max-h-96 overflow-y-auto space-y-3 pr-1">
            {groups.length === 0 && (
              <p className="py-4 text-xs text-andros-muted">
                {showPast
                  ? "No hay eventos anteriores."
                  : "Nada por venir. Las fechas de tus fichas, cronogramas y notas aparecerán aquí solas."}
              </p>
            )}
            {groups.map((group) => (
              <div key={group.date} className="space-y-1">
                <p
                  className={`text-xs font-medium ${
                    group.date === today ? "text-andros-accent-ink" : "text-andros-primary"
                  }`}
                >
                  {group.date === today ? `Hoy, ${formatEventDate(group.date)}` : formatEventDate(group.date)}
                </p>
                <ul className="space-y-1">{group.events.map(renderEvent)}</ul>
              </div>
            ))}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowPast((v) => !v)}
              className="pointer-events-auto h-11 md:h-8 px-2.5 rounded-lg text-xs text-andros-muted hover:text-andros-primary hover:bg-andros-border/40 active:scale-[0.96] spring-micro"
            >
              {showPast ? "Ver próximos" : "Ver anteriores"}
            </button>
            <span className="flex-1" />
            {!readOnly && <AddButton onClick={() => openForm(today)} />}
          </div>
        </section>
      )}
    </div>
  );
};

/** Propios en acento; los que vienen de otras fichas, en verde salvia. */
const dotClass = (event: CalendarEvent, nodeId: string) =>
  event.nodeId === nodeId ? "bg-andros-accent" : "bg-andros-success";

const AddButton: React.FC<{ onClick: () => void }> = ({ onClick }) => (
  <button
    type="button"
    onClick={onClick}
    className="h-11 md:h-8 px-2.5 rounded-lg text-xs text-andros-primary hover:bg-andros-border/40 flex items-center gap-1.5 active:scale-[0.96] spring-micro"
  >
    <Plus className="w-3.5 h-3.5 text-andros-accent-ink" aria-hidden="true" />
    Evento
  </button>
);

const EventRow: React.FC<{
  event: CalendarEvent;
  isOwn: boolean;
  readOnly: boolean;
  onEdit: () => void;
  onRemove: () => void;
}> = ({ event, isOwn, readOnly, onEdit, onRemove }) => (
  <li className="group/event flex items-center gap-2 pl-2.5 rounded-lg bg-andros-canvas border border-andros-border min-h-11 md:min-h-9">
    <span
      className={`w-1.5 h-1.5 shrink-0 rounded-full ${isOwn ? "bg-andros-accent" : "bg-andros-success"}`}
      aria-hidden="true"
    />
    <span className="shrink-0 w-[5.5rem] font-mono tabular-nums text-[11px] text-andros-muted">
      {formatEventTime(event)}
    </span>
    <span className="min-w-0 flex-1 py-1">
      <span className="block truncate text-xs text-andros-primary">{event.title}</span>
      {!isOwn && <span className="block truncate text-[11px] text-andros-muted">De «{event.sourceTitle}»</span>}
    </span>
    {isOwn ? (
      !readOnly && (
        <>
          <button type="button" className={iconButton} onClick={onEdit} aria-label={`Editar «${event.title}»`}>
            <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            className={`${iconButton} hover:text-andros-danger`}
            onClick={onRemove}
            aria-label={`Eliminar «${event.title}»`}
          >
            <X className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </>
      )
    ) : (
      <button
        type="button"
        className={iconButton}
        onClick={() => focusNodeOnScreen(event.nodeId)}
        title="Ir a la ficha de origen"
        aria-label={`Ir a la ficha «${event.sourceTitle}»`}
      >
        <CornerUpRight className="w-3.5 h-3.5" aria-hidden="true" />
      </button>
    )}
  </li>
);

const EventForm: React.FC<{
  initial: EventDraft;
  isNew: boolean;
  onSave: (draft: EventDraft) => void;
  onCancel: () => void;
}> = ({ initial, isNew, onSave, onCancel }) => {
  const [draft, setDraft] = useState(initial);
  const [errors, setErrors] = useState<EventDraftErrors>({});
  const id = useId();
  const formRef = useRef<HTMLFormElement>(null);
  // Sin `autoFocus`: el navegador desplazaría el lienzo entero para mostrarlo.
  useEffect(() => {
    formRef.current?.querySelector("input")?.focus({ preventScroll: true });
  }, []);
  const set = (patch: Partial<EventDraft>) => {
    setDraft((current) => ({ ...current, ...patch }));
    setErrors({});
  };

  const field = (key: "title" | "date" | "startTime" | "endTime", label: string, type: string, extra = {}) => (
    <div className="min-w-0 space-y-0.5">
      <label htmlFor={`${id}-${key}`} className="block text-[11px] text-andros-muted">
        {label}
      </label>
      <input
        id={`${id}-${key}`}
        type={type}
        value={draft[key]}
        aria-invalid={errors[key] ? true : undefined}
        aria-describedby={errors[key] ? `${id}-${key}-error` : undefined}
        onChange={(e) => set({ [key]: e.target.value })}
        className={`${fieldClass} ${errors[key] ? "border-andros-danger" : ""}`}
        {...extra}
      />
      {errors[key] && (
        <p id={`${id}-${key}-error`} role="alert" className="text-[11px] text-andros-danger">
          {errors[key]}
        </p>
      )}
    </div>
  );

  return (
    <form
      ref={formRef}
      noValidate
      aria-label={isNew ? "Nuevo evento" : "Editar evento"}
      onSubmit={(e) => {
        e.preventDefault();
        const found = validateEventDraft(draft);
        if (Object.keys(found).length > 0) setErrors(found);
        else onSave(draft);
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") onCancel();
      }}
      className="rounded-xl border border-andros-border bg-andros-canvas p-2.5 space-y-2"
    >
      {field("title", "Título", "text", { maxLength: EVENT_TITLE_MAX })}
      <div className="grid grid-cols-2 md:grid-cols-3 gap-2">
        {field("date", "Fecha", "date")}
        {field("startTime", "Inicio (opcional)", "time")}
        {field("endTime", "Fin (opcional)", "time")}
      </div>
      <div className="space-y-0.5">
        <label htmlFor={`${id}-notes`} className="block text-[11px] text-andros-muted">
          Notas (opcional)
        </label>
        <textarea
          id={`${id}-notes`}
          value={draft.notes}
          maxLength={EVENT_NOTES_MAX}
          rows={2}
          onChange={(e) => set({ notes: e.target.value })}
          className={`${fieldClass} h-auto md:h-auto py-1.5 resize-y`}
        />
      </div>
      <div className="flex justify-end gap-2">
        <button
          type="button"
          onClick={onCancel}
          className="h-11 md:h-8 px-3 rounded-lg text-xs text-andros-muted hover:text-andros-primary hover:bg-andros-border/40 active:scale-[0.96] spring-micro"
        >
          Cancelar
        </button>
        <button
          type="submit"
          className="h-11 md:h-8 px-3 rounded-lg bg-andros-accent-fill text-white text-xs font-semibold active:scale-[0.96] spring-micro"
        >
          {isNew ? "Agregar evento" : "Guardar"}
        </button>
      </div>
    </form>
  );
};
