// cacheability.ts — issue #600 caching PR 5 (C3.2–C3.6): the host. For each agent step of a definition
// it builds the request each adapter would send (`describeRequestLayout`), lets core measure and judge
// it (`describeCacheability`), and renders the `cache:` lines `realm workflow validate`, `register`
// and `watch` print, and validate's `--json` field. It reads the runner's economics file through
// `@sensigo/realm-mcp`'s one reader, uncached, and nothing else: no key and no model table. Caching
// 3-B (F2): to size each prompt's stable start as a drive sends it, it also builds the agent
// audience's disclosure set (`agentDisclosureSet()`: the environment and declared values) and reads
// the workflow's context files; it keeps only sizes. The floor is the runner's (its economics file)
// or the author's (`--floor`), never realm's.
import {
  describeCacheability,
  discloseSplitSize,
  isSizeBlock,
  minCacheableTokensFor,
  namesAModel,
  renderStepPromptWithBoundary,
  type CacheabilityStep,
  type CacheNotJudgedCause,
  type CacheVerdict,
  type WorkflowDefinition,
} from '@sensigo/realm';
import {
  ANTHROPIC_TOOL_TEXT_TOKENS,
  describeRequestLayout,
  type LayoutBlock,
  type RequestAdapter,
} from '../agent/providers/request-layout.js';
import { agentDisclosureSet } from '../agent/providers/agent-utils.js';
import { chooseAdapter, type ProviderName } from '../agent/providers/llm-provider.js';
import { quotedForTerminal } from './holder-render.js';
import { readProjectRunner, sentModels, type SentModel } from './runner-models.js';

// ─── The flags ──────────────────────────────────────────────────────────────────────────────────

/** The four flags `validate`, `register` and `watch` take, checked. */
export interface CacheFlags {
  provider?: ProviderName;
  model?: string;
  floor?: number;
  ratio?: number;
}

/** The commander help of each flag, shared by the three commands. */
export const CACHE_FLAG_HELP = {
  provider:
    "The provider the runner uses, anthropic or openai: the cache lines then describe that provider's request alone",
  model:
    'The model of the steps that name none (needs --provider): its minimum is read from your economics file (runner.cache.economics)',
  floor: "A minimum to judge each agent step against, in tokens (the author's own test)",
  ratio:
    'Characters per token from your own count of one step, in place of the default 2.5–5 range',
} as const;

/**
 * Checks the flags before anything else runs (validate's usage-error precedent: stderr, human even
 * under `--json`, exit 1). The first refusal is the `NO_DEFAULT_MODEL` family's (`llm-provider.ts`:
 * realm has no default model, and does not guess a model's provider either); that const is private
 * there, so its first sentence is restated here in the same family.
 */
export function checkCacheFlags(opts: {
  provider?: ProviderName;
  model?: string;
  floor?: string;
  ratio?: string;
}): { ok: true; flags: CacheFlags } | { ok: false; message: string } {
  if (opts.model !== undefined && opts.provider === undefined) {
    return {
      ok: false,
      message:
        "Error: --provider is required with --model: realm does not guess a model's provider. Add --provider anthropic or --provider openai.",
    };
  }
  let floor: number | undefined;
  if (opts.floor !== undefined) {
    const n = Number(opts.floor);
    if (!/^\d+$/.test(opts.floor) || !Number.isSafeInteger(n) || n < 1) {
      return {
        ok: false,
        message: `Error: --floor must be a whole number of tokens, 1 or more (got '${opts.floor}').`,
      };
    }
    floor = n;
  }
  let ratio: number | undefined;
  if (opts.ratio !== undefined) {
    const r = Number(opts.ratio);
    if (!/^(\d+(\.\d*)?|\.\d+)$/.test(opts.ratio) || !(r > 0)) {
      return {
        ok: false,
        message: `Error: --ratio must be a number of characters per token above 0 (got '${opts.ratio}').`,
      };
    }
    ratio = r;
  }
  return {
    ok: true,
    flags: {
      ...(opts.provider !== undefined ? { provider: opts.provider } : {}),
      ...(opts.model !== undefined ? { model: opts.model } : {}),
      ...(floor !== undefined ? { floor } : {}),
      ...(ratio !== undefined ? { ratio } : {}),
    },
  };
}

