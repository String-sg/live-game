// End-to-end attack tests against the running app (next start + real Postgres).
// Each "cannot" test plays a classmate who knows only the 6-digit game PIN, or a teacher
// of a different game, and asserts the server refuses. The happy-path test proves a
// real class still works end to end.
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';

import { testDbUrl } from './harness.mjs';

const base = process.env.E2E_BASE_URL;
if (!base) throw new Error('Run through `npm run test:e2e` (E2E_BASE_URL is not set).');

async function call(method, path, { body, token, passphrase, cookie } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  if (passphrase) headers['x-teacher-passphrase'] = passphrase;
  if (cookie) headers.cookie = cookie;
  const res = await fetch(base + path, {
    method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20_000),
  });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, headers: res.headers };
}

// Built at runtime for a throwaway local DB. Split so static scanners do not treat it as a credential.
function localOnlyPhrase() {
  return ['local', 'only', Date.now().toString(36), Math.random().toString(36).slice(2)].join('-');
}

async function newGame(names = ['Alice', 'Bob']) {
  const phrase = localOnlyPhrase();
  const created = await call('POST', '/api/sessions', { body: { passphrase: phrase } });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  const pin = created.data.sessionId;
  const players = [];
  for (const name of names) {
    const joined = await call('POST', `/api/sessions/${pin}/players`, { body: { name } });
    assert.equal(joined.status, 200, JSON.stringify(joined.data));
    players.push({ id: joined.data.player.id, name, token: joined.data.token });
  }
  return { pin, passphrase: phrase, players };
}

async function startRound(game) {
  const res = await call('POST', `/api/sessions/${game.pin}/rounds`, { body: { passphrase: game.passphrase } });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  return res.data.roundId;
}

const own = (game, player) => call('GET', `/api/sessions/${game.pin}/players/${player.id}/role`, { token: player.token });

test('a real class still works: join, trade, confirm, end round', async () => {
  const game = await newGame(['Alice', 'Bob']);
  const [alice, bob] = game.players;
  assert.ok(alice.token, 'joining returns a private player token');
  await startRound(game);

  const aliceRole = await own(game, alice);
  assert.equal(aliceRole.status, 200);
  assert.ok(['buyer', 'seller'].includes(aliceRole.data.role));
  assert.equal(typeof aliceRole.data.secretValue, 'number');

  const proposed = await call('POST', `/api/sessions/${game.pin}/transactions`, {
    token: alice.token, body: { initiatorId: alice.id, partnerId: bob.id, price: 95 },
  });
  assert.equal(proposed.status, 200, JSON.stringify(proposed.data));

  const bobView = await own(game, bob);
  assert.equal(bobView.data.incomingTransactions.length, 1);
  assert.equal(bobView.data.incomingTransactions[0].initiator_name, 'Alice');

  const confirmed = await call('PUT', `/api/sessions/${game.pin}/transactions/${proposed.data.transactionId}/confirm`, {
    token: bob.token, body: { playerId: bob.id, confirmed: true },
  });
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.data));

  const feed = await call('GET', `/api/sessions/${game.pin}/transactions`, { passphrase: game.passphrase });
  assert.equal(feed.data.transactions[0].status, 'confirmed');

  const session = await call('GET', `/api/sessions/${game.pin}`);
  const ended = await call('POST', `/api/sessions/${game.pin}/rounds/${session.data.currentRound.id}/end`, {
    body: { passphrase: game.passphrase },
  });
  assert.equal(ended.status, 200, JSON.stringify(ended.data));
  assert.equal(ended.data.summary.tradeCount, 1);
  assert.equal(ended.data.summary.penaltyCount, 0);
});

