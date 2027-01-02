// trust command — `realm trust <folder>…`: a person's yes or no to the `.env` in a folder, kept in Realm's home.
import { Command } from 'commander';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { hideValuesOf, isNeverTaken, readFound, real } from '../lib/settings-file.js';
import { askYes, isAtTerminal, listed, path, trustCommand } from '../lib/settings-in.js';
import { readAnswers, writeAnswers } from '../lib/settings-yes.js';

const fail = (why: string): void => {
  console.error(`Error: ${why}`);
  process.exitCode = 1;
};

export const trustCommandLine = new Command('trust')
  .description(
    "Say whether Realm may use a project's .env when it isn't started in that folder: for the workflows in the folder and below it",
  )
  .argument('[folders...]', 'The folders that hold a .env')
  .option('--list', 'Print the folders with an answer')
  .option('--forget <folder>', 'Take the answer for a folder back')
  .action(async (folders: string[], opts: { list?: boolean; forget?: string }) => {
    const ways = [folders.length > 0, opts.list === true, opts.forget !== undefined];
    if (ways.filter(Boolean).length !== 1) {
      return fail('give one or more folders, or --list, or --forget <folder>.');
    }
    const had = readAnswers(true);
    if (opts.list === true) {
      const answers = [...had]
        .filter(([, { env }]) => env !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : 1));
      if (answers.length === 0) console.log('No folder has an answer.');
      for (const [folder, { env, at }] of answers) {
        const gone = existsSync(join(folder, '.env')) ? '' : ' (no .env there now)';
        console.log(
          `${env === 'yes' ? 'yes' : 'no '}  ${at?.slice(0, 10)}  ${path(folder)}${gone}`,
        );
      }
      return;
    }
    if (opts.forget !== undefined) {
      const folder = real(opts.forget);
      if (had.get(folder)?.env === undefined)
        return fail(`there is no answer for ${path(folder)}.`);
      writeAnswers([folder], undefined);
      console.log(`Taken back: ${path(folder)}. Its .env counts only when Realm is started there.`);
      return;
    }
    if (!isAtTerminal()) {
      return fail('a person answers this, in a terminal. Nothing was recorded.');
    }
    const files = [...new Set(folders.map(real))].map((folder) => ({
      folder,
      found: readFound(process.env, folder),
    }));
    const missing = files.filter(({ found }) => found === undefined);
    if (missing.length > 0) {
      const where = listed(missing.map(({ folder }) => path(folder)));
      return fail(`there is no .env in ${where}. Nothing was recorded.`);
    }
    const all = files.map(({ found }) => found!);
    hideValuesOf(...all);
    for (const { file, values } of all) {
      const names = Object.keys(values);
      const taken = names.filter((name) => !isNeverTaken(name));
      const never = names.filter(isNeverTaken);
      const not = never.length > 0 ? ` (never taken from a .env: ${never.join(', ')})` : '';
      console.log(`${path(file)}: ${taken.length > 0 ? taken.join(', ') : 'no names'}${not}`);
    }
    const those = all.length === 1 ? 'that folder' : 'those folders';
    const answer = await askYes(
      `Use ${all.length === 1 ? 'it' : 'them'} for the workflows in ${those} and below, wherever you start them? (y/N) `,
      'Nothing was recorded.',
    );
    writeAnswers(
      all.map(({ folder }) => folder),
      answer,
    );
    const back = all.flatMap((of) => trustCommand('', [of], '--forget ') || []);
    console.log(
      answer === 'no'
        ? `Not used.${trustCommand(' To change that: ', all)}`
        : `Recorded.${back.length === 0 ? '' : ` To take it back: ${back.join(', ')}`}`,
    );
  });
