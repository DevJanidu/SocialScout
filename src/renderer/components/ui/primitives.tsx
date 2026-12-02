import React from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import * as SwitchPrimitive from '@radix-ui/react-switch';
import { cva, type VariantProps } from 'class-variance-authority';
import { ChevronDown, ChevronRight, X } from 'lucide-react';
import { cn } from '@renderer/lib/utils';

const buttonVariants = cva(
  'inline-flex items-center justify-center gap-2 font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60 disabled:pointer-events-none disabled:opacity-45 cursor-pointer select-none',
  {
    variants: {
      variant: {
        default: 'bg-[var(--accent)] text-white hover:bg-[var(--accent-hover)] rounded-[8px]',
        pill: 'bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] rounded-[8px] border border-[var(--border-subtle)]',
        secondary:
          'bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] rounded-[8px] border border-[var(--border-subtle)]',
        ghost:
          'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] rounded-[8px]',
        danger: 'bg-[var(--danger)] text-white hover:opacity-90 rounded-[8px]',
        dangerOutline:
          'bg-transparent text-[var(--danger)] border border-[var(--border-subtle)] hover:border-[var(--danger)]/50 hover:bg-[var(--danger-soft)] rounded-[8px]',
      },
      size: {
        xs: 'h-[32px] px-3 text-[13.5px]',
        sm: 'h-[34px] px-3.5 text-[14px]',
        md: 'h-[38px] px-4 text-[14.5px]',
        lg: 'h-[42px] px-4.5 text-[14.5px]',
        icon: 'h-[36px] w-[36px] p-0',
      },
    },
    defaultVariants: {
      variant: 'secondary',
      size: 'md',
    },
  }
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, ...props }, ref) => (
    <button ref={ref} className={cn(buttonVariants({ variant, size }), className)} {...props} />
  )
);
Button.displayName = 'Button';

export type PageContainerSize =
  | 'wide'
  | 'leads'
  | 'automations'
  | 'comfortable'
  | 'settings';

const PAGE_MAX_WIDTH: Record<PageContainerSize, string> = {
  wide: 'max-w-[1440px]',
  leads: 'max-w-[1600px]',
  automations: 'max-w-[1280px]',
  comfortable: 'max-w-[1100px]',
  settings: 'max-w-[1000px]',
};

export function PageContainer({
  size = 'wide',
  className,
  children,
}: {
  size?: PageContainerSize;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={cn('mx-auto w-full space-y-7 animate-page', PAGE_MAX_WIDTH[size], className)}>
      {children}
    </div>
  );
}

export function Card({
  className,
  children,
}: {
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div
      style={{ boxShadow: 'var(--card-shadow)' }}
      className={cn(
        'rounded-[12px] border border-[var(--border-subtle)] bg-[var(--bg-card)] transition-colors duration-150',
        className
      )}
    >
      {children}
    </div>
  );
}

export function GroupedList({
  className,
  children,
}: {
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div
      style={{ boxShadow: 'var(--card-shadow)' }}
      className={cn(
        'overflow-hidden rounded-[12px] border border-[var(--border-subtle)] bg-[var(--bg-card)] divide-y divide-[var(--border-subtle)]',
        className
      )}
    >
      {children}
    </div>
  );
}

export function CardHeader({
  title,
  description,
  actions,
  className,
}: {
  title: string;
  description?: string;
  actions?: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'flex items-center justify-between gap-4 border-b border-[var(--border-subtle)] px-5 py-3.5',
        className
      )}
    >
      <div className="min-w-0">
        <h3 className="text-[15.5px] font-semibold text-[var(--text-primary)] truncate">{title}</h3>
        {description && (
          <p className="mt-0.5 text-[13.5px] text-[var(--text-secondary)] truncate">{description}</p>
        )}
      </div>
      {actions && <div className="flex items-center gap-2 shrink-0">{actions}</div>}
    </div>
  );
}

export function StatusIndicator({
  tone,
  label,
  className,
}: {
  tone: BadgeTone;
  label: string;
  className?: string;
}) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-2 text-[14px] font-normal text-[var(--text-secondary)] whitespace-nowrap',
        className
      )}
    >
      <StatusDot tone={tone} />
      <span>{label}</span>
    </span>
  );
}

export type BadgeTone = 'neutral' | 'success' | 'warning' | 'danger' | 'info';

const BADGE_CLASSES: Record<BadgeTone, string> = {
  neutral: 'bg-[var(--bg-elevated)] text-[var(--text-secondary)] border-[var(--border-subtle)]',
  success: 'bg-[var(--success-soft)] text-[var(--success)] border-emerald-500/20',
  warning: 'bg-[var(--warning-soft)] text-[var(--warning)] border-amber-500/20',
  danger: 'bg-[var(--danger-soft)] text-[var(--danger)] border-red-500/20',
  info: 'bg-[var(--accent-soft)] text-[var(--accent)] border-blue-500/20',
};

