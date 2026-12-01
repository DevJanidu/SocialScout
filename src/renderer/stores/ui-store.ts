import { create } from 'zustand';
import type { NavRouteId } from '@shared/constants/domain';

export type SettingsTabId =
  | 'general'
  | 'ai'
  | 'social'
  | 'search'
  | 'business'
  | 'automation'
  | 'advanced'
  // Legacy aliases mapped automatically in SettingsPage
  | 'overview'
  | 'database'
  | 'apps'
  | 'appearance'
  | 'queue'
  | 'usage'
  | 'logs'
  | 'diagnostics';

export interface ToastNotice {
  id: string;
  kind: 'success' | 'error' | 'info';
  message: string;
}

export interface NavigationSnapshot {
  activeRoute: NavRouteId;
  settingsOpen: boolean;
  settingsTab: SettingsTabId;
}

const MAX_HISTORY_ENTRIES = 100;

function snapshotsEqual(a: NavigationSnapshot, b: NavigationSnapshot): boolean {
  return (
    a.activeRoute === b.activeRoute &&
    a.settingsOpen === b.settingsOpen &&
    a.settingsTab === b.settingsTab
  );
}

function buildHashUrl(snap: NavigationSnapshot): string {
  return snap.settingsOpen
    ? `#/${snap.activeRoute}/settings/${snap.settingsTab}`
    : `#/${snap.activeRoute}`;
}

function syncBrowserHistory(
  mode: 'push' | 'replace',
  snap: NavigationSnapshot,
  index: number
): void {
  try {
    const state = { socialscoutHistoryIndex: index, snapshot: snap };
    const url = buildHashUrl(snap);
    if (mode === 'push') {
      window.history.pushState(state, '', url);
    } else {
      window.history.replaceState(state, '', url);
    }
  } catch {
    // Ignore history API restrictions in non-standard contexts
  }
}

function readStoredBool(key: string, fallback: boolean): boolean {
  try {
    const v = window.localStorage.getItem(key);
    if (v === null) return fallback;
    return v === 'true';
  } catch {
    return fallback;
  }
}

function writeStoredValue(key: string, value: string | null): void {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch {
    // ignore storage failures in restricted contexts
  }
}

const INITIAL_SNAPSHOT: NavigationSnapshot = {
  activeRoute: 'overview',
  settingsOpen: false,
  settingsTab: 'overview',
};

interface UIState {
  activeRoute: NavRouteId;
  theme: 'dark' | 'light';
  advancedMode: boolean;
  settingsOpen: boolean;
  settingsTab: SettingsTabId;
  history: NavigationSnapshot[];
  historyIndex: number;
  toasts: ToastNotice[];
  backgroundMode: boolean;
  sessionStartedAt: number | null;
  breakEndsAt: number | null;
  breakDurationMins: number;
  setRoute: (route: NavRouteId) => void;
  setTheme: (theme: 'dark' | 'light') => void;
  setAdvancedMode: (enabled: boolean) => void;
  openSettings: (tab?: SettingsTabId) => void;
  closeSettings: () => void;
  setSettingsTab: (tab: SettingsTabId) => void;
  goBack: () => boolean;
  goForward: () => boolean;
  restoreFromPopstate: (snapshot: NavigationSnapshot, index?: number) => void;
  setBackgroundMode: (enabled: boolean) => void;
  startWorkSession: () => void;
  endWorkSession: () => void;
  startBreak: (minutes: number) => void;
  clearBreak: () => void;
  pushToast: (kind: ToastNotice['kind'], message: string) => void;
  dismissToast: (id: string) => void;
}

function commitNavigation(
  s: UIState,
  next: NavigationSnapshot
): Partial<UIState> {
  const current = s.history[s.historyIndex];
  if (current && snapshotsEqual(current, next)) {
    return {
      activeRoute: next.activeRoute,
      settingsOpen: next.settingsOpen,
      settingsTab: next.settingsTab,
    };
  }
  const truncated = s.history.slice(0, s.historyIndex + 1);
  truncated.push(next);
  const trimmed =
    truncated.length > MAX_HISTORY_ENTRIES
      ? truncated.slice(truncated.length - MAX_HISTORY_ENTRIES)
      : truncated;
  const nextIndex = trimmed.length - 1;
  syncBrowserHistory('push', next, nextIndex);
  return {
    activeRoute: next.activeRoute,
    settingsOpen: next.settingsOpen,
    settingsTab: next.settingsTab,
    history: trimmed,
    historyIndex: nextIndex,
  };
}