// ─── The report ─────────────────────────────────────────────────────────────────────────────────

/** Where the definition came from, as far as the cache lines need it. */
export interface CacheContext {
  /** The runner's economics file the admission load resolved (`runner.cache.economics`). */
  cacheEconomicsPath?: string;
  /**
   * `--registered`: why the project-extensions check did not run — no economics path is known. It
   * decides the economics clause only when `--model` asked for the economics (D1, G-3); its words
   * are not printed on the cache lines: the line that lists the checks left out carries them.
   */
  economicsNotRun?: string;
}

type Floor = { tokens: number; basis: 'flag' | 'economics'; economics_tokens?: number };

/** What the economics file says of a model, or why it says nothing. */
type EconomicsAnswer =
  | { tokens: number }
  | {
      cause:
        | 'no_economics_file'
        | 'economics_unreachable'
        | 'economics_unreadable'
        | 'model_unknown'
        | 'no_minimum_stated';
      detail?: string;
    };

/** A sharing clause as printed: the steps that share the whole fixed part, in definition order. */
interface ShareClause {
  steps: string[];
}

/** One step on one layout. */
interface LayoutResult {
  adapter: RequestAdapter;
  verdict: CacheVerdict;
  cause?: CacheNotJudgedCause;
  /** Present when the step is sized on this layout. */
  sized?: {
    step: CacheabilityStep;
    blocks: LayoutBlock[];
    banded: boolean;
    noSchemaAnthropic: boolean;
    openaiStrictSchema: boolean;
    strictRung: boolean;
    clauses: ShareClause[];
  };
}

/** What a step's fixed part is judged against: the request its model is sent, and that model's minimum. */
interface StepJudge {
  /** Absent: both built-in ones are described, as Realm guesses no vendor. */
  provider?: ProviderName;
  model?: string;
  adapters: RequestAdapter[];
  floor?: Floor;
  /** Why no minimum is known (rows 5–12). */
  cause?: { cause: CacheNotJudgedCause; detail?: string };
}

interface StepResult {
  step: string;
  judge: StepJudge;
  /** What the project's `realm.yaml` did to the step's model, if anything. */
  swap?: string;
  /** The model of the file, or of `--model`, that `realm.yaml` put another in the place of. */
  replaced?: string;
  kind: 'tools' | 'profile_unavailable' | 'prompt_unrenderable' | 'sized';
  layouts: LayoutResult[];
}

/** What `realm workflow validate | register | watch` know of each agent step's fixed part. */
export interface CacheabilityReport {
  flags: CacheFlags;
  /** What the flags alone say: the minimum of a step that names no model. */
  floor?: Floor;
  /** Whether the workflow names a model somewhere, so that its steps can be judged apart. */
  namesAModel: boolean;
  steps: StepResult[];
}

/** The layouts a step's vendor names: both built-in ones with none; the vendor's own with one. */
function adaptersFor({ provider, model }: Pick<StepJudge, 'provider' | 'model'>): RequestAdapter[] {
  if (provider === undefined) return ['anthropic', 'openai'];
  return [chooseAdapter(provider, model ?? '')];
}

/**
 * What the economics file says of a model. The file is read once, when a model first asks for it, and
 * kept for this report only: watch reads it on each save.
 */
function economicsOnce(path: string | undefined): (model: string) => Promise<EconomicsAnswer> {
  let reading: ReturnType<typeof import('@sensigo/realm-mcp').readCacheEconomics> | undefined;
  return async (model) => {
    if (path === undefined) return { cause: 'no_economics_file' };
    reading ??= import('@sensigo/realm-mcp').then((mcp) => mcp.readCacheEconomics(path));
    const read = await reading;
    if ('cause' in read) return { cause: read.cause, detail: read.detail };
    const min = minCacheableTokensFor(read.economics, model);
    return 'tokens' in min ? { tokens: min.tokens } : { cause: min.absent };
  };
}

/**
 * The judge of each step, one for the steps of one model at one place: a step's own `model`, else
 * `--model`, else `defaults.model`, as the project's `realm.yaml` sends it, at the vendor that is said
 * there, else `--provider`.
 */
