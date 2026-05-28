# CW Auto Frontend (Next.js 14 App Router)

Admin dashboard for the CrowdWorks auto-bid system.

## Setup

```bash
cd frontend
npm install
cp .env.example .env.local   # adjust if necessary
npm run dev
```

Open <http://localhost:3000>. First load redirects to `/login` — create
an account from there (Supabase email auth). Once signed in you see the
dashboard.

## Pages

- `/`           — overview, stats, run-scraper button
- `/tasks`      — scraped tasks list, filter by status
- `/tasks/[id]` — single task + proposals + manual generate
- `/proposals`  — global proposal queue (approve / reject / mark sent)
- `/settings`   — template, filters, auto-send toggle

## Environment

| Var                              | Required | Notes                              |
|----------------------------------|----------|------------------------------------|
| `NEXT_PUBLIC_SUPABASE_URL`       | yes      | Supabase project URL               |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY`  | yes      | Supabase anon / publishable key    |
| `NEXT_PUBLIC_API_BASE_URL`       | yes      | Backend base URL, e.g. `http://localhost:4000/api` |
