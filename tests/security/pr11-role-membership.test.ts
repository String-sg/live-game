// PR #11: the role endpoint must only answer for players of that session.
// On main this path does not leak another session's secret value, because the
// round lookup is already scoped to the URL session; it answers 200 with nulls.
// The fix is hardening: non-members now get 404.
import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('@/lib/db', () => import('../helpers/db'));
import { resetDb } from '../helpers/db';
import { api, setupSession, startRoundWithRoles } from '../helpers/api';

beforeEach(resetDb);

describe('PR #11: role endpoint checks session membership', () => {
  it('returns 404 for a player from another session', async () => {
    const a = await setupSession('a', ['A1', 'A2']);
    const b = await setupSession('b', ['B1', 'B2']);
    await startRoundWithRoles(a.sessionId, 'a');
    await startRoundWithRoles(b.sessionId, 'b');

    const res = await api.role(a.sessionId, b.players.B1);
    expect(res.status).toBe(404);
    expect(res.body.secretValue).toBeUndefined();
  });

  it('still returns role and secret to a member', async () => {
    const a = await setupSession('a', ['A1', 'A2']);
    await startRoundWithRoles(a.sessionId, 'a');
    const res = await api.role(a.sessionId, a.players.A1);
    expect(res.status).toBe(200);
    expect(['buyer', 'seller']).toContain(res.body.role);
    expect(typeof res.body.secretValue).toBe('number');
  });
});
