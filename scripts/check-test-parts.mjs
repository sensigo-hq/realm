#!/usr/bin/env node
// The last word on a split test run: did every part pass, and did the parts together run every test
// file there is?
//
// The suite runs in parts, each on a machine of its own (.github/workflows/tests.yml). A part that is
// lost, or a setting that hides a test file, would otherwise leave a green run that tested less. So
// this is green only when
//  - every job waited for is exactly `success`: failed, cancelled, skipped and empty are all red
//    (GitHub itself counts a skipped job as passed); and
//  - for each Node version, the test files that ran, added over the parts, are the test files in git:
//    none missing, none twice. Git is asked, not vitest: a wrong vitest setting must not hide a file
//    from both sides.
//
// Usage: node scripts/check-test-parts.mjs <folder> [--root <dir>]
//   <folder>       one folder per part, named `tests-<node>-<number>`, with the part's vitest reports
//   NEEDS          the jobs waited for, as GitHub's `toJSON(needs)` gives them
//   NODE_VERSIONS  the Node versions that had to run, as a JSON list
// It needs no npm install: only what Node has.

import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const SHOWN = 20;
const [folder, ...rest] = process.argv.slice(2);
const root = rest[0] === '--root' ? rest[1] : process.cwd();
const needs = JSON.parse(process.env.NEEDS ?? '{}');
const versions = JSON.parse(process.env.NODE_VERSIONS || '[]');

const problems = [];
const say = (title, files) => {
  const more = files.length > SHOWN ? [`  and ${files.length - SHOWN} more`] : [];
  problems.push([title, ...files.slice(0, SHOWN).map((f) => `  ${f}`), ...more].join('\n'));
};

if (Object.keys(needs).length === 0) say('No job to wait for was named.', []);
for (const [job, { result }] of Object.entries(needs)) {
  if (result !== 'success') say(`The job '${job}' is '${result}', not 'success'.`, []);
}

/** The test files git has, by package. */
const onDisk = new Map();
const tracked = execFileSync('git', ['ls-files', '-z', 'packages'], {
  cwd: root,
  encoding: 'utf-8',
});
for (const path of tracked.split('\0')) {
  const [, name, file] = /^packages\/([^/]+)\/(.+\.(?:test|spec)\.[cm]?[jt]sx?)$/.exec(path) ?? [];
  if (file === undefined) continue;
  if (!onDisk.has(name)) onDisk.set(name, []);
  onDisk.get(name).push(file);
}
if (onDisk.size === 0) say('Git has no test file under packages/.', []);
if (versions.length === 0) say('No Node version was named.', []);

const table = [
  '| Node | Package | Test files that ran | Test files in git | Passed | Skipped | Failed |',
  '| --- | --- | --: | --: | --: | --: | --: |',
];
const parts = existsSync(folder) ? readdirSync(folder) : [];
for (const node of versions) {
  /** How often each file ran, and its tests, by package. */
  const ran = new Map();
  for (const part of parts.filter((p) => p.startsWith(`tests-${node}-`))) {
    for (const path of readdirSync(join(folder, part), { recursive: true })) {
      if (!path.endsWith('.json')) continue;
      for (const { name, assertionResults } of JSON.parse(
        readFileSync(join(folder, part, path), 'utf-8'),
      ).testResults) {
        const [, where, file] = /\/packages\/([^/]+)\/(.+)$/.exec(name) ?? ['', 'unknown', name];
        if (!ran.has(where)) ran.set(where, { files: new Map(), passed: 0, failed: 0, skipped: 0 });
        const of = ran.get(where);
        of.files.set(file, (of.files.get(file) ?? 0) + 1);
        for (const { status } of assertionResults) {
          of[status === 'passed' || status === 'failed' ? status : 'skipped'] += 1;
        }
      }
    }
  }
  for (const name of [...new Set([...onDisk.keys(), ...ran.keys()])].sort()) {
    const there = onDisk.get(name) ?? [];
    const of = ran.get(name) ?? { files: new Map(), passed: 0, failed: 0, skipped: 0 };
    const at = `Node ${node}, package ${name}:`;
    const missing = there.filter((f) => !of.files.has(f));
    const twice = [...of.files].filter(([, times]) => times > 1).map(([f]) => f);
    const unknown = [...of.files.keys()].filter((f) => !there.includes(f));
    if (missing.length > 0)
      say(`${at} ${missing.length} of ${there.length} test files did not run.`, missing);
    if (twice.length > 0) say(`${at} ${twice.length} test files ran more than once.`, twice);
    if (unknown.length > 0)
      say(`${at} ${unknown.length} files ran that git does not have.`, unknown);
    table.push(
      `| ${node} | ${name} | ${of.files.size} | ${there.length} | ${of.passed} | ${of.skipped} | ${of.failed} |`,
    );
  }
}

const verdict =
  problems.length === 0
    ? 'Every part passed, and together they ran every test file once.'
    : problems.join('\n');
console.log([...table, '', verdict].join('\n'));
if (process.env.GITHUB_STEP_SUMMARY) {
  const shown = problems.length === 0 ? verdict : `\`\`\`text\n${verdict}\n\`\`\``;
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, [...table, '', shown, ''].join('\n'));
}
if (problems.length > 0) process.exitCode = 1;
