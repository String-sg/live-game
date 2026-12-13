import { sql } from '@/lib/db';
import { fail, isPin, isTeacher, isUuid, ok, playerFromRequest, readJson, serverError } from '@/lib/auth';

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
    const price = Math.round(Number(rawPrice) * 100) / 100;
    if (!Number.isFinite(price) || price <= 0 || price > 1000) return fail(400, 'Enter a price between $0.01 and $1,000');

    const currentRounds = await sql`
      SELECT id, status FROM rounds
      WHERE session_id = ${id}
      ORDER BY round_number DESC
      LIMIT 1
    `;
    const round = currentRounds[0];

    if (!round || round.status !== 'active') {
      return fail(400, 'No active round');
    }

    // Both players must be in this game and in this round.
    const inRound = await sql`
      SELECT pr.player_id FROM player_rounds pr
      JOIN players p ON p.id = pr.player_id
      WHERE pr.round_id = ${round.id} AND p.session_id = ${id}
        AND (pr.player_id = ${me.id} OR pr.player_id = ${partnerId})
    `;
    if (inRound.length !== 2) return fail(400, 'That player is not in this round');

    // Check if either player has already traded
    const traded = await sql`
      SELECT player_id FROM player_rounds
      WHERE round_id = ${round.id} AND has_traded = TRUE AND (player_id = ${me.id} OR player_id = ${partnerId})
    `;
    if (traded.length > 0) {
      return fail(400, 'One or both players have already traded');
    }

    // Check for pending transactions
    const pending = await sql`
      SELECT id FROM transactions
      WHERE round_id = ${round.id} AND status = 'pending' AND (initiator_id = ${me.id} OR partner_id = ${me.id})
    `;
    if (pending.length > 0) {
      return fail(400, 'You already have a pending transaction');
    }

    const txs = await sql`
      INSERT INTO transactions (round_id, session_id, initiator_id, partner_id, price)
      VALUES (${round.id}, ${id}, ${me.id}, ${partnerId}, ${price})
      RETURNING id
    `;

    return ok({ transactionId: txs[0].id });
  } catch (error) {
    return serverError(error);
  }
}