function judgesOf(
  definition: WorkflowDefinition,
  flags: CacheFlags,
  ctx: CacheContext,
): (step?: string) => Promise<{ judge: StepJudge; sent?: SentModel | undefined }> {
  const { trust_root: root } = definition;
  const runner = root === undefined ? {} : readProjectRunner(root).runner;
  const { vendors } = runner;
  const vendor = flags.provider ?? (vendors?.length === 1 ? vendors[0] : undefined);
  const run = { definition, runner, vendor, ...(flags.model ? { model: flags.model } : {}) };
  const economicsOf = economicsOnce(ctx.cacheEconomicsPath);
  const judge = async (of: Pick<StepJudge, 'provider' | 'model'>): Promise<StepJudge> => {
    const { provider, model } = of;
    // D1 (G-3): only a model whose vendor is known asks for the economics.
    const asks = provider !== undefined && model !== undefined;
    const economics: EconomicsAnswer | { cause: CacheNotJudgedCause; detail?: string } = !asks
      ? { cause: 'no_model' }
      : ctx.economicsNotRun !== undefined
        ? { cause: 'economics_not_checked' }
        : await economicsOf(model);
    const fromFile = 'tokens' in economics ? economics.tokens : undefined;
    const at = { ...of, adapters: adaptersFor(of) };
    if (flags.floor !== undefined) {
      const differs = fromFile !== undefined && fromFile !== flags.floor;
      const more = differs ? { economics_tokens: fromFile } : {};
      return { ...at, floor: { tokens: flags.floor, basis: 'flag', ...more } };
    }
    return 'tokens' in economics
      ? { ...at, floor: { tokens: economics.tokens, basis: 'economics' } }
      : { ...at, cause: economics };
  };
  const judges = new Map<string, Promise<StepJudge>>();
  return async (step) => {
    const sent = step === undefined ? undefined : sentModels([step], run).get(step);
    const model = sent?.model ?? flags.model;
    const provider = sent?.vendor ?? flags.provider;
    const of = {
      ...(provider !== undefined ? { provider } : {}),
      ...(model !== undefined ? { model } : {}),
    };
    const key = JSON.stringify([of.provider, of.model, sent?.via?.name]);
    const made = judges.get(key) ?? judge(of);
    judges.set(key, made);
    return { judge: await made, sent };
  };
}

/** What a step's line says at its end when `realm.yaml` decided its model. */
function swapOf({ model, via, replaced }: SentModel): string | undefined {
  if (via?.from === 'steps') return `realm.yaml sends this step to ${safeText(model)}`;
  if (replaced !== undefined) {
    return `realm.yaml puts ${safeText(model)} in the place of ${safeText(replaced)}`;
  }
  return via && `realm.yaml sends '${safeText(via.line)}' to ${safeText(model)}`;
}

/**
 * The sharing a step's line names. A line names only a share that can produce a read (MA 2, the
 * design authority, 2026-10-27):
 * - nothing for a step whose verdict on this layout is below the floor: it writes no cache entry, so
 *   no share can produce a read (MA 2, 2026-10-28; correction 2, F-4). The one exception is a layout
 *   whose size realm does not count in full (`sizeCounted` false: OpenAI's strict rung, where the
 *   provider adds its own schema text): there `below` does not rule a read out, and the clause stays;
 * - otherwise, a whole shared fixed part, on every layout;
 * - nothing else. On Anthropic the cache entry is written only at the marked block, and a read needs
 *   every byte up to and including it. On OpenAI, realm sends the profile, its instructions and the
 *   schema in one system message, and a start two steps shared inside that message was not read on
 *   gpt-5.6-luna (#918).
 * Returns `[]` or one clause. Exported for its cells (#918, N2), which pin each condition with a
 * hand-built step; it is internal to the CLI package, not a public interface.
 */
export function shareClauses(step: CacheabilityStep, sizeCounted: boolean): ShareClause[] {
  if (step.verdict === 'below_floor' && sizeCounted) return [];
  const steps = step.shares_with.filter((share) => share.divergence_at === null).map((s) => s.step);
  return steps.length > 0 ? [{ steps }] : [];
}

