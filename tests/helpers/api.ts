// Calls the Next.js route handlers directly, the way the app router would.
import { POST as createSession } from '@/app/api/sessions/route';
import { GET as getSession } from '@/app/api/sessions/[id]/route';
import { GET as listPlayers, POST as joinSession } from '@/app/api/sessions/[id]/players/route';
import { GET as getRole } from '@/app/api/sessions/[id]/players/[playerId]/role/route';
import { POST as startRound } from '@/app/api/sessions/[id]/rounds/route';
import { POST as endRound } from '@/app/api/sessions/[id]/rounds/[roundId]/end/route';
import { POST as proposeTrade } from '@/app/api/sessions/[id]/transactions/route';
import { PUT as confirmTrade } from '@/app/api/sessions/[id]/transactions/[transactionId]/confirm/route';
import { POST as addShock } from '@/app/api/sessions/[id]/shocks/route';
import { sql } from './db';

export interface Res { status: number; body: any }

const req = (body?: unknown) =>
  new Request('http://localhost/api', {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

async function call(p: Promise<Response>): Promise<Res> {
  const r = await p;
  return { status: r.status, body: await r.json() };
}

export const api = {
  createSession: (passphrase: string) => call(createSession(req({ passphrase, roundDuration: 300 }))),
  getSession: (id: string) => call(getSession(req(), { params: { id } })),
  join: (id: string, name: string) => call(joinSession(req({ name }), { params: { id } })),
  players: (id: string) => call(listPlayers(req(), { params: { id } })),
  role: (id: string, playerId: string) => call(getRole(req(), { params: { id, playerId } })),
  startRound: (id: string, passphrase: string) => call(startRound(req({ passphrase }), { params: { id } })),
  endRound: (id: string, roundId: string, passphrase: string) =>
    call(endRound(req({ passphrase }), { params: { id, roundId } })),
  propose: (id: string, initiatorId: string, partnerId: string, price: number) =>
    call(proposeTrade(req({ initiatorId, partnerId, price }), { params: { id } })),
  confirm: (id: string, transactionId: string, playerId: string, confirmed = true) =>
    call(confirmTrade(req({ playerId, confirmed }), { params: { id, transactionId } })),
  shock: (id: string, passphrase: string, type: string, description: string, priceShift?: number) =>
    call(addShock(req({ passphrase, type, description, priceShift }), { params: { id } })),
};

/** Creates a session, joins `names`, and returns ids keyed by name. */
export async function setupSession(passphrase: string, names: string[]) {
  const s = await api.createSession(passphrase);
  if (s.status !== 200) throw new Error(`createSession failed: ${JSON.stringify(s.body)}`);
  const sessionId: string = s.body.sessionId;
  const players: Record<string, string> = {};
  for (const n of names) {
    const j = await api.join(sessionId, n);
    players[n] = j.body.player.id;
  }
  return { sessionId, players };
}

/** Starts a round and returns its id with the buyer and seller ids. */
export async function startRoundWithRoles(sessionId: string, passphrase: string) {
  const r = await api.startRound(sessionId, passphrase);
  if (r.status !== 200) throw new Error(`startRound failed: ${JSON.stringify(r.body)}`);
  const roundId: string = r.body.roundId;
  const rows = await sql`SELECT player_id, role FROM player_rounds WHERE round_id = ${roundId}`;
  const buyers = rows.filter((x) => x.role === 'buyer').map((x) => x.player_id as string);
  const sellers = rows.filter((x) => x.role === 'seller').map((x) => x.player_id as string);
  return { roundId, buyers, sellers };
}
