import React, { useState } from 'react';
import {
  FileSpreadsheet,
  Globe,
  Search,
  Sparkles,
  Server,
  Share2,
  MapPin,
  Calendar,
} from 'lucide-react';
import { cn } from '@renderer/lib/utils';
import { useUIStore } from '@renderer/stores/ui-store';
import { Button, Input } from '@renderer/components/ui/primitives';
import { ZernioPanel } from '@renderer/components/connections/ZernioPanel';
import { DiscoveryProvidersPanel } from '@renderer/components/connections/DiscoveryProvidersPanel';
import { BrowserConnectionsPanel } from '@renderer/components/connections/BrowserConnectionsPanel';

interface AppCatalogItem {
  id: string;
  name: string;
  description: string;
  category: 'AI' | 'Discovery' | 'Social' | 'Coming soon';
  status: 'ready' | 'coming_soon';
  icon: React.ComponentType<{ className?: string }>;
  iconColor: string;
  actionRoute?: 'ai-engines' | 'discover' | 'audits' | 'social-accounts';
}

const APPS_CATALOG: AppCatalogItem[] = [
  {
    id: 'freellmapi',
    name: 'FreeLLMAPI',
    description: 'Use free AI models across providers with one local gateway.',
    category: 'AI',
    status: 'ready',
    icon: Sparkles,
    iconColor: 'text-emerald-400',
    actionRoute: 'ai-engines',
  },
  {
    id: 'ollama',
    name: 'Ollama Local AI',
    description: 'Run private AI models directly on your computer for free.',
    category: 'AI',
    status: 'ready',
    icon: Server,
    iconColor: 'text-blue-400',
    actionRoute: 'ai-engines',
  },
  {
    id: 'csv-import',
    name: 'CSV Business Import',
    description: 'Upload spreadsheets of local businesses with automatic deduplication.',
    category: 'Discovery',
    status: 'ready',
    icon: FileSpreadsheet,
    iconColor: 'text-emerald-400',
    actionRoute: 'discover',
  },
  {
    id: 'website-checker',
    name: 'Website Health Checker',
    description: 'Check mobile readiness, HTTPS, broken links, and booking tools.',
    category: 'Discovery',
    status: 'ready',
    icon: Globe,
    iconColor: 'text-blue-400',
    actionRoute: 'audits',
  },
  {
    id: 'instagram-tiktok',
    name: 'Instagram & TikTok',
    description: 'Prepare genuine comments for review and connect official accounts.',
    category: 'Social',
    status: 'ready',
    icon: Share2,
    iconColor: 'text-pink-400',
    actionRoute: 'social-accounts',
  },
  {
    id: 'places-api',
    name: 'Local Business Directory Feeds',
    description: 'Official business directory search for USA, UK, and Australia.',
    category: 'Coming soon',
    status: 'coming_soon',
    icon: MapPin,
    iconColor: 'text-amber-400',
  },
  {
    id: 'content-calendar',
    name: 'Content Calendar',
    description: 'Plan and schedule approved posts across your own social profiles.',
    category: 'Coming soon',
    status: 'coming_soon',
    icon: Calendar,
    iconColor: 'text-purple-400',
  },
];

const CATEGORIES = ['All', 'AI', 'Discovery', 'Social', 'Coming soon'] as const;

export function AppsDirectoryPanel({ onNavigate }: { onNavigate?: () => void }) {
  const { setRoute } = useUIStore();
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState<(typeof CATEGORIES)[number]>('All');

  const filtered = APPS_CATALOG.filter((app) => {
    if (category !== 'All' && app.category !== category) return false;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      return (
        app.name.toLowerCase().includes(q) || app.description.toLowerCase().includes(q)
      );
    }
    return true;
  });

  return (
    <div className="space-y-5">
      {/* Search bar inspired by MausBot Apps modal (Screenshots 3-5) */}
      <div className="relative">
        <Search className="pointer-events-none absolute left-3.5 top-3 h-4 w-4 text-[var(--text-muted)]" />
        <Input
          className="pl-10"
          placeholder="Search apps and tools..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>

      {/* Category Filter Pills */}
      <div className="flex flex-wrap gap-2">
        {CATEGORIES.map((cat) => {
          const active = category === cat;
          return (
            <button
              key={cat}
              type="button"
              onClick={() => setCategory(cat)}
              className={cn(
                'rounded-full px-3.5 py-1.5 text-[13px] font-medium transition-colors cursor-pointer',
                active
                  ? 'bg-[var(--text-primary)] text-[var(--bg-canvas)]'
                  : 'bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:bg-[var(--bg-pill-hover)] hover:text-[var(--text-primary)]'
              )}
            >
              {cat}
            </button>
          );
        })}
      </div>

      {/* Featured Managed Social Integration: Zernio */}
      {(category === 'All' || category === 'Social') &&
        (!search.trim() ||
          'zernio instagram tiktok social oauth'.includes(search.trim().toLowerCase())) && (
          <ZernioPanel />
        )}

      {/* Browser Account Connections (Headed Official Login + Isolated Profiles) */}
      {(category === 'All' || category === 'Social') &&
        (!search.trim() ||
          'browser instagram tiktok login session profile'.includes(search.trim().toLowerCase())) && (
          <BrowserConnectionsPanel />
        )}

      {/* Discovery Search Providers: Exa Lite & Tavily Basic */}
      {(category === 'All' || category === 'Discovery') &&
        (!search.trim() ||
          'exa tavily discovery search api instagram tiktok'.includes(search.trim().toLowerCase())) && (
          <DiscoveryProvidersPanel />
        )}

      {/* Clean 2-Column App Grid */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {filtered.map((app) => {
          const Icon = app.icon;
          return (
            <div
              key={app.id}
              className="flex items-center justify-between gap-3.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 transition-colors hover:border-[var(--border-strong)]"
            >
              <div className="flex min-w-0 items-center gap-3.5">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)]">
                  <Icon className={cn('h-5 w-5', app.iconColor)} />
                </div>
                <div className="min-w-0">
                  <div className="text-[14.5px] font-medium text-[var(--text-primary)] truncate">
                    {app.name}
                  </div>
                  <p className="mt-0.5 text-[13px] text-[var(--text-secondary)] line-clamp-2">
                    {app.description}
                  </p>
                </div>
              </div>

              {app.status === 'ready' && app.actionRoute ? (
                <Button
                  size="sm"
                  variant="pill"
                  className="shrink-0"
                  onClick={() => {
                    setRoute(app.actionRoute!);
                    onNavigate?.();
                  }}
                >
                  Open
                </Button>
              ) : (
                <span className="shrink-0 rounded-full bg-[var(--bg-elevated)] px-3 py-1 text-[12px] text-[var(--text-muted)]">
                  Soon
                </span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