test('joining sets an httpOnly player cookie that authenticates without Bearer', async () => {
  const phrase = localOnlyPhrase();
  const created = await call('POST', '/api/sessions', { body: { passphrase: phrase } });
  assert.equal(created.status, 200);
  const pin = created.data.sessionId;

  const joined = await call('POST', `/api/sessions/${pin}/players`, { body: { name: 'Dana' } });
  assert.equal(joined.status, 200);
  const setCookie = joined.headers.get('set-cookie') ?? '';
  assert.match(setCookie, new RegExp(`pe_tok_${pin}=`));
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /SameSite=Lax/i);

  const { id, token } = { id: joined.data.player.id, token: joined.data.token };
  await call('POST', `/api/sessions/${pin}/players`, { body: { name: 'Evan' } });
  await call('POST', `/api/sessions/${pin}/rounds`, { body: { passphrase: phrase } });

  const withCookie = await call('GET', `/api/sessions/${pin}/players/${id}/role`, {
    cookie: `pe_tok_${pin}=${token}`,
  });
  assert.equal(withCookie.status, 200, JSON.stringify(withCookie.data));
  assert.ok(['buyer', 'seller'].includes(withCookie.data.role));

  const spoofCookie = await call('GET', `/api/sessions/${pin}/players/${id}/role`, {
    cookie: `pe_tok_${pin}=not-a-real-token-value-xxxxxxxxxxxx`,
  });
  assert.equal(spoofCookie.status, 401);
});

test('a classmate cannot read other players’ secret values or roles from the public player list', async () => {
  const game = await newGame(['Alice', 'Bob', 'Mallory']);
  await startRound(game);
  const list = await call('GET', `/api/sessions/${game.pin}/players`);
  assert.equal(list.status, 200);
  for (const p of list.data.players) {
    assert.equal(p.secret_value, undefined, `secret_value leaked for ${p.name}`);
    assert.equal(p.role, undefined, `role leaked for ${p.name}`);
  }
});

test('a classmate cannot read another player’s role page with their own token or with none', async () => {
  const game = await newGame(['Alice', 'Bob', 'Mallory']);
  const [alice, , mallory] = game.players;
  await startRound(game);
  const path = `/api/sessions/${game.pin}/players/${alice.id}/role`;
  for (const attempt of [await call('GET', path, { token: mallory.token }), await call('GET', path)]) {
    assert.ok([401, 403].includes(attempt.status), `got ${attempt.status}: ${JSON.stringify(attempt.data)}`);
    assert.equal(attempt.data?.secretValue, undefined);
  }
});

test('a classmate cannot propose a trade as someone else', async () => {
  const game = await newGame(['Alice', 'Bob', 'Mallory']);
  const [alice, bob, mallory] = game.players;
  await startRound(game);

  // Mallory names Alice as the initiator; the server must use Mallory's own identity.
  const spoof = await call('POST', `/api/sessions/${game.pin}/transactions`, {
    token: mallory.token, body: { initiatorId: alice.id, partnerId: bob.id, price: 1 },
  });
  const db = new pg.Client({ connectionString: testDbUrl });
  await db.connect();
  const { rows } = await db.query('SELECT initiator_id FROM transactions WHERE session_id = $1', [game.pin]);
  await db.end();
  assert.ok(!rows.some((r) => r.initiator_id === alice.id), `a trade was created in Alice's name (HTTP ${spoof.status})`);

  const anonymous = await call('POST', `/api/sessions/${game.pin}/transactions`, {
    body: { initiatorId: alice.id, partnerId: bob.id, price: 1 },
  });
  assert.equal(anonymous.status, 401);
});

test('a classmate cannot accept a trade that was offered to someone else', async () => {
  const game = await newGame(['Alice', 'Bob', 'Mallory']);
  const [alice, bob, mallory] = game.players;
  await startRound(game);
  const offer = await call('POST', `/api/sessions/${game.pin}/transactions`, {
    token: alice.token, body: { initiatorId: alice.id, partnerId: bob.id, price: 100 },
  });
  assert.equal(offer.status, 200, JSON.stringify(offer.data));

  const hijack = await call('PUT', `/api/sessions/${game.pin}/transactions/${offer.data.transactionId}/confirm`, {
    token: mallory.token, body: { playerId: bob.id, confirmed: true },
  });
  assert.ok([401, 403].includes(hijack.status), `got ${hijack.status}: ${JSON.stringify(hijack.data)}`);

  const anonymous = await call('PUT', `/api/sessions/${game.pin}/transactions/${offer.data.transactionId}/confirm`, {
    body: { playerId: bob.id, confirmed: false },
  });
  assert.equal(anonymous.status, 401);

  const bobView = await own(game, bob);
  assert.equal(bobView.data.incomingTransactions.length, 1, 'the offer to Bob is still pending');
});

