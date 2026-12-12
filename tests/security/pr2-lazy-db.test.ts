// PR #2: lib/db must not throw at import time when DATABASE_URL is unset
// (next build imports every route module to collect page data).
import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('PR #2: lazy Neon client', () => {
  it('imports lib/db without DATABASE_URL', async () => {
    vi.stubEnv('DATABASE_URL', '');
    vi.resetModules();
    await expect(import('@/lib/db')).resolves.toHaveProperty('sql');
  });

  it('still fails loudly on the first query when DATABASE_URL is missing', async () => {
    vi.stubEnv('DATABASE_URL', '');
    vi.resetModules();
    const { sql } = await import('@/lib/db');
    expect(() => sql`SELECT 1`).toThrow('DATABASE_URL is not set');
  });
});