/**
 * Builds the report: for each agent step, the first row of the decision table that applies decides
 * its clause on every layout (C3.2). Rows 1 and 2 are the step's own; rows 3–12 are its judge's: the
 * flags' and the economics file's, the same for every step of one model.
 */
export async function buildCacheabilityReport(
  definition: WorkflowDefinition,
  flags: CacheFlags,
  ctx: CacheContext = {},
): Promise<CacheabilityReport> {
  const judgeOf = judgesOf(definition, flags, ctx);
  const { floor } = (await judgeOf()).judge;
  const agentSteps = Object.entries(definition.steps).filter(([, s]) => s.execution === 'agent');
  const judges: StepJudge[] = [];
  const swaps: Pick<StepResult, 'swap' | 'replaced'>[] = [];
  for (const [name] of agentSteps) {
    const { judge, sent } = await judgeOf(name);
    judges.push(judge);
    const swap = sent && swapOf(sent);
    swaps.push({
      ...(swap !== undefined ? { swap } : {}),
      ...(sent?.replaced !== undefined ? { replaced: sent.replaced } : {}),
    });
  }
  const results: StepResult[] = agentSteps.map(([name, step], i) => {
    const judge = judges[i]!;
    if (step.tools !== undefined && step.tools.length > 0) {
      return {
        step: name,
        judge,
        kind: 'tools',
        layouts: judge.adapters.map((adapter) => ({
          adapter,
          verdict: 'not_judged',
          cause: 'tools_step',
        })),
      };
    }
    // D1 (G-2): decided per profile, from the text the definition carries (for --registered, the text
    // the copy holds): a step whose profile has no text is not sized without it. File mode, register
    // and watch always carry the text (the loader refuses a profile it cannot read).
    if (
      step.agent_profile !== undefined &&
      definition.resolved_profiles?.[step.agent_profile]?.content === undefined
    ) {
      return {
        step: name,
        judge,
        kind: 'profile_unavailable',
        layouts: judge.adapters.map((adapter) => ({
          adapter,
          verdict: 'not_judged',
          cause: 'profile_unavailable',
        })),
      };
    }
    return { step: name, judge, ...swaps[i], kind: 'sized', layouts: [] };
  });

  // Caching 3-B (F2; MA1-3B-01, MA 2's rulings of 2026-11-04): each sized step's prompt head, by
  // size only — rendered against the workflow's static context, cut at its stable boundary and
  // disclosed with the agent audience's set (`agentDisclosureSet()`, the set `realm agent` sends the
  // prompt with), so the size is the head a drive in this environment sends. `group` interns the RAW
  // head by direct string comparison, never a digest: a step takes the group of the first step whose
  // raw head is `===` its own AND whose disclosed sizes are equal. Within this one call both of that
  // equality's conditions hold — the same cut (each brief's own `chars`) and the same set — so equal
  // raw heads with equal sizes are equal disclosed heads (a mask crossing one step's cut moves that
  // cut and changes its sizes). The interned heads live only in this call.
  const heads = new Map<string, { chars: number; asciiChars: number; group: number }>();
  {
    const set = agentDisclosureSet();
    const interned: { raw: string; chars: number; asciiChars: number; group: number }[] = [];
    for (const [name] of agentSteps.filter((_, i) => results[i]!.kind === 'sized')) {
      // #715 (b) (3-B rev 4): validate has no run store; the instant only fills a context snapshot
      // the render discards (an `outside` read, in the clock census).
      // Fix 1, piece 3a-i: a prompt that is not text, or whose render from the files throws, gives no
      // head and the step is not sized: never a size without its prompt, never a crash before the
      // loader's refusal is printed.
      let rendered: Awaited<ReturnType<typeof renderStepPromptWithBoundary>>;
      try {
        const prompt = definition.steps[name]?.prompt as unknown;
        if (prompt !== undefined && typeof prompt !== 'string') throw new TypeError('not text');
        rendered = await renderStepPromptWithBoundary(definition, name, new Date());
      } catch {
        const at = agentSteps.findIndex(([n]) => n === name);
        const judge = judges[at]!;
        results[at] = {
          step: name,
          judge,
          kind: 'prompt_unrenderable',
          layouts: judge.adapters.map((adapter) => ({
            adapter,
            verdict: 'not_judged',
            cause: 'prompt_unrenderable',
          })),
        };
        continue;
      }
      if (rendered === undefined) continue;
      const size = discloseSplitSize(rendered.text, rendered.stable.chars, set, 'all');
      const raw = rendered.text.slice(0, rendered.stable.chars);
      const same = interned.find(
        (e) => e.raw === raw && e.chars === size.headChars && e.asciiChars === size.headAsciiChars,
      );
      const group = same?.group ?? interned.length;
      if (same === undefined) {
        interned.push({ raw, chars: size.headChars, asciiChars: size.headAsciiChars, group });
      }
      heads.set(name, { chars: size.headChars, asciiChars: size.headAsciiChars, group });
    }
  }

  // One judge at a time: steps on two models share no cache entry, so no line says that they do.
  const sizedBy = (judge: StepJudge) =>
    agentSteps.filter((_, i) => results[i]!.kind === 'sized' && judges[i] === judge);
  const layouts = [...new Set(judges)].flatMap((judge) =>
    judge.adapters.map((adapter) => ({ judge, adapter })),
  );
  for (const { judge, adapter } of layouts) {
    const { floor } = judge;
    const sized = sizedBy(judge);
    const inputs = sized.map(([name, step]) => {
      const schema = (step.output_schema ?? step.input_schema) as
        Record<string, unknown> | undefined;
      const profile =
        step.agent_profile !== undefined
          ? definition.resolved_profiles?.[step.agent_profile]?.content
          : undefined;
      const strict = step.structured_output === 'strict';
      const head = heads.get(name);
      const blocks = describeRequestLayout(adapter, {
        ...(profile !== undefined ? { profile } : {}),
        ...(schema !== undefined ? { schema } : {}),
        strict,
        ...(head !== undefined ? { head } : {}),
      });
      const banded =
        adapter === 'anthropic' &&
        flags.ratio === undefined &&
        blocks.some((b) => b.name === 'tools');
      return {
        name,
        blocks,
        banded,
        noSchemaAnthropic: adapter === 'anthropic' && schema === undefined,
        openaiStrictSchema: blocks.some((b) => b.name === 'response_format'),
        strictRung: strict && schema !== undefined && adapter !== 'openai-reasoning',
      };
    });
    const measured = describeCacheability(
      inputs.map((input) => ({
        step: input.name,
        blocks: input.blocks,
        ...(input.banded ? { extraTokens: { ...ANTHROPIC_TOOL_TEXT_TOKENS } } : {}),
      })),
      {
        ...(floor !== undefined ? { floor: { tokens: floor.tokens } } : {}),
        ...(flags.ratio !== undefined ? { ratio: { chars_per_token: flags.ratio } } : {}),
      },
    );
    inputs.forEach((input, k) => {
      const result = results.find((r) => r.step === input.name)!;
      const step = measured[k]!;
      const verdict: CacheVerdict = floor !== undefined ? step.verdict : 'not_judged';
      const layoutCause: CacheNotJudgedCause | undefined =
        verdict === 'near_floor'
          ? 'near_floor'
          : verdict === 'not_judged'
            ? (judge.cause?.cause ?? 'no_model')
            : undefined;
      result.layouts.push({
        adapter,
        verdict,
        ...(layoutCause !== undefined ? { cause: layoutCause } : {}),
        sized: {
          step,
          blocks: input.blocks,
          banded: input.banded,
          noSchemaAnthropic: input.noSchemaAnthropic,
          openaiStrictSchema: input.openaiStrictSchema,
          strictRung: input.strictRung,
          clauses: shareClauses(step, !input.openaiStrictSchema),
        },
      });
    });
  }

  return {
    flags,
    ...(floor !== undefined ? { floor } : {}),
    namesAModel: namesAModel(definition),
    steps: results,
  };
}

