// listen-settings.ts — the `.env` files of the workflows that `realm listen` mounts, before anything is
// started: each workflow by the files that its agents will have.
import type { WorkflowDefinition } from '@sensigo/realm';
import { forgetSets } from '../output/writer.js';
import { agentEnvironment } from './agent-environment.js';
import { inert, newNames, notTaken, real, settingsFor } from './settings-file.js';
import {
  askAbout,
  isAtTerminal,
  notUsedLine,
  ownNames,
  ownSettingsRefusal,
  refusalOf,
  settingsLines,
} from './settings-in.js';
import { startOf } from './settings-start.js';
import { canAnswer } from './settings-yes.js';

/** Why listen must not start because of a `.env`, or what to say of them; asks about those without an answer. */
export async function listenSettings(
  mounted: readonly WorkflowDefinition[],
): Promise<{ refusals: string[]; lines: string[] }> {
  const start = startOf();
  if (start === undefined) return { refusals: [], lines: [] };
  const here = real(start.folder);
  const settingsOf = (of: WorkflowDefinition) => agentEnvironment(of).settings!;
  const all = mounted.map(settingsOf);
  forgetSets();
  const refusals = mounted.flatMap((of, n) => {
    const { id, used } = all[n]!;
    // Listen reads the workflow's code and secrets too: a file without its full path must be found from here.
    const fromHere = settingsFor(of, start);
    const own = used.find(({ folder }) => folder === here);
    const names = own === undefined ? [] : ownNames(start, own);
    const why =
      fromHere.refusal !== undefined
        ? refusalOf(fromHere, start)
        : names.length > 0
          ? ownSettingsRefusal(names, own!)
          : undefined;
    return why === undefined ? [] : [`workflow '${inert(id)}': ${why}`];
  });
  const isStray = all.every(
    ({ unused }) =>
      unused !== undefined && [...newNames(start, unused), ...notTaken(start, unused)].length > 0,
  );
  if (refusals.length === 0 && isStray && all[0] !== undefined) {
    refusals.push(
      `workflow '${inert(all[0].id)}': ${notUsedLine(all[0])} Name it by its full path ` +
        '(DOTENV_CONFIG_PATH), or start Realm in another folder.',
    );
  }
  if (refusals.length > 0) return { refusals, lines: [] };
  const lines: string[] = [];
  for (const definition of mounted) {
    let settings = settingsOf(definition);
    if (settings.waiting.length > 0 && isAtTerminal() && canAnswer()) {
      await askAbout(settings);
      settings = settingsOf(definition);
    }
    lines.push(...settingsLines(settings, start));
  }
  return { refusals, lines: [...new Set(lines)] };
}