export const useUIStore = create<UIState>((set, get) => {
  // Seed initial browser history state so browser Back/Forward always has an anchor
  if (typeof window !== 'undefined') {
    syncBrowserHistory('replace', INITIAL_SNAPSHOT, 0);
  }

  return {
    activeRoute: INITIAL_SNAPSHOT.activeRoute,
    theme: 'dark',
    advancedMode: false,
    settingsOpen: INITIAL_SNAPSHOT.settingsOpen,
    settingsTab: INITIAL_SNAPSHOT.settingsTab,
    history: [INITIAL_SNAPSHOT],
    historyIndex: 0,
    toasts: [],
    backgroundMode: readStoredBool('socialscout.backgroundMode', true),
    sessionStartedAt: null,
    breakEndsAt: null,
    breakDurationMins: 15,
    setRoute: (activeRoute) =>
      set((s) =>
        commitNavigation(s, {
          activeRoute,
          settingsOpen: false,
          settingsTab: s.settingsTab,
        })
      ),
    setTheme: (theme) => {
      const root = document.documentElement;
      root.classList.remove('dark', 'light');
      root.classList.add(theme);
      set({ theme });
    },
    setAdvancedMode: (advancedMode) => set({ advancedMode }),
    openSettings: (tab) =>
      set((s) =>
        commitNavigation(s, {
          activeRoute: s.activeRoute === 'settings' ? 'overview' : s.activeRoute,
          settingsOpen: true,
          settingsTab: tab ?? (s.settingsTab === 'overview' ? 'general' : s.settingsTab),
        })
      ),
    closeSettings: () =>
      set((s) => {
        if (!s.settingsOpen) return s;
        return commitNavigation(s, {
          activeRoute: s.activeRoute === 'settings' ? 'overview' : s.activeRoute,
          settingsOpen: false,
          settingsTab: s.settingsTab,
        });
      }),
    setSettingsTab: (settingsTab) =>
      set((s) =>
        commitNavigation(s, {
          activeRoute: s.activeRoute === 'settings' ? 'overview' : s.activeRoute,
          settingsOpen: true,
          settingsTab,
        })
      ),
    goBack: () => {
      const s = get();
      if (s.historyIndex <= 0) return false;
      const nextIndex = s.historyIndex - 1;
      const target = s.history[nextIndex];
      if (!target) return false;
      syncBrowserHistory('replace', target, nextIndex);
      set({
        activeRoute: target.activeRoute,
        settingsOpen: target.settingsOpen,
        settingsTab: target.settingsTab,
        historyIndex: nextIndex,
      });
      return true;
    },
    goForward: () => {
      const s = get();
      if (s.historyIndex >= s.history.length - 1) return false;
      const nextIndex = s.historyIndex + 1;
      const target = s.history[nextIndex];
      if (!target) return false;
      syncBrowserHistory('replace', target, nextIndex);
      set({
        activeRoute: target.activeRoute,
        settingsOpen: target.settingsOpen,
        settingsTab: target.settingsTab,
        historyIndex: nextIndex,
      });
      return true;
    },
    restoreFromPopstate: (snapshot, index) =>
      set((s) => {
        if (
          typeof index === 'number' &&
          index >= 0 &&
          index < s.history.length &&
          snapshotsEqual(s.history[index], snapshot)
        ) {
          return {
            activeRoute: snapshot.activeRoute,
            settingsOpen: snapshot.settingsOpen,
            settingsTab: snapshot.settingsTab,
            historyIndex: index,
          };
        }
        // Fallback: restore the snapshot cleanly without pushing a new entry
        const existingIdx = s.history.findIndex((h) => snapshotsEqual(h, snapshot));
        if (existingIdx >= 0) {
          return {
            activeRoute: snapshot.activeRoute,
            settingsOpen: snapshot.settingsOpen,
            settingsTab: snapshot.settingsTab,
            historyIndex: existingIdx,
          };
        }
        return {
          activeRoute: snapshot.activeRoute,
          settingsOpen: snapshot.settingsOpen,
          settingsTab: snapshot.settingsTab,
        };
      }),
    setBackgroundMode: (backgroundMode) => {
      writeStoredValue('socialscout.backgroundMode', String(backgroundMode));
      set({ backgroundMode });
    },
    startWorkSession: () =>
      set((s) => ({
        sessionStartedAt: s.sessionStartedAt ?? Date.now(),
        breakEndsAt: null,
      })),
    endWorkSession: () => set({ sessionStartedAt: null, breakEndsAt: null }),
    startBreak: (minutes) =>
      set({
        breakDurationMins: minutes,
        breakEndsAt: Date.now() + minutes * 60 * 1000,
      }),
    clearBreak: () => set({ breakEndsAt: null }),
    pushToast: (kind, message) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      set((s) => {
        if (s.toasts.some((t) => t.kind === kind && t.message === message)) {
          return s;
        }
        return { toasts: [...s.toasts.slice(-3), { id, kind, message }] };
      });
      setTimeout(() => {
        set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
      }, 4500);
    },
    dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
  };
});
