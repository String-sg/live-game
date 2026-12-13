// Starts a real stack for the end-to-end tests: local Postgres (fresh database with
// db/schema.sql and db/migrations applied), the Neon HTTP stand-in, and `next start`
// on the production build. Run through `npm run test:e2e`.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

import { startNeonShim } from './neon-http-shim.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const adminUrl = process.env.E2E_PG_URL || 'postgresql://postgres@127.0.0.1:5432/postgres';
const dbName = 'livegame_e2e';
export const testDbUrl = (() => { const u = new URL(adminUrl); u.pathname = `/${dbName}`; return u.toString(); })();

export async function resetDatabase() {
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${dbName}`);
  await admin.end();

  const db = new pg.Client({ connectionString: testDbUrl });
  await db.connect();
  await db.query(fs.readFileSync(path.join(root, 'db/schema.sql'), 'utf8'));
  const migrations = path.join(root, 'db/migrations');
  if (fs.existsSync(migrations)) {
    for (const file of fs.readdirSync(migrations).filter((f) => f.endsWith('.sql')).sort()) {
      await db.query(fs.readFileSync(path.join(migrations, file), 'utf8'));
    }
  }
  await db.end();
}

export async function startStack({ port = 3100 } = {}) {
  await resetDatabase();
  const shim = await startNeonShim({ connectionString: testDbUrl });
  const app = spawn(path.join(root, 'node_modules/.bin/next'), ['start', '-p', String(port)], {
    cwd: root,
    env: {
      ...process.env,
      // Only the format is checked: the stand-in decides which database is used.
      DATABASE_URL: `postgresql://e2e:e2e@localhost/${dbName}`,
      NEON_TEST_FETCH_ENDPOINT: shim.url,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  app.stdout.on('data', (d) => { log += d; });
  app.stderr.on('data', (d) => { log += d; });

  const baseUrl = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(baseUrl)).ok) break; } catch { /* not up yet */ }
    if (app.exitCode !== null) throw new Error(`next start exited:\n${log}`);
    await new Promise((r) => setTimeout(r, 500));
  }
  return {
    baseUrl,
    log: () => log,
    stop: async () => { app.kill('SIGTERM'); await shim.close(); },
  };
}
