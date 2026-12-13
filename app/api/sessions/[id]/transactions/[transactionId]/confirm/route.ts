import { sql } from '@/lib/db';
import { fail, isPin, isUuid, ok, playerFromRequest, readJson, serverError } from '@/lib/auth';
import { calculateSurplus } from '@/lib/game';

export async function PUT(req: Request, { params }: { params: { id: string, transactionId: string } }) {
  try {
    const { id, transactionId } = params;
    if (!isPin(id) || !isUuid(transactionId)) return fail(404, 'Transaction not found');

    // Only the player the offer was made to can answer it. Any playerId in the body is ignored.
    const me = await playerFromRequest(req, id);
    if (!me) return fail(401, 'Please join the game again');

    const { confirmed } = await readJson(req);

    const txs = await sql`
      SELECT t.*, r.status AS round_status
      FROM transactions t JOIN rounds r ON r.id = t.round_id
      WHERE t.id = ${transactionId} AND t.session_id = ${id}
    `;
    if (txs.length === 0) return fail(404, 'Transaction not found');
    const tx = txs[0];

    if (tx.partner_id !== me.id) return fail(403, 'This offer was not made to you');
    if (tx.status !== 'pending') return fail(400, 'Transaction no longer pending');
    if (tx.round_status !== 'active') return fail(400, 'This round has ended');

    if (confirmed !== true) {
      await sql`UPDATE transactions SET status = 'rejected' WHERE id = ${transactionId} AND status = 'pending'`;
      return ok({ status: 'rejected' });
    }

    // Get roles and secret values
    const pr1Res = await sql`SELECT * FROM player_rounds WHERE player_id = ${tx.initiator_id} AND round_id = ${tx.round_id}`;
    const pr2Res = await sql`SELECT * FROM player_rounds WHERE player_id = ${tx.partner_id} AND round_id = ${tx.round_id}`;
    const pr1 = pr1Res[0];
    const pr2 = pr2Res[0];
    if (!pr1 || !pr2) return fail(400, 'That player is not in this round');
    if (pr1.has_traded || pr2.has_traded) return fail(400, 'One or both players have already traded');

    const surplus1 = calculateSurplus(pr1.role, parseFloat(pr1.secret_value), parseFloat(tx.price));
    const surplus2 = calculateSurplus(pr2.role, parseFloat(pr2.secret_value), parseFloat(tx.price));

    const consumerSurplus = pr1.role === 'buyer' ? surplus1 : surplus2;
    const producerSurplus = pr1.role === 'seller' ? surplus1 : surplus2;

    // One transaction. The first statement only matches while the offer is still pending
    // and the round still running; the others run only if that one did, so a double
    // click or two racing confirms can't pay out twice.
    const [confirmedRows] = await sql.transaction([
      sql`
        UPDATE transactions
        SET status = 'confirmed', confirmed_at = now(),
            consumer_surplus = ${consumerSurplus}, producer_surplus = ${producerSurplus}
        WHERE id = ${transactionId} AND status = 'pending'
          AND EXISTS (SELECT 1 FROM rounds WHERE id = ${tx.round_id} AND status = 'active')
        RETURNING id
      `,
      sql`
        UPDATE player_rounds
        SET has_traded = TRUE, surplus_earned = ${surplus1}
        WHERE player_id = ${tx.initiator_id} AND round_id = ${tx.round_id}
          AND EXISTS (SELECT 1 FROM transactions WHERE id = ${transactionId} AND confirmed_at = now())
      `,
      sql`
        UPDATE player_rounds
        SET has_traded = TRUE, surplus_earned = ${surplus2}
        WHERE player_id = ${tx.partner_id} AND round_id = ${tx.round_id}
          AND EXISTS (SELECT 1 FROM transactions WHERE id = ${transactionId} AND confirmed_at = now())
      `,
      // Cancel other pending transactions for these players
      sql`
        UPDATE transactions
        SET status = 'rejected'
        WHERE round_id = ${tx.round_id} AND status = 'pending'
          AND (initiator_id = ${tx.initiator_id} OR partner_id = ${tx.initiator_id}
               OR initiator_id = ${tx.partner_id} OR partner_id = ${tx.partner_id})
          AND id != ${transactionId}
          AND EXISTS (SELECT 1 FROM transactions WHERE id = ${transactionId} AND confirmed_at = now())
      `,
    ]);
    if (confirmedRows.length === 0) return fail(409, 'Transaction no longer pending');

    return ok({ status: 'confirmed' });
  } catch (error) {
    return serverError(error);
  }
}
