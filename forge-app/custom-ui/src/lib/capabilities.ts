import type { CapabilitySet } from '../../../src/domain/types';

export const READ_ONLY_CAPABILITIES: CapabilitySet = {
  role: 'viewer',
  canManageRoster: false,
  canWaiveGuardrail: false,
  canDeleteDecision: false,
  canMutateDecisions: false,
  canCreateTicket: false,
};

export const DEFAULT_PERMISSIVE_CAPABILITIES: CapabilitySet = {
  role: 'admin',
  canManageRoster: true,
  canWaiveGuardrail: true,
  canDeleteDecision: true,
  canMutateDecisions: true,
  canCreateTicket: true,
};
