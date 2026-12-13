import { sql } from '@/lib/db';
import { fail, isPin, isTeacher, ok, serverError } from '@/lib/auth';

export async function GET(req: Request, { params }: { params: { id: string } }) {
  try {
    const { id } = params;
    if (!isPin(id)) return fail(404, 'Session not found');

    const sessions = await sql`SELECT id, status, round_duration FROM sessions WHERE id = ${id}`;
    if (sessions.length === 0) return fail(404, 'Session not found');
    const session = sessions[0];

    const currentRounds = await sql`
      SELECT * FROM rounds
      WHERE session_id = ${id}
      ORDER BY round_number DESC
      LIMIT 1
    `;
    const currentRound = currentRounds[0] || null;

    const players = await sql`SELECT COUNT(*) as count FROM players WHERE session_id = ${id}`;
    const playerCount = parseInt(players[0].count);

    // Queued shocks are the teacher's surprise for the next round.
    const pendingShocks = await isTeacher(req, id)
      ? await sql`SELECT * FROM shocks WHERE session_id = ${id} AND applied_to_round IS NULL`
      : [];

    return ok({
      session: {
        id: session.id,
        status: session.status,
        round_duration: session.round_duration
      },
      currentRound: currentRound ? {
        id: currentRound.id,
        roundNumber: currentRound.round_number,
        status: currentRound.status,
        shockDescription: currentRound.shock_description
      } : null,
      playerCount,
      pendingShocks
    });
  } catch (error) {
    return serverError(error);
  }
}
