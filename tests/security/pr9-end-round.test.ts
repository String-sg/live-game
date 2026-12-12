// PR #9: ending a round must be scoped to the session whose passphrase was
// given, and must apply penalties exactly once.
// Exploit on main: anyone can create a session (so knows a passphrase), read
// another class's current round id from the public GET /api/sessions/:pin,
// and end that class's round, penalising every student who has not traded.
import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('@/lib/db', () => import('../helpers/db'));
import { resetDb, sql } from '../helpers/db';
import { api, setupSession, startRoundWithRoles } from '../helpers/api';

beforeEach(resetDb);

const totals = async (sessionId: string) =>
  (await sql`SELECT total_surplus FROM players WHERE session_id = ${sessionId}`).map((r) => Number(r.total_surplus));

describe('PR #9: end-round scoping and idempotency', () => {
  it("does not let one session's passphrase end another session's round", async () => {
    const victim = await setupSession('teacher', ['A', 'B', 'C']);
    await startRoundWithRoles(victim.sessionId, 'teacher');
    const attacker = await setupSession('attacker', []);

    const leaked = await api.getSession(victim.sessionId); // public endpoint
    const roundId = leaked.body.currentRound.id;
    const res = await api.endRound(attacker.sessionId, roundId, 'attacker');

    expect(res.status).toBe(404);
    const [round] = await sql`SELECT status FROM rounds WHERE id = ${roundId}`;
    expect(round.status).toBe('active');
    expect(await totals(victim.sessionId)).toEqual([0, 0, 0]);
  });

  it('applies penalties once when End Round is sent twice', async () => {
    const { sessionId } = await setupSession('pp', ['A', 'B']);
    const { roundId } = await startRoundWithRoles(sessionId, 'pp');
    await api.endRound(sessionId, roundId, 'pp');
    const once = await totals(sessionId);

    const again = await api.endRound(sessionId, roundId, 'pp');
    expect(again.status).toBe(200);
    expect(await totals(sessionId)).toEqual(once);
  });

  it('applies penalties once when End Round is double-clicked (concurrent requests)', async () => {
    const { sessionId } = await setupSession('pp', ['A', 'B']);
    const { roundId } = await startRoundWithRoles(sessionId, 'pp');
    const secrets = (await sql`SELECT secret_value FROM player_rounds WHERE round_id = ${roundId}`)
      .map((r) => -Number(r.secret_value)).sort((a, b) => a - b);

    await Promise.all([api.endRound(sessionId, roundId, 'pp'), api.endRound(sessionId, roundId, 'pp')]);
    expect((await totals(sessionId)).sort((a, b) => a - b)).toEqual(secrets);
  });
});
