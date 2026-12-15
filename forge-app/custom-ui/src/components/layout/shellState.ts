export type ViewId =
  | 'graph'
  | 'dashboard'
  | 'query'
  | 'stats'
  | 'ingest'
  | 'mcp'
  | 'roster';

export interface ViewItemDef {
  id: ViewId;
  label: string;
  fullLabel: string;
  description: string;
  shortcut: string;
  group: 'explore' | 'operations';
}

export const VIEW_ITEMS: readonly ViewItemDef[] = [
  {
    id: 'graph',
    label: 'Graph',
    fullLabel: 'Decision Graph',
    description: 'Interactive causal graph of decisions, doubts & guardrails',
    shortcut: '1',
    group: 'explore',
  },
  {
    id: 'dashboard',
    label: 'Dashboard',
    fullLabel: 'Dashboard',
    description: 'Project KPIs, recent memory & open doubts',
    shortcut: '2',
    group: 'explore',
  },
  {
    id: 'query',
    label: 'Search',
    fullLabel: 'Search & Ask',
    description: 'Filter recorded knowledge & ask questions about project history',
    shortcut: '3',
    group: 'explore',
  },
  {
    id: 'stats',
    label: 'Stats',
    fullLabel: 'Analytics & Stats',
    description: 'Activity trends, author distributions & rule health',
    shortcut: '4',
    group: 'explore',
  },
  {
    id: 'ingest',
    label: 'Import',
    fullLabel: 'Import Knowledge',
    description: 'Import transcripts, git logs, JSON bundles & Confluence ADRs',
    shortcut: '5',
    group: 'operations',
  },
  {
    id: 'mcp',
    label: 'AI Editors',
    fullLabel: 'Connect AI Editors',
    description: 'Connect Cursor, Claude & Antigravity to Knox via Rovo MCP',
    shortcut: '6',
    group: 'operations',
  },
  {
    id: 'roster',
    label: 'Team',
    fullLabel: 'Team & Permissions',
    description: 'Assign codebase areas, permissions & create Jira tickets',
    shortcut: '7',
    group: 'operations',
  },
] as const;

export type ToastVariant = 'success' | 'error' | 'warning' | 'info';

export interface ToastState {
  message: string;
  variant: ToastVariant;
}

export interface ShellState {
  activeView: ViewId;
  currentOnly: boolean;
  selectedDecisionId: string | null;
  paletteOpen: boolean;
  toast: ToastState | null;
}

export type ShellAction =
  | { type: 'SWITCH_VIEW'; view: ViewId }
  | { type: 'TOGGLE_CURRENT_ONLY' }
  | { type: 'SET_CURRENT_ONLY'; value: boolean }
  | { type: 'SELECT_DECISION'; decisionId: string | null }
  | { type: 'JUMP_TO_DECISION'; decisionId: string }
  | { type: 'SET_PALETTE_OPEN'; open: boolean }
  | { type: 'SHOW_TOAST'; message: string; variant?: ToastVariant }
  | { type: 'CLEAR_TOAST' };

export function createInitialShellState(initialView: ViewId = 'graph'): ShellState {
  return {
    activeView: initialView,
    currentOnly: true,
    selectedDecisionId: null,
    paletteOpen: false,
    toast: null,
  };
}

export function shellReducer(state: ShellState, action: ShellAction): ShellState {
  switch (action.type) {
    case 'SWITCH_VIEW':
      return {
        ...state,
        activeView: action.view,
        paletteOpen: false,
      };
    case 'TOGGLE_CURRENT_ONLY': {
      const next = !state.currentOnly;
      return {
        ...state,
        currentOnly: next,
        paletteOpen: false,
        toast: {
          message: next
            ? 'Filter: Current decisions only'
            : 'Filter: All historical decisions',
          variant: 'info',
        },
      };
    }
    case 'SET_CURRENT_ONLY':
      return {
        ...state,
        currentOnly: action.value,
      };
    case 'SELECT_DECISION':
      return {
        ...state,
        selectedDecisionId: action.decisionId,
      };
    case 'JUMP_TO_DECISION':
      return {
        ...state,
        activeView: 'graph',
        selectedDecisionId: action.decisionId,
        paletteOpen: false,
      };
    case 'SET_PALETTE_OPEN':
      return {
        ...state,
        paletteOpen: action.open,
      };
    case 'SHOW_TOAST':
      return {
        ...state,
        toast: {
          message: action.message,
          variant: action.variant ?? 'success',
        },
      };
    case 'CLEAR_TOAST':
      return {
        ...state,
        toast: null,
      };
  }
}
