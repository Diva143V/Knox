//! Typed domain unions and guards for Knox action metadata (UI layer).

export const KNOX_ACTION_TYPES = [
  "write",
  "decide",
  "plan",
  "debug",
  "doubt",
  "change",
  "review",
  "read",
  "verify",
  "execute",
  "patch",
  "dialogue",
  "conversation",
] as const;

export type KnoxActionType = (typeof KNOX_ACTION_TYPES)[number];

export const KNOX_SIGNIFICANCE_LEVELS = ["major", "minor"] as const;
export type KnoxSignificance = (typeof KNOX_SIGNIFICANCE_LEVELS)[number];

export const KNOWN_KNOX_ACTORS = [
  "human",
  "gemini",
  "cursor",
  "antigravity",
  "copilot",
] as const;

export type KnownKnoxActor = (typeof KNOWN_KNOX_ACTORS)[number];

export function isKnoxActionType(value: string): value is KnoxActionType {
  return (KNOX_ACTION_TYPES as readonly string[]).includes(value);
}

export function normalizeActionType(raw: string): string {
  const lower = raw.trim().toLowerCase();
  if (lower === "decision") return "decide";
  if (lower === "question") return "doubt";
  return lower;
}

/** Normalize then narrow to a known action type when possible. */
export function parseActionType(raw: string): KnoxActionType | string {
  const normalized = normalizeActionType(raw);
  return isKnoxActionType(normalized) ? normalized : normalized;
}

export function isKnoxSignificance(
  value: string | null | undefined
): value is KnoxSignificance {
  return value === "major" || value === "minor";
}

export function normalizeSignificance(
  raw: string | null | undefined
): KnoxSignificance | undefined {
  if (!raw) return undefined;
  const lower = raw.trim().toLowerCase();
  return isKnoxSignificance(lower) ? lower : undefined;
}

export function normalizeActor(raw: string): string {
  return (raw || "").trim().toLowerCase();
}

export function isKnownKnoxActor(actor: string): actor is KnownKnoxActor {
  return (KNOWN_KNOX_ACTORS as readonly string[]).includes(normalizeActor(actor));
}

export type ActionTypeSemantic =
  | "doubt"
  | "dialogue"
  | "write"
  | "plan"
  | "decide"
  | "debug"
  | "default";

export function actionTypeSemantic(raw: string): ActionTypeSemantic {
  const t = normalizeActionType(raw);
  switch (t) {
    case "doubt":
      return "doubt";
    case "dialogue":
    case "conversation":
      return "dialogue";
    case "write":
    case "change":
    case "patch":
      return "write";
    case "plan":
      return "plan";
    case "decide":
      return "decide";
    case "debug":
      return "debug";
    default:
      return "default";
  }
}

export function isOpenQuestionActionType(raw: string): boolean {
  return actionTypeSemantic(raw) === "doubt";
}