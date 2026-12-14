import type { DecisionKind } from '../../../src/domain/types';

export const KIND_BADGE_STYLES: Record<DecisionKind, string> = {
  decide: 'border-[#4a8ad6]/40 bg-[rgba(74,138,214,0.14)] text-[#79b8ff]',
  doubt: 'border-[#d9a441]/40 bg-[rgba(217,164,65,0.14)] text-[#e3b341]',
  guardrail: 'border-[#e5566f]/40 bg-[rgba(229,86,111,0.14)] text-[#f47067]',
  note: 'border-[#44a282]/40 bg-[rgba(68,162,130,0.14)] text-[#56d364]',
};

const FALLBACK_BADGE_STYLE =
  'border-[var(--border)] bg-[var(--background)] text-[var(--foreground)]';

export function getKindBadgeStyle(kind: string): string {
  return (KIND_BADGE_STYLES as Record<string, string>)[kind] ?? FALLBACK_BADGE_STYLE;
}
