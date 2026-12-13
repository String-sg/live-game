import { sql } from '@/lib/db';
import { fail, isPin, ok, playerFromRequest, serverError } from '@/lib/auth';

export async function GET(req: Request, { params }: { params: { id: string, playerId: string } }) {
  try {
    const { id, playerId } = params;
    if (!isPin(id)) return fail(404, 'Session not found');

    // Only the player themselves may read their role, secret value and offers.
    const me = await playerFromRequest(req, id);
    if (!me) return fail(401, 'Please join the game again');
    if (me.id !== playerId) return fail(403, 'You can only see your own role');

    const sessionRes = await sql`SELECT status FROM sessions WHERE id = ${id}`;
    if (sessionRes.length === 0) return fail(404, 'Session not found');
    const sessionStatus = sessionRes[0].status;

    const totals = await sql`SELECT total_surplus FROM players WHERE id = ${me.id}`;
    const totalSurplus = parseFloat(totals[0].total_surplus);

    const currentRounds = await sql`
      SELECT * FROM rounds
      WHERE session_id = ${id}
      ORDER BY round_number DESC
      LIMIT 1
    `;
    const currentRound = currentRounds[0];

    if (!currentRound) {
      return ok({
        sessionStatus, totalSurplus,
        role: null, secretValue: null,
        hasTraded: false, surplusEarned: 0,
        roundNumber: null, roundStatus: null
      });
    }

    const playerRounds = await sql`
      SELECT * FROM player_rounds
      WHERE player_id = ${me.id} AND round_id = ${currentRound.id}
    `;
    const pr = playerRounds[0];

    const incomingTx = await sql`
      SELECT t.id, t.price, t.initiator_id, p.name as initiator_name
      FROM transactions t
      JOIN players p ON t.initiator_id = p.id
      WHERE t.round_id = ${currentRound.id} AND t.partner_id = ${me.id} AND t.status = 'pending'
      ORDER BY t.created_at DESC
    `;

    const outgoingTx = await sql`
      SELECT t.id, t.price, t.partner_id, p.name as partner_name
      FROM transactions t
      JOIN players p ON t.partner_id = p.id
      WHERE t.round_id = ${currentRound.id} AND t.initiator_id = ${me.id} AND t.status = 'pending'
      LIMIT 1
    `;

    return ok({
      sessionStatus, totalSurplus,
      role: pr?.role || null,
      secretValue: pr ? parseFloat(pr.secret_value) : null,
      hasTraded: pr?.has_traded || false,
      surplusEarned: pr ? parseFloat(pr.surplus_earned) : 0,
      roundNumber: currentRound.round_number,
      roundStatus: currentRound.status,
      shockDescription: currentRound.shock_description,
      incomingTransaction: incomingTx[0] || null,
      incomingTransactions: incomingTx.length > 0 ? incomingTx : [],
      outgoingTransaction: outgoingTx[0] || null
    });
  } catch (error) {
    return serverError(error);
  }
}