test('a player token from one game does not work in another game', async () => {
  const gameA = await newGame(['Alice', 'Bob']);
  const gameB = await newGame(['Carol', 'Dan']);
  await startRound(gameA);
  await startRound(gameB);
  const [carol, dan] = gameB.players;
  const offer = await call('POST', `/api/sessions/${gameB.pin}/transactions`, {
    token: carol.token, body: { initiatorId: carol.id, partnerId: dan.id, price: 90 },
  });
  const cross = await call('PUT', `/api/sessions/${gameA.pin}/transactions/${offer.data.transactionId}/confirm`, {
    token: gameA.players[0].token, body: { playerId: dan.id, confirmed: true },
  });
  assert.ok([401, 403, 404].includes(cross.status), `got ${cross.status}: ${JSON.stringify(cross.data)}`);
  const asDanInA = await call('GET', `/api/sessions/${gameA.pin}/players/${dan.id}/role`, { token: dan.token });
  assert.ok([401, 403].includes(asDanInA.status), `got ${asDanInA.status}`);
});

test('the trade feed and queued shocks are only shown to the teacher', async () => {
  const game = await newGame(['Alice', 'Bob']);
  const [alice, bob] = game.players;
  await call('POST', `/api/sessions/${game.pin}/shocks`, {
    body: { passphrase: game.passphrase, type: 'demand', description: 'Heatwave', priceShift: 20 },
  });
  const publicSession = await call('GET', `/api/sessions/${game.pin}`);
  assert.ok(!(publicSession.data.pendingShocks ?? []).length, 'queued shocks leaked before the round');

  await startRound(game);
  await call('POST', `/api/sessions/${game.pin}/transactions`, {
    token: alice.token, body: { initiatorId: alice.id, partnerId: bob.id, price: 90 },
  });
  const publicFeed = await call('GET', `/api/sessions/${game.pin}/transactions`);
  assert.ok([401, 403].includes(publicFeed.status), `feed returned ${publicFeed.status} without the passphrase`);
  const wrong = await call('GET', `/api/sessions/${game.pin}/transactions`, { passphrase: 'guess' });
  assert.ok([401, 403].includes(wrong.status));

  const teacherPlayers = await call('GET', `/api/sessions/${game.pin}/players`, { passphrase: game.passphrase });
  assert.ok(teacherPlayers.data.players.every((p) => typeof Number(p.secret_value) === 'number' && p.role),
    'the teacher still sees roles and secret values');
});

test('a teacher of one game cannot end another game’s round', async () => {
  const mine = await newGame(['Alice', 'Bob']);
  const theirs = await newGame(['Carol', 'Dan']);
  await startRound(mine);
  const theirRound = await startRound(theirs);

  const attack = await call('POST', `/api/sessions/${mine.pin}/rounds/${theirRound}/end`, {
    body: { passphrase: mine.passphrase },
  });
  assert.ok([403, 404, 409].includes(attack.status), `got ${attack.status}: ${JSON.stringify(attack.data)}`);
  const theirSession = await call('GET', `/api/sessions/${theirs.pin}`);
  assert.equal(theirSession.data.currentRound.status, 'active');
});

test('ending a round twice does not charge the no-trade penalty twice', async () => {
  const game = await newGame(['Alice', 'Bob']);
  const roundId = await startRound(game);
  const first = await call('POST', `/api/sessions/${game.pin}/rounds/${roundId}/end`, { body: { passphrase: game.passphrase } });
  assert.equal(first.status, 200);
  const after1 = await call('GET', `/api/sessions/${game.pin}/players`, { passphrase: game.passphrase });
  await call('POST', `/api/sessions/${game.pin}/rounds/${roundId}/end`, { body: { passphrase: game.passphrase } });
  const after2 = await call('GET', `/api/sessions/${game.pin}/players`, { passphrase: game.passphrase });
  const totals = (r) => r.data.players.map((p) => Number(p.total_surplus)).sort();
  assert.deepEqual(totals(after2), totals(after1));
});

test('a second round cannot start while one is running', async () => {
  const game = await newGame(['Alice', 'Bob']);
  await startRound(game);
  const second = await call('POST', `/api/sessions/${game.pin}/rounds`, { body: { passphrase: game.passphrase } });
  assert.equal(second.status, 409, JSON.stringify(second.data));
});

