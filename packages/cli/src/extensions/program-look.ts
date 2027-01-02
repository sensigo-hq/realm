// program-look.ts — a look at a program of this machine that a workflow lists: where it is, the hash of
// its file, and its version when the workflow has the word that asks it.
import { spawn } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import {
  hashOnce,
  inTurns,
  notFoundWords,
  programFolders,
  programsOf,
  VERSION_WORDS,
  type LookAtProgram,
  type WorkflowDefinition,
} from '@sensigo/realm';
import { startEnvironment } from '../lib/settings-file.js';

/** Where a program is, by its full path or as the first of that name in `PATH`. */
function placeOf(program: string): string | undefined {
  const places = isAbsolute(program) ? [program] : programFolders().map((at) => join(at, program));
  return places.find((place) => {
    try {
      accessSync(place, constants.X_OK);
      return statSync(place).isFile();
    } catch {
      return false;
    }
  });
}

/** What `validate` and `register` say: only of a program that isn't there. No program is started. */
export const missingProgramWarnings = (definition: WorkflowDefinition): string[] =>
  programsOf(definition).flatMap(([, { program }]) =>
    placeOf(program) === undefined ? [`⚠ ${notFoundWords(program)}`] : [],
  );

export const lookAtProgram: LookAtProgram = async ({ program, version: word }, known) => {
  const path = placeOf(program);
  if (path === undefined) return {};
  let since: string | undefined;
  let sha: string;
  try {
    since = statSync(path).ctime.toISOString();
    sha = await inTurns(hashOnce(path));
  } catch {
    // Realm may start it, and not read it; or it went away just now.
    return since === undefined ? {} : { path, since };
  }
  // A workflow stored by an earlier build can hold another word, which could make the program do anything.
  if (word === undefined || !VERSION_WORDS.includes(word)) return { path, sha, since };
  const had = known.find((seen) => seen.sha === sha && seen.version !== undefined)?.version;
  const version = had ?? (await versionOnce(path, word, sha));
  return { path, sha, since, ...(version !== undefined && { version }) };
};

/** The answers this program has had: a hundred starts ask a program once. */
const answers = new Map<string, Promise<string | undefined>>();
function versionOnce(path: string, word: string, sha: string): Promise<string | undefined> {
  const key = JSON.stringify([sha, word]);
  const answer = answers.get(key) ?? askVersion(path, word);
  answers.set(key, answer);
  return answer;
}

/** Starts a program with one word, for three seconds at most: the first line with a number like `1.2`. */
const askVersion = (path: string, word: string): Promise<string | undefined> =>
  new Promise((done) => {
    // A group of its own, so that what it starts ends with it. Not in the project's folder: `node version`
    // runs a file named `version` that stands where it is started.
    const child = spawn(path, [word], {
      cwd: '/',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: startEnvironment(),
      detached: true,
    });
    let said = '';
    const end = (): void => {
      clearTimeout(timer);
      for (const stream of [child.stdout, child.stderr]) stream.destroy();
      const line = said.split(/\r?\n/).find((l) => /\d\.\d/.test(l));
      done(
        line
          // eslint-disable-next-line no-control-regex
          ?.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ')
          .trim()
          .slice(0, 80),
      );
    };
    const timer = setTimeout(() => {
      try {
        process.kill(-child.pid!, 'SIGKILL');
      } catch {
        // It has just ended.
      }
      end();
    }, 3000);
    for (const stream of [child.stdout, child.stderr])
      stream.on('data', (part: Buffer) => {
        if (said.length < 65_536) said += part.toString('utf8');
      });
    child.on('error', end);
    child.on('close', end);
  });
