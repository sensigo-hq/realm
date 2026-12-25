// memory-shop.ts — test support: a shop's machine for the `realm memory` tests, driven through the BUILT
// `realm` command. Each machine has a throwaway home on a test clock, so months pass at once. Its
// workflow looks up a customer's earlier offers and saves the one it makes under her email; its steps
// run a handler, so no model is asked. Fake values only.
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { TestHome } from '@sensigo/realm-testing';

const CLI = fileURLToPath(new URL('../../dist/index.js', import.meta.url));
const DAY_MS = 24 * 60 * 60 * 1000;
export const START = '2026-03-01T09:00:00.000Z';
export const MARIA = 'maria@shop.example';
export const DAN = 'dan@shop.example';

/** The offer and the letter that makes it: a letter of some pages fills whole pages of the store too. */
const offer = (
  note: string,
): string => `const terms = 'The offer holds for one order. '.repeat(400);
export default { handlers: { offer: { id: 'offer', execute: async ({ params }) => ({
  data: { percent: 20, letter: terms + 'Sent to ' + params.to, note: ${JSON.stringify(note)} },
}) } } };\n`;

/** What one command said, and its exit code. */
export interface Said {
  readonly code: number | null;
  readonly out: string;
  readonly err: string;
}

/**
 * The machines of one test, and their removal. The test file passes in the function that makes a test
 * home: only a test may import it (the lint rule), and this file is not one.
 */
export class Shops {
  readonly #makeHome: (options: { start: string; root: string }) => Promise<TestHome>;
  readonly #scratch = mkdtempSync(join(tmpdir(), 'realm-memory-shop-'));
  readonly #shops: Shop[] = [];

  constructor(makeHome: (options: { start: string; root: string }) => Promise<TestHome>) {
    this.#makeHome = makeHome;
  }