export function Badge({
  children,
  tone = 'neutral',
  className,
}: {
  children: React.ReactNode;
  tone?: BadgeTone;
  className?: string;
}) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[12.5px] font-medium border whitespace-nowrap',
        BADGE_CLASSES[tone],
        className
      )}
    >
      {children}
    </span>
  );
}

export function StatusDot({
  tone,
  pulse = false,
  className,
}: {
  tone: BadgeTone;
  pulse?: boolean;
  className?: string;
}) {
  const color: Record<BadgeTone, string> = {
    neutral: 'bg-[var(--text-muted)]',
    success: 'bg-[var(--success)]',
    warning: 'bg-[var(--warning)]',
    danger: 'bg-[var(--danger)]',
    info: 'bg-[var(--accent)]',
  };
  return (
    <span
      className={cn(
        'inline-block h-2 w-2 rounded-full shrink-0',
        color[tone],
        pulse && 'animate-pulse',
        className
      )}
    />
  );
}

export function Input({
  className,
  ...props
}: React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      className={cn(
        'h-[38px] w-full rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3.5 text-[14px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] transition-colors duration-150 focus:border-[var(--accent)] focus:outline-none',
        className
      )}
      {...props}
    />
  );
}

export interface TextareaProps extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {
  autoResize?: boolean;
}

export const Textarea = React.forwardRef<HTMLTextAreaElement, TextareaProps>(
  ({ className, autoResize = true, onInput, style, ...props }, forwardedRef) => {
    const innerRef = React.useRef<HTMLTextAreaElement | null>(null);

    const setRef = React.useCallback(
      (node: HTMLTextAreaElement | null) => {
        innerRef.current = node;
        if (typeof forwardedRef === 'function') {
          forwardedRef(node);
        } else if (forwardedRef) {
          forwardedRef.current = node;
        }
      },
      [forwardedRef]
    );

    const resize = React.useCallback(() => {
      const el = innerRef.current;
      if (!el || !autoResize) return;

      const computed = window.getComputedStyle(el);
      const borderY =
        (parseFloat(computed.borderTopWidth) || 0) +
        (parseFloat(computed.borderBottomWidth) || 0);
      const maxHeight =
        computed.maxHeight && computed.maxHeight !== 'none'
          ? parseFloat(computed.maxHeight)
          : Number.POSITIVE_INFINITY;

      el.style.height = 'auto';
      const contentHeight = el.scrollHeight + borderY;
      if (contentHeight > maxHeight) {
        el.style.height = `${maxHeight}px`;
        el.style.overflowY = 'auto';
      } else {
        el.style.height = `${contentHeight}px`;
        el.style.overflowY = 'hidden';
      }
    }, [autoResize]);

    React.useLayoutEffect(() => {
      resize();
    }, [resize, props.value, props.defaultValue, props.rows]);

    React.useEffect(() => {
      const el = innerRef.current;
      if (!el || !autoResize || typeof ResizeObserver === 'undefined') return;

      let lastWidth = el.clientWidth;
      const observer = new ResizeObserver(() => {
        if (el.clientWidth !== lastWidth) {
          lastWidth = el.clientWidth;
          resize();
        }
      });
      observer.observe(el);
      return () => observer.disconnect();
    }, [autoResize, resize]);

    return (
      <textarea
        ref={setRef}
        style={style}
        onInput={(e) => {
          resize();
          onInput?.(e);
        }}
        className={cn(
          'block w-full rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3.5 py-2.5 text-[14px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] transition-colors duration-150 focus:border-[var(--accent)] focus:outline-none',
          autoResize && 'resize-none overflow-hidden',
          className
        )}
        {...props}
      />
    );
  }
);
Textarea.displayName = 'Textarea';

export function Select({
  className,
  children,
  ...props
}: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <div className={cn('relative inline-flex max-w-full min-w-0 items-center', className?.includes('w-full') && 'w-full')}>
      <select
        className={cn(
          'h-[38px] max-w-full min-w-0 truncate appearance-none rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-input)] pl-3 pr-9 text-[14px] text-[var(--text-primary)] transition-colors duration-150 hover:border-[var(--border-strong)] focus:border-[var(--accent)] focus:outline-none cursor-pointer',
          className
        )}
        {...props}
      >
        {children}
      </select>
      <ChevronDown className="pointer-events-none absolute right-2.5 h-4 w-4 text-[var(--text-muted)]" />
    </div>
  );
}

