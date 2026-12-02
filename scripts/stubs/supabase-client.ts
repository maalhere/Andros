// Doble de `@/lib/supabase/client` para los verificadores (sin red): solo la
// tabla del chat, en memoria. Se activa con `--alias` de esbuild.

import type { SupabaseClient } from "@supabase/supabase-js";

export const PRINT_FILES_BUCKET = "print-files";
export const isSupabaseConfigured = true;
export const getSupabaseEnv = () => null;

export interface FakeChatRow {
  id: string;
  workspace_id: string;
  author_id: string;
  body: string;
  mentions: unknown[];
  visible_at: string;
  created_at: string;
  kind: string;
}

export const fakeChat: { rows: FakeChatRow[]; failNext: boolean } = { rows: [], failNext: false };
let counter = 0;

const client = {
  from: () => ({
    insert: (row: Partial<FakeChatRow>) => ({
      select: () => ({
        single: async () => {
          if (fakeChat.failNext) {
            fakeChat.failNext = false;
            return { data: null, error: { code: "22023", message: "tope" } };
          }
          const now = new Date().toISOString();
          const saved = { id: `m${(counter += 1)}`, author_id: "yo", created_at: now, visible_at: now, ...row } as FakeChatRow;
          fakeChat.rows.push(saved);
          return { data: saved, error: null };
        },
      }),
    }),
    delete: () => ({
      eq: (_column: string, id: string) => ({
        select: async () => {
          const gone = fakeChat.rows.filter((r) => r.id === id);
          fakeChat.rows = fakeChat.rows.filter((r) => r.id !== id);
          return { data: gone.map((r) => ({ id: r.id })), error: null };
        },
      }),
    }),
  }),
  rpc: async () => ({ data: null, error: null }),
} as unknown as SupabaseClient;

export const getSupabaseBrowserClient = (): SupabaseClient | null => client;
