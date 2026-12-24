//! Global application state management via Zustand.

import { create } from "zustand";
import { KnoxAPI } from "@/services/api";
import type {
  HopEdge,
  KnoxAction,
  KnoxConfig,
  Project,
  ReasoningStepDto,
  RecentProject,
  StatusReport,
} from "@/types/knox";

export interface SharedTraceHighlight {
  nodeIds: string[];
  headNodeId: string | null;
  edges: { source: string; target: string; provenance?: string | null; edgeType?: string | null; category?: string | null }[];
  isActive: boolean;
}

export interface ChatTracePayload {
  steps: ReasoningStepDto[];
  edges: HopEdge[];
  autoPlay: boolean;
  nonce: number;
}

const EMPTY_TRACE_HIGHLIGHT: SharedTraceHighlight = {
  nodeIds: [],
  headNodeId: null,
  edges: [],
  isActive: false,
};
import type { SettingsTabId, UserSettings, ViewTab } from "@/types/ui";
import { DEFAULT_USER_SETTINGS, isValidTab } from "@/types/ui";
import {
  filterActionsByScope,
  getMatchingProjectForAction,
  isTemporaryProject,
  mergeRecentProjectLists,
  pathsEqual,
  recentProjectFromPath,
} from "@/lib/projectScope";
import type { ToastVariant } from "@/components/ui/Toast";
import {
  applyTheme,
  getStoredThemePreference,
  resolveTheme,
  THEME_STORAGE_KEY,
  SETTINGS_STORAGE_KEY,
  type ThemePreference,
  type ResolvedTheme,
} from "@/lib/theme";

type ShowToastFn = (message: string, isError?: boolean) => void;

/** Bound after the store is created so bootstrap reads can still toast. */
let storageToast: ShowToastFn | undefined;

function reportStorageReadFailure(scope: string, err: unknown): void {
  console.warn(`[Knox] Failed to read ${scope} from localStorage:`, err);
  const message = `Could not read ${scope} from browser storage. Using defaults.`;
  if (storageToast) {
    storageToast(message, true);
    return;
  }
  queueMicrotask(() => storageToast?.(message, true));
}

function reportStorageWriteFailure(
  scope: string,
  err: unknown,
  showToast?: ShowToastFn
): void {
  const detail = err instanceof Error ? err.message : String(err);
  console.warn(`[Knox] Failed to write ${scope} to localStorage:`, err);
  showToast?.(`Could not save ${scope} to browser storage: ${detail}`, true);
}

const getSavedUserSettings = (): UserSettings => {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    let settings = DEFAULT_USER_SETTINGS;
    if (raw) {
      const parsed = JSON.parse(raw);
      settings = { ...DEFAULT_USER_SETTINGS, ...parsed };
    }
    // Synchronize with authoritative theme preference
    settings.theme = getStoredThemePreference();
    return settings;
  } catch (err) {
    reportStorageReadFailure("user settings", err);
  }
  return DEFAULT_USER_SETTINGS;
};

const getInitialTab = (): ViewTab => {
  if (typeof window !== "undefined" && window.location.hash) {
    const hash = window.location.hash.replace(/^#\/?/, "").toLowerCase();
    if (isValidTab(hash)) {
      return hash;
    }
  }
  const saved = getSavedUserSettings();
  return isValidTab(saved.defaultStartupView) ? saved.defaultStartupView : "dashboard";
};

export const isFirstRun = (): boolean => {
  try {
    return typeof window !== "undefined" && !localStorage.getItem("knox_onboarding_completed");
  } catch (err) {
    reportStorageReadFailure("onboarding flag", err);
    return false;
  }
};

export const isTourFirstRun = (): boolean => {
  try {
    return (
      typeof window !== "undefined" &&
      localStorage.getItem("knox_has_completed_tour") !== "true"
    );
  } catch (err) {
    reportStorageReadFailure("tour completion flag", err);
    return false;
  }
};

const STORAGE_KEY_RECENT_PROJECTS = "knox_recent_projects";
const STORAGE_KEY_ACTIVE_PROJECT = "knox_active_project";

const getSavedRecentProjects = (): RecentProject[] => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_RECENT_PROJECTS);
    if (raw) return JSON.parse(raw);
  } catch (err) {
    reportStorageReadFailure("recent projects", err);
  }
  return [];
};

const getSavedActiveProject = (): string | null => {
  try {
    return localStorage.getItem(STORAGE_KEY_ACTIVE_PROJECT);
  } catch (err) {
    reportStorageReadFailure("active project scope", err);
    return null;
  }
};