export function Switch({
  checked,
  onCheckedChange,
  disabled,
}: {
  checked: boolean;
  onCheckedChange: (val: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <SwitchPrimitive.Root
      checked={checked}
      onCheckedChange={onCheckedChange}
      disabled={disabled}
      className={cn(
        'relative inline-flex h-6 w-10.5 shrink-0 cursor-pointer items-center rounded-full border border-transparent transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60 disabled:opacity-45',
        checked ? 'bg-[var(--accent)]' : 'bg-[#343438]'
      )}
    >
      <SwitchPrimitive.Thumb
        className={cn(
          'pointer-events-none block h-4.5 w-4.5 rounded-full bg-white shadow-sm transition-transform duration-150',
          checked ? 'translate-x-5' : 'translate-x-0.5'
        )}
      />
    </SwitchPrimitive.Root>
  );
}

export function Collapsible({
  label,
  defaultOpen = false,
  children,
  className,
}: {
  label: string;
  defaultOpen?: boolean;
  children: React.ReactNode;
  className?: string;
}) {
  const [open, setOpen] = React.useState(defaultOpen);
  return (
    <div className={className}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-1.5 text-[13.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
      >
        {open ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
        <span>{label}</span>
      </button>
      {open && <div className="mt-3 animate-expand">{children}</div>}
    </div>
  );
}

export function Modal({
  open,
  onOpenChange,
  title,
  description,
  children,
  wide,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  children: React.ReactNode;
  wide?: boolean;
}) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="animate-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 sm:p-6 backdrop-blur-[3px]">
          <DialogPrimitive.Content
            className={cn(
              'animate-modal-content relative z-50 w-[94vw] rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-surface)] shadow-2xl focus:outline-none max-h-[88vh] flex flex-col',
              wide ? 'max-w-4xl' : 'max-w-3xl'
            )}
          >
            <div className="flex items-start justify-between gap-4 border-b border-[var(--border-subtle)] px-6 py-4.5">
              <div>
                <DialogPrimitive.Title className="text-[18px] font-semibold text-[var(--text-primary)]">
                  {title}
                </DialogPrimitive.Title>
                {description && (
                  <DialogPrimitive.Description className="mt-1 text-[13.5px] text-[var(--text-secondary)]">
                    {description}
                  </DialogPrimitive.Description>
                )}
              </div>
              <DialogPrimitive.Close asChild>
                <button
                  className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                  aria-label="Close"
                >
                  <X className="h-4.5 w-4.5" />
                </button>
              </DialogPrimitive.Close>
            </div>
            <div className="overflow-y-auto px-6 py-5">{children}</div>
          </DialogPrimitive.Content>
        </DialogPrimitive.Overlay>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

export function PageHeader({
  title,
  subtitle,
  actions,
}: {
  title: string;
  subtitle?: string;
  actions?: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0">
        <h1 className="text-[28px] font-semibold leading-[1.28] tracking-[-0.015em] text-[var(--text-primary)]">
          {title}
        </h1>
        {subtitle && (
          <p className="mt-1.5 max-w-2xl text-[15px] leading-[1.55] text-[var(--text-secondary)]">
            {subtitle}
          </p>
        )}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2.5 shrink-0">{actions}</div>}
    </div>
  );
}

export function StatCard({
  label,
  value,
  sublabel,
  icon: Icon,
  tone = 'neutral',
  onClick,
}: {
  label: string;
  value: string | number;
  sublabel?: string;
  icon: React.ComponentType<{ className?: string }>;
  tone?: BadgeTone;
  onClick?: () => void;
}) {
  const iconTone: Record<BadgeTone, string> = {
    neutral: 'text-[var(--text-muted)]',
    success: 'text-[var(--success)]',
    warning: 'text-[var(--warning)]',
    danger: 'text-[var(--danger)]',
    info: 'text-[var(--accent)]',
  };

  const Comp = onClick ? 'button' : 'div';
  return (
    <Comp
      type={onClick ? 'button' : undefined}
      onClick={onClick}
      style={{ boxShadow: 'var(--card-shadow)' }}
      className={cn(
        'flex min-h-[112px] flex-col justify-between rounded-[12px] border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 text-left transition-colors duration-150',
        onClick && 'cursor-pointer hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]/45'
      )}
    >
      <div className="flex items-center justify-between gap-3">
        <span className="text-[14.5px] font-medium text-[var(--text-secondary)] leading-snug">
          {label}
        </span>
        <Icon className={cn('h-5 w-5 shrink-0', iconTone[tone])} />
      </div>
      <div className="mt-3">
        <div className="text-[32px] font-semibold leading-none tracking-tight text-[var(--text-primary)] tabular-nums">
          {value}
        </div>
        {sublabel && (
          <div className="mt-1.5 text-[13px] text-[var(--text-muted)] truncate">{sublabel}</div>
        )}
      </div>
    </Comp>
  );
}

export function SectionTitle({
  title,
  action,
  className,
}: {
  title: string;
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('mb-3 flex items-center justify-between gap-3', className)}>
      <h2 className="text-[19px] font-semibold leading-[1.35] tracking-[-0.01em] text-[var(--text-primary)]">
        {title}
      </h2>
      {action}
    </div>
  );
}

export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
}: {
  icon: React.ComponentType<{ className?: string }>;
  title: string;
  description: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] px-8 py-14 text-center">
      <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--bg-elevated)] text-[var(--text-secondary)]">
        <Icon className="h-6 w-6" />
      </div>
      <h3 className="text-[17px] font-semibold text-[var(--text-primary)]">{title}</h3>
      <p className="mt-1.5 max-w-md text-[14px] text-[var(--text-secondary)]">{description}</p>
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={cn('animate-pulse rounded-lg bg-[var(--bg-elevated)]', className)} />;
}
