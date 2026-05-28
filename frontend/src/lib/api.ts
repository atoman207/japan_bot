const API_BASE = process.env.NEXT_PUBLIC_API_BASE_URL || 'http://localhost:4000/api';

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  // Only set Content-Type when there's actually a body — otherwise Fastify
  // rejects empty POSTs with "Body cannot be empty when content-type is
  // set to 'application/json'".
  const hasBody = init?.body != null;
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
    ...((init?.headers as Record<string, string>) ?? {}),
  };
  const res = await fetch(`${API_BASE}${path}`, { ...init, headers, cache: 'no-store' });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    let message = text;
    try {
      const json = JSON.parse(text);
      message = json.message || json.error || text;
    } catch { /* keep raw text */ }
    const err: any = new Error(message ? `API ${res.status}: ${message}` : `API ${res.status} ${res.statusText}`);
    err.status = res.status;
    err.body = text;
    throw err;
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export interface Task {
  id: string;
  external_id: string;
  url: string;
  title: string;
  description?: string | null;
  category_id?: number | null;
  category_slug?: string | null;
  payment_type?: string | null;
  budget_text?: string | null;
  price?: number | null;
  client_name?: string | null;
  client_url?: string | null;
  client_avatar_url?: string | null;
  application_count?: number | null;
  contract_status?: string | null;
  deadline_days?: number | null;
  deadline_text?: string | null;
  is_new?: boolean | null;
  posted_at?: string | null;
  status: string;
  created_at: string;
}

export interface Proposal {
  id: string;
  task_id: string;
  content: string;
  status: string;
  bid_amount?: string | null;
  delivery_days?: number | null;
  model?: string | null;
  sent_at?: string | null;
  created_at: string;
  metadata?: Record<string, unknown> | null;
  task?: {
    id: string;
    title: string;
    url: string;
    payment_type?: string | null;
    budget_text?: string | null;
  } | null;
}

export interface Paged<T> { data: T[]; total: number; limit: number; offset: number }

export interface BlockListEntry {
  id: string;
  client_name: string;
  client_url: string | null;
  notes: string | null;
  created_at: string;
}

export interface ScraperLastRun {
  at: string;
  category: string;
  inserted: number;
  total: number;
  pruned?: number;
  error?: string;
}

export interface ScraperStatus {
  running: boolean;
  cron: string;
  /** Per-category most recent run, keyed by slug. */
  lastRuns: Record<string, ScraperLastRun>;
}

export interface HealthResponse {
  status: 'ok' | 'degraded' | string;
  uptime_ms: number;
  latency_ms: number;
  supabase: { ok: boolean; tasks?: number; error?: string; hint?: string };
  openai_configured?: boolean;
  timestamp: string;
}

export const api = {
  health: () => request<HealthResponse>('/health'),
  tasks: (q: { status?: string; category?: string; limit?: number; offset?: number; platform?: string } = {}) =>
    request<Paged<Task>>(`/tasks${qs(q)}`),
  task: (id: string, platform?: string) => request<Task>(`/tasks/${id}${qs({ platform })}`),
  taskDetails: (id: string, fallbackUrl?: string, platform?: string) =>
    request<Task & { description_full?: string | null; ephemeral?: boolean }>(
      `/tasks/${id}/details${qs({ url: fallbackUrl, platform })}`,
    ),
  deleteTask: (id: string, platform?: string) => request<{ id: string }>(`/tasks/${id}${qs({ platform })}`, { method: 'DELETE' }),

  crowdworksMe: (opts: { force?: boolean } = {}) =>
    request<{ loggedIn: boolean; name: string | null; avatarUrl: string | null; error?: string }>(
      `/crowdworks/me${opts.force ? '?force=1' : ''}`,
    ),

  platformMe: (platform: string, opts: { force?: boolean } = {}) =>
    request<{ loggedIn: boolean; name: string | null; avatarUrl: string | null; error?: string }>(
      `/platform/me${qs({ platform, force: opts.force ? '1' : undefined })}`,
    ),

  blockList: (platform?: string) => request<BlockListEntry[]>(`/block-list${qs({ platform })}`),
  addToBlockList: (body: { client_name: string; client_url?: string; notes?: string }, platform?: string) =>
    request<BlockListEntry>(`/block-list${qs({ platform })}`, { method: 'POST', body: JSON.stringify(body) }),
  removeFromBlockList: (id: string, platform?: string) =>
    request<{ id: string }>(`/block-list/${id}${qs({ platform })}`, { method: 'DELETE' }),
  clearBlockList: (platform?: string) => request<{ deleted: number }>(`/block-list${qs({ platform })}`, { method: 'DELETE' }),

  proposals: (q: { status?: string; task_id?: string; limit?: number; offset?: number; platform?: string } = {}) =>
    request<Paged<Proposal>>(`/proposals${qs(q)}`),
  proposal: (id: string, platform?: string) => request<Proposal>(`/proposals/${id}${qs({ platform })}`),
  generateProposal: (taskId: string, opts: { force?: boolean; platform?: string } = {}) =>
    request<Paged<Proposal>>(
      `/proposals/generate/${taskId}${qs({ force: opts.force ? '1' : undefined, platform: opts.platform })}`,
      { method: 'POST' },
    ),
  deleteProposal: (id: string, platform?: string) =>
    request<{ id: string }>(`/proposals/${id}${qs({ platform })}`, { method: 'DELETE' }),
  updateProposal: (id: string, body: Partial<Proposal>, platform?: string) =>
    request<Proposal>(`/proposals/${id}${qs({ platform })}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  approveProposal: (id: string, platform?: string) =>
    request<Proposal>(`/proposals/${id}/approve${qs({ platform })}`, { method: 'POST' }),
  rejectProposal: (id: string, platform?: string) =>
    request<Proposal>(`/proposals/${id}/reject${qs({ platform })}`, { method: 'POST' }),
  markProposalSent: (id: string, platform?: string) =>
    request<Proposal>(`/proposals/${id}/mark-sent${qs({ platform })}`, { method: 'POST' }),
  submitProposal: (id: string, platform?: string) =>
    request<{ proposalId: string; ok: boolean; message: string }>(
      `/proposals/${id}/submit${qs({ platform })}`,
      { method: 'POST' },
    ),

  scraperStatus: () => request<ScraperStatus>('/scraper/status'),
  runScraper: (category = 'system', platform?: string) =>
    request<ScraperLastRun>(`/scraper/run${qs({ category, platform })}`, {
      method: 'POST',
    }),
};

function qs(o: Record<string, unknown>): string {
  const pairs = Object.entries(o)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
  return pairs.length ? `?${pairs.join('&')}` : '';
}
