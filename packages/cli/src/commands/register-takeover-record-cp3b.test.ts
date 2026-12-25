// register-takeover-record-cp3b.test.ts — CP-3b beside the two-projects warning: a second folder
// registers an id another folder holds. The BUILT `realm` prints the takeover line and records one
// pass for the copy that now counts; `validate --registered` then prints the recorded line.
//
// Each assertion carries (1) the break that turns it red and (2) what it prints when it fails.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { VERSION } from '@sensigo/realm';
import { makeTempHome, type TempHome } from '../test-support/temp-home.js';

const CLI = fileURLToPath(new URL('../../dist/index.js', import.meta.url));

describe(
  'CP-3b — a registration that takes an id over from another folder',
  { timeout: 60_000 },
  () => {
    let h: TempHome & { readonly root: string };
    let base: string;

    beforeEach(async () => {
      h = await makeTempHome();
      base = realpathSync(mkdtempSync(join(tmpdir(), 'realm-cp3b-takeover-')));
    });
    afterEach(async () => {
      await h.cleanup();
      rmSync(base, { recursive: true, force: true });
    });

    function realm(...args: string[]): { code: number | null; lines: string[] } {
      const r = spawnSync(process.execPath, [CLI, ...args], {
        cwd: base,
        env: { PATH: process.env['PATH'] ?? '', HOME: h.root, NO_COLOR: '1' },
        encoding: 'utf8',
        timeout: 50_000,
      });
      return { code: r.status, lines: `${r.stdout}${r.stderr}`.split('\n') };
    }

    function shop(name: string): string {
      const dir = join(base, name);
      mkdirSync(dir);
      writeFileSync(
        join(dir, 'workflow.yaml'),
        'id: support\nname: Support\nversion: 1\nsteps:\n  a:\n    description: a\n    execution: auto\n',
      );
      return dir;
    }

    it('the second folder is told of the takeover, its copy has one record of a pass, and validate --registered prints it', async () => {
      const a = shop('shop-a');
      const b = shop('shop-b');
      realm('workflow', 'register', a);
      const second = realm('workflow', 'register', b);
      const rows = (await h.home.workflowStore.listChecks()).get('support') ?? [];
      const validated = realm('workflow', 'validate', '--registered', 'support');
      // (1) red when the takeover line is lost, when the registration records nothing or records
      //     twice, or when validate prints another line; (2) prints the line, the rows and validate's.
      expect({
        takeover: second.lines.filter((l) => l.includes('was registered from')),
        rows: rows.map((c) => [c.realm, c.verdict]),
        validated: validated.lines.filter((l) => l.startsWith('Recorded for this copy:')),
        exits: [second.code, validated.code],
      }).toEqual({
        takeover: [
          `⚠ Workflow 'support' was registered from ${a}. It is now registered from ${b}, and runs use this copy. If these are two projects, give one of them another id.`,
        ],
        rows: [[VERSION, 'pass']],
        validated: [`Recorded for this copy: passes realm ${VERSION}'s rules.`],
        exits: [0, 0],
      });
    });
  },
);
