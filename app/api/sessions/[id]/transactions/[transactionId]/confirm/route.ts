import { sql } from '@/lib/db';
import { fail, isPin, isUuid, lockRound, ok, playerFromRequest, readJson, serverError } from '@/lib/auth';
import { calculateSurplus } from '@/lib/game';

export async function PUT(req: Request, { params }: { params: { id: string, transactionId: string } }) {
  try {
    const { id, transactionId } = params;
    if (!isPin(id) || !isUuid(transactionId)) return fail(404, 'Transaction not found');

    // Only the player the offer was made to can answer it. Any playerId in the body is ignored.
    const me = await playerFromRequest(req, id);
    if (!me) return fail(401, 'Please join the game again');

    const { confirmed } = await readJson(req);
    if (typeof confirmed !== 'boolean') return fail(400, 'Choose accept or decline');

    const txs = await sql`SELECT * FROM transactions WHERE id = ${transactionId} AND session_id = ${id}`;
    const tx = txs[0];
    if (!tx) return fail(404, 'Transaction not found');
    if (tx.partner_id !== me.id) return fail(403, 'This offer was not made to you');
    if (tx.status !== 'pending') return fail(409, 'Transaction no longer pending');

    if (!confirmed) {
      await sql`UPDATE transactions SET status = 'rejected' WHERE id = ${transactionId} AND status = 'pending'`;
      return ok({ status: 'rejected' });
    }

    // Roles and secret values are fixed for the round, so they can be read up front.
    const rows = await sql`
      SELECT player_id, role, secret_value FROM player_rounds
      WHERE round_id = ${tx.round_id} AND player_id IN (${tx.initiator_id}, ${tx.partner_id})
    `;
    const initiator = rows.find(r => r.player_id === tx.initiator_id);
    const partner = rows.find(r => r.player_id === tx.partner_id);
    if (!initiator || !partner) return fail(400, 'That player is not in this round');

    const price = Number(tx.price);
    const surplus1 = calculateSurplus(initiator.role, Number(initiator.secret_value), price);
    const surplus2 = calculateSurplus(partner.role, Number(partner.secret_value), price);
    const consumerSurplus = initiator.role === 'buyer' ? surplus1 : surplus2;
    const producerSurplus = initiator.role === 'seller' ? surplus1 : surplus2;

    // With the round locked, one statement confirms the offer only if it is still pending,
    // the round is still running and neither player has traded, then records both results
    // and withdraws every other open offer involving either player.
    const [, confirmedRows] = await sql.transaction([
      lockRound(tx.round_id),
      sql`
        WITH t AS (
          UPDATE transactions
          SET status = 'confirmed', confirmed_at = now(),
              consumer_surplus = ${consumerSurplus}, producer_surplus = ${producerSurplus}
          WHERE id = ${transactionId} AND status = 'pending'
            AND EXISTS (SELECT 1 FROM rounds WHERE id = ${tx.round_id} AND status = 'active')
            AND NOT EXISTS (SELECT 1 FROM player_rounds WHERE round_id = ${tx.round_id}
                            AND player_id IN (${tx.initiator_id}, ${tx.partner_id}) AND has_traded)
          RETURNING id
        ), results AS (
          UPDATE player_rounds
          SET has_traded = TRUE,
              surplus_earned = CASE WHEN player_id = ${tx.initiator_id} THEN ${surplus1}::numeric ELSE ${surplus2}::numeric END
          WHERE round_id = ${tx.round_id} AND player_id IN (${tx.initiator_id}, ${tx.partner_id})
            AND EXISTS (SELECT 1 FROM t)
        ), withdrawn AS (
          UPDATE transactions SET status = 'rejected'
          WHERE round_id = ${tx.round_id} AND status = 'pending' AND id <> ${transactionId}
            AND (initiator_id IN (${tx.initiator_id}, ${tx.partner_id}) OR partner_id IN (${tx.initiator_id}, ${tx.partner_id}))
            AND EXISTS (SELECT 1 FROM t)
        )
        SELECT id FROM t
      `,
    ]);
    if (confirmedRows.length === 0) return fail(409, 'This trade can no longer go through');

    return ok({ status: 'confirmed' });
  } catch (error) {
    return serverError(error);
  }
}
