import React from 'react';
import {
  BarChart2,
  Command,
  Compass,
  FileInput,
  LayoutDashboard,
  Network,
  PlugZap,
  RefreshCw,
  Search,
  Settings,
  Users,
} from 'lucide-react';
import { KnoxLogo } from '../ui/KnoxLogo';
import { VIEW_ITEMS, type ViewId } from './shellState';

const ICONS: Record<ViewId, React.ReactNode> = {
  graph: <Network className="size-4" />,
  dashboard: <LayoutDashboard className="size-4" />,
  query: <Search className="size-4" />,
  stats: <BarChart2 className="size-4" />,
  ingest: <FileInput className="size-4" />,
  mcp: <PlugZap className="size-4" />,
  roster: <Users className="size-4" />,
};

export interface SidebarProps {
  activeView: ViewId;
  onSelectView: (view: ViewId) => void;
  onRefresh: () => void;
  onOpenPalette: () => void;
  onOpenSettings?: () => void;
  onOpenTour?: () => void;
  isLoading: boolean;
}

export const Sidebar: React.FC<SidebarProps> = ({
  activeView,
  onSelectView,
  onRefresh,
  onOpenPalette,
  onOpenSettings,
  onOpenTour,
  isLoading,
}) => {
  const exploreItems = VIEW_ITEMS.filter((v) => v.group === 'explore');
  const opsItems = VIEW_ITEMS.filter((v) => v.group === 'operations');
  const groups = [exploreItems, opsItems];

  return (
    <aside
      className="z-20 flex h-14 w-full shrink-0 select-none flex-row border-t border-[var(--border)] bg-[var(--sidebar)] md:h-auto md:w-14 md:flex-col md:border-r md:border-t-0"
      aria-label="Primary navigation"
    >
      <div className="hidden h-11 items-center justify-center border-b border-[var(--border)] md:flex">
        <span
          className="flex size-8 items-center justify-center rounded-md border border-[var(--border)] bg-[#07070D]"
          title="Knox Decision Intelligence"
        >
          <KnoxLogo size={22} variant="mark" />
        </span>
      </div>

      <nav
        className="flex min-w-0 flex-1 flex-row items-stretch overflow-x-auto px-1 md:flex-col md:items-center md:gap-0.5 md:overflow-visible md:px-0 md:py-2"
        aria-label="Views"
      >
        {groups.map((group, groupIdx) => (
          <React.Fragment key={groupIdx}>
            {groupIdx > 0 && (
              <div
                className="my-1 h-5 w-px shrink-0 self-center bg-[var(--border)] md:my-1.5 md:h-px md:w-5"
                aria-hidden
              />
            )}
            {group.map((item) => {
              const isActive = activeView === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onSelectView(item.id)}
                  title={`${item.fullLabel} (${item.shortcut})`}
                  aria-current={isActive ? 'page' : undefined}
                  aria-label={item.fullLabel}
                  className={`group relative flex h-full flex-1 cursor-pointer flex-col items-center justify-center gap-0.5 px-1 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--focus-ring)] md:h-9 md:w-9 md:flex-none md:flex-row md:rounded-md md:px-0 ${
                    isActive
                      ? 'text-[var(--foreground)]'
                      : 'text-[var(--muted-foreground)] hover:bg-white/[0.04] hover:text-[var(--foreground)]'
                  }`}
                >
                  <span className={isActive ? 'text-[var(--primary)]' : undefined}>
                    {ICONS[item.id]}
                  </span>
                  <span className="max-w-full truncate text-[10px] leading-none md:hidden">
                    {item.label}
                  </span>
                  {isActive && (
                    <>
                      <span
                        aria-hidden
                        className="absolute -right-[10px] top-1.5 bottom-1.5 hidden w-0.5 rounded-full bg-[var(--primary)] md:block"
                      />
                      <span
                        aria-hidden
                        className="absolute top-0 left-1/2 h-0.5 w-6 -translate-x-1/2 rounded-full bg-[var(--primary)] md:hidden"
                      />
                    </>
                  )}
                </button>
              );
            })}
          </React.Fragment>
        ))}
      </nav>

      <div className="flex shrink-0 items-center gap-1 border-l border-[var(--border)] px-1.5 md:w-full md:flex-col md:border-t md:border-l-0 md:px-0 md:py-2">
        <button
          type="button"
          onClick={onOpenPalette}
          title="Command Palette (⌘K)"
          aria-label="Open command palette"
          className="flex size-8 cursor-pointer items-center justify-center rounded-md text-[var(--muted-foreground)] transition-colors hover:bg-white/[0.04] hover:text-[var(--foreground)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
        >
          <Command className="size-3.5" />
        </button>
        <button
          type="button"
          onClick={() => onOpenTour?.()}
          title="Onboarding Tour"
          aria-label="Open onboarding tour"
          className="flex size-8 cursor-pointer items-center justify-center rounded-md text-[var(--muted-foreground)] transition-colors hover:bg-white/[0.04] hover:text-[var(--foreground)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
        >
          <Compass className="size-3.5" />
        </button>
        <button
          type="button"
          onClick={() => onOpenSettings?.()}
          title="Cloud Settings"
          aria-label="Open settings"
          className="flex size-8 cursor-pointer items-center justify-center rounded-md text-[var(--muted-foreground)] transition-colors hover:bg-white/[0.04] hover:text-[var(--foreground)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
        >
          <Settings className="size-3.5" />
        </button>
        <button
          type="button"
          onClick={onRefresh}
          disabled={isLoading}
          title="Refresh project graph"
          aria-label="Refresh project graph"
          className="flex size-8 cursor-pointer items-center justify-center rounded-md text-[var(--muted-foreground)] transition-colors hover:bg-white/[0.04] hover:text-[var(--foreground)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:opacity-50"
        >
          <RefreshCw className={`size-3.5 ${isLoading ? 'animate-spin text-[var(--primary)]' : ''}`} />
        </button>
      </div>
    </aside>
  );
};