// ─── The words (C3.4) ───────────────────────────────────────────────────────────────────────────

const NUMBER = new Intl.NumberFormat('en-US');
const n = (value: number): string => NUMBER.format(value);

/** A host's free text, escaped when it needs it — `realm run inspect`'s rule (its `safeText` is
 *  private to inspect.ts): the text as it is, or quoted when escaping would change it. */
function safeText(text: string): string {
  const quoted = quotedForTerminal(text);
  return quoted.slice(1, -1) === text ? text : quoted;
}

const isOpenAi = (adapter: RequestAdapter): boolean => adapter !== 'anthropic';

/** `<chars> chars ≈ <lo>–<hi> tokens[, with Anthropic's tool text]`. */
function sizeText(layout: LayoutResult): string {
  const s = layout.sized!;
  const t = s.step.prefix.tokens;
  return (
    `${n(s.step.prefix.chars)} chars ≈ ${n(t.low)}–${n(t.high)} tokens` +
    (s.banded ? ", with Anthropic's tool text" : '')
  );
}

const NO_SCHEMA = ' (no schema: realm sends no tool)';

/** The model a minimum is of; a bare id with no vendor is none's. */
function floorName({ provider, model }: StepJudge): string {
  return provider !== undefined && model !== undefined
    ? `the floor for ${safeText(model)}`
    : 'the floor';
}

