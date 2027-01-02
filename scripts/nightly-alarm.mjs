#!/usr/bin/env node
// Tells the team that the nightly tests failed: one open issue, and a comment on it for each later
// failure. Run by the last job of .github/workflows/nightly.yml, which decides whether to.
//
// The issue is found by its exact title AND its author. Anybody can open an issue with that title on a
// public repository, and a comment there would be read by nobody. Names of jobs and an address go in,
// never the log: a red part's log is far over the 65,536 characters GitHub takes.
//
// Environment: GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_SERVER_URL, GITHUB_REF_NAME and GITHUB_SHA, as
// GitHub sets them; GH_TOKEN; TEST_THE_ALARM=true for a test.

import { spawnSync } from 'node:child_process';

const TITLE = 'The nightly tests failed';
const AUTHOR = 'github-actions[bot]';
const { GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_SERVER_URL, GITHUB_REF_NAME, GITHUB_SHA } =
  process.env;
const repo = `repos/${GITHUB_REPOSITORY}`;

/** One call to GitHub, the body on standard input: no text ever goes through a shell. */
function gh(args, body) {
  const input = body === undefined ? undefined : JSON.stringify(body);
  const to = input === undefined ? args : [...args, '--input', '-'];
  const r = spawnSync('gh', ['api', ...to], { encoding: 'utf-8', input, maxBuffer: 2 ** 28 });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`gh api ${args.join(' ')}: ${r.stderr}`);
  return JSON.parse(r.stdout);
}
/** Every page of a list; `--slurp` gives one array with a member per page. */
const all = (path) => gh(['--paginate', '--slurp', path]);

/** The jobs of this run that ended in anything but success, by GitHub's own names. */
function failedParts() {
  try {
    const jobs = all(`${repo}/actions/runs/${GITHUB_RUN_ID}/jobs?per_page=100`).flatMap(
      (page) => page.jobs,
    );
    // This job itself has no conclusion yet.
    const red = jobs.filter((j) => j.conclusion !== null && j.conclusion !== 'success');
    if (red.length > 0) return ['Failed parts:', ...red.map((j) => `- ${j.name}`)];
  } catch (err) {
    console.error(String(err));
  }
  return ['The list of failed parts could not be read.'];
}

const body = [
  ...(process.env.TEST_THE_ALARM === 'true' ? ['This is a test of the alarm.', ''] : []),
  `The full test suite failed on ${GITHUB_REF_NAME}, commit ${GITHUB_SHA.slice(0, 8)}.`,
  `Run: ${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}`,
  '',
  ...failedParts(),
  '',
  'The reason is in the log of each failed part. When the cause is fixed and a nightly run is green, close this issue.',
].join('\n');

const open = all(`${repo}/issues?state=open&per_page=100`)
  .flat()
  .find((i) => i.title === TITLE && i.user?.login === AUTHOR && i.pull_request === undefined);
const told =
  open === undefined
    ? gh([`${repo}/issues`], { title: TITLE, body })
    : gh([`${repo}/issues/${open.number}/comments`], { body });
console.log(`${open === undefined ? 'Opened' : 'Added to'} ${told.html_url}`);
