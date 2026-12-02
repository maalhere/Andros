import { create } from "zustand";
import type { OracleDocument, OracleEngine, OracleIssueCode, OracleMode } from "@/types/oracle";
import type { LibrarySource } from "@/types/library";
import type { ProposedAction } from "@/lib/oracle/planActions";

// ============================================================================
// ANDROS — ESTADO DEL ESTUDIO DEL ORÁCULO (chat + documento en vivo)
//
// Vive en memoria (no en el lienzo ni en la nube): cerrar el Estudio y volver
// a abrirlo conserva la conversación y el borrador. El documento solo pasa al
// lienzo cuando el usuario pulsa "Añadir al lienzo".
// ============================================================================

export interface StudioMessage {
  id: string;
  role: "user" | "oracle";
  text: string;
  mode: OracleMode;
  engine?: OracleEngine;
  model?: string;
  /** Problema de la IA externa (clave, cuota, saturación…). */
  issue?: OracleIssueCode;
  /** Modo lienzo: lo que se aplicó tras la vista previa. */
  log?: string[];
  /** Deshace en un paso ese lote; se quita al usarlo. */
  undo?: () => boolean;
  /** Modo documento: la respuesta actualizó el documento. */
  updatedDocument?: boolean;
}

export type StudioEditorView = "edit" | "preview";
export type StudioMobilePane = "chat" | "document";

/** Valores especiales del selector "Referencia". */
export const STUDIO_LINK_AUTO = "__auto__";
export const STUDIO_LINK_NONE = "__none__";

const EMPTY_DOCUMENT: OracleDocument = { title: "Documento sin título", markdown: "" };

interface OracleStudioState {
  messages: StudioMessage[];
  document: OracleDocument;
  /** Versión anterior a la última edición de la IA (para "Deshacer"). */
  previousDocument: OracleDocument | null;
  chatMode: OracleMode;
  editorView: StudioEditorView;
  mobilePane: StudioMobilePane;
  linkChoice: string;
  isThinking: boolean;
  /** Acciones propuestas que esperan tu visto bueno (nada se aplicó todavía). */
  pendingActions: ProposedAction[] | null;
  /** Texto de la respuesta que llega por streaming (se vacía al terminar). */
  streamingText: string;
  /** Fuentes de la Biblioteca adjuntas como referencias citables (orden = [1], [2]…). */
  references: LibrarySource[];

  addMessage: (message: Omit<StudioMessage, "id">) => void;
  setPendingActions: (actions: ProposedAction[] | null) => void;
  addToLog: (messageId: string, entries: string[]) => void;
  markUndone: (messageId: string) => void;
  /** La IA reescribió el documento: se guarda la versión anterior. */
  applyAiDocument: (doc: OracleDocument) => void;
  undoAiDocument: () => void;
  setTitle: (title: string) => void;
  setMarkdown: (markdown: string) => void;
  newDocument: () => void;
  clearConversation: () => void;
  setChatMode: (mode: OracleMode) => void;
  setEditorView: (view: StudioEditorView) => void;
  setMobilePane: (pane: StudioMobilePane) => void;
  setLinkChoice: (choice: string) => void;
  setThinking: (thinking: boolean) => void;
  setStreamingText: (text: string) => void;
  appendStreamingText: (text: string) => void;
  /** Adjunta una fuente (si ya estaba, no la duplica). Devuelve su número [n]. */
  addReference: (source: LibrarySource) => number;
  removeReference: (id: string) => void;
}

let messageCounter = 0;

export const useOracleStudioStore = create<OracleStudioState>((set, get) => ({
  messages: [],
  document: EMPTY_DOCUMENT,
  previousDocument: null,
  chatMode: "document",
  editorView: "preview",
  mobilePane: "chat",
  linkChoice: STUDIO_LINK_AUTO,
  isThinking: false,
  pendingActions: null,
  streamingText: "",
  references: [],

  addMessage: (message) =>
    set((state) => ({
      messages: [...state.messages, { ...message, id: `msg-${Date.now()}-${(messageCounter += 1)}` }].slice(-80),
    })),

  setPendingActions: (pendingActions) => set({ pendingActions }),

  addToLog: (messageId, entries) =>
    set((state) => ({
      messages: state.messages.map((m) => (m.id === messageId ? { ...m, log: [...(m.log ?? []), ...entries] } : m)),
    })),

  markUndone: (messageId) =>
    set((state) => ({
      messages: state.messages.map((m) => (m.id === messageId ? { ...m, undo: undefined, text: "Cambios deshechos." } : m)),
    })),

  applyAiDocument: (doc) =>
    set((state) => ({
      previousDocument: state.document.markdown.trim() ? state.document : null,
      document: doc,
      editorView: "preview",
    })),

  undoAiDocument: () =>
    set((state) =>
      state.previousDocument ? { document: state.previousDocument, previousDocument: null } : {}
    ),

  setTitle: (title) => set((state) => ({ document: { ...state.document, title } })),

  setMarkdown: (markdown) => set((state) => ({ document: { ...state.document, markdown } })),

  newDocument: () =>
    set((state) => ({
      previousDocument: state.document.markdown.trim() ? state.document : null,
      document: EMPTY_DOCUMENT,
      editorView: "edit",
    })),

  clearConversation: () => set({ messages: [], pendingActions: null }),

  setChatMode: (chatMode) => set({ chatMode }),

  setEditorView: (editorView) => set({ editorView }),

  setMobilePane: (mobilePane) => set({ mobilePane }),

  setLinkChoice: (linkChoice) => set({ linkChoice }),

  setThinking: (isThinking) => set({ isThinking }),

  setStreamingText: (streamingText) => set({ streamingText }),

  appendStreamingText: (text) => set((state) => ({ streamingText: state.streamingText + text })),

  addReference: (source) => {
    const current = get().references;
    const index = current.findIndex((r) => r.id === source.id);
    if (index >= 0) return index + 1;
    const next = [...current, source].slice(0, 30);
    set({ references: next });
    return next.length;
  },

  removeReference: (id) => set((state) => ({ references: state.references.filter((r) => r.id !== id) })),
}));
