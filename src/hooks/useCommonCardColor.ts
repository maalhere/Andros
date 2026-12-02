import { useWorkspaceStore } from "@/store/useWorkspaceStore";
import { cardColorOf } from "@/lib/canvas/cardColors";
import type { CardColorId } from "@/types/workspace";

/** Color que comparten las fichas; `undefined` si mezclan varios. */
export function useCommonCardColor(ids: readonly string[]): CardColorId | null | undefined {
  return useWorkspaceStore((s) => {
    const colors = new Set(s.nodes.filter((n) => ids.includes(n.id)).map(cardColorOf));
    return colors.size === 1 ? [...colors][0] : undefined;
  });
}
