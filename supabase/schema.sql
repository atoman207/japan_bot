-- =====================================================================
-- CrowdWorks Auto Bid System - Supabase schema (idempotent)
-- Apply via Supabase SQL editor.
-- =====================================================================

create extension if not exists "pgcrypto";

-- ---------------------------------------------------------------------
-- profiles
-- ---------------------------------------------------------------------
create table if not exists public.profiles (
    id           uuid primary key references auth.users (id) on delete cascade,
    email        text,
    display_name text,
    role         text not null default 'user',
    created_at   timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- tasks
-- ---------------------------------------------------------------------
create table if not exists public.tasks (
    id              uuid primary key default gen_random_uuid(),
    external_id     text unique not null,
    url             text not null,
    title           text not null,
    description     text,
    category_id     integer,
    payment_type    text,
    budget_text     text,
    client_name     text,
    posted_at       timestamptz,
    raw             jsonb,
    status          text not null default 'new',
    created_at      timestamptz not null default now(),
    updated_at      timestamptz not null default now()
);

-- ---- columns added in v2 ----
alter table public.tasks
    add column if not exists category_slug      text default 'system',
    add column if not exists price              integer,
    add column if not exists client_avatar_url  text,
    add column if not exists client_url         text,
    add column if not exists application_count  integer,
    add column if not exists contract_status    text,
    add column if not exists deadline_days      integer,
    add column if not exists deadline_text      text,
    add column if not exists is_new             boolean default false;

create index if not exists tasks_status_idx     on public.tasks (status);
create index if not exists tasks_posted_at_idx  on public.tasks (posted_at desc);
create index if not exists tasks_category_idx   on public.tasks (category_slug);

-- ---------------------------------------------------------------------
-- proposals
-- ---------------------------------------------------------------------
create table if not exists public.proposals (
    id            uuid primary key default gen_random_uuid(),
    task_id       uuid not null references public.tasks (id) on delete cascade,
    content       text not null,
    bid_amount    text,
    delivery_days integer,
    status        text not null default 'draft',
    sent_at       timestamptz,
    model         text,
    metadata      jsonb,
    created_at    timestamptz not null default now(),
    updated_at    timestamptz not null default now()
);
create index if not exists proposals_task_idx   on public.proposals (task_id);
create index if not exists proposals_status_idx on public.proposals (status);

-- ---------------------------------------------------------------------
-- settings
-- ---------------------------------------------------------------------
create table if not exists public.settings (
    id                 integer primary key default 1,
    auto_send_enabled  boolean not null default false,
    -- Deliberately empty: no automatic template fallback. If the LLM call
    -- fails the proposer drops the task and retries on the next cycle
    -- rather than writing a placeholder bid into the proposals table.
    proposal_template  text not null default '',
    keywords_include   text[] not null default '{}',
    keywords_exclude   text[] not null default '{}',
    min_budget_jpy     integer,
    max_proposals_day  integer not null default 30,
    updated_at         timestamptz not null default now(),
    constraint settings_singleton check (id = 1)
);
insert into public.settings (id) values (1) on conflict (id) do nothing;

-- ---------------------------------------------------------------------
-- block_list : clients to ignore. Scraper drops tasks whose client_name
-- matches anything here (case-insensitive); deleting an entry lets new
-- tasks from that client flow in again on the next cron tick.
-- ---------------------------------------------------------------------
create table if not exists public.block_list (
    id           uuid primary key default gen_random_uuid(),
    client_name  text not null unique,
    client_url   text,
    notes        text,
    created_at   timestamptz not null default now()
);
create index if not exists block_list_name_idx on public.block_list (lower(client_name));

-- ---------------------------------------------------------------------
-- seen_tasks
-- Tombstone keyed on CrowdWorks external_id. The scraper's pruneCategory
-- step deletes tasks beyond the top-10 per category, which would cause
-- those tasks to be re-discovered as "new" on subsequent scrapes and
-- trigger fresh LLM calls. This table survives prunes so the LLM-spend
-- decision is "have we EVER processed this external_id" instead of
-- "is the task currently in the tasks table".
-- Auto-trims to the most recent 5,000 rows (well above any realistic
-- weekly cadence) via a periodic prune.
-- ---------------------------------------------------------------------
create table if not exists public.seen_tasks (
    external_id  text primary key,
    first_seen   timestamptz not null default now(),
    proposal_id  uuid,
    outcome      text  -- 'generated' | 'sent' | 'failed' | 'skipped_filters'
);
create index if not exists seen_tasks_first_seen_idx on public.seen_tasks (first_seen desc);

-- ---------------------------------------------------------------------
-- audit_logs
-- ---------------------------------------------------------------------
create table if not exists public.audit_logs (
    id         bigserial primary key,
    level      text not null default 'info',
    source     text not null,
    message    text not null,
    context    jsonb,
    created_at timestamptz not null default now()
);
create index if not exists audit_logs_created_idx on public.audit_logs (created_at desc);

-- ---------------------------------------------------------------------
-- updated_at trigger
-- ---------------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger language plpgsql as $$
begin
    new.updated_at = now();
    return new;
end $$;

drop trigger if exists trg_tasks_updated     on public.tasks;
create trigger trg_tasks_updated     before update on public.tasks
    for each row execute function public.set_updated_at();

drop trigger if exists trg_proposals_updated on public.proposals;
create trigger trg_proposals_updated before update on public.proposals
    for each row execute function public.set_updated_at();

drop trigger if exists trg_settings_updated  on public.settings;
create trigger trg_settings_updated  before update on public.settings
    for each row execute function public.set_updated_at();

-- =====================================================================
-- Lancers platform tables (same structure as CrowdWorks)
-- =====================================================================

-- ---------------------------------------------------------------------
-- lancers_tasks
-- ---------------------------------------------------------------------
create table if not exists public.lancers_tasks (
    id              uuid primary key default gen_random_uuid(),
    external_id     text unique not null,
    url             text not null,
    title           text not null,
    description     text,
    category_id     integer,
    category_slug   text default 'web',
    payment_type    text,
    budget_text     text,
    price           integer,
    client_name     text,
    client_url      text,
    client_avatar_url text,
    application_count integer,
    contract_status text,
    deadline_days   integer,
    deadline_text   text,
    is_new          boolean default false,
    posted_at       timestamptz,
    raw             jsonb,
    status          text not null default 'new',
    created_at      timestamptz not null default now(),
    updated_at      timestamptz not null default now()
);

create index if not exists lancers_tasks_status_idx     on public.lancers_tasks (status);
create index if not exists lancers_tasks_posted_at_idx  on public.lancers_tasks (posted_at desc);
create index if not exists lancers_tasks_category_idx   on public.lancers_tasks (category_slug);

-- ---------------------------------------------------------------------
-- lancers_proposals
-- ---------------------------------------------------------------------
create table if not exists public.lancers_proposals (
    id            uuid primary key default gen_random_uuid(),
    task_id       uuid not null references public.lancers_tasks (id) on delete cascade,
    content       text not null,
    bid_amount    text,
    delivery_days integer,
    status        text not null default 'draft',
    sent_at       timestamptz,
    model         text,
    metadata      jsonb,
    created_at    timestamptz not null default now(),
    updated_at    timestamptz not null default now()
);
create index if not exists lancers_proposals_task_idx   on public.lancers_proposals (task_id);
create index if not exists lancers_proposals_status_idx on public.lancers_proposals (status);

-- ---------------------------------------------------------------------
-- lancers_settings
-- ---------------------------------------------------------------------
create table if not exists public.lancers_settings (
    id                 integer primary key default 1,
    auto_send_enabled  boolean not null default false,
    proposal_template  text not null default '',
    keywords_include   text[] not null default '{}',
    keywords_exclude   text[] not null default '{}',
    min_budget_jpy     integer,
    max_proposals_day  integer not null default 30,
    updated_at         timestamptz not null default now(),
    constraint lancers_settings_singleton check (id = 1)
);
insert into public.lancers_settings (id) values (1) on conflict (id) do nothing;

-- ---------------------------------------------------------------------
-- lancers_block_list
-- ---------------------------------------------------------------------
create table if not exists public.lancers_block_list (
    id           uuid primary key default gen_random_uuid(),
    client_name  text not null unique,
    client_url   text,
    notes        text,
    created_at   timestamptz not null default now()
);
create index if not exists lancers_block_list_name_idx on public.lancers_block_list (lower(client_name));

-- ---------------------------------------------------------------------
-- lancers_seen_tasks
-- ---------------------------------------------------------------------
create table if not exists public.lancers_seen_tasks (
    external_id  text primary key,
    first_seen   timestamptz not null default now(),
    proposal_id  uuid,
    outcome      text
);
create index if not exists lancers_seen_tasks_first_seen_idx on public.lancers_seen_tasks (first_seen desc);

-- =====================================================================
-- Coconala platform tables (same structure as CrowdWorks)
-- =====================================================================

-- ---------------------------------------------------------------------
-- coconala_tasks
-- ---------------------------------------------------------------------
create table if not exists public.coconala_tasks (
    id              uuid primary key default gen_random_uuid(),
    external_id     text unique not null,
    url             text not null,
    title           text not null,
    description     text,
    category_id     integer,
    category_slug   text default 'web',
    payment_type    text,
    budget_text     text,
    price           integer,
    client_name     text,
    client_url      text,
    client_avatar_url text,
    application_count integer,
    contract_status text,
    deadline_days   integer,
    deadline_text   text,
    is_new          boolean default false,
    posted_at       timestamptz,
    raw             jsonb,
    status          text not null default 'new',
    created_at      timestamptz not null default now(),
    updated_at      timestamptz not null default now()
);

create index if not exists coconala_tasks_status_idx     on public.coconala_tasks (status);
create index if not exists coconala_tasks_posted_at_idx  on public.coconala_tasks (posted_at desc);
create index if not exists coconala_tasks_category_idx   on public.coconala_tasks (category_slug);

-- ---------------------------------------------------------------------
-- coconala_proposals
-- ---------------------------------------------------------------------
create table if not exists public.coconala_proposals (
    id            uuid primary key default gen_random_uuid(),
    task_id       uuid not null references public.coconala_tasks (id) on delete cascade,
    content       text not null,
    bid_amount    text,
    delivery_days integer,
    status        text not null default 'draft',
    sent_at       timestamptz,
    model         text,
    metadata      jsonb,
    created_at    timestamptz not null default now(),
    updated_at    timestamptz not null default now()
);
create index if not exists coconala_proposals_task_idx   on public.coconala_proposals (task_id);
create index if not exists coconala_proposals_status_idx on public.coconala_proposals (status);

-- ---------------------------------------------------------------------
-- coconala_settings
-- ---------------------------------------------------------------------
create table if not exists public.coconala_settings (
    id                 integer primary key default 1,
    auto_send_enabled  boolean not null default false,
    proposal_template  text not null default '',
    keywords_include   text[] not null default '{}',
    keywords_exclude   text[] not null default '{}',
    min_budget_jpy     integer,
    max_proposals_day  integer not null default 30,
    updated_at         timestamptz not null default now(),
    constraint coconala_settings_singleton check (id = 1)
);
insert into public.coconala_settings (id) values (1) on conflict (id) do nothing;

-- ---------------------------------------------------------------------
-- coconala_block_list
-- ---------------------------------------------------------------------
create table if not exists public.coconala_block_list (
    id           uuid primary key default gen_random_uuid(),
    client_name  text not null unique,
    client_url   text,
    notes        text,
    created_at   timestamptz not null default now()
);
create index if not exists coconala_block_list_name_idx on public.coconala_block_list (lower(client_name));

-- ---------------------------------------------------------------------
-- coconala_seen_tasks
-- ---------------------------------------------------------------------
create table if not exists public.coconala_seen_tasks (
    external_id  text primary key,
    first_seen   timestamptz not null default now(),
    proposal_id  uuid,
    outcome      text
);
create index if not exists coconala_seen_tasks_first_seen_idx on public.coconala_seen_tasks (first_seen desc);

-- Lancers triggers
drop trigger if exists trg_lancers_tasks_updated     on public.lancers_tasks;
create trigger trg_lancers_tasks_updated     before update on public.lancers_tasks
    for each row execute function public.set_updated_at();

drop trigger if exists trg_lancers_proposals_updated on public.lancers_proposals;
create trigger trg_lancers_proposals_updated before update on public.lancers_proposals
    for each row execute function public.set_updated_at();

drop trigger if exists trg_lancers_settings_updated  on public.lancers_settings;
create trigger trg_lancers_settings_updated  before update on public.lancers_settings
    for each row execute function public.set_updated_at();

-- Coconala triggers
drop trigger if exists trg_coconala_tasks_updated     on public.coconala_tasks;
create trigger trg_coconala_tasks_updated     before update on public.coconala_tasks
    for each row execute function public.set_updated_at();

drop trigger if exists trg_coconala_proposals_updated on public.coconala_proposals;
create trigger trg_coconala_proposals_updated before update on public.coconala_proposals
    for each row execute function public.set_updated_at();

drop trigger if exists trg_coconala_settings_updated  on public.coconala_settings;
create trigger trg_coconala_settings_updated  before update on public.coconala_settings
    for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------
-- RLS — backend uses service role (bypasses RLS); we also allow public
-- read so the dashboard could go direct to Supabase in the future.
-- ---------------------------------------------------------------------
alter table public.profiles    enable row level security;
alter table public.tasks       enable row level security;
alter table public.proposals   enable row level security;
alter table public.settings    enable row level security;
alter table public.audit_logs  enable row level security;
alter table public.block_list  enable row level security;

drop policy if exists "public read block_list" on public.block_list;
create policy "public read block_list" on public.block_list for select using (true);

drop policy if exists "public read tasks"      on public.tasks;
create policy "public read tasks"      on public.tasks      for select using (true);

drop policy if exists "public read proposals"  on public.proposals;
create policy "public read proposals"  on public.proposals  for select using (true);

drop policy if exists "public read settings"   on public.settings;
create policy "public read settings"   on public.settings   for select using (true);

drop policy if exists "public read audit"      on public.audit_logs;
create policy "public read audit"      on public.audit_logs for select using (true);

-- Lancers RLS
alter table public.lancers_tasks       enable row level security;
alter table public.lancers_proposals   enable row level security;
alter table public.lancers_settings    enable row level security;
alter table public.lancers_block_list  enable row level security;

drop policy if exists "public read lancers_tasks"      on public.lancers_tasks;
create policy "public read lancers_tasks"      on public.lancers_tasks      for select using (true);
drop policy if exists "public read lancers_proposals"  on public.lancers_proposals;
create policy "public read lancers_proposals"  on public.lancers_proposals  for select using (true);
drop policy if exists "public read lancers_settings"   on public.lancers_settings;
create policy "public read lancers_settings"   on public.lancers_settings   for select using (true);
drop policy if exists "public read lancers_block_list" on public.lancers_block_list;
create policy "public read lancers_block_list" on public.lancers_block_list for select using (true);

-- Coconala RLS
alter table public.coconala_tasks       enable row level security;
alter table public.coconala_proposals   enable row level security;
alter table public.coconala_settings    enable row level security;
alter table public.coconala_block_list  enable row level security;

drop policy if exists "public read coconala_tasks"      on public.coconala_tasks;
create policy "public read coconala_tasks"      on public.coconala_tasks      for select using (true);
drop policy if exists "public read coconala_proposals"  on public.coconala_proposals;
create policy "public read coconala_proposals"  on public.coconala_proposals  for select using (true);
drop policy if exists "public read coconala_settings"   on public.coconala_settings;
create policy "public read coconala_settings"   on public.coconala_settings   for select using (true);
drop policy if exists "public read coconala_block_list" on public.coconala_block_list;
create policy "public read coconala_block_list" on public.coconala_block_list for select using (true);
