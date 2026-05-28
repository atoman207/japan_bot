// One-shot migration runner: applies supabase/schema.sql directly via the
// Postgres protocol using your project's DATABASE_URL.
//
// Why this exists: PostgREST (the REST endpoint) cannot run DDL, so the
// schema must be applied either through the Supabase SQL editor or
// via a real Postgres connection like this script.
//
// Usage (PowerShell):
//   $env:DATABASE_URL = "postgresql://postgres.<ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres"
//   node supabase/apply-via-db-url.mjs
//
// Get the connection string from:
//   Supabase dashboard → Project settings → Database → Connection string → "URI"
// (Use the "Session" connection string on port 5432; the password is the
// one you set when creating the project — separate from the API keys.)
//
// Safe to re-run: the SQL uses `create table if not exists` and
// `add column if not exists`.

import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { Client } from 'pg';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('Missing DATABASE_URL. Set it to your Supabase Postgres URI then re-run.');
  console.error('Find it in: Supabase dashboard → Project settings → Database → Connection string (URI).');
  process.exit(1);
}

const here = path.dirname(fileURLToPath(import.meta.url));
const sql = await readFile(path.join(here, 'schema.sql'), 'utf8');

const client = new Client({
  connectionString: url,
  // Supabase requires TLS but uses a public CA; turn off cert pinning so
  // any reasonable runtime accepts the connection.
  ssl: { rejectUnauthorized: false },
});

console.log('connecting…');
await client.connect();
console.log('applying schema.sql');
try {
  await client.query(sql);
  console.log('schema applied');
} catch (err) {
  console.error('failed:', err.message);
  process.exitCode = 1;
} finally {
  await client.end();
}
