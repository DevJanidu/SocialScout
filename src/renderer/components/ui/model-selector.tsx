import { useEffect, useMemo, useRef, useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { Check, ChevronDown, Search } from 'lucide-react';
import type { AIModelDTO } from '@shared/types';
import { cn } from '@renderer/lib/utils';
import { ProviderGlyph } from './brand-icons';

type ModelFamily =
  | 'Automatic Routing'
  | 'GPT'
  | 'Claude'
  | 'Gemini'
  | 'Orchestrator'
  | 'Open Models'
  | 'Other';

const FAMILY_ORDER: ModelFamily[] = [
  'Automatic Routing',
  'GPT',
  'Claude',
  'Gemini',
  'Orchestrator',
  'Open Models',
  'Other',
];

function detectModelFamily(model: AIModelDTO): ModelFamily {
  const s = `${model.modelId} ${model.displayName}`.toLowerCase();
  if (model.modelId === 'auto' || model.modelId.startsWith('auto:')) return 'Automatic Routing';
  if (s.includes('orchestrator') || s.includes('router')) return 'Orchestrator';
  if (s.includes('claude')) return 'Claude';
  if (s.includes('gemini') || s.includes('gemma') || s.includes('antigravity')) return 'Gemini';
  if (s.includes('gpt') || s.includes('codex') || /\bo[134]-?/.test(s)) return 'GPT';
  if (
    s.includes('llama') ||
    s.includes('qwen') ||
    s.includes('mistral') ||
    s.includes('deepseek')
  ) {
    return 'Open Models';
  }
  return 'Other';
}

const REASONING_SUFFIX_RE =
  /\s*(?:\((low|medium|high|xhigh|max|ultra)\)|[-_](low|medium|high|xhigh|max|ultra))$/i;

function formatEffortShort(effort: string): string {
  const e = effort.toLowerCase();
  if (e === 'medium') return 'Medium';
  if (e === 'xhigh') return 'XHigh';
  return e.charAt(0).toUpperCase() + e.slice(1);
}

interface GroupedModelEntry {
  key: string;
  baseName: string;
  family: ModelFamily;
  primaryModel: AIModelDTO;
  variants: Array<{
    label: string;
    modelId: string;
    description?: string | null;
  }>;
}

function buildGroupedModels(models: AIModelDTO[]): GroupedModelEntry[] {
  const byBase = new Map<string, GroupedModelEntry>();

  for (const m of models) {
    const family = detectModelFamily(m);
    const idMatch = m.modelId.match(REASONING_SUFFIX_RE);
    const nameMatch = m.displayName.match(REASONING_SUFFIX_RE);
    const suffixEffort =
      idMatch?.[1] || idMatch?.[2] || nameMatch?.[1] || nameMatch?.[2] || null;

    const baseName = m.displayName.replace(REASONING_SUFFIX_RE, '').trim() || m.displayName;
    const baseKey = `${family}:${baseName.toLowerCase()}`;

    const existing = byBase.get(baseKey);
    if (existing) {
      if (suffixEffort) {
        existing.variants.push({
          label: formatEffortShort(suffixEffort),
          modelId: m.modelId,
          description: m.description,
        });
      }
      continue;
    }

    const variants: GroupedModelEntry['variants'] = [];
    if (suffixEffort) {
      variants.push({
        label: formatEffortShort(suffixEffort),
        modelId: m.modelId,
        description: m.description,
      });
    } else if (m.supportedReasoningEfforts && m.supportedReasoningEfforts.length > 0) {
      for (const eff of m.supportedReasoningEfforts) {
        variants.push({
          label: formatEffortShort(eff.reasoningEffort),
          modelId: m.modelId,
          description: eff.description,
        });
      }
    }

    byBase.set(baseKey, {
      key: baseKey,
      baseName,
      family,
      primaryModel: m,
      variants,
    });
  }

  return Array.from(byBase.values());
}

export interface ModelSelectorPopoverProps {
  models: AIModelDTO[];
  value: string;
  onChange: (modelId: string) => void;
  providerType?: string;
  disabled?: boolean;
  placeholder?: string;
  className?: string;
}

export function ModelSelectorPopover({
  models,
  value,
  onChange,
  providerType,
  disabled = false,
  placeholder = 'Select a model',
  className,
}: ModelSelectorPopoverProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const searchRef = useRef<HTMLInputElement>(null);

  const selectedModel = useMemo(
    () => models.find((m) => m.modelId === value) ?? models[0] ?? null,
    [models, value]
  );

  const grouped = useMemo(() => buildGroupedModels(models), [models]);

  const filteredGroups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const matching = q
      ? grouped.filter(
          (g) =>
            g.baseName.toLowerCase().includes(q) ||
            g.primaryModel.modelId.toLowerCase().includes(q) ||
            g.family.toLowerCase().includes(q) ||
            g.variants.some((v) => v.modelId.toLowerCase().includes(q))
        )
      : grouped;

    const sections: Array<{ family: ModelFamily; items: GroupedModelEntry[] }> = [];
    for (const family of FAMILY_ORDER) {
      const items = matching.filter((g) => g.family === family);
      if (items.length > 0) {
        sections.push({ family, items });
      }
    }
    return sections;
  }, [grouped, query]);

  const flatSelectable = useMemo(
    () =>
      filteredGroups.flatMap((s) =>
        s.items.map((item) => ({
          key: item.key,
          modelId:
            item.variants.find((v) => v.modelId === value)?.modelId ?? item.primaryModel.modelId,
        }))
      ),
    [filteredGroups, value]
  );

  useEffect(() => {
    setActiveIndex(0);
  }, [query, open]);

  useEffect(() => {
    if (open) {
      const timer = setTimeout(() => searchRef.current?.focus(), 20);
      return () => clearTimeout(timer);
    }
    setQuery('');
    return undefined;
  }, [open]);

  const handleSelect = (modelId: string) => {
    onChange(modelId);
    setOpen(false);
  };

  return (
    <Popover.Root open={open} onOpenChange={(next) => !disabled && setOpen(next)}>
      <Popover.Trigger asChild>
        <button
          type="button"
          disabled={disabled}
          aria-haspopup="listbox"
          aria-expanded={open}
          className={cn(
            'flex h-9 items-center justify-between gap-2.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] px-3 text-[14px] text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] focus:outline-none focus-visible:border-[var(--accent)] disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer',
            className
          )}
        >
          <span className="flex items-center gap-2.5 min-w-0">
            <ProviderGlyph
              provider={providerType}
              modelId={selectedModel?.modelId}
              className="h-4 w-4 shrink-0"
            />
            <span className="truncate font-medium">
              {selectedModel?.displayName || placeholder}
            </span>
          </span>
          <ChevronDown
            className={cn(
              'h-4 w-4 shrink-0 text-[var(--text-muted)] transition-transform duration-150',
              open && 'rotate-180'
            )}
          />
        </button>
      </Popover.Trigger>

      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={6}
          collisionPadding={12}
          avoidCollisions
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setActiveIndex((prev) =>
                flatSelectable.length === 0 ? 0 : (prev + 1) % flatSelectable.length
              );
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setActiveIndex((prev) =>
                flatSelectable.length === 0
                  ? 0
                  : (prev - 1 + flatSelectable.length) % flatSelectable.length
              );
            } else if (e.key === 'Enter' && flatSelectable[activeIndex]) {
              e.preventDefault();
              handleSelect(flatSelectable[activeIndex].modelId);
            }
          }}
          className="z-[90] w-[min(360px,calc(100vw-24px))] rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-2xl outline-none transition-all duration-150 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95"
        >
          {/* Search input */}
          <div className="flex items-center gap-2 border-b border-[var(--border-subtle)] px-3 py-2.5">
            <Search className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
            <input
              ref={searchRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search models..."
              className="w-full bg-transparent text-[14px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
            />
          </div>

          {/* Scrollable grouped list */}
          <div className="max-h-[320px] overflow-y-auto p-1.5 space-y-2" role="listbox">
            {filteredGroups.length === 0 ? (
              <div className="px-3 py-6 text-center text-[13.5px] text-[var(--text-muted)]">
                No matching models found.
              </div>
            ) : (
              filteredGroups.map((section) => (
                <div key={section.family} className="space-y-1">
                  <div className="px-2.5 pt-1 text-[11.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                    {section.family}
                  </div>
                  {section.items.map((item) => {
                    const flatIdx = flatSelectable.findIndex((f) => f.key === item.key);
                    const isActiveKeyboard = flatIdx === activeIndex;
                    const isSelectedRow =
                      item.primaryModel.modelId === value ||
                      item.variants.some((v) => v.modelId === value);

                    const hasMultipleVariantModels =
                      new Set(item.variants.map((v) => v.modelId)).size > 1;

                    return (
                      <div
                        key={item.key}
                        className={cn(
                          'rounded-lg px-2.5 py-2 transition-colors',
                          isActiveKeyboard || isSelectedRow
                            ? 'bg-[var(--bg-hover)]'
                            : 'hover:bg-[var(--bg-hover)]/70'
                        )}
                      >
                        <button
                          type="button"
                          role="option"
                          aria-selected={isSelectedRow}
                          onClick={() => handleSelect(item.primaryModel.modelId)}
                          className="flex w-full items-center justify-between gap-2.5 text-left cursor-pointer"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <ProviderGlyph
                              provider={providerType}
                              modelId={item.primaryModel.modelId}
                              className="h-4.5 w-4.5 shrink-0"
                            />
                            <div className="min-w-0">
                              <div className="text-[14px] font-medium text-[var(--text-primary)] truncate">
                                {item.baseName}
                              </div>
                              {item.primaryModel.description && (
                                <div className="text-[12px] text-[var(--text-muted)] truncate">
                                  {item.primaryModel.description}
                                </div>
                              )}
                            </div>
                          </div>
                          {isSelectedRow && (
                            <Check className="h-4 w-4 shrink-0 text-emerald-400" />
                          )}
                        </button>

                        {/* Compact reasoning level pills when supported */}
                        {item.variants.length > 0 && (
                          <div className="mt-2 flex flex-wrap gap-1.5 pl-7">
                            {item.variants.map((variant, vIdx) => {
                              const isVariantSelected = hasMultipleVariantModels
                                ? variant.modelId === value
                                : isSelectedRow &&
                                  (item.primaryModel.defaultReasoningEffort
                                    ? variant.label.toLowerCase() ===
                                      item.primaryModel.defaultReasoningEffort.toLowerCase()
                                    : vIdx === 0);
                              return (
                                <button
                                  key={`${item.key}:${variant.label}:${variant.modelId}`}
                                  type="button"
                                  title={variant.description || variant.label}
                                  onClick={() => handleSelect(variant.modelId)}
                                  className={cn(
                                    'rounded-md border px-2 py-0.5 text-[11.5px] font-medium transition-colors cursor-pointer',
                                    isVariantSelected
                                      ? 'border-[var(--accent)]/60 bg-[var(--accent)]/15 text-[var(--text-primary)]'
                                      : 'border-[var(--border-subtle)] bg-[var(--bg-surface-2)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                                  )}
                                >
                                  {variant.label}
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              ))
            )}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