export interface KnoxStore {
  activeTab: ViewTab;
  status: StatusReport | null;
  actions: KnoxAction[];
  selectedAction: KnoxAction | null;
  projects: Project[];
  selectedProject: Project | null;
  searchQuery: string;
  currentOnly: boolean;
  isLoading: boolean;
  toast: { message: string; isError: boolean; variant: ToastVariant } | null;
  commandPaletteOpen: boolean;
  onboardingOpen: boolean;
  isTourOpen: boolean;
  isSettingsOpen: boolean;
  chatOpen: boolean;
  pendingChatPrompt: string | null;
  openChatWithPrompt: (prompt: string) => void;
  clearPendingChatPrompt: () => void;
  activeSettingsTab: SettingsTabId;
  isEditNodeOpen: boolean;
  editingAction: KnoxAction | null;
  traceHighlight: SharedTraceHighlight;
  chatTraceRequest: ChatTracePayload | null;
  setTraceHighlight: (highlight: SharedTraceHighlight) => void;
  clearTraceHighlight: () => void;
  requestChatTrace: (steps: ReasoningStepDto[], edges: HopEdge[], autoPlay?: boolean) => void;
  clearChatTraceRequest: () => void;
  config: KnoxConfig | null;
  theme: ThemePreference;
  resolvedTheme: ResolvedTheme;
  userSettings: UserSettings;

  // Global KG vs Project Folder Scope
  activeProjectScope: string | null;
  recentProjects: RecentProject[];
  setProjectScope: (scope: string | null) => void;
  addRecentProject: (path: string) => void;
  removeRecentProject: (path: string) => void;
  setSelectedProject: (project: Project | null) => void;
  getProjectForAction: (action: KnoxAction) => Project | null;

  setActiveTab: (tab: ViewTab) => void;
  setSelectedAction: (action: KnoxAction | null) => void;
  setSearchQuery: (query: string) => void;
  setCurrentOnly: (currentOnly: boolean) => void;
  /** Pass `true` for error, or a ToastVariant for success/error/warning/info. */
  showToast: (message: string, isErrorOrVariant?: boolean | ToastVariant) => void;
  clearToast: () => void;
  toggleCommandPalette: () => void;
  setCommandPaletteOpen: (open: boolean) => void;
  setOnboardingOpen: (open: boolean) => void;
  openTour: () => void;
  closeTour: () => void;
  openSettings: (tab?: SettingsTabId) => void;
  closeSettings: () => void;
  setChatOpen: (open: boolean) => void;
  toggleChat: () => void;
  openEditNode: (action: KnoxAction) => void;
  closeEditNode: () => void;
  updateActionInStore: (action: KnoxAction) => void;
  refreshDataQuietly: () => Promise<void>;
  setTheme: (theme: ThemePreference) => void;
  updateUserSettings: (patch: Partial<UserSettings>) => void;
  resetUserSettings: () => void;
  updateConfig: (params: {
    sessionTimeoutSeconds?: number;
    globalMode?: boolean;
    kgPath?: string;
    modelProfile?: string;
    modelEndpoint?: string | null;
    modelApiKey?: string | null;
    embeddingModel?: string | null;
    chatModel?: string | null;
    allowCloudEgress?: boolean;
    strayDbPrompted?: boolean;
  }) => Promise<KnoxConfig>;
  refreshData: () => Promise<void>;
}

