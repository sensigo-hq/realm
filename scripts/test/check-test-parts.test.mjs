// scripts/test/check-test-parts.test.mjs — the last job of a split test run is red when a part is not
// `success`, when a test file did not run, and when one ran twice. Each on a git repository made here.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { makeIsolatedEnv, makeTempDir, removeTempDir, runNode, scriptPath } from './helpers.mjs';

const put = (path, text) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};

/** Judges a run over two Node versions of a repository with three test files; `change` breaks it. */
function judge(change = () => {}) {
  const { home, env } = makeIsolatedEnv('parts');
  const root = makeTempDir('parts');
  try {
    const files = ['cli/src/a.test.ts', 'cli/src/b.test.ts', 'core/src/c.test.ts'];
    for (const f of [...files, 'cli/src/a.ts']) put(join(root, 'packages', f), '');
    execFileSync('git', ['init', '-q', '.'], { cwd: root, env });
    execFileSync('git', ['add', 'packages'], { cwd: root, env });
    const ran = {
      'tests-24-0': { cli: ['a'], core: ['c'] },
      'tests-24-1': { cli: ['b'] },
      'tests-24.15.0-2': { cli: ['a', 'b'], core: ['c'] },
    };
    const needs = { tests: { result: 'success' }, checks: { result: 'success' } };
    change({ ran, needs });
    for (const [part, packages] of Object.entries(ran)) {
      for (const [name, names] of Object.entries(packages)) {
        const testResults = names.map((n) => ({
          name: `/home/runner/work/realm/realm/packages/${name}/src/${n}.test.ts`,
          assertionResults: [{ status: 'passed' }, { status: 'skipped' }],
        }));
        put(join(root, 'got', part, name, 'test-report.json'), JSON.stringify({ testResults }));
      }
    }
    return runNode(scriptPath('check-test-parts.mjs'), [join(root, 'got'), '--root', root], {
      cwd: root,
      env: { ...env, NEEDS: JSON.stringify(needs), NODE_VERSIONS: '["24","24.15.0"]' },
    });
  } finally {
    removeTempDir(root);
    removeTempDir(home);
  }
}

test('green when every part passed and every test file ran once', () => {
  const r = judge();
  // Red when a file is counted for the wrong package or Node version.
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^\| 24 \| cli \| 2 \| 2 \| 2 \| 2 \| 0 \|$/m);
  assert.match(r.stdout, /^\| 24\.15\.0 \| core \| 1 \| 1 \| 1 \| 1 \| 0 \|$/m);
});

test('red when a test file did not run, and names it with its package and Node version', () => {
  // Red when the files that ran are no longer compared with git's: this run's jobs all passed.
  const one = judge(({ ran }) => delete ran['tests-24-1']);
  assert.equal(one.status, 1);
  assert.match(
    one.stdout,
    /Node 24, package cli: 1 of 2 test files did not run\.\n {2}src\/b\.test\.ts/,
  );
  const whole = judge(({ ran }) => delete ran['tests-24.15.0-2']);
  assert.equal(whole.status, 1);
  assert.match(whole.stdout, /Node 24\.15\.0, package core: 1 of 1 test files did not run/);
});

test('red when a test file ran twice', () => {
  // Red when files are kept in a set, where the second run of one leaves no trace.
  const r = judge(({ ran }) => ran['tests-24-1'].cli.push('a'));
  assert.equal(r.status, 1);
  assert.match(
    r.stdout,
    /Node 24, package cli: 1 test files ran more than once\.\n {2}src\/a\.test\.ts/,
  );
});

test('red when a job is anything but `success`, though every file ran', () => {
  // Red when only `failure` is looked for: GitHub counts a skipped job as passed.
  for (const result of ['failure', 'cancelled', 'skipped', '']) {
    const r = judge(({ needs }) => (needs.checks.result = result));
    assert.equal(r.status, 1, `'${result}' was green`);
    assert.ok(r.stdout.includes(`The job 'checks' is '${result}', not 'success'.`), r.stdout);
  }
});
