import type { KnoxAction } from "@/types/knox";
import {
  actionTypeSemantic,
  normalizeActionType,
  normalizeSignificance,
} from "@/types/domain";

export type QueryFacet = "all" | "doubts" | "major" | "minor" | "dialogue";

export const isOpenDoubt = (a: KnoxAction) =>
  actionTypeSemantic(a.action_type) === "doubt" && !a.is_resolved;
export const isMajorDecision = (a: KnoxAction) =>
  normalizeActionType(a.action_type) === "decide" &&
  (normalizeSignificance(a.significance) ?? "major") === "major";
export const isMinorAction = (a: KnoxAction) =>
  normalizeSignificance(a.significance) === "minor";
export const isDialogueAction = (a: KnoxAction) =>
  actionTypeSemantic(a.action_type) === "dialogue";

export function filterResultsByFacet(results: KnoxAction[], activeFacet: QueryFacet) {
  if (activeFacet === "all") return results;
  return results.filter((a) => {
    if (activeFacet === "doubts") return isOpenDoubt(a);
    if (activeFacet === "major") return isMajorDecision(a);
    if (activeFacet === "minor") return isMinorAction(a);
    if (activeFacet === "dialogue") return isDialogueAction(a);
    return true;
  });
}
