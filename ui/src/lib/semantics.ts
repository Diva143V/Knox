/**
 * Graphite Vault semantic color maps for action types and actors.
 */

import {
  actionTypeSemantic,
  isKnownKnoxActor,
  normalizeActor,
  type ActionTypeSemantic,
  type KnownKnoxActor,
} from "@/types/domain";

const ACTION_TYPE_CLASS_MAP: Record<ActionTypeSemantic, string> = {
  doubt: "bg-amber-500/15 text-amber-500 border-amber-500/30",
  dialogue: "bg-cyan-500/15 text-cyan-500 border-cyan-500/30",
  write: "bg-success/15 text-success border-success/30",
  plan: "bg-plan/15 text-plan border-plan/30",
  decide: "bg-warning/15 text-warning border-warning/30",
  debug: "bg-danger/15 text-danger border-danger/30",
  default: "bg-primary/15 text-primary border-primary/30",
};

const ACTION_TYPE_BAR_MAP: Record<ActionTypeSemantic, string> = {
  doubt: "bg-amber-500",
  dialogue: "bg-cyan-500",
  write: "bg-success",
  plan: "bg-plan",
  decide: "bg-warning",
  debug: "bg-danger",
  default: "bg-primary",
};

const ACTOR_CLASS_MAP: Record<KnownKnoxActor, string> = {
  human: "bg-swatch-d/15 text-swatch-d border-swatch-d/30",
  gemini: "bg-swatch-b/15 text-swatch-b border-swatch-b/30",
  cursor: "bg-swatch-c/15 text-swatch-c border-swatch-c/30",
  antigravity: "bg-swatch-a/15 text-swatch-a border-swatch-a/30",
  copilot: "bg-swatch-e/15 text-swatch-e border-swatch-e/30",
};

const ACTOR_BAR_MAP: Record<KnownKnoxActor, string> = {
  human: "bg-swatch-d",
  gemini: "bg-swatch-b",
  cursor: "bg-swatch-c",
  antigravity: "bg-swatch-a",
  copilot: "bg-swatch-e",
};

export function actionTypeClasses(type: string): string {
  return ACTION_TYPE_CLASS_MAP[actionTypeSemantic(type)];
}

export function actorClasses(actor: string): string {
  const norm = normalizeActor(actor);
  if (isKnownKnoxActor(norm)) return ACTOR_CLASS_MAP[norm];
  return "bg-swatch-f/15 text-swatch-f border-swatch-f/30";
}

export function actorBarClass(actor: string): string {
  const norm = normalizeActor(actor);
  if (isKnownKnoxActor(norm)) return ACTOR_BAR_MAP[norm];
  return "bg-swatch-f";
}

export function actionTypeBarClass(type: string): string {
  return ACTION_TYPE_BAR_MAP[actionTypeSemantic(type)];
}