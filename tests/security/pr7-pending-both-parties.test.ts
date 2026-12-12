// PR #7: a new trade must not involve a player who already has a pending
// trade in either role. Exploit on main: B has an outgoing offer to C, A sends
// B an offer, and C and B confirm at the same moment. Both trades confirm and
// B trades twice in one round.
import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('@/lib/db', () => import('../helpers/db'));
import { resetDb, sql } from '../helpers/db';
import { api, setupSession } from '../helpers/api';

beforeEach(resetDb);

async function threePlayerRound() {
  const { sessionId, players } = await setupSession('pp', ['A', 'B', 'C']);
  const { body } = await api.startRound(sessionId, 'pp');
  return { sessionId, roundId: body.roundId as string, ...players } as {
    sessionId: string; roundId: string; A: string; B: string; C: string;
  };
}

describe('PR #7: pending-transaction check covers both parties', () => {
  it('rejects an offer to a partner who already has a pending outgoing trade', async () => {
    const { sessionId, A, B, C } = await threePlayerRound();
    expect((await api.propose(sessionId, B, C, 90)).status).toBe(200);
    const res = await api.propose(sessionId, A, B, 100);
    expect(res.status).toBe(400);
  });

  it('never lets one player complete two trades in a round', async () => {
    const { sessionId, roundId, A, B, C } = await threePlayerRound();
    const tx1 = await api.propose(sessionId, B, C, 90);
    const tx2 = await api.propose(sessionId, A, B, 100);

    const confirms = [api.confirm(sessionId, tx1.body.transactionId, C)];
    if (tx2.status === 200) confirms.push(api.confirm(sessionId, tx2.body.transactionId, B));
    await Promise.all(confirms);

    const trades = await sql`
      SELECT id FROM transactions
      WHERE round_id = ${roundId} AND status = 'confirmed' AND (initiator_id = ${B} OR partner_id = ${B})`;
    expect(trades.length).toBeLessThanOrEqual(1);
  });
});
