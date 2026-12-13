import { sql } from '@/lib/db';
import { fail, isPin, isTeacher, isUuid, lockRound, ok, playerFromRequest, readJson, serverError } from '@/lib/auth';

export async function GET(req: Request, { params }: { params: { id: string } }) {
  try {
    const { id } = params;
    if (!isPin(id)) return fail(404, 'Session not found');
    // The feed shows everyone's roles and surplus, so it is the teacher's view only.
    if (!(await isTeacher(req, id))) return fail(401, 'Unauthorized');

    const currentRounds = await sql`
      SELECT id FROM rounds
      WHERE session_id = ${id}
      ORDER BY round_number DESC
      LIMIT 1
    `;
    const roundId = currentRounds[0]?.id;

    if (!roundId) return ok({ transactions: [] });

    const transactions = await sql`
      SELECT t.*, p1.name as initiator_name, p2.name as partner_name,
             pr1.role as initiator_role, pr2.role as partner_role
      FROM transactions t
      JOIN players p1 ON t.initiator_id = p1.id
      JOIN players p2 ON t.partner_id = p2.id
      JOIN player_rounds pr1 ON t.initiator_id = pr1.player_id AND pr1.round_id = t.round_id
      JOIN player_rounds pr2 ON t.partner_id = pr2.player_id AND pr2.round_id = t.round_id
      WHERE t.round_id = ${roundId}
      ORDER BY t.created_at DESC
    `;

    return ok({ transactions });
  } catch (error) {
    return serverError(error);
  }
}

export async function POST(req: Request, { params }: { params: { id: string } }) {
  try {
    const { id } = params;
    if (!isPin(id)) return fail(404, 'Session not found');

    // The initiator is whoever holds the token. Any initiatorId in the body is ignored.
    const me = await playerFromRequest(req, id);
    if (!me) return fail(401, 'Please join the game again');

    const { partnerId, price: rawPrice } = await readJson(req);
    if (!isUuid(partnerId)) return fail(400, 'Choose a trading partner');
    if (partnerId === me.id) return fail(400, 'You cannot trade with yourself');
    // A JSON number, or a plain decimal string like "42.50". Nothing else counts as a price.
    const price = typeof rawPrice === 'number' ? rawPrice
      : typeof rawPrice === 'string' && /^\d+(\.\d+)?$/.test(rawPrice) ? Number(rawPrice) : NaN;
    if (!(price >= 0.01 && price <= 1000)) return fail(400, 'Enter a price between $0.01 and $1,000');

    const currentRounds = await sql`
      SELECT id FROM rounds WHERE session_id = ${id} AND status = 'active'
    `;
    const round = currentRounds[0];
    if (!round) return fail(400, 'No active round');

    // Both players must be in this round (and so in this game) and not have traded yet.
    const players = await sql`
      SELECT player_id, has_traded FROM player_rounds
      WHERE round_id = ${round.id} AND player_id IN (${me.id}, ${partnerId})
    `;
    if (players.length !== 2) return fail(400, 'That player is not in this round');
    if (players.some(p => p.has_traded)) return fail(400, 'One or both players have already traded');

    // One open offer per player at a time. Offers made to you don't count, so a classmate
    // can't stop you trading by sending you an offer you don't want. The insert repeats the
    // checks with the round locked, so two quick clicks can't both get through.
    const [, txs] = await sql.transaction([
      lockRound(round.id),
      sql`
        INSERT INTO transactions (round_id, session_id, initiator_id, partner_id, price)
        SELECT ${round.id}::uuid, ${id}, ${me.id}::uuid, ${partnerId}::uuid, ${Math.round(price * 100) / 100}::numeric
        WHERE EXISTS (SELECT 1 FROM rounds WHERE id = ${round.id} AND status = 'active')
          AND NOT EXISTS (SELECT 1 FROM player_rounds WHERE round_id = ${round.id}
                          AND player_id IN (${me.id}, ${partnerId}) AND has_traded)
          AND NOT EXISTS (SELECT 1 FROM transactions WHERE round_id = ${round.id}
                          AND initiator_id = ${me.id} AND status = 'pending')
        RETURNING id
      `,
    ]);
    if (txs.length === 0) return fail(409, 'You already have an offer waiting for an answer');

    return ok({ transactionId: txs[0].id });
  } catch (error) {
    return serverError(error);
  }
}
