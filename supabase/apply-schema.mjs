// One-off helper to apply supabase/schema.sql via the Supabase
// `query` REST endpoint. Run with:
//   node supabase/apply-schema.mjs
//
// Requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in the environment
// (the backend/.env file is auto-loaded below).

import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

async function loadDotEnv() {
  const file = path.join(root, 'backend', '.env');
  try {
    const text = await readFile(file, 'utf8');
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
      if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
    }
  } catch { /* ignore */ }
}

await loadDotEnv();

const url = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error('Missing SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY');
  process.exit(1);
}

const sql = await readFile(path.join(here, 'schema.sql'), 'utf8');

// Supabase exposes a `pg-meta` / `query` endpoint under /pg-meta/default/query
// on hosted projects. If your project does not, run the SQL in the dashboard
// SQL editor instead.
const endpoint = `${url.replace(/\/$/, '')}/pg-meta/default/query`;
const res = await fetch(endpoint, {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${key}`,
    apikey: key,
  },
  body: JSON.stringify({ query: sql }),
});

if (!res.ok) {
  const body = await res.text();
  console.error(`HTTP ${res.status} ${res.statusText}\n${body}`);
  console.error(
    '\nIf this endpoint is unavailable on your Supabase plan, open the SQL\n' +
      'editor in the dashboard and paste the contents of supabase/schema.sql.',
  );
  process.exit(1);
}

console.log('Schema applied.');
