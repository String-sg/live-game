// PR #8: a session may have at most one active round.
// Exploit on main: pressing Start Round twice leaves round 1 active forever.
// Its pending trades stay confirmable and its non-traders are never penalised.
import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('@/lib/db', () => import('../helpers/db'));
import { resetDb, sql } from '../helpers/db';
import { api, setupSession } from '../helpers/api';

beforeEach(resetDb);

describe('PR #8: at most one active round per session', () => {
  it('refuses to start a round while one is active', async () => {
    const { sessionId } = await setupSession('pp', ['A', 'B']);
    expect((await api.startRound(sessionId, 'pp')).status).toBe(200);

    const second = await api.startRound(sessionId, 'pp');
    expect(second.status).toBe(409);

    const active = await sql`SELECT id FROM rounds WHERE session_id = ${sessionId} AND status = 'active'`;
    expect(active).toHaveLength(1);
  });

  it('allows the next round once the current one has ended', async () => {
    const { sessionId } = await setupSession('pp', ['A', 'B']);
    const r1 = await api.startRound(sessionId, 'pp');
    await api.endRound(sessionId, r1.body.roundId, 'pp');
    const r2 = await api.startRound(sessionId, 'pp');
    expect(r2.status).toBe(200);
    const [{ count }] = await sql`SELECT COUNT(*)::int AS count FROM rounds WHERE session_id = ${sessionId}`;
    expect(count).toBe(2);
  });
});
