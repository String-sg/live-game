// PR #3: teacher passphrases must not be stored in plaintext.
// Exploit on main: anyone with read access to the sessions table (a leaked
// DATABASE_URL, a Neon console user, a backup) reads every teacher's passphrase.
import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('@/lib/db', () => import('../helpers/db'));
import { resetDb, sql } from '../helpers/db';
import { api, setupSession, startRoundWithRoles } from '../helpers/api';

beforeEach(resetDb);

const PASS = 'correct horse battery staple';

describe('PR #3: passphrase hashing', () => {
  it('does not store the passphrase in plaintext', async () => {
    const { body } = await api.createSession(PASS);
    const [row] = await sql`SELECT passphrase FROM sessions WHERE id = ${body.sessionId}`;
    expect(row.passphrase).not.toContain(PASS);
    expect(row.passphrase).toMatch(/^[0-9a-f]{32}:[0-9a-f]{128}$/); // salt:scrypt-hash
  });

  it('salts each hash, so equal passphrases do not produce equal rows', async () => {
    const a = await api.createSession(PASS);
    const b = await api.createSession(PASS);
    const rows = await sql`SELECT passphrase FROM sessions WHERE id IN (${a.body.sessionId}, ${b.body.sessionId})`;
    expect(rows[0].passphrase).not.toBe(rows[1].passphrase);
  });

  it('still authorises teacher actions with the right passphrase only', async () => {
    const { sessionId } = await setupSession(PASS, ['A', 'B']);
    expect((await api.shock(sessionId, 'wrong', 'supply', 'x', 5)).status).toBe(401);
    expect((await api.shock(sessionId, PASS, 'supply', 'Flood', 5)).status).toBe(200);
    expect((await api.startRound(sessionId, 'wrong')).status).toBe(401);
    const { roundId } = await startRoundWithRoles(sessionId, PASS);
    expect((await api.endRound(sessionId, roundId, 'wrong')).status).toBe(401);
    expect((await api.endRound(sessionId, roundId, PASS)).status).toBe(200);
  });

  it('returns 401, not 500, when the passphrase is missing', async () => {
    const { sessionId } = await setupSession(PASS, ['A']);
    expect((await api.startRound(sessionId, undefined as unknown as string)).status).toBe(401);
  });
});
