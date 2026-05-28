'use client';

import { Clock3, JapaneseYen, Trash2, ShieldOff } from 'lucide-react';
import type { Task } from '@/lib/api';
import { cn, formatDate, formatYen } from '@/lib/utils';
import { Avatar } from '@/components/avatar';

export function TaskCard({
  task,
  active,
  onSelect,
  onDelete,
  onBlockClient,
}: {
  task: Task;
  active?: boolean;
  onSelect: (t: Task) => void;
  onDelete: (t: Task) => void;
  /** Add this task's client to the block list. */
  onBlockClient?: (t: Task) => void;
}) {
  function handleDelete(e: React.MouseEvent) {
    e.stopPropagation();
    onDelete(task);
  }
  function handleBlock(e: React.MouseEvent) {
    e.stopPropagation();
    if (!task.client_name) return;
    if (!confirm(`Block "${task.client_name}"? Their tasks will be hidden everywhere.`)) return;
    onBlockClient?.(task);
  }

  return (
    <article
      role="button"
      tabIndex={0}
      onClick={() => onSelect(task)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelect(task);
        }
      }}
      className={cn(
        'task-card group relative cursor-pointer rounded-lg border bg-background p-4 shadow-card transition-colors',
        'hover:border-primary/40',
        active ? 'border-primary ring-1 ring-primary/30' : 'border-border',
      )}
    >
      {task.is_new && (
        <span className="absolute left-0 top-3 -translate-x-2 rounded-r-md bg-success px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white shadow-sm">
          新着
        </span>
      )}

      <div className="task-card-delete absolute right-3 top-3 flex gap-1">
        {onBlockClient && task.client_name && (
          <button
            type="button"
            onClick={handleBlock}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-border bg-background text-mutedfg hover:bg-amber-500 hover:text-white hover:border-amber-500"
            aria-label="Block this client"
            title={`Block ${task.client_name} (hides all their tasks)`}
          >
            <ShieldOff className="h-3.5 w-3.5" />
          </button>
        )}
        <button
          type="button"
          onClick={handleDelete}
          className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-border bg-background text-mutedfg hover:bg-danger hover:text-white hover:border-danger"
          aria-label="Delete task"
          title="Delete from dashboard and database"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </div>

      <h3 className="pr-9 text-[15px] font-semibold leading-snug text-foreground">
        {task.title}
      </h3>

      {task.description && (
        <p className="mt-2 line-clamp-3 text-xs leading-5 text-mutedfg whitespace-pre-wrap">
          {task.description}
        </p>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-3 text-xs text-mutedfg">
        <Avatar name={task.client_name} src={task.client_avatar_url} size={28} />
        <span className="font-medium text-foreground/80">{task.client_name ?? '—'}</span>
        <span className="text-mutedfg/70">·</span>
        <span>{formatDate(task.posted_at)}</span>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
        <PaymentTypeBadge type={task.payment_type} />
        <span className="inline-flex items-center gap-1 rounded-md bg-muted px-2 py-1 font-semibold text-foreground">
          <JapaneseYen className="h-3.5 w-3.5" />
          {task.price != null ? formatYen(task.price) : (task.budget_text ?? '—')}
        </span>
        {task.application_count != null && (
          <span className="text-mutedfg">応募 {task.application_count}</span>
        )}
        {task.deadline_days != null && (
          <span className="inline-flex items-center gap-1 text-mutedfg">
            <Clock3 className="h-3.5 w-3.5" />
            あと {task.deadline_days} 日
          </span>
        )}
      </div>
    </article>
  );
}

function PaymentTypeBadge({ type }: { type?: string | null }) {
  if (type === 'hourly') {
    return (
      <span className="inline-flex items-center rounded-md bg-amber-100 px-2 py-1 text-[11px] font-medium text-amber-800">
        時間単価
      </span>
    );
  }
  if (type === 'fixed_price') {
    return (
      <span className="inline-flex items-center rounded-md bg-emerald-100 px-2 py-1 text-[11px] font-medium text-emerald-800">
        固定報酬
      </span>
    );
  }
  return (
    <span className="inline-flex items-center rounded-md bg-muted px-2 py-1 text-[11px] font-medium text-mutedfg">
      —
    </span>
  );
}
