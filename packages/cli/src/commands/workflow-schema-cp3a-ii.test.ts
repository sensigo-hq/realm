// workflow-schema-cp3a-ii.test.ts — CP-3a-ii: `realm workflow schema` prints the installed version's
// JSON Schema of workflow.yaml, and `realm workflow init` names it on the scaffold's first line.
// - check 1: the BUILT CLI (`dist/index.js`), run in an empty folder with a fresh HOME and no other
//   environment, prints exactly the committed `docs/reference/workflow/workflow.schema.json`, exits 0,
//   says nothing on stderr and leaves HOME and the folder as they were; its `--help` prints the help
//   line in the Words' words.
// - check 2: the bytes come from the package (core's `workflowSchemaText`, on its internal entry), not
//   from a file in the repository: with core's function standing in a marker, the command prints it.
// - check 3: the scaffold's first line is the modeline naming core's VERSION at its release tag; the
//   second is `# <name> workflow`; the file loads; outside a project (six files) and inside one (four).
// Beside each cell: (a) the break that turns it red; (b) what it prints on failure.
import { describe, expect, it, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadWorkflowFromString } from '@sensigo/realm';
import { VERSION } from '@sensigo/realm/internal';
import { workflowSchemaCommand } from './workflow-schema.js';
import { initWorkflow } from './init.js';

// check 2's stand-in: every other name of core's internal entry stays the real one.
vi.mock('@sensigo/realm/internal', async (importOriginal) => {
  const real = await importOriginal<typeof import('@sensigo/realm/internal')>();
  return { ...real, workflowSchemaText: vi.fn(real.workflowSchemaText) };
});

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..', '..', '..');
const CLI = join(HERE, '..', '..', 'dist', 'index.js');
const FILE = join(ROOT, 'docs/reference/workflow/workflow.schema.json');
const BUDGET = 60_000;
const MODELINE = (version: string): string =>
  `# yaml-language-server: $schema=https://raw.githubusercontent.com/sensigo-hq/realm/v${version}/docs/reference/workflow/workflow.schema.json`;

describe('CP-3a-ii check 1 — realm workflow schema prints the committed file', () => {
  it(
    'the built CLI, in an empty folder with a fresh HOME: stdout cmp-equal to the file, exit 0, nothing on stderr, nothing written',
    () => {
      const folder = mkdtempSync(join(tmpdir(), 'realm-cp3a-ii-cwd-'));
      const home = mkdtempSync(join(tmpdir(), 'realm-cp3a-ii-home-'));
      try {
        const r = spawnSync(process.execPath, [CLI, 'workflow', 'schema'], {
          cwd: folder,
          env: { HOME: home },
          encoding: 'buffer',
          timeout: BUDGET,
        });
        const file = readFileSync(FILE);
        // (a) red when the serialization differs (indent, key order, the final newline), the command
        //     prints one more line or anything on stderr, exits non-zero, or writes into HOME or the
        //     folder; (b) prints the sizes, the first differing byte, stderr and what was written.
        const out = r.stdout ?? Buffer.alloc(0);
        let differs = -1;
        for (let i = 0; i < Math.max(out.length, file.length); i++) {
          if (out[i] !== file[i]) {
            differs = i;
            break;
          }
        }
        expect({
          status: r.status,
          equal: out.equals(file),
          sizes: [out.length, file.length],
          differs,
          stderr: (r.stderr ?? Buffer.alloc(0)).toString('utf8'),
          home: readdirSync(home),
          folder: readdirSync(folder),
        }).toStrictEqual({
          status: 0,
          equal: true,
          sizes: [file.length, file.length],
          differs: -1,
          stderr: '',
          home: [],
          folder: [],
        });
      } finally {
        rmSync(folder, { recursive: true, force: true });
        rmSync(home, { recursive: true, force: true });
      }
    },
    BUDGET,
  );

  it(
    "its help line (Words): the built CLI's `realm workflow schema --help` names what it prints",
    () => {
      const r = spawnSync(process.execPath, [CLI, 'workflow', 'schema', '--help'], {
        encoding: 'utf8',
        timeout: BUDGET,
      });
      // (a) red when the help line's words change or the command is not under `realm workflow`;
      //     (b) prints the exit status and the help text.
      expect({ status: r.status, help: r.stdout }).toStrictEqual({
        status: 0,
        help: [
          'Usage: realm workflow schema [options]',
          '',
          'Print the JSON Schema of workflow.yaml for this version of Realm',
          '',
          'Options:',
          '  -h, --help  display help for command',
          '',
        ].join('\n'),
      });
    },
    BUDGET,
  );
});

describe('CP-3a-ii check 2 — the bytes come from the installed package', () => {
  it('with core’s workflowSchemaText standing in a marker, the command prints the marker, whole and alone', async () => {
    const internal = await import('@sensigo/realm/internal');
    const marker = '{"marker":"from the package"}\n';
    vi.mocked(internal.workflowSchemaText).mockReturnValueOnce(marker);
    const written: string[] = [];
    const write = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
      written.push(String(chunk));
      return true;
    });
    try {
      await workflowSchemaCommand.parseAsync([], { from: 'user' });
    } finally {
      write.mockRestore();
    }
    // (a) red when the command reads the document from a repository path (it prints the file, not
    //     the marker) or adds to it; (b) prints what the command wrote.
    expect(written.join('')).toBe(marker);
  });
});

describe('CP-3a-ii check 3 — the scaffold names the schema of the installed version', () => {
  const firstLines = (text: string): string[] => text.split('\n').slice(0, 2);

  it('outside a project (six files) and inside one (four): line 1 the modeline with core’s VERSION, line 2 `# <name> workflow`, and the file loads', async () => {
    const base = mkdtempSync(join(tmpdir(), 'realm-cp3a-ii-init-'));
    try {
      // Outside a project: the new folder is its own project.
      const alone = join(base, 'alone', 'schema-demo');
      mkdirSync(dirname(alone), { recursive: true });
      const outside = await initWorkflow('schema-demo', alone);
      // Inside a project: a folder above holds a package.json.
      const project = join(base, 'shop');
      mkdirSync(project, { recursive: true });
      writeFileSync(join(project, 'package.json'), '{"name":"shop"}\n');
      const nested = join(project, 'flows', 'schema-demo');
      mkdirSync(dirname(nested), { recursive: true });
      const inside = await initWorkflow('schema-demo', nested);
      const rows = [
        [outside, alone],
        [inside, nested],
      ].map(([result, dir]) => {
        const text = readFileSync(join(dir as string, 'workflow.yaml'), 'utf8');
        return {
          files: (result as { files: readonly string[] }).files.length,
          lines: firstLines(text),
          loads: loadWorkflowFromString(text).id,
        };
      });
      const row = (files: number) => ({
        files,
        lines: [MODELINE(VERSION), '# schema-demo workflow'],
        loads: 'schema-demo',
      });
      // (a) red when the line is missing, not first, or names another version than core's (a
      //     hard-coded version string, or the line written after `# <name> workflow`), or when the
      //     file stops loading; (b) prints each scaffold's file count, first two lines and its id.
      expect(rows).toStrictEqual([row(6), row(4)]);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});
