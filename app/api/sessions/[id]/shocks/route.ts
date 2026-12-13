import { sql } from '@/lib/db';
import { fail, isPin, isTeacher, ok, readJson, serverError } from '@/lib/auth';

export async function GET(req: Request, { params }: { params: { id: string } }) {
  try {
    const { id } = params;
    if (!isPin(id)) return fail(404, 'Session not found');
    if (!(await isTeacher(req, id))) return fail(401, 'Unauthorized');
    const shocks = await sql`SELECT * FROM shocks WHERE session_id = ${id} ORDER BY created_at DESC`;
    return ok({ shocks });
  } catch (error) {
    return serverError(error);
  }
}

export async function POST(req: Request, { params }: { params: { id: string } }) {
  try {
    const { id } = params;
    if (!isPin(id)) return fail(404, 'Session not found');
    const body = await readJson(req);
    const { type, description, priceShift } = body;

    const session = await sql`SELECT id FROM sessions WHERE id = ${id}`;
    if (session.length === 0) return fail(404, 'Session not found');
    if (!(await isTeacher(req, id, body))) return fail(401, 'Unauthorized');

    if (type !== 'supply' && type !== 'demand') return fail(400, 'Shock type must be supply or demand');
    const text = typeof description === 'string' ? description.trim() : '';
    if (!text || text.length > 200) return fail(400, 'Describe the shock in 200 characters or fewer');
    const shift = priceShift === undefined || priceShift === null || priceShift === '' ? 10 : Number(priceShift);
    if (!Number.isFinite(shift) || Math.abs(shift) > 100) return fail(400, 'Price shift must be between -100 and 100');

    await sql`
      INSERT INTO shocks (session_id, type, description, price_shift)
      VALUES (${id}, ${type}, ${text}, ${shift})
    `;

    return ok({ success: true });
  } catch (error) {
    return serverError(error);
  }
}
