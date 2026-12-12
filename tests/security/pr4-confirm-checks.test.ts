// PR #4: confirming a trade must check that the transaction belongs to the
// session in the URL and that its round is still active.
import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('@/lib/db', () => import('../helpers/db'));
import { resetDb, sql } from '../helpers/db';
import { api, setupSession, startRoundWithRoles } from '../helpers/api';

beforeEach(resetDb);

describe('PR #4: transaction confirm checks', () => {
  it('rejects confirming a trade after the teacher has ended the round', async () => {
    const { sessionId } = await setupSession('pp', ['A', 'B', 'C', 'D']);
    const { roundId, buyers, sellers } = await startRoundWithRoles(sessionId, 'pp');
    const tx = await api.propose(sessionId, buyers[0], sellers[0], 90);
    await api.endRound(sessionId, roundId, 'pp'); // both penalised: total = -secret

    const late = await api.confirm(sessionId, tx.body.transactionId, sellers[0]);
    expect(late.status).toBe(400);

    // Exploit on main: the late confirm flips has_traded and surplus_earned,
    // so the round record no longer matches the penalty already in total_surplus.
    const [pr] = await sql`SELECT has_traded FROM player_rounds WHERE round_id = ${roundId} AND player_id = ${sellers[0]}`;
    expect(pr.has_traded).toBe(false);
  });

  it('rejects confirming a transaction through another session URL', async () => {
    const victim = await setupSession('victim', ['A', 'B']);
    const other = await setupSession('other', ['X']);
    const { buyers, sellers } = await startRoundWithRoles(victim.sessionId, 'victim');
    const tx = await api.propose(victim.sessionId, buyers[0], sellers[0], 90);

    const res = await api.confirm(other.sessionId, tx.body.transactionId, sellers[0]);
    expect(res.status).toBe(404);
    const [row] = await sql`SELECT status FROM transactions WHERE id = ${tx.body.transactionId}`;
    expect(row.status).toBe('pending');
  });
});
