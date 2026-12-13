import { sql } from '@/lib/db';
import { fail, isPin, isTeacher, isUuid, lockRound, ok, readJson, serverError } from '@/lib/auth';

export async function POST(req: Request, { params }: { params: { id: string, roundId: string } }) {
  try {
    const { id, roundId } = params;
    if (!isPin(id) || !isUuid(roundId)) return fail(404, 'Round not found');
    if (!(await isTeacher(req, id, await readJson(req)))) return fail(401, 'Unauthorized');

    // With the round locked (so no trade is half-confirmed), one statement ends it, charges
    // the no-trade penalty to players who didn't trade and adds each result to their total.
    // It does nothing if the round has already ended.
    const [, ended] = await sql.transaction([
      lockRound(roundId),
      sql`
        WITH ended AS (
          UPDATE rounds SET status = 'ended', ended_at = now()
          WHERE id = ${roundId} AND session_id = ${id} AND status = 'active'
          RETURNING id
        ), results AS (
          UPDATE player_rounds pr
          SET surplus_earned = CASE WHEN pr.has_traded THEN pr.surplus_earned ELSE -pr.secret_value END
          FROM ended WHERE pr.round_id = ended.id
          RETURNING pr.player_id, pr.surplus_earned
        ), totals AS (
          UPDATE players p SET total_surplus = p.total_surplus + results.surplus_earned
          FROM results WHERE p.id = results.player_id
        )
        SELECT id FROM ended
      `,
    ]);
    if (ended.length === 0) return fail(409, 'This round has already ended');

    const [summary] = await sql`
      SELECT
        (SELECT count(*) FROM player_rounds WHERE round_id = ${roundId})::int AS "totalPlayers",
        (SELECT count(*) FROM player_rounds WHERE round_id = ${roundId} AND NOT has_traded)::int AS "penaltyCount",
        count(*)::int AS "tradeCount",
        coalesce(round(avg(price), 2), 0)::float AS "avgPrice"
      FROM transactions WHERE round_id = ${roundId} AND status = 'confirmed'
    `;
    return ok({ summary });
  } catch (error) {
    return serverError(error);
  }
}
