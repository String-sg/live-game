import { randomUUID } from 'node:crypto';
import { sql } from '@/lib/db';
import { fail, isPin, isTeacher, ok, readJson, serverError } from '@/lib/auth';
import { distributeRoles } from '@/lib/game';

export async function POST(req: Request, { params }: { params: { id: string } }) {
  try {
    const { id } = params;
    if (!isPin(id)) return fail(404, 'Session not found');
    if (!(await isTeacher(req, id, await readJson(req)))) return fail(401, 'Unauthorized');

    const active = await sql`SELECT id FROM rounds WHERE session_id = ${id} AND status = 'active'`;
    if (active.length > 0) return fail(409, 'End the current round before starting another');

    const [{ count }] = await sql`SELECT count(*)::int AS count FROM rounds WHERE session_id = ${id}`;
    const roundNumber = count + 1;
    const shocks = await sql`SELECT id, type, description, price_shift FROM shocks WHERE session_id = ${id} AND applied_to_round IS NULL`;
    const shift = (type: string) => shocks.filter(s => s.type === type).reduce((sum, s) => sum + Number(s.price_shift), 0);
    const players = await sql`SELECT id FROM players WHERE session_id = ${id}`;
    const roles = distributeRoles(players.map(p => p.id), { supplyShift: shift('supply'), demandShift: shift('demand') });

    // All or nothing: the round, everyone's role and the shocks it used. The
    // rounds_one_active_per_session index stops a second active round if two starts race.
    const roundId = randomUUID();
    try {
      await sql.transaction([
        sql`
          INSERT INTO rounds (id, session_id, round_number, shock_description)
          VALUES (${roundId}, ${id}, ${roundNumber}, ${shocks[0]?.description ?? null})
        `,
        sql`UPDATE sessions SET status = 'active' WHERE id = ${id}`,
        sql`UPDATE shocks SET applied_to_round = ${roundNumber} WHERE id = ANY(${shocks.map(s => s.id)}::uuid[])`,
        sql`
          INSERT INTO player_rounds (player_id, round_id, role, secret_value)
          SELECT player_id, ${roundId}::uuid, role, secret_value
          FROM unnest(${roles.map(r => r.playerId)}::uuid[], ${roles.map(r => r.role)}::text[],
                      ${roles.map(r => r.secretValue)}::numeric[]) AS r(player_id, role, secret_value)
        `,
      ]);
    } catch (error: any) {
      if (error?.code === '23505') return fail(409, 'End the current round before starting another');
      throw error;
    }

    return ok({ roundId });
  } catch (error) {
    return serverError(error);
  }
}
