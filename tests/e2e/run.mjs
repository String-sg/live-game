#!/usr/bin/env node
// npm run test:e2e: starts the stack once, then runs the API attack tests (node:test)
// and the browser classroom flow (Playwright) against it.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { startStack } from './harness.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const only = process.argv[2]; // 'api', 'ui' or undefined for both

// Async on purpose: the Neon stand-in runs in this process, so a blocking spawnSync
// would stop it from answering the app's queries.
const runChild = (cmd, args, env) => new Promise((resolve) => {
  spawn(cmd, args, { cwd: root, env, stdio: 'inherit' }).on('exit', (code) => resolve(code));
});

const stack = await startStack();
const env = { ...process.env, E2E_BASE_URL: stack.baseUrl };
let failed = false;
try {
  if (only !== 'ui') {
    const code = await runChild(process.execPath,
      ['--test', '--test-reporter=spec', '--test-concurrency=1', 'tests/e2e/api.test.mjs'], env);
    failed ||= code !== 0;
  }
  if (only !== 'api') {
    const code = await runChild(path.join(root, 'node_modules/.bin/playwright'),
      ['test', '--config', 'tests/e2e/playwright.config.mjs'], env);
    failed ||= code !== 0;
  }
} finally {
  await stack.stop();
}
if (failed) {
  console.error('\nServer log tail:\n' + stack.log().split('\n').slice(-40).join('\n'));
  process.exit(1);
}