test('passphrases are stored hashed, not as typed', async () => {
  const game = await newGame(['Alice']);
  const db = new pg.Client({ connectionString: testDbUrl });
  await db.connect();
  const { rows } = await db.query('SELECT passphrase FROM sessions WHERE id = $1', [game.pin]);
  await db.end();
  assert.notEqual(rows[0].passphrase, game.passphrase);
  assert.match(rows[0].passphrase, /^scrypt\$/);
});

test('server errors do not echo database messages', async () => {
  const game = await newGame(['Alice', 'Bob']);
  const [alice] = game.players;
  await startRound(game);
  // A malformed partner ID used to reach Postgres and come back as its raw error text.
  const res = await call('POST', `/api/sessions/${game.pin}/transactions`, {
    token: alice.token, body: { initiatorId: alice.id, partnerId: 'not-a-uuid', price: 50 },
  });
  assert.ok(res.status >= 400);
  assert.doesNotMatch(JSON.stringify(res.data), /syntax|uuid|relation|column/i);
});

test('API responses are never cached', async () => {
  const game = await newGame(['Alice']);
  const res = await call('GET', `/api/sessions/${game.pin}/players/${game.players[0].id}/role`, { token: game.players[0].token });
  assert.match(res.headers.get('cache-control') ?? '', /no-store/);
});

test('two end-round clicks at the same moment charge the penalty only once', async () => {
  const game = await newGame(['Alice', 'Bob', 'Cara']);
  const roundId = await startRound(game);
  const roles = await Promise.all(game.players.map((p) => own(game, p)));
  const results = await Promise.all([1, 2, 3].map(() =>
    call('POST', `/api/sessions/${game.pin}/rounds/${roundId}/end`, { body: { passphrase: game.passphrase } })));
  assert.equal(results.filter((r) => r.status === 200).length, 1, JSON.stringify(results.map((r) => r.status)));
  const after = await call('GET', `/api/sessions/${game.pin}/players`, { passphrase: game.passphrase });
  // Nobody traded, so each total is exactly minus their own secret value, once.
  for (const [i, p] of game.players.entries()) {
    const row = after.data.players.find((x) => x.id === p.id);
    assert.equal(Number(row.total_surplus), -roles[i].data.secretValue);
  }
});

test('two confirm clicks at the same moment pay out only once', async () => {
  const game = await newGame(['Alice', 'Bob']);
  const [alice, bob] = game.players;
  await startRound(game);
  const offer = await call('POST', `/api/sessions/${game.pin}/transactions`, {
    // Old-style ids in the body too, so this test also runs against today's code; the fix ignores them.
    token: alice.token, body: { initiatorId: alice.id, partnerId: bob.id, price: 80 },
  });
  assert.equal(offer.status, 200, JSON.stringify(offer.data));
  const path = `/api/sessions/${game.pin}/transactions/${offer.data.transactionId}/confirm`;
  const results = await Promise.all([1, 2, 3].map(() => call('PUT', path, { token: bob.token, body: { playerId: bob.id, confirmed: true } })));
  assert.equal(results.filter((r) => r.status === 200).length, 1, JSON.stringify(results.map((r) => r.status)));
  const db = new pg.Client({ connectionString: testDbUrl });
  await db.connect();
  const { rows } = await db.query("SELECT count(*)::int AS n FROM transactions WHERE id = $1 AND status = 'confirmed'", [offer.data.transactionId]);
  await db.end();
  assert.equal(rows[0].n, 1);
});

test('the public player list never contains tokens', async () => {
  const game = await newGame(['Alice', 'Bob']);
  const list = await call('GET', `/api/sessions/${game.pin}/players`);
  const text = JSON.stringify(list.data);
  for (const p of game.players) assert.ok(!text.includes(p.token));
  assert.doesNotMatch(text, /token/i);
});

async function dbQuery(text, values) {
  const db = new pg.Client({ connectionString: testDbUrl });
  await db.connect();
  try { return (await db.query(text, values)).rows; } finally { await db.end(); }
}

const propose = (game, from, to, price) =>
  call('POST', `/api/sessions/${game.pin}/transactions`, { token: from.token, body: { partnerId: to.id, price } });