export const useKnoxStore = create<KnoxStore>((set, get) => ({
  activeTab: getInitialTab(),
  status: null,
  actions: [],
  selectedAction: null,
  projects: [],
  selectedProject: null,
  searchQuery: "",
  currentOnly: true,
  isLoading: false,
  toast: null,
  commandPaletteOpen: false,
  onboardingOpen: false,
  isTourOpen: false,
  isSettingsOpen: false,
  chatOpen: false,
  pendingChatPrompt: null,
  openChatWithPrompt: (pendingChatPrompt) =>
    set({ chatOpen: true, pendingChatPrompt, selectedAction: null, selectedProject: null }),
  clearPendingChatPrompt: () => set({ pendingChatPrompt: null }),
  activeSettingsTab: "general",
  isEditNodeOpen: false,
  editingAction: null,
  traceHighlight: EMPTY_TRACE_HIGHLIGHT,
  chatTraceRequest: null,
  setTraceHighlight: (traceHighlight) => set({ traceHighlight }),
  clearTraceHighlight: () => set({ traceHighlight: EMPTY_TRACE_HIGHLIGHT, chatTraceRequest: null }),
  requestChatTrace: (steps, edges, autoPlay = true) =>
    set({
      chatTraceRequest: { steps, edges, autoPlay, nonce: Date.now() },
      activeTab: "graph",
    }),
  clearChatTraceRequest: () => set({ chatTraceRequest: null }),
  openEditNode: (action) => set({ isEditNodeOpen: true, editingAction: action }),
  closeEditNode: () => set({ isEditNodeOpen: false, editingAction: null }),
  updateActionInStore: (action) =>
    set((state) => ({
      actions: state.actions.map((a) => (a.id === action.id ? action : a)),
      selectedAction:
        state.selectedAction?.id === action.id ? action : state.selectedAction,
    })),
  openTour: () => set({ isTourOpen: true }),
  closeTour: () => set({ isTourOpen: false }),
  openSettings: (tab) =>
    set({ isSettingsOpen: true, activeSettingsTab: tab ?? "general" }),
  closeSettings: () => set({ isSettingsOpen: false }),
  setChatOpen: (chatOpen) =>
    set(
      chatOpen
        ? { chatOpen: true, selectedAction: null, selectedProject: null }
        : { chatOpen: false }
    ),
  toggleChat: () => {
    const next = !get().chatOpen;
    get().setChatOpen(next);
  },
  config: null,
  theme: getStoredThemePreference(),
  resolvedTheme: resolveTheme(getStoredThemePreference()),
  userSettings: getSavedUserSettings(),

  updateUserSettings: (patch) => {
    const current = get().userSettings;
    const updated = { ...current, ...patch };
    try {
      localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(updated));
    } catch (err) {
      reportStorageWriteFailure("user settings", err, get().showToast);
    }
    if (patch.theme && patch.theme !== current.theme) {
      get().setTheme(patch.theme);
      return;
    }
    set({ userSettings: updated });
  },

  resetUserSettings: () => {
    try {
      localStorage.removeItem(SETTINGS_STORAGE_KEY);
      localStorage.removeItem(THEME_STORAGE_KEY);
    } catch (err) {
      reportStorageWriteFailure("user settings reset", err, get().showToast);
    }
    const defaultPref = DEFAULT_USER_SETTINGS.theme;
    const resolved = resolveTheme(defaultPref);
    applyTheme(resolved);
    set({
      userSettings: DEFAULT_USER_SETTINGS,
      theme: defaultPref,
      resolvedTheme: resolved,
    });
  },

  activeProjectScope: getSavedActiveProject(),
  recentProjects: getSavedRecentProjects(),

  setProjectScope: (scope: string | null) => {
    try {
      if (scope) {
        localStorage.setItem(STORAGE_KEY_ACTIVE_PROJECT, scope);
      } else {
        localStorage.removeItem(STORAGE_KEY_ACTIVE_PROJECT);
      }
    } catch (err) {
      reportStorageWriteFailure("active project scope", err, get().showToast);
    }
    set({ activeProjectScope: scope });
    get().refreshData();
  },

  addRecentProject: (path: string) => {
    const entry = recentProjectFromPath(path);
    if (!entry.path) return;
    const existing = get().recentProjects.filter((p) => !pathsEqual(p.path, entry.path));
    const updated = [entry, ...existing].slice(0, 8);
    try {
      localStorage.setItem(STORAGE_KEY_RECENT_PROJECTS, JSON.stringify(updated));
    } catch (err) {
      reportStorageWriteFailure("recent projects", err, get().showToast);
    }
    set({ recentProjects: updated });
    get().setProjectScope(entry.path);
  },

  removeRecentProject: (path: string) => {
    const updated = get().recentProjects.filter((p) => !pathsEqual(p.path, path));
    try {
      localStorage.setItem(STORAGE_KEY_RECENT_PROJECTS, JSON.stringify(updated));
    } catch (err) {
      reportStorageWriteFailure("recent projects", err, get().showToast);
    }
    set({ recentProjects: updated });
    const activeScope = get().activeProjectScope;
    if (activeScope && pathsEqual(activeScope, path)) {
      get().setProjectScope(null);
    }
  },

  setSelectedProject: (selectedProject) =>
    set({ selectedProject, selectedAction: null }),

  getProjectForAction: (action) =>
    getMatchingProjectForAction(action, get().projects, get().activeProjectScope),

  setActiveTab: (activeTab) => {
    if (get().activeTab !== activeTab) {
      set({ activeTab });
    }
  },
  setSelectedAction: (selectedAction) =>
    set({ selectedAction, selectedProject: null }),
  setSearchQuery: (searchQuery) => set({ searchQuery }),
  setCurrentOnly: (currentOnly) => {
    set({ currentOnly });
    get().refreshData();
  },

  showToast: (message, isErrorOrVariant = false) => {
    const variant: ToastVariant =
      typeof isErrorOrVariant === "string"
        ? isErrorOrVariant
        : isErrorOrVariant
          ? "error"
          : "success";
    const isError = variant === "error";
    set({ toast: { message, isError, variant } });
    setTimeout(() => {
      if (get().toast?.message === message) {
        set({ toast: null });
      }
    }, 4000);
  },

  clearToast: () => set({ toast: null }),
  toggleCommandPalette: () =>
    set((state) => ({ commandPaletteOpen: !state.commandPaletteOpen })),
  setCommandPaletteOpen: (commandPaletteOpen) => set({ commandPaletteOpen }),
  setOnboardingOpen: (onboardingOpen) => set({ onboardingOpen }),

  setTheme: (themePreference: ThemePreference) => {
    const resolved = resolveTheme(themePreference);
    applyTheme(resolved);

    try {
      localStorage.setItem(THEME_STORAGE_KEY, themePreference);
    } catch (err) {
      reportStorageWriteFailure("theme preference", err, get().showToast);
    }

    const currentSettings = get().userSettings;
    const updatedSettings: UserSettings = { ...currentSettings, theme: themePreference };
    try {
      localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(updatedSettings));
    } catch (err) {
      reportStorageWriteFailure("user settings", err, get().showToast);
    }

    set({
      theme: themePreference,
      resolvedTheme: resolved,
      userSettings: updatedSettings,
    });
  },

  refreshData: async () => {
    try {
      set({ isLoading: true });
      const scope = get().activeProjectScope;
      const [status, allActions, config, rawProjects] = await Promise.all([
        KnoxAPI.getStatus(),
        KnoxAPI.getGraphData(get().currentOnly, 350),
        KnoxAPI.getConfig(),
        KnoxAPI.getProjects().catch((err) => {
          get().showToast(`Could not load projects: ${String(err)}`, true);
          return [];
        }),
      ]);

      const trackedProjects = (rawProjects || []).filter((p) => !isTemporaryProject(p));
      const mergedRecent = mergeRecentProjectLists(get().recentProjects, trackedProjects);
      const actions = filterActionsByScope(allActions, scope);

      set({
        status,
        actions,
        config,
        projects: trackedProjects,
        recentProjects: mergedRecent,
        isLoading: false,
      });
    } catch (err) {
      console.error("Failed to refresh Knox state:", err);
      set({ isLoading: false });
      get().showToast(String(err), true);
    }
  },

  refreshDataQuietly: async () => {
    try {
      const scope = get().activeProjectScope;
      const [status, queryRes, rawProjects] = await Promise.all([
        KnoxAPI.getStatus(),
        KnoxAPI.queryActions({ limit: 1000 }),
        KnoxAPI.getProjects().catch((err) => {
          get().showToast(`Could not load projects: ${String(err)}`, true);
          return [];
        }),
      ]);

      const allActions = queryRes.results || [];
      const trackedProjects = (rawProjects || []).filter((p) => !isTemporaryProject(p));
      const actions = filterActionsByScope(allActions, scope);

      const currentSelected = get().selectedAction;
      const updatedSelected = currentSelected
        ? actions.find((a) => a.id === currentSelected.id) || currentSelected
        : null;

      set({
        status,
        actions,
        projects: trackedProjects,
        selectedAction: updatedSelected,
      });
    } catch (err) {
      const message = `Background refresh failed: ${String(err)}`;
      console.warn("Quiet refresh failed:", err);
      const currentToast = get().toast;
      // Deduplicate identical background failure toasts to avoid spam.
      if (!currentToast || currentToast.message !== message) {
        get().showToast(message, true);
      }
    }
  },

  updateConfig: async (params) => {
    try {
      const updated = await KnoxAPI.updateConfig(params);
      set({ config: updated });
      return updated;
    } catch (err) {
      console.error("Failed to update config:", err);
      get().showToast(String(err), true);
      throw err;
    }
  },
}));

storageToast = (message, isError) => {
  useKnoxStore.getState().showToast(message, isError);
};
