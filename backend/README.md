# CW Auto Backend (NestJS + Fastify)

REST API + background scraper for the CrowdWorks auto-bid system.

## Setup

```bash
cd backend
npm install
cp .env.example .env   # adjust if necessary
npm run start:dev
```

The server starts on `http://localhost:4000/api`.

## Endpoints

| Method | Path                       | Purpose                                |
|--------|----------------------------|----------------------------------------|
| GET    | /api/health                | Health + Supabase connectivity         |
| GET    | /api/tasks                 | List scraped tasks (`?status`, `?limit`, `?offset`) |
| GET    | /api/tasks/:id             | One task                               |
| GET    | /api/proposals             | List proposals (`?status`, `?task_id`) |
| POST   | /api/proposals/:id/approve | Approve a draft                        |
| POST   | /api/proposals/:id/reject  | Reject a draft                         |
| POST   | /api/proposals/:id/mark-sent | Mark proposal as sent                |
| POST   | /api/proposals/generate/:taskId | (re)generate proposal for a task |
| GET    | /api/settings              | Read app settings                      |
| PATCH  | /api/settings              | Update app settings                    |
| GET    | /api/scraper/status        | Scraper status / last run              |
| POST   | /api/scraper/run           | Trigger one scrape cycle now           |

## Cron

The scraper runs every 30 minutes by default (`@Cron(EVERY_30_MINUTES)` in
`scraper.service.ts`). Trigger manually via `POST /api/scraper/run`.

## Supabase schema

Apply `../supabase/schema.sql` once in the Supabase SQL editor before starting
the backend.
