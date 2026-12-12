// In-memory Postgres (PGlite) standing in for Neon in tests.
// Test files replace '@/lib/db' with this module:
//   vi.mock('@/lib/db', () => import('./helpers/db'));
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'fs';
import path from 'path';

const schema = readFileSync(path.resolve(__dirname, '../../db/schema.sql'), 'utf8');

export const db = new PGlite();
const ready = db.exec(schema);

type Row = Record<string, any>;

// Same calling convention as neon(): sql`SELECT ... ${value}` resolves to rows.
export async function sql(strings: TemplateStringsArray, ...values: unknown[]): Promise<Row[]> {
  await ready;
  const text = strings.reduce((acc, s, i) => acc + s + (i < values.length ? `$${i + 1}` : ''), '');
  const res = await db.query<Row>(text, values as any[]);
  return res.rows;
}

export async function resetDb() {
  await ready;
  await db.exec('TRUNCATE shocks, transactions, player_rounds, rounds, players, sessions CASCADE');
}