  async open(name: string): Promise<Shop> {
    const root = join(this.#scratch, name);
    mkdirSync(root);
    const location = await this.#makeHome({ start: START, root: join(root, '.realm') });
    const shop = new Shop(root, location);
    this.#shops.push(shop);
    return shop;
  }

  async remove(): Promise<void> {
    for (const shop of this.#shops) await shop.leave();
    rmSync(this.#scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

/** A shop's machine: its home, and the workflows on it. */
export class Shop {
  readonly root: string;
  /** The Realm home's folder. */
  readonly home: string;
  readonly location: TestHome;
  readonly #env: Record<string, string>;
  readonly #started: ChildProcess[] = [];

  constructor(root: string, location: TestHome) {
    this.root = root;
    this.home = join(root, '.realm');
    this.location = location;
    this.#env = {
      PATH: process.env['PATH'] ?? '',
      HOME: root,
      NO_COLOR: '1',
      REALM_OPERATOR: 'tester',
      ANTHROPIC_API_KEY: 'k-fake-memory-shop',
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:9',
      WH_SECRET: 'sec-memory-shop-0000',
    };
  }

  /**
   * Writes a workflow that saves the offer made to a customer, kept `keepDays`; returns its folder.
   * With `approved`, a person says yes before the offer is made; with `twice`, a second step makes and
   * saves one more; `note` is a line in each offer.
   */
  workflow(
    id: string,
    keepDays: number,
    options: { readonly approved?: boolean; readonly twice?: boolean; readonly note?: string } = {},
  ): string {
    const dir = join(this.root, id);
    mkdirSync(dir);
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
    writeFileSync(join(dir, 'offer.mjs'), offer(options.note ?? ''));
    const approve = `
  approve_offer:
    description: Say yes to the offer.
    execution: auto
    depends_on: [recall_offers]
    handler: offer
    input_map: { to: run.params.customer_email }
    trust: human_confirmed`;
    const make = (step: string, after: string): string => `
  ${step}:
    description: Make an offer.
    execution: auto
    depends_on: [${after}]
    handler: offer
    input_map: { to: run.params.customer_email }
    remember:
      as: offers
      key: { customer_email: run.params.customer_email }
      keep_days: ${keepDays}`;
    writeFileSync(
      join(dir, 'workflow.yaml'),
      `id: ${id}
name: Support
version: 1
extensions: ./offer.mjs
trigger:
  type: webhook
  path: /${id}
  auth: { mode: shared_secret, header: X-Token, secret_from: WH_SECRET }
steps:
  recall_offers:
    description: Look up what this customer was offered before.
    execution: auto
    recall:
      memory: offers
      key: { customer_email: run.params.customer_email }
      within_days: 90${options.approved === true ? approve : ''}${make(
        'make_offer',
        options.approved === true ? 'approve_offer' : 'recall_offers',
      )}${options.twice === true ? make('make_offer_again', 'make_offer') : ''}
`,
    );
    return dir;
  }

  /** Runs `realm` with nothing on standard input. */
  realm(...args: string[]): Promise<Said> {
    return this.realmReading('', ...args);
  }

  /** Runs `realm` with `input` on standard input. */
  realmReading(input: string, ...args: string[]): Promise<Said> {
    return this.#run(input, args);
  }

  /** Runs `realm`; with `until`, stops it as Ctrl+C does once it has said that. */
  async #run(input: string, args: readonly string[], until?: string): Promise<Said> {
    const child = spawn(process.execPath, [CLI, ...args], { cwd: this.root, env: this.#env });
    this.#started.push(child);
    let out = '';
    let err = '';
    child.stdout.on('data', (d: Buffer) => {
      out += d.toString();
      if (until !== undefined && out.includes(until)) child.kill('SIGINT');
    });
    child.stderr.on('data', (d: Buffer) => (err += d.toString()));
    // A command that reads no input may end before it is written.
    child.stdin.on('error', () => undefined);
    child.stdin.end(input);
    const code = await new Promise<number | null>((done) => child.on('close', done));
    return { code, out: out.trimEnd(), err };
  }

  /** One customer's message, up to the end of its run or the question it asks. Returns the run's id. */
  async messageFrom(dir: string, customer_email: string): Promise<string> {
    const params = JSON.stringify({ customer_email });
    const args = ['agent', '--workflow', dir, '--register', '--params', params];
    const { out, err } = await this.#run(
      '',
      [...args, '--provider', 'anthropic', '--model', 'm'],
      'Waiting for approval...',
    );
    const id = /Run ID: (\S+)/.exec(out)?.[1];
    const settled = out.includes('Run complete') || out.includes('Waiting for approval...');
    if (id === undefined || !settled) throw new Error(`${out}\n${err}`);
    return id;
  }

  forward(days: number): Promise<unknown> {
    return this.location.clock.advance(days * DAY_MS);
  }

  /** Starts `realm listen` on a workflow, and resolves once it listens. */
  async listen(dir: string): Promise<ChildProcess> {
    const listen = spawn(
      process.execPath,
      [CLI, 'listen', dir, '--provider', 'anthropic', '--model', 'm', '--port', '0'],
      { cwd: this.root, env: this.#env },
    );
    this.#started.push(listen);
    let said = '';
    await new Promise<void>((up, failed) => {
      const read = (d: Buffer): void => {
        said += d.toString();
        if (said.includes('realm listen on')) up();
      };
      listen.stdout.on('data', read);
      listen.stderr.on('data', read);
      listen.on('close', () => failed(new Error(said)));
    });
    return listen;
  }

  /** The store's files that hold a customer's email. */
  holding(email: string): string[] {
    return ['realm.db', 'realm.db-wal'].filter((name) => {
      const file = join(this.home, name);
      return existsSync(file) && readFileSync(file).includes(email);
    });
  }

  async leave(): Promise<void> {
    for (const child of this.#started) {
      if (child.exitCode !== null || child.signalCode !== null) continue;
      const ended = new Promise((done) => child.on('close', done));
      child.kill('SIGKILL');
      await ended;
    }
    await this.location.remove();
  }
}
