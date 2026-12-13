import { sql } from '@/lib/db';
import {
  fail, hashToken, isPin, isTeacher, newPlayerToken, ok,
  playerCookieHeader, readJson, serverError,
} from '@/lib/auth';

export async function GET(req: Request, { params }: { params: { id: string } }) {
  try {
    const { id } = params;
    if (!isPin(id)) return fail(404, 'Session not found');

    // Classmates see names and IDs only (to pick a trade partner). Roles, secret values
    // and scores are for the teacher's dashboard.
    if (!(await isTeacher(req, id))) {
      const players = await sql`
        SELECT id, name FROM players WHERE session_id = ${id} ORDER BY joined_at ASC
      `;
      return ok({ players });
    }

    const currentRounds = await sql`
      SELECT * FROM rounds
      WHERE session_id = ${id}
      ORDER BY round_number DESC
      LIMIT 1
    `;
    const currentRound = currentRounds[0];

    const players = await sql`
      SELECT p.id, p.name, p.total_surplus, pr.role, pr.has_traded, pr.surplus_earned, pr.secret_value
      FROM players p
      LEFT JOIN player_rounds pr ON p.id = pr.player_id AND pr.round_id = ${currentRound?.id || null}
      WHERE p.session_id = ${id}
      ORDER BY p.joined_at ASC
    `;

    return ok({ players });
  } catch (error) {
    return serverError(error);
  }
}

export async function POST(req: Request, { params }: { params: { id: string } }) {
  try {
    const { id } = params;
    if (!isPin(id)) return fail(404, 'Session not found');
    const { name } = await readJson(req);
    const trimmed = typeof name === 'string' ? name.trim() : '';
    if (!trimmed) return fail(400, 'Name required');
    if (trimmed.length > 40) return fail(400, 'Name must be 40 characters or fewer');

    const session = await sql`SELECT status FROM sessions WHERE id = ${id}`;
    if (session.length === 0) return fail(404, 'Session not found');
    if (session[0].status !== 'lobby') return fail(400, 'Session already started');

    // The token is set as an httpOnly cookie and returned once for API clients/tests.
    // Only its hash is stored.
    const token = newPlayerToken();
    const players = await sql`
      INSERT INTO players (session_id, name, token_hash)
      VALUES (${id}, ${trimmed}, ${hashToken(token)})
      RETURNING id, name
    `;

    return ok(
      { player: players[0], token },
      { headers: { 'Set-Cookie': playerCookieHeader(id, token, req) } },
    );
  } catch (error) {
    return serverError(error);
  }
}
