import { sql } from '@/lib/db';
import { fail, isPin, isTeacher, ok, readJson, serverError } from '@/lib/auth';
import { distributeRoles } from '@/lib/game';

export async function POST(req: Request, { params }: { params: { id: string } }) {
  try {
    const { id } = params;
    if (!isPin(id)) return fail(404, 'Session not found');
    const body = await readJson(req);

    const session = await sql`SELECT id FROM sessions WHERE id = ${id}`;
    if (session.length === 0) return fail(404, 'Session not found');
    if (!(await isTeacher(req, id, body))) return fail(401, 'Unauthorized');

    const active = await sql`SELECT id FROM rounds WHERE session_id = ${id} AND status = 'active'`;
    if (active.length > 0) return fail(409, 'End the current round before starting another');

    // Get current round number
    const rounds = await sql`SELECT COUNT(*) as count FROM rounds WHERE session_id = ${id}`;
    const nextRoundNumber = parseInt(rounds[0].count) + 1;

    // Get pending shocks
    const shocks = await sql`
      SELECT * FROM shocks
      WHERE session_id = ${id} AND applied_to_round IS NULL
    `;
    const shock = shocks[0] || null;

    const supplyShift = shocks.filter(s => s.type === 'supply').reduce((acc, s) => acc + parseFloat(s.price_shift), 0);
    const demandShift = shocks.filter(s => s.type === 'demand').reduce((acc, s) => acc + parseFloat(s.price_shift), 0);

    // Create new round. The rounds_one_active_per_session index also stops a second
    // active round if two start requests race past the check above.
    let roundId: string;
    try {
      const newRounds = await sql`
        INSERT INTO rounds (session_id, round_number, shock_description)
        VALUES (${id}, ${nextRoundNumber}, ${shock?.description || null})
        RETURNING id
      `;
      roundId = newRounds[0].id;
    } catch (error: any) {
      if (error?.code === '23505') return fail(409, 'End the current round before starting another');
      throw error;
    }

    await sql`UPDATE sessions SET status = 'active' WHERE id = ${id}`;

    // Mark shocks as applied
    if (shocks.length > 0) {
      await sql`
        UPDATE shocks SET applied_to_round = ${nextRoundNumber}
        WHERE session_id = ${id} AND applied_to_round IS NULL
      `;
    }

    // Distribute roles
    const players = await sql`SELECT id FROM players WHERE session_id = ${id}`;
    const playerIds = players.map(p => p.id);
    const roles = distributeRoles(playerIds, { supplyShift, demandShift });

    // Insert player rounds
    for (const r of roles) {
      await sql`
        INSERT INTO player_rounds (player_id, round_id, role, secret_value)
        VALUES (${r.playerId}, ${roundId}, ${r.role}, ${r.secretValue})
      `;
    }

    return ok({ roundId });
  } catch (error) {
    return serverError(error);
  }
}
