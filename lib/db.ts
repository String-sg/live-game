import { neon, neonConfig, type NeonQueryFunction } from '@neondatabase/serverless';

// Tests only: tests/e2e runs the app against a local Postgres through a stand-in for
// Neon's HTTP endpoint. Ignored on Vercel, so production always talks to Neon.
if (process.env.NEON_TEST_FETCH_ENDPOINT && !process.env.VERCEL) {
  neonConfig.fetchEndpoint = process.env.NEON_TEST_FETCH_ENDPOINT;
}

// Created on first query rather than at import, so `next build` works without
// DATABASE_URL (CI builds the app before any database exists).
let client: NeonQueryFunction<false, false> | null = null;
function db(): NeonQueryFunction<false, false> {
  if (!client) {
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');
    client = neon(process.env.DATABASE_URL, { fetchOptions: { cache: 'no-store' } });
  }
  return client;
}

export const sql = Object.assign(
  (strings: TemplateStringsArray, ...values: unknown[]) => db()(strings, ...values),
  { transaction: ((queries: any, opts?: any) => db().transaction(queries, opts)) as NeonQueryFunction<false, false>['transaction'] },
) as unknown as NeonQueryFunction<false, false>;