function basisText(floor: Floor): string {
  if (floor.basis === 'economics') return 'your economics file';
  return floor.economics_tokens !== undefined
    ? `your --floor; your economics file says ${n(floor.economics_tokens)}`
    : 'your --floor';
}

/** ` — <verdict> <floor> (<n>, <basis>)[: <tail>]`; `short` leaves near's tail out (two layouts). */
function verdictText(
  report: CacheabilityReport,
  judge: StepJudge,
  layout: LayoutResult,
  short: boolean,
): string {
  const floor = judge.floor!;
  const head = `${floorName(judge)} (${n(floor.tokens)}, ${basisText(floor)})`;
  switch (layout.verdict) {
    case 'below_floor':
      // `on it` speaks for the model: only when the minimum is the one the runner's economics file
      // states for it; a minimum the author typed (`--floor`) is `that minimum` (correction 1, C-4).
      return (
        ` — below ${head}: ` +
        (floor.basis === 'economics'
          ? 'this step cannot cache on it'
          : 'this step cannot cache at that minimum') +
        (layout.sized?.openaiStrictSchema === true
          ? "; by realm's bytes — OpenAI's own schema text is not counted"
          : '')
      );
    case 'above_floor':
      // As `below`: `long enough to cache` speaks for the model only on the economics file's
      // minimum; on the author's `--floor` it is `at that minimum` (correction 2, F-5).
      // #896: on the `openai` layout Realm marks the fixed part on GPT-5.6 and later at OpenAI's own
      // address; the o-series layout (`openai-reasoning`) is sent no mark.
      return layout.adapter === 'openai'
        ? ` — above ${head}: within the provider's own rules (realm marks it on GPT-5.6 and later, at OpenAI's own address)`
        : isOpenAi(layout.adapter)
          ? ` — above ${head}: within the provider's own rules (realm sends no marker)`
          : ` — above ${head}: long enough to cache ` +
            (floor.basis === 'economics' ? '' : 'at that minimum ') +
            'when the drive asks for caching';
    default:
      // The advice to pass --ratio only when it was not passed (correction 1, C-3).
      return short
        ? ` — near ${head}`
        : ` — near ${head}: not judged from an estimate` +
            (report.flags.ratio === undefined ? '; --ratio <chars-per-token> narrows it' : '');
  }
}

/** The clause rows 5–11 put after the sizes; '' for a step with a minimum. */
function causeText({ provider, model: id, cause }: StepJudge): string {
  if (cause === undefined) return '';
  const model = safeText(id ?? '');
  switch (cause.cause) {
    case 'no_economics_file':
      return ' — no economics file named in realm.yaml (runner.cache.economics); --floor tests a minimum';
    case 'economics_unreachable':
      return ` — economics unreachable: ${safeText(cause.detail ?? '')}`;
    case 'economics_unreadable':
      return ` — your economics file: ${safeText(cause.detail ?? '')}`;
    case 'model_unknown':
      return ` — no entry for ${model} in your economics file`;
    case 'no_minimum_stated':
      return ` — no minimum stated for ${model} in your economics file`;
    case 'economics_not_checked':
      // D1 (G-3): true for every reason the registry can carry; no path, no record field name.
      return ' — economics not checked (no project folder to read it from)';
    default:
      // no_model: printed when a provider is named; the default two-layout line has no clause.
      return provider !== undefined ? ' — the floor was not judged: no --model named' : '';
  }
}

