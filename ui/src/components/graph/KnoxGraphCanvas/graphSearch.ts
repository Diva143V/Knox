import type { KnoxAction } from "@/types/knox";

export type GraphSearchMatch = {
  action: KnoxAction;
  score: number;
  matchField: "summary" | "symbol" | "file" | "tag" | "actor" | "type" | "rationale";
  matchDetail: string;
};

export function scoreGraphSearchMatches(actions: KnoxAction[], searchHighlight: string): GraphSearchMatch[] {
    const q = searchHighlight.trim().toLowerCase();
    if (!q) return [];
    return actions
      .map((action) => {
        let score = 0;
        let matchField: "summary" | "symbol" | "file" | "tag" | "actor" | "type" | "rationale" = "summary";
        let matchDetail = "";

        if (action.summary.toLowerCase().includes(q)) {
          score += 10;
          matchField = "summary";
        }
        if (action.symbols?.some((s) => s.toLowerCase().includes(q))) {
          score += 8;
          if (score <= 10) matchField = "symbol";
          matchDetail = action.symbols.find((s) => s.toLowerCase().includes(q)) || "";
        }
        if (action.files?.some((f) => f.toLowerCase().includes(q))) {
          score += 6;
          if (score <= 10) matchField = "file";
          matchDetail = action.files.find((f) => f.toLowerCase().includes(q)) || "";
        }
        if (action.tags?.some((t) => t.toLowerCase().includes(q))) {
          score += 4;
          if (score <= 10) matchField = "tag";
          matchDetail = action.tags.find((t) => t.toLowerCase().includes(q)) || "";
        }
        if (action.actor.toLowerCase().includes(q)) {
          score += 3;
          if (score <= 10) matchField = "actor";
        }
        if (action.action_type.toLowerCase().includes(q)) {
          score += 2;
          if (score <= 10) matchField = "type";
        }
        if (action.rationale?.toLowerCase().includes(q)) {
          score += 1;
          if (score <= 10) matchField = "rationale";
        }

        return { action, score, matchField, matchDetail };
      })
      .filter((m) => m.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 8);
}
