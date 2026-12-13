import { sql } from '@/lib/db';
import { fail, hashPassphrase, newPin, ok, readJson, serverError } from '@/lib/auth';

export async function POST(req: Request) {
  try {
    const { passphrase, roundDuration } = await readJson(req);
    if (typeof passphrase !== 'string' || !passphrase.trim()) return fail(400, 'Passphrase required');
    if (passphrase.length > 200) return fail(400, 'Passphrase is too long');
    const duration = Number.isInteger(roundDuration) && roundDuration >= 30 && roundDuration <= 3600 ? roundDuration : 300;

    const hash = await hashPassphrase(passphrase);
    // Retry on the rare PIN collision instead of failing the teacher's request.
    for (let attempt = 0; attempt < 5; attempt++) {
      const sessionId = newPin();
      const rows = await sql`
        INSERT INTO sessions (id, passphrase, round_duration)
        VALUES (${sessionId}, ${hash}, ${duration})
        ON CONFLICT (id) DO NOTHING
        RETURNING id
      `;
      if (rows.length > 0) return ok({ sessionId });
    }
    return fail(503, 'Could not create a game. Please try again.');
  } catch (error) {
    return serverError(error);
  }
}