/** The names a clause prints: all of six or fewer; of more, the first five and `and N more`. The
 *  cap is the rendering's only: the clause, and `--json`'s `shares_with`, keep every step. */
function namesText(steps: string[]): string {
  return steps.length <= 6
    ? steps.join(', ')
    : `${steps.slice(0, 5).join(', ')} and ${n(steps.length - 5)} more`;
}

function clauseText(clause: ShareClause): string {
  return `shares its whole fixed part with ${namesText(clause.steps)}`;
}

/** ` — <clauses>`, once when every layout says the same, else per layout; '' when none says any. */
function sharingText(layouts: LayoutResult[]): string {
  const per = layouts.map((l) => ({
    adapter: l.adapter,
    text: l.sized!.clauses.map(clauseText).join('; '),
  }));
  if (per.every((p) => p.text === per[0]!.text))
    return per[0]!.text !== '' ? ` — ${per[0]!.text}` : '';
  const shown = per.filter((p) => p.text !== '').map((p) => `${p.adapter}: ${p.text}`);
  return shown.length > 0 ? ` — ${shown.join(' · ')}` : '';
}

/** One step's line. */
function stepLine(report: CacheabilityReport, result: StepResult): string {
  if (result.kind === 'tools') {
    return `cache: ${result.step} — uses tools: each tool's definition comes from its MCP server at run time, so the request cannot be measured before a run: not judged`;
  }
  if (result.kind === 'profile_unavailable') {
    return `cache: ${result.step} — profile text not stored in the registered copy: sizes not computed — register the workflow again to store it`;
  }
  if (result.kind === 'prompt_unrenderable') {
    return `cache: ${result.step} — its prompt cannot be rendered when the file is checked: sizes not computed`;
  }
  const { layouts, judge } = result;
  const ratio = report.flags.ratio;
  let body: string;
  if (layouts.length === 1) {
    const layout = layouts[0]!;
    body =
      sizeText(layout) +
      (ratio !== undefined
        ? ` (estimate: ${String(ratio)} chars/token ±15%, your --ratio)`
        : ' (estimate)') +
      (layout.sized!.noSchemaAnthropic ? NO_SCHEMA : '') +
      (judge.floor !== undefined ? verdictText(report, judge, layout, false) : causeText(judge));
  } else {
    const sizes = layouts.map(
      (l) => `${l.adapter} ${sizeText(l)}${l.sized!.noSchemaAnthropic ? NO_SCHEMA : ''}`,
    );
    if (judge.floor !== undefined) {
      // The ratio the numbers come from closes the layouts, as on every other line (correction 1,
      // C-5).
      body =
        layouts.map((l, i) => `${sizes[i]!}${verdictText(report, judge, l, true)}`).join(' · ') +
        (ratio !== undefined
          ? ` (estimates: ${String(ratio)} chars/token ±15%, your --ratio)`
          : '');
    } else {
      body =
        sizes.join(' · ') +
        (ratio !== undefined
          ? ` (estimates: ${String(ratio)} chars/token ±15%, your --ratio)`
          : ' (estimates: 2.5–5 chars/token, with margin)') +
        causeText(judge);
    }
  }
  const swap = result.swap === undefined ? '' : ` — ${result.swap}`;
  return `cache: ${result.step} — ${body}${sharingText(layouts)}${swap}`;
}

const ANTHROPIC_ONCE =
  "anthropic: when realm agent or realm listen drives a step, realm marks its fixed part for caching, and on steps with tools the conversation at each turn, unless --prompt-cache turns it off; below the model's minimum nothing is cached, silently";
// #896: what the drive sends OpenAI — the key on its own address, and on GPT-5.6 and later the marks.
const OPENAI_ONCE =
  "openai: on OpenAI's own address realm sends a cache key and, for GPT-5.6 and later, marks the fixed instructions and the stable start of the prompt of each step without tools for 30 minutes, unless --prompt-cache turns it off; otherwise the provider's own rules decide — see https://developers.openai.com/api/docs/guides/prompt-caching (as of 2026-10-16)";
