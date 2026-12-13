import { sql } from '@/lib/db';
import { fail, isPin, isTeacher, isUuid, ok, readJson, serverError } from '@/lib/auth';

export async function POST(req: Request, { params }: { params: { id: string, roundId: string } }) {
  try {
    const { id, roundId } = params;
    if (!isPin(id) || !isUuid(roundId)) return fail(404, 'Round not found');
    const body = await readJson(req);

    const session = await sql`SELECT id FROM sessions WHERE id = ${id}`;
    if (session.length === 0) return fail(404, 'Session not found');
    if (!(await isTeacher(req, id, body))) return fail(401, 'Unauthorized');

    const round = await sql`SELECT status FROM rounds WHERE id = ${roundId} AND session_id = ${id}`;
    if (round.length === 0) return fail(404, 'Round not found');
    if (round[0].status !== 'active') return fail(409, 'This round has already ended');

    // One transaction: end the round, then apply no-trade penalties and add each
    // player's result to their total. Only the request that actually flips the round
    // to 'ended' applies them: now() is the same for every statement in a transaction,
    // so `ended_at = now()` is true only for the transaction that ended it.
    const [ended] = await sql.transaction([
      sql`
        UPDATE rounds SET status = 'ended', ended_at = now()
        WHERE id = ${roundId} AND session_id = ${id} AND status = 'active'
        RETURNING id
      `,
      sql`
        UPDATE player_rounds SET surplus_earned = -secret_value
        WHERE round_id = ${roundId} AND has_traded = FALSE
          AND EXISTS (SELECT 1 FROM rounds WHERE id = ${roundId} AND ended_at = now())
      `,
      sql`
        UPDATE players p SET total_surplus = p.total_surplus + pr.surplus_earned
        FROM player_rounds pr
        WHERE pr.player_id = p.id AND pr.round_id = ${roundId}
          AND EXISTS (SELECT 1 FROM rounds WHERE id = ${roundId} AND ended_at = now())
      `,
    ]);
    if (ended.length === 0) return fail(409, 'This round has already ended');

    // Get summary
    const playerRounds = await sql`SELECT has_traded FROM player_rounds WHERE round_id = ${roundId}`;
    const txs = await sql`SELECT price FROM transactions WHERE round_id = ${roundId} AND status = 'confirmed'`;
    const tradeCount = txs.length;
    const avgPrice = tradeCount > 0 ? txs.reduce((acc, t) => acc + parseFloat(t.price), 0) / tradeCount : 0;
    const penaltyCount = playerRounds.filter(pr => !pr.has_traded).length;

    return ok({
      summary: {
        tradeCount,
        avgPrice: Math.round(avgPrice * 100) / 100,
        penaltyCount,
        totalPlayers: playerRounds.length
      }
    });
  } catch (error) {
    return serverError(error);
  }
}