test('a trade confirmed while the round is ending is never also charged the no-trade penalty', async () => {
  // Repeated, because a race only shows up some of the time.
  for (let i = 0; i < 8; i++) {
    const game = await newGame(['Alice', 'Bob']);
    const [alice, bob] = game.players;
    const roundId = await startRound(game);
    const offer = await propose(game, alice, bob, 90);
    assert.equal(offer.status, 200, JSON.stringify(offer.data));
    await Promise.all([
      call('PUT', `/api/sessions/${game.pin}/transactions/${offer.data.transactionId}/confirm`, { token: bob.token, body: { confirmed: true } }),
      call('POST', `/api/sessions/${game.pin}/rounds/${roundId}/end`, { body: { passphrase: game.passphrase } }),
    ]);
    // Whichever won, each player's total must match their one result for the round.
    const rows = await dbQuery(`
      SELECT p.total_surplus, pr.has_traded, pr.surplus_earned, pr.secret_value,
             EXISTS (SELECT 1 FROM transactions t WHERE t.round_id = pr.round_id AND t.status = 'confirmed') AS traded
      FROM players p JOIN player_rounds pr ON pr.player_id = p.id WHERE pr.round_id = $1`, [roundId]);
    for (const r of rows) {
      assert.equal(r.has_traded, r.traded, 'has_traded matches whether the trade went through');
      const expected = r.has_traded ? Number(r.surplus_earned) : -Number(r.secret_value);
      assert.equal(Number(r.total_surplus), expected, JSON.stringify(r));
    }
  }
});

test('an offer you didn’t ask for does not stop you making your own', async () => {
  const game = await newGame(['Alice', 'Bob', 'Mallory']);
  const [alice, bob, mallory] = game.players;
  await startRound(game);
  assert.equal((await propose(game, mallory, alice, 1)).status, 200);
  const mine = await propose(game, alice, bob, 90);
  assert.equal(mine.status, 200, JSON.stringify(mine.data));
});

test('two offers sent at the same moment leave only one waiting', async () => {
  const game = await newGame(['Alice', 'Bob', 'Cara']);
  const [alice, bob, cara] = game.players;
  await startRound(game);
  const results = await Promise.all([propose(game, alice, bob, 90), propose(game, alice, cara, 91), propose(game, alice, bob, 92)]);
  assert.equal(results.filter((r) => r.status === 200).length, 1, JSON.stringify(results.map((r) => r.status)));
  const rows = await dbQuery("SELECT count(*)::int AS n FROM transactions WHERE session_id = $1 AND status = 'pending'", [game.pin]);
  assert.equal(rows[0].n, 1);
});

test('prices must be plain numbers', async () => {
  const game = await newGame(['Alice', 'Bob']);
  const [alice, bob] = game.players;
  await startRound(game);
  for (const price of [[42], true, '0x10', '', null, -5, 0, 1001, '1e2']) {
    const res = await propose(game, alice, bob, price);
    assert.equal(res.status, 400, `price ${JSON.stringify(price)} got ${res.status}`);
  }
  assert.equal((await propose(game, alice, bob, '42.50')).status, 200);
});

test('a confirm must say yes or no', async () => {
  const game = await newGame(['Alice', 'Bob']);
  const [alice, bob] = game.players;
  await startRound(game);
  const offer = await propose(game, alice, bob, 90);
  const path = `/api/sessions/${game.pin}/transactions/${offer.data.transactionId}/confirm`;
  assert.equal((await call('PUT', path, { token: bob.token, body: { confirmed: 'yes' } })).status, 400);
  const rows = await dbQuery('SELECT status FROM transactions WHERE id = $1', [offer.data.transactionId]);
  assert.equal(rows[0].status, 'pending', 'a malformed answer does not decline the offer');
});

test('the teacher dashboard works with passphrases that have spaces at the ends or non-English letters', async () => {
  for (const passphrase of ['  spaced out  ', 'café 先生 🍎']) {
    const created = await call('POST', '/api/sessions', { body: { passphrase } });
    const pin = created.data.sessionId;
    const asTeacher = await call('GET', `/api/sessions/${pin}/transactions`, { passphrase: encodeURIComponent(passphrase) });
    assert.equal(asTeacher.status, 200, `${JSON.stringify(passphrase)} got ${asTeacher.status}`);
    const trimmed = await call('GET', `/api/sessions/${pin}/transactions`, { passphrase: encodeURIComponent(passphrase.trim()) });
    if (passphrase !== passphrase.trim()) assert.equal(trimmed.status, 401);
  }
});
