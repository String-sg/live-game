// Test-only stand-in for Neon's HTTP query endpoint, backed by a real local Postgres.
// The app keeps using @neondatabase/serverless unchanged; lib/db.ts points the driver
// here only when NEON_TEST_FETCH_ENDPOINT is set (never on Vercel).
import http from 'node:http';
import pg from 'pg';

// Return every column as Postgres text, like Neon does with Neon-Raw-Text-Output;
// the Neon driver then parses it with the same type parsers as in production.
const rawText = { getTypeParser: () => (value) => value };

const ISOLATION = {
  ReadUncommitted: 'READ UNCOMMITTED',
  ReadCommitted: 'READ COMMITTED',
  RepeatableRead: 'REPEATABLE READ',
  Serializable: 'SERIALIZABLE',
};

function toNeon(result) {
  return {
    command: result.command,
    rowCount: result.rowCount,
    rows: result.rows,
    fields: result.fields.map((f) => ({ name: f.name, dataTypeID: f.dataTypeID })),
    rowAsArray: true,
  };
}

const run = (client, q) => client.query({ text: q.query, values: q.params, rowMode: 'array', types: rawText });

export async function startNeonShim({ connectionString, port = 0 }) {
  const pool = new pg.Pool({ connectionString, max: 10 });
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const client = await pool.connect();
    try {
      const payload = JSON.parse(body);
      let out;
      if (Array.isArray(payload.queries)) {
        const level = ISOLATION[req.headers['neon-batch-isolation-level']] ?? 'READ COMMITTED';
        await client.query(`BEGIN ISOLATION LEVEL ${level}`);
        try {
          const results = [];
          for (const q of payload.queries) results.push(toNeon(await run(client, q)));
          await client.query('COMMIT');
          out = { results };
        } catch (error) {
          await client.query('ROLLBACK');
          throw error;
        }
      } else {
        out = toNeon(await run(client, payload));
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(out));
    } catch (error) {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ message: error.message, code: error.code }));
    } finally {
      client.release();
    }
  });
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  const { port: bound } = server.address();
  return {
    url: `http://127.0.0.1:${bound}/sql`,
    close: async () => { await new Promise((r) => server.close(r)); await pool.end(); },
  };
}