const SCOPE_ONCE =
  "anthropic: the cache is kept per workspace (per organization on Bedrock and Google Cloud), as Anthropic's page said on 2026-10-09: drives from different workspaces each pay the write";

/**
 * The block's lines: one per agent step, in definition order, then the once-lines that are true for
 * it — each per-layout line only when some step line shows a size, or calls tools, for that layout
 * (Δ15). A definition with no agent step has none.
 */
export function renderCacheabilityLines(report: CacheabilityReport): {
  steps: string[];
  once: string[];
} {
  const steps = report.steps.map((s) => stepLine(report, s));
  const shown = (pred: (a: RequestAdapter) => boolean): boolean =>
    report.steps.some((s) =>
      s.layouts.some((l) => (l.sized !== undefined || l.cause === 'tools_step') && pred(l.adapter)),
    );
  const anthropic = shown((a) => a === 'anthropic');
  const openai = shown(isOpenAi);
  return {
    steps,
    once: [
      ...(anthropic ? [ANTHROPIC_ONCE] : []),
      ...(openai ? [OPENAI_ONCE] : []),
      ...(anthropic ? [SCOPE_ONCE] : []),
    ],
  };
}

/** The once-lines this process has printed: each is printed once per process (watch prints many blocks). */
const printedOnce = new Set<string>();

/** Prints the block: its step lines, then each once-line this process has not printed yet. */
export function printCacheabilityLines(
  lines: { steps: string[]; once: string[] },
  prefix = '',
): void {
  for (const line of lines.steps) console.log(`${prefix}${line}`);
  for (const line of lines.once) {
    if (printedOnce.has(line)) continue;
    printedOnce.add(line);
    console.log(`${prefix}${line}`);
  }
}

// ─── `--json` (C3.6) ────────────────────────────────────────────────────────────────────────────

/** validate's `cacheability` field: sizes, counts, verdict and cause words, segment names, step
 *  ids, a model id and floor numbers — never prompt text. */
export function cacheabilityJson(report: CacheabilityReport): Record<string, unknown> {
  return {
    ...(report.flags.provider !== undefined ? { provider: report.flags.provider } : {}),
    ...(report.flags.model !== undefined ? { model: report.flags.model } : {}),
    ...(report.floor !== undefined ? { floor: report.floor } : {}),
    ...(report.flags.ratio !== undefined
      ? { ratio: { chars_per_token: report.flags.ratio, basis: 'flag' } }
      : {}),
    steps: report.steps.map((s) => ({
      step: s.step,
      ...(report.namesAModel && s.judge.model !== undefined ? { model: s.judge.model } : {}),
      ...(s.replaced !== undefined ? { replaced: s.replaced } : {}),
      ...(report.namesAModel && s.judge.floor !== undefined ? { floor: s.judge.floor } : {}),
      layouts: s.layouts.map((l) => {
        const sized = l.sized;
        return {
          adapter: l.adapter,
          ...(sized !== undefined
            ? {
                prefix: sized.step.prefix,
                blocks: sized.blocks
                  .filter((b) => b.stable)
                  .map((b) =>
                    // Caching 3-B (F2): the head's size, never its comparison number.
                    isSizeBlock(b)
                      ? { name: b.name, chars: b.chars, segments: [] }
                      : { name: b.name, chars: b.text.length, segments: b.segments },
                  ),
                // #918: each step the clause names, as `{ step }` (its size is `prefix`'s).
                shares_with: sized.step.shares_with
                  .filter((w) => sized.clauses.some((c) => c.steps.includes(w.step)))
                  .map((w) => ({ step: w.step })),
                ...(sized.banded
                  ? {
                      extra_tokens: {
                        low: ANTHROPIC_TOOL_TEXT_TOKENS.low,
                        high: ANTHROPIC_TOOL_TEXT_TOKENS.high,
                        source: 'anthropic_tool_text',
                      },
                    }
                  : {}),
                ...(sized.openaiStrictSchema ? { not_counted: 'provider_schema_text' } : {}),
                strict_rung: sized.strictRung,
              }
            : {}),
          verdict: l.verdict,
          ...(l.cause !== undefined ? { not_judged_cause: l.cause } : {}),
        };
      }),
    })),
  };
}
