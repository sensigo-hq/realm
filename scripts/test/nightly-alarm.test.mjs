// scripts/test/nightly-alarm.test.mjs — what the alarm of the nightly tests writes, and where. `gh` is
// a stand-in that answers from a file and keeps what it is sent; nothing reaches GitHub.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { cleanEnv, makeTempDir, removeTempDir, runNode, scriptPath } from './helpers.mjs';

const TITLE = 'The nightly tests failed';
const BOT = { login: 'github-actions[bot]' };

const GH = `#!/usr/bin/env node
const { readFileSync, writeFileSync } = require('node:fs');
const path = process.argv.slice(3).find((a) => a.startsWith('repos/'));
if (process.argv.includes('--input')) {
  writeFileSync(process.env.SENT, JSON.stringify({ path, body: JSON.parse(readFileSync(0, 'utf-8')) }));
  console.log('{"html_url":"https://github.com/o/r/issues/7"}');
} else if (path.includes('/jobs')) {
  const job = (name, conclusion) => ({ name, conclusion });
  console.log(JSON.stringify([{ jobs: [job('part 1', 'success'), job('part 2', 'failure')] },
    { jobs: [job('part 3', 'cancelled'), job('alarm', null)] }]));
} else console.log(process.env.ISSUES);
`;

/** Raises the alarm with these issues open; what was sent to GitHub. */
function raise(issues, more = {}) {
  const dir = makeTempDir('alarm');
  try {
    writeFileSync(join(dir, 'gh'), GH);
    chmodSync(join(dir, 'gh'), 0o755);
    const sent = join(dir, 'sent.json');
    const env = cleanEnv({
      PATH: dir + delimiter + process.env.PATH,
      SENT: sent,
      ISSUES: JSON.stringify([issues]),
      GITHUB_REPOSITORY: 'o/r',
      GITHUB_RUN_ID: '42',
      GITHUB_SERVER_URL: 'https://github.com',
      GITHUB_REF_NAME: 'main',
      GITHUB_SHA: '0123456789abcdef',
      ...more,
    });
    const r = runNode(scriptPath('nightly-alarm.mjs'), [], { cwd: dir, env });
    assert.equal(r.status, 0, r.stderr);
    return existsSync(sent) ? JSON.parse(readFileSync(sent, 'utf-8')) : undefined;
  } finally {
    removeTempDir(dir);
  }
}

test('no issue open: opens one, with the run and the parts that failed', () => {
  // Red when a part that passed, or the alarm's own job, is listed, or a second page is not read.
  assert.deepEqual(raise([]), {
    path: 'repos/o/r/issues',
    body: {
      title: TITLE,
      body: [
        'The full test suite failed on main, commit 01234567.',
        'Run: https://github.com/o/r/actions/runs/42',
        '',
        'Failed parts:',
        '- part 2',
        '- part 3',
        '',
        'The reason is in the log of each failed part. When the cause is fixed and a nightly run is green, close this issue.',
      ].join('\n'),
    },
  });
});

test('its issue is open: adds a comment to it', () => {
  // Red when a second issue is opened.
  const sent = raise([{ number: 5, title: TITLE, user: BOT }], { TEST_THE_ALARM: 'true' });
  assert.equal(sent.path, 'repos/o/r/issues/5/comments');
  assert.match(sent.body.body, /^This is a test of the alarm\.\n/);
});

test("somebody else's issue with the same title is not taken for it", () => {
  // Red when the author, or the whole title, is not looked at.
  const sent = raise([
    { number: 8, title: TITLE, user: { login: 'somebody' } },
    { number: 9, title: `${TITLE} again`, user: BOT },
  ]);
  assert.equal(sent.path, 'repos/o/r/issues');
});
