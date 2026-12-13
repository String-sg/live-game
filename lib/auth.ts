import { createHash, randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { NextResponse } from 'next/server';
import { sql } from '@/lib/db';

// ─── Responses ───────────────────────────────────────────────────────────────
// Every API response goes through these, so none is cached by a browser or CDN and
// no database error text reaches the client.

const NO_STORE = { 'Cache-Control': 'no-store' };

export function ok(body: unknown) {
  return NextResponse.json(body, { headers: NO_STORE });
}

export function fail(status: number, error: string) {
  return NextResponse.json({ error }, { status, headers: NO_STORE });
}

export function serverError(error: unknown) {
  console.error(error);
  return fail(500, 'Something went wrong. Please try again.');
}

// ─── Players ─────────────────────────────────────────────────────────────────
// A player is whoever holds the random token issued when they joined. Player IDs are
// public (classmates pick trade partners by them), so they are never proof of identity.

export function newPlayerToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export interface AuthedPlayer { id: string; name: string; }

/** The player in this game whose token is in the Authorization header, or null. */
export async function playerFromRequest(req: Request, sessionId: string): Promise<AuthedPlayer | null> {
  const header = req.headers.get('authorization') ?? '';
  const match = /^Bearer ([A-Za-z0-9_-]{20,200})$/.exec(header);
  if (!match) return null;
  const rows = await sql`
    SELECT id, name FROM players
    WHERE token_hash = ${hashToken(match[1])} AND session_id = ${sessionId}
  `;
  return rows[0] ? { id: rows[0].id, name: rows[0].name } : null;
}

// ─── Teachers ────────────────────────────────────────────────────────────────

const SCRYPT = { N: 16384, r: 8, p: 1 };
const KEYLEN = 32;
// Async so a login doesn't block every other request while it hashes (~40 ms).
const scryptAsync = promisify(scrypt) as (pw: string, salt: Buffer, len: number, opts: object) => Promise<Buffer>;

export async function hashPassphrase(passphrase: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scryptAsync(passphrase, salt, KEYLEN, SCRYPT);
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}

function sameBytes(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Checks a passphrase against a stored scrypt hash, or a plaintext value from before hashing. */
export async function verifyPassphrase(passphrase: unknown, stored: string): Promise<boolean> {
  if (typeof passphrase !== 'string' || passphrase.length === 0) return false;
  const [kind, salt, hash, extra] = stored.split('$');
  const expected = Buffer.from(hash ?? '', 'base64');
  if (kind === 'scrypt' && salt && extra === undefined && expected.length === KEYLEN) {
    return sameBytes(await scryptAsync(passphrase, Buffer.from(salt, 'base64'), KEYLEN, SCRYPT), expected);
  }
  // Games created before this change hold the passphrase as typed.
  return sameBytes(createHash('sha256').update(passphrase).digest(), createHash('sha256').update(stored).digest());
}

/**
 * The teacher's passphrase: the x-teacher-passphrase header, URI-encoded because header
 * values lose leading and trailing spaces and can't carry non-Latin-1 text, or a body field.
 */
export function teacherPassphrase(req: Request, body?: { passphrase?: unknown }): unknown {
  const header = req.headers.get('x-teacher-passphrase');
  if (header === null) return body?.passphrase;
  try { return decodeURIComponent(header); } catch { return header; }
}

export async function isTeacher(req: Request, sessionId: string, body?: { passphrase?: unknown }): Promise<boolean> {
  const rows = await sql`SELECT passphrase FROM sessions WHERE id = ${sessionId}`;
  return rows.length > 0 && await verifyPassphrase(teacherPassphrase(req, body), rows[0].passphrase);
}

/**
 * Locks a round's row until the surrounding transaction ends. Every write to a running
 * round (propose, confirm, end) takes this lock first, so they run one at a time and each
 * later statement in the transaction sees the others' committed results.
 */
export const lockRound = (roundId: string) => sql`SELECT id FROM rounds WHERE id = ${roundId} FOR UPDATE`;

// ─── Inputs ──────────────────────────────────────────────────────────────────

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);
export const isPin = (value: unknown): value is string => typeof value === 'string' && /^\d{6}$/.test(value);

export async function readJson(req: Request): Promise<Record<string, any>> {
  try {
    const body = await req.json();
    return body && typeof body === 'object' ? body : {};
  } catch {
    return {};
  }
}

export function newPin(): string {
  // crypto, not Math.random: PINs should not be predictable from earlier ones.
  return String(randomInt(100000, 1000000));
}
