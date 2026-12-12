// Baseline regression: one full round through the API, as the UI drives it.
import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('@/lib/db', () => import('./helpers/db'));
import { resetDb, sql } from './helpers/db';
import { api, setupSession, startRoundWithRoles } from './helpers/api';
import { calculateSurplus, distributeRoles } from '@/lib/game';

beforeEach(resetDb);

describe('lib/game', () => {
  it('splits players into sellers and buyers within the PRD ranges', () => {
    const roles = distributeRoles(['a', 'b', 'c', 'd', 'e']);
    expect(roles.filter((r) => r.role === 'seller')).toHaveLength(2);
    for (const r of roles) {
      const [min, max] = r.role === 'seller' ? [50, 95] : [95, 140];
      expect(r.secretValue).toBeGreaterThanOrEqual(min);
      expect(r.secretValue).toBeLessThanOrEqual(max);
    }
  });

  it('calculates consumer and producer surplus', () => {
    expect(calculateSurplus('buyer', 120, 100)).toBe(20);
    expect(calculateSurplus('seller', 70, 100)).toBe(30);
  });
});

describe('game flow', () => {
  it('plays one round: join, start, trade, confirm, end with penalties', async () => {
    const { sessionId } = await setupSession('teacher-pass', ['Ann', 'Ben', 'Cai', 'Dee', 'Eve']);

    expect((await api.startRound(sessionId, 'wrong')).status).toBe(401);
    const { roundId, buyers, sellers } = await startRoundWithRoles(sessionId, 'teacher-pass');
    expect(sellers).toHaveLength(2);
    expect(buyers).toHaveLength(3);

    const role = await api.role(sessionId, buyers[0]);
    expect(role.status).toBe(200);
    expect(role.body.role).toBe('buyer');
    expect(role.body.roundStatus).toBe('active');

    const p = await api.propose(sessionId, buyers[0], sellers[0], 95);
    expect(p.status).toBe(200);
    const incoming = await api.role(sessionId, sellers[0]);
    expect(incoming.body.incomingTransactions).toHaveLength(1);

    expect((await api.confirm(sessionId, p.body.transactionId, sellers[0])).body.status).toBe('confirmed');

    const end = await api.endRound(sessionId, roundId, 'teacher-pass');
    expect(end.status).toBe(200);
    expect(end.body.summary).toMatchObject({ tradeCount: 1, avgPrice: 95, penaltyCount: 3, totalPlayers: 5 });

    const prs = await sql`SELECT player_id, has_traded, surplus_earned, secret_value FROM player_rounds WHERE round_id = ${roundId}`;
    const totals = await sql`SELECT id, total_surplus FROM players WHERE session_id = ${sessionId}`;
    for (const pr of prs) {
      const total = Number(totals.find((t) => t.id === pr.player_id)!.total_surplus);
      expect(total).toBe(Number(pr.surplus_earned));
      if (!pr.has_traded) expect(total).toBe(-Number(pr.secret_value));
    }
  });

  it('applies a queued shock to the next round', async () => {
    const { sessionId } = await setupSession('pp', ['A', 'B']);
    expect((await api.shock(sessionId, 'pp', 'demand', 'Heatwave', 10)).status).toBe(200);
    const { roundId } = await startRoundWithRoles(sessionId, 'pp');
    const s = await api.getSession(sessionId);
    expect(s.body.currentRound).toMatchObject({ id: roundId, shockDescription: 'Heatwave' });
  });
});
