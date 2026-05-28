'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCcw } from 'lucide-react';

import { api, type Task } from '@/lib/api';
import { CATEGORIES, type CategorySlug } from '@/lib/utils';
import { CategoryTabs } from '@/components/category-tabs';
import { TaskCard } from '@/components/task-card';
import { TaskModal } from '@/components/task-modal';
import { AutoBidList } from '@/components/auto-bid-list';
import { AutoBidDetailModal } from '@/components/auto-bid-detail-modal';
import { Button } from '@/components/ui/button';
import { usePlatform } from '@/lib/platform-context';

const POLL_MS = 60_000;
const PAGE_SIZE = 10;

const CRON_CATEGORIES: ReadonlySet<string> = new Set([
  'system', 'ai', 'homepage', 'ec', 'mobile',
]);

export default function HomePage() {
  const { platformId, platform } = usePlatform();

  const defaultTab = platform.tabs[0]?.slug ?? 'system';
  const [category, setCategory] = useState<string>(defaultTab);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [modalTask, setModalTask] = useState<Task | null>(null);
  const [selectedBidId, setSelectedBidId] = useState<string | null>(null);
  const [bidRefreshKey, setBidRefreshKey] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);

  const inflight = useRef(false);

  // Reset category when platform changes
  useEffect(() => {
    const newDefault = platform.tabs[0]?.slug ?? 'system';
    setCategory(newDefault);
    setTasks([]);
    setError(null);
    setLastUpdated(null);
  }, [platformId]);

  const refresh = useCallback(
    async (cat: string, opts: { trigger?: boolean } = {}) => {
      if (inflight.current) return;
      inflight.current = true;
      setError(null);
      setRefreshing(true);
      try {
        if (opts.trigger && platformId === 'crowdworks') {
          try { await api.runScraper(cat, platformId); } catch (e) {
            const msg = (e as Error).message;
            if (!/schema cache|public\.tasks/i.test(msg)) setError(msg);
          }
        }
        const res = await api.tasks({ category: cat, limit: PAGE_SIZE, platform: platformId });
        setTasks(res.data);
        setLastUpdated(new Date());
      } catch (err) {
        setError((err as Error).message);
      } finally {
        setRefreshing(false);
        inflight.current = false;
      }
    },
    [platformId],
  );

  useEffect(() => {
    const isCronCat = platformId === 'crowdworks' && CRON_CATEGORIES.has(category);
    refresh(category, { trigger: !isCronCat });
  }, [category, refresh, platformId]);

  useEffect(() => {
    const delay = error ? 5_000 : POLL_MS;
    const id = setInterval(() => refresh(category, { trigger: false }), delay);
    return () => clearInterval(id);
  }, [category, refresh, error]);

  async function onDelete(task: Task) {
    const prev = tasks;
    setTasks((cur) => cur.filter((t) => t.id !== task.id));
    try {
      await api.deleteTask(task.id, platformId);
    } catch (err) {
      setError((err as Error).message);
      setTasks(prev);
    }
  }

  async function onBlockClient(task: Task) {
    if (!task.client_name) return;
    const prev = tasks;
    setTasks((cur) => cur.filter((t) => t.client_name !== task.client_name));
    try {
      await api.addToBlockList({
        client_name: task.client_name,
        client_url: task.client_url ?? undefined,
      }, platformId);
    } catch (err) {
      setError((err as Error).message);
      setTasks(prev);
    }
  }

  const headerStatus = useMemo(() => {
    if (refreshing) return 'Refreshing…';
    if (error) return error;
    if (lastUpdated) {
      const hh = String(lastUpdated.getHours()).padStart(2, '0');
      const mm = String(lastUpdated.getMinutes()).padStart(2, '0');
      const ss = String(lastUpdated.getSeconds()).padStart(2, '0');
      return `Updated ${hh}:${mm}:${ss}`;
    }
    return '';
  }, [refreshing, error, lastUpdated]);

  const activeTabLabel = platformId === 'crowdworks'
    ? CATEGORIES.find((c) => c.slug === category)?.label ?? category
    : platform.tabs.find((t) => t.slug === category)?.label ?? category;

  return (
    <>
      <CategoryTabs
        active={category}
        onChange={setCategory}
        onBlockListChange={() => refresh(category, { trigger: false })}
      />

      <main className="mx-auto w-full max-w-[1920px] px-6 py-5">
        <div className="mb-4 flex items-center justify-between gap-3">
          <div>
            <h1 className="text-lg font-semibold">
              {activeTabLabel} · latest tasks
            </h1>
            <p className="text-xs text-mutedfg">
              Showing up to {PAGE_SIZE}. Source: {platform.label}.
              {headerStatus && (
                <span className={'ml-2 ' + (error ? 'text-danger' : '')}>{headerStatus}</span>
              )}
            </p>
          </div>
          <Button
            size="sm"
            variant="outline"
            onClick={() => refresh(category, { trigger: true })}
            disabled={refreshing}
          >
            <RefreshCcw className={'mr-1 h-3.5 w-3.5 ' + (refreshing ? 'animate-spin' : '')} />
            Refresh
          </Button>
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 lg:gap-6 xl:gap-8">
          <section aria-label="Task list" className="space-y-3">
            {tasks.length === 0 && !refreshing && (
              <div className="rounded-lg border border-dashed border-border bg-background p-6 text-center text-sm text-mutedfg">
                {error ? 'No tasks yet — see the banner above for setup steps.'
                       : `No tasks yet — waiting for data from ${platform.label}…`}
              </div>
            )}
            {tasks.map((t) => (
              <TaskCard
                key={t.id}
                task={t}
                onSelect={(task) => setModalTask(task)}
                onDelete={onDelete}
                onBlockClient={onBlockClient}
              />
            ))}
          </section>

          <section
            aria-label="Auto-bid list"
            className="lg:sticky lg:top-[120px] lg:h-[calc(100vh-140px)]"
          >
            <AutoBidList
              selectedId={selectedBidId}
              onSelect={(p) => setSelectedBidId(p.id)}
              refreshKey={bidRefreshKey}
              platform={platformId}
            />
          </section>
        </div>
      </main>

      <TaskModal
        task={modalTask}
        onClose={() => setModalTask(null)}
        onBidReady={(proposalId) => {
          setSelectedBidId(proposalId);
          setBidRefreshKey((k) => k + 1);
        }}
        platform={platformId}
      />
      <AutoBidDetailModal
        proposalId={selectedBidId}
        onClose={() => setSelectedBidId(null)}
        onChange={() => setBidRefreshKey((k) => k + 1)}
        platform={platformId}
      />
    </>
  );
}
