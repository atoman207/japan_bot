# CrowdWorks Auto Bid System

Monitors a CrowdWorks category, drafts proposals, and offers them in a
dashboard for human approval.

```
┌──────────────────────────┐    ┌──────────────────────────┐    ┌─────────────────────┐
│ Next.js dashboard        │ ─► │ NestJS REST API          │ ─► │ Supabase (Postgres) │
│ frontend/  (port 3000)   │    │ backend/   (port 4000)   │    │                     │
│  header + 5 tabs         │    │  ▲  scrape every minute  │    └─────────────────────┘
│  split: tasks ⇆ bid form │    │  │  via headless Chrome  │
│  modal details, hover-rm │    │  └─ Playwright + cheerio │
└──────────────────────────┘    └──────────────────────────┘
```

## Layout

```
CW_auto_system/
├── backend/        # NestJS + Fastify + Supabase + Playwright scraper
├── frontend/       # Next.js 14 App Router + Tailwind, no auth
└── supabase/
    └── schema.sql  # apply once in the Supabase SQL editor
```

## One-time database setup (required)

The Supabase project must contain the tables our backend uses. PostgREST
does not expose raw SQL, so apply once via the dashboard:

1. Open <https://supabase.com/dashboard/project/afgfnjsjioslqyonihrs/sql/new>.
2. Paste the full contents of [`supabase/schema.sql`](supabase/schema.sql).
3. Click **Run**.

Re-running is safe — the script is idempotent (`create table if not exists …`,
`alter table … add column if not exists …`).

Until this runs, `/api/health` reports `degraded` with
`Could not find the table 'public.tasks' …`.

## Run locally

```bash
# terminal 1 — backend (http://localhost:4000/api)
cd backend && npm install && npx playwright install chromium && npm run start:dev

# terminal 2 — frontend (http://localhost:3000)
cd frontend && npm install && npm run dev
```

Open <http://localhost:3000>. No login — you land straight on the dashboard.

## What it does

- **Header** — CrowdWorks-style logo on the left, account avatar on the right.
- **Tab bar** — `System`, `AI`, `Homepage`, `EC`, `Mobile` (English labels).
- **Left pane** — newest 10 tasks for the active category. Each card shows:
  新着 ribbon, title, 3-line description, client avatar + name, posted date,
  hourly/fixed badge, price, applications, deadline-days. Hover reveals a
  delete button; clicking removes it from screen *and* database.
  Clicking the card opens a modal with the full details.
- **Right pane** — auto-bid form bound to the selected task: edit the
  AI-generated proposal text, bid amount, delivery days, approve, mark
  sent, or regenerate.
- **Scraper** — cron `* * * * *` (every minute) hits CrowdWorks via headless
  Chromium, parses Vue-rendered job cards with cheerio, upserts into
  Supabase, and prunes the category so only the 10 newest rows survive.
  Newly-inserted tasks get a draft proposal automatically (template
  fallback if `OPENAI_API_KEY` is empty).
- **Polling** — the dashboard refetches every 60 s, so the displayed list
  follows the database.

## Environment

Backend (`backend/.env`):

| Var                          | Notes                                     |
|------------------------------|-------------------------------------------|
| `SUPABASE_URL`               | Supabase project URL                      |
| `SUPABASE_SERVICE_ROLE_KEY`  | Service-role key (server-side only)       |
| `SUPABASE_ANON_KEY`          | Anon / publishable key                    |
| `CROWDWORKS_CATEGORY_URL`    | Default landing URL (informational)       |
| `OPENAI_API_KEY`             | Optional — falls back to template         |
| `OPENAI_MODEL`               | Defaults to `gpt-4o-mini`                 |
| `CORS_ORIGIN`                | Comma-separated, e.g. `http://localhost:3000` |
| `PORT`                       | Defaults to 4000                          |

Frontend (`frontend/.env.local`):

| Var                              | Notes                              |
|----------------------------------|------------------------------------|
| `NEXT_PUBLIC_API_BASE_URL`       | Defaults to `http://localhost:4000/api` |

## Notes

- Category IDs for AI/Homepage/EC/Mobile in
  `backend/src/scraper/categories.ts` are reasonable defaults — adjust there
  if you want different landing pages per tab.
- The scraper drives a real headless Chromium per cycle (~5 s/scrape). The
  browser is reused across cycles to keep the cost down.
- Real auto-sending into CrowdWorks would need an authenticated session
  with Playwright + cookies — out of scope for v1, which still drafts
  proposals for human review.
