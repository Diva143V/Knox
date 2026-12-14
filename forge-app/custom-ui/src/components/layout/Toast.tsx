import React from 'react';
import { AlertCircle, AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';
import type { ToastVariant } from './shellState';

export interface ToastProps {
  message: string;
  variant?: ToastVariant;
  onDismiss: () => void;
}

const VARIANT_CONFIG: Record<
  ToastVariant,
  { icon: React.ReactNode; border: string; role: 'status' | 'alert' }
> = {
  success: {
    icon: <CheckCircle2 className="size-4 shrink-0 text-[var(--success)]" aria-hidden />,
    border: 'border-[var(--border)]',
    role: 'status',
  },
  error: {
    icon: <AlertCircle className="size-4 shrink-0 text-[var(--danger)]" aria-hidden />,
    border: 'border-[#e5566f]/40',
    role: 'alert',
  },
  warning: {
    icon: <AlertTriangle className="size-4 shrink-0 text-[var(--warning)]" aria-hidden />,
    border: 'border-[#d9a441]/40',
    role: 'status',
  },
  info: {
    icon: <Info className="size-4 shrink-0 text-[var(--plan)]" aria-hidden />,
    border: 'border-[var(--border)]',
    role: 'status',
  },
};

export const Toast: React.FC<ToastProps> = ({
  message,
  variant = 'success',
  onDismiss,
}) => {
  const cfg = VARIANT_CONFIG[variant];
  return (
    <div
      role={cfg.role}
      aria-live={variant === 'error' ? 'assertive' : 'polite'}
      className={`fixed top-13 right-3 z-50 flex max-w-sm items-center gap-2.5 rounded-lg border bg-[var(--card)] px-3.5 py-2.5 text-xs font-medium shadow-md ${cfg.border}`}
    >
      {cfg.icon}
      <span className="min-w-0 flex-1 leading-snug text-[var(--foreground)]">{message}</span>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Dismiss notification"
        className="cursor-pointer rounded-sm p-1 text-[var(--muted-foreground)] hover:bg-[var(--muted)] hover:text-[var(--foreground)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
      >
        <X className="size-3.5" />
      </button>
    </div>
  );
};
