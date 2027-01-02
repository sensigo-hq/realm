// realm agent — autonomous CLI command that drives a workflow using an LLM provider.
// Core loop logic lives in packages/cli/src/agent/run-agent.ts for testability.
//
// v0.14: the legacy env-gated adapter tier (GITHUB_TOKEN/SLACK_WEBHOOK_URL) is GONE —
// adapters are constructed from the deployment manifest (realm.yaml); the loader registry
// (with its drift identity attached) flows directly into the run. Gate-notifier config is
// sourced from `manifest.notifiers.slack_gate` (the nine SLACK_* env reads are deleted).
import { Command, InvalidArgumentError, Option } from 'commander';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  isO1Model,
  validateRunParams,
  loadWorkflowFromFile,
  loadWorkflowFromFileWithDiagnostics,
  WorkflowError,
  capText,
  describeUnrecognised,
  describeForeignProvider,
  findTrustRoot,
  unbrandedClause,
  shellWord,
  getWorkflowForRun,
  heldVersionHash,
  EFFORTS,
  isModelValue,
  judgeEfforts,
  lineOfStep,
  moduleVendor,
  MODEL_VENDORS,
  namesAModel,
  stepModels,
  workflowVersionOf,
} from '@sensigo/realm';
import { renderLoadFailure } from '../lib/loader-warnings.js';
import { parseOneOf } from '../lib/option-parsers.js';
import { resolveProgramIdentity } from '../lib/program-identity.js';
import {
  addressLines,
  addressRefusals,
  SettingsRefusal,
  type Settings,
} from '../lib/settings-file.js';
import { bringIn, setSettingsDoor, withPaths } from '../lib/settings-in.js';
import { agentStepsOf, stillToCome } from '../lib/steps-to-come.js';
import { priceFileOnce } from '../agent/auto-prices.js';
import {
  effortsSent,
  onlySteps,
  stepsByModel,
  type StepsOfModel,
} from '../agent/step-providers.js';
import { lookAtModels, moveCommand, notAsked } from '../agent/model-look.js';
import {
  askOf,
  effortNotUsed,
  forOneRun,
  forWorkflow,
  goneReasons,
  messageOf as saidBy,
  notAskedAtOwn,
  noVendorMessage,
  placesOfSteps,
  questionsOf,
  readProjectRunner,
  stepLinesNotUsed,
  unusedBinds,
  vendorOfRun,
  workflowLinesNotUsed,
  type Place,
} from '../lib/runner-models.js';
import type {
  RunStore,
  RunRecord,
  WorkflowDefinition,
  ExtensionRegistry,
  Attributed,
  Effort,
  ModelChoice,
  ModelVendor,
  PromptCacheSetting,
  RunnerLine,
  StepEffort,
  StepModelRefusal,
} from '@sensigo/realm';
import {
  BASE_URL_IS_OPENAIS,
  EMPTY_MODEL,
  LlmProvider,
  NAME_ONE_IN_THE_WORKFLOW,
  NO_DEFAULT_MODEL,
  checkProvider,
  hasOutputRoom,
  hasText,
  missingModelMessage,
  readProviderKeys,
  resolveProvider,
} from '../agent/providers/llm-provider.js';
import type {
  AutoStepRule,
  CallCacheChoice,
  ProviderName,
} from '../agent/providers/llm-provider.js';
import type { ReadRunVersion } from '../agent/gate/run-version.js';
import { runAgent, type AgentDeps } from '../agent/run-agent.js';
import { recordStartupFailure } from '../agent/startup-failure.js';
import { chooseStepCaches, type StepCacheChoices } from '../agent/step-cache-choices.js';
import { readEarlierRuns, type EarlierRuns } from '../agent/earlier-runs.js';
import {
  autoFallbackWindowText,
  cacheableStepCounts,
  parseCacheDiagnostics,
  parsePromptCache,
  resolvePromptCache,
  type CacheDiagnosticsSetting,
} from '../agent/prompt-cache.js';
import { reattachable, refusalPrintsStoredValue, resolveRunAttach } from '../agent/run-attach.js';
import {
  loadProjectExtensions,
  collectReleaseLineWarnings,
  type LoadedProjectExtensions,
} from '../extensions/load-project-extensions.js';
import { createSlackGateHandler } from '../agent/gate/slack-gate-notifier.js';
import type { SlackGateHandlerConfig } from '../agent/gate/slack-gate-notifier.js';
import {
  errorWithCommand,
  exitProcess,
  noteRunManifest,
  receiptIsTheRelays,
  valuesWithheldFor,
  valuesWithheldLine,
  withCommand,
  withholdUnlessAccepted,
  writerCtx,
  writerMode,
  writerReceiptLine,
} from '../output/writer.js';
import { relayIfLogged } from '../output/relay.js';
import { openCliHome } from '../lib/home.js';
import { claimLeasesFolder } from '@sensigo/realm-store-sqlite';

/**
 * Builds the Slack gate handler from the deployment manifest's `notifiers.slack_gate`
 * config (secret-resolved by the loader). Manifest presence IS the gate switch — no
 * environment reads. Returns undefined when no notifier is configured (terminal fallback).
 * Exported for the manifest-sourced-gate-config tests.
 */
export function buildManifestGateHandler(
  notifiers: LoadedProjectExtensions['notifiers'],
  deps: {
    store: RunStore;
    definition: WorkflowDefinition;
    provider?: LlmProvider | undefined;
    registry?: ExtensionRegistry;
    /** Reads the run's version again when the run was moved — forwarded to the Slack attendant. */
    reread?: ReadRunVersion;
    /** Issue #625: the program this command runs in — forwarded to the Slack attendant. */
    driver?: Attributed;
    /** #729 PR-6b (B): the home this command opened its store in — the Slack question post's file
     *  is kept under it. */
    home: string;
  },
): ((runId: string, gate: import('@sensigo/realm').PendingGate) => Promise<boolean>) | undefined {
  const slack = notifiers?.slack_gate;
  if (slack === undefined) return undefined;
  const config: SlackGateHandlerConfig = {
    store: deps.store,
    definition: deps.definition,
    ...(deps.provider !== undefined ? { provider: deps.provider } : {}),
    ...(deps.registry !== undefined ? { registry: deps.registry } : {}),
    ...(deps.reread !== undefined ? { reread: deps.reread } : {}),
    ...(deps.driver !== undefined ? { driver: deps.driver } : {}),
    home: deps.home,
    ...(slack.webhook_url !== undefined && { webhookUrl: slack.webhook_url }),
    ...(slack.bot_token !== undefined && { botToken: slack.bot_token }),
    ...(slack.channel_id !== undefined && { channelId: slack.channel_id }),
    ...(slack.signing_secret !== undefined && { signingSecret: slack.signing_secret }),
    ...(slack.events_port !== undefined && { eventsPort: slack.events_port }),
    ...(slack.app_token !== undefined && { appToken: slack.app_token }),
    ...(slack.reminder_interval_ms !== undefined && {
      reminderIntervalMs: slack.reminder_interval_ms,
    }),
    ...(slack.escalation_threshold_ms !== undefined && {
      escalationThresholdMs: slack.escalation_threshold_ms,
    }),
    // #603 A3a: the project's answerers, passed with each answer the Slack door submits.
    ...(slack.answerers !== undefined && { answerers: slack.answerers }),
  };
  return createSlackGateHandler(config);
}

/**
 * Commander argParser for `--schema-retries` (issue #217). Commander does NOT run the argParser
 * on the option's own default value — only on a user-supplied string — so an out-of-range default
 * can never reach here; this only guards user input. Rejects loudly (InvalidArgumentError, commander
 * ^14 idiom) on anything that isn't a non-negative integer — do NOT copy listen.ts's silent
 * `parseInt` (which truncates '3abc' to 3 instead of rejecting it).
 */
function parseSchemaRetries(value: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) {
    throw new InvalidArgumentError('--schema-retries must be a non-negative integer.');
  }
  return n;
}

/**
 * Commander argParser for `--llm-timeout` (issue #401). Same idiom and the same reasons as
 * `parseSchemaRetries` above; the value is a PER-ATTEMPT ceiling in seconds, so zero is rejected
 * along with the negatives — a zero-second budget would abort every request before it started.
 */
export function parseLlmTimeout(value: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) {
    throw new InvalidArgumentError('--llm-timeout must be a positive integer number of seconds.');
  }
  return n;
}

/**
 * Commander argParser for `--provider` (issue #676), used by `realm agent` and `realm listen`.
 * Same idiom as `parseLlmTimeout`. Version 0.45.0 took any other word as Anthropic, silently.
 */
export function parseProvider(value: string): ProviderName {
  if (value === 'openai' || value === 'anthropic') return value;
  throw new InvalidArgumentError('--provider must be openai or anthropic.');
}

/**
 * Commander argParser for `--model`, used by `realm agent` and `realm listen`: a second one is refused,
 * not taken in silence. `use` is what the command has for the model of one step.
 */
export const parseModel =
  (use: string) =>
  (value: string, before: string | undefined): string => {
    if (before === undefined) return value;
    throw new InvalidArgumentError(
      `--model was given twice, '${capText(before)}' first. To give one step another model, use ${use}.`,
    );
  };

const oneEffort = parseOneOf('--effort', EFFORTS);

/** Commander argParser for `--effort`, used by `realm agent` and `realm listen`. */
export function parseEffort(value: string, before: string | undefined): string {
  if (before === undefined) return oneEffort(value);
  throw new InvalidArgumentError(
    `--effort was given twice, '${before}' first. To give one step another effort, write it on the step.`,
  );
}

/** Commander argParser for `--bind <asked>=<sent>`, several times. The first `=` splits it. */
function parseBind(
  value: string,
  before: Readonly<Record<string, string>> = {},
): Record<string, string> {
  const at = value.indexOf('=');
  const [asked, sent] = [value.slice(0, Math.max(at, 0)).trim(), value.slice(at + 1).trim()];
  if (!isModelValue(asked) || !isModelValue(sent)) {
    throw new InvalidArgumentError(
      "Write the model that is asked for, '=', and the one to send it to: claude-sonnet-4-6=openai:gpt-6.1.",
    );
  }
  if (Object.hasOwn(before, asked)) {
    throw new InvalidArgumentError(`--bind was given twice for '${capText(asked)}'.`);
  }
  return { ...before, [asked]: sent };
}

/** Commander argParser for `--force-model`. */
function parseForceModel(value: string, before: string | undefined): string {
  if (before !== undefined) throw new InvalidArgumentError('--force-model was given twice.');
  if (isModelValue(value.trim())) return value.trim();
  throw new InvalidArgumentError(
    "Name a model: its id, 'openai:' or 'anthropic:' and its id, or a name.",
  );
}

/** Commander argParser for `--allow-vendor`, several times. */
function parseAllowVendor(value: string, before: readonly ModelVendor[] = []): ModelVendor[] {
  const vendor = MODEL_VENDORS.find((of) => of === value);
  if (vendor === undefined) {
    throw new InvalidArgumentError('--allow-vendor must be openai or anthropic.');
  }
  return [...new Set([...before, vendor])];
}

// A value as a shell word: core's one quoter, `shellWord` (issue #625 PR-2a, F6), imported above.

/** `--schema-retries`' default; the re-attach command repeats the flag only when it differs. */
const SCHEMA_RETRIES_DEFAULT = 2;

/**
 * Issue #676 — the flags a drive was started with, as shell words, for the re-attach command the
 * drive prints when a step is blocked (`AgentDeps.reattachFlags`). Following that command must
 * continue the SAME drive: realm has no default model, and a step blocked on a missing handler is
 * usually fixed through `--extensions-module`, so a command that dropped either would be refused or
 * blocked again. Repeated, each when given: `--provider-module <path>`, or `--provider`, `--model`,
 * `--effort` (the caller leaves out one that no step uses: it would be refused), `--bind`, `--force-model`, `--allow-vendor`, `--base-url`, `--strict-base-url`; then `--extensions-module`, `--project`, `--schema-retries`
 * (only when it differs from its default, so the command never shows a value nobody typed),
 * `--llm-timeout`, `--mint-writer-nonce` and `--prompt-cache` (issue #600 PR 2: only when it was
 * stated and the provider can apply it — there is no Commander default, so a default is never
 * repeated), then `--cache-diagnostics off` (caching 3-M B2b: a stated `off` only; a stated `on` is
 * what unstated means where it can act, and where it cannot it would print a refused command), and
 * `--no-record-model-text` (gap 1, unit A1: only when given). Left
 * out: `--workflow`, `--params` and `--register` (they apply only when a run is
 * created) and the hidden `--no-release-line-advisory` and `--spawned-by-listen` (listen's own).
 * A value outside `[A-Za-z0-9._/:@%+=,-]` is single-quoted, `'` written `'\''`.
 *
 * #729 PR-0 (RE-CUT; caching PR 2's R6-1): this is the ONE builder of `CliHost.driveFlags`, and the
 * prompt-cache rule lives here, never at a caller — the caller says where the setting came from
 * (`promptCacheSource`: `stated` by the operator, or a `default`) and whether the provider can apply
 * it (`providerAppliesPromptCache`); the flag is repeated only for a stated setting the provider
 * applies. Absent, both read as a stated setting a provider applies (the value was typed).
 *
 * @internal Exported for testing only.
 */
export function buildReattachFlags(opts: {
  provider?: string;
  model?: string;
  effort?: string | undefined;
  bind?: Readonly<Record<string, string>>;
  forceModel?: string;
  allowVendor?: readonly string[];
  baseUrl?: string;
  strictBaseUrl?: boolean;
  providerModule?: string;
  extensionsModule?: string;
  project?: string;
  schemaRetries?: number;
  llmTimeout?: number;
  mintWriterNonce?: boolean;
  promptCache?: string;
  promptCacheSource?: 'stated' | 'default';
  providerAppliesPromptCache?: boolean;
  cacheDiagnostics?: string;
  recordModelText?: boolean;
}): string {
  const words: string[] = [];
  if (opts.providerModule !== undefined) {
    words.push('--provider-module', shellWord(opts.providerModule));
  } else {
    if (opts.provider !== undefined) words.push('--provider', shellWord(opts.provider));
    if (opts.model !== undefined) words.push('--model', shellWord(opts.model));
    if (opts.effort !== undefined) words.push('--effort', opts.effort);
    for (const [asked, sent] of Object.entries(opts.bind ?? {})) {
      words.push('--bind', shellWord(`${asked}=${sent}`));
    }
    if (opts.forceModel !== undefined) words.push('--force-model', shellWord(opts.forceModel));
    for (const of of opts.allowVendor ?? []) words.push('--allow-vendor', of);
    if (opts.baseUrl !== undefined) words.push('--base-url', shellWord(opts.baseUrl));
    if (opts.strictBaseUrl === true) words.push('--strict-base-url');
  }
  if (opts.extensionsModule !== undefined) {
    words.push('--extensions-module', shellWord(opts.extensionsModule));
  }
  if (opts.project !== undefined) words.push('--project', shellWord(opts.project));
  if (opts.schemaRetries !== undefined && opts.schemaRetries !== SCHEMA_RETRIES_DEFAULT) {
    words.push('--schema-retries', String(opts.schemaRetries));
  }
  if (opts.llmTimeout !== undefined) words.push('--llm-timeout', String(opts.llmTimeout));
  if (opts.mintWriterNonce === true) words.push('--mint-writer-nonce');
  if (
    opts.promptCache !== undefined &&
    opts.promptCacheSource !== 'default' &&
    opts.providerAppliesPromptCache !== false
  ) {
    words.push('--prompt-cache', shellWord(opts.promptCache));
  }
  if (opts.cacheDiagnostics === 'off') words.push('--cache-diagnostics', 'off');
  // Gap 1, unit A1: a drive that keeps no model text is continued the same way.
  if (opts.recordModelText === false) words.push('--no-record-model-text');
  return words.join(' ');
}

/**
 * #729 PR-3 (RECORD 05 "shaped sites"; F10): in log mode, one line per run says what was hidden and
 * shaped — the walks' counts included — and it is printed however the drive ends (correction 2, C4:
 * an early exit prints it too).
 */
function printDriveReceipt(): void {
  if (writerMode() === 'broadcast') {
    // U1b: in a relay's worker the relay prints the one line, from both processes' counts.
    if (receiptIsTheRelays()) return;
    const receipt = writerReceiptLine();
    if (receipt !== undefined) console.error(receipt);
  }
}

/**
 * Q1 (#592) unit c: a printed refusal's own words, without the `Error: ` its first line opens with
 * (the printer's prefix, not part of what was said) — what a startup mark keeps as its message.
 */
function withoutErrorPrefix(text: string): string {
  return text.startsWith('Error: ') ? text.slice('Error: '.length) : text;
}

/** The workflow file `--workflow` names: itself, or the one in the folder. */
const workflowFileOf = (path: string): string =>
  path.endsWith('.yaml') || path.endsWith('.yml') ? path : join(path, 'workflow.yaml');

/** Its definition, silently; `undefined` when it can't be loaded, which is said later. */
const definitionIn = (file: string): WorkflowDefinition | undefined => {
  try {
    return loadWorkflowFromFileWithDiagnostics(file).definition;
  } catch {
    return undefined;
  }
};

export const agentCommand = new Command('agent')
  .description('Run a workflow autonomously using an LLM provider')
  .option('--workflow <path>', 'Path to workflow directory or workflow.yaml file')
  .option('--run-id <id>', 'Attach to an existing run instead of creating a new one')
  .option('--params <json>', 'Initial run parameters as JSON string', '{}')
  .option(
    '--provider <provider>',
    'LLM provider: openai or anthropic (default: chosen from the API key that is set; OpenAI when both are)',
    parseProvider,
  )
  // issue #676: realm has no default model. Not Commander's `requiredOption`: a
  // `--provider-module` run must not be given one.
  .option(
    '--model <model>',
    "The model, as the provider names it, for every agent step that names none. Needed when a step names none and the workflow has no 'defaults.model'; not with --provider-module.",
    parseModel('--bind, or runner.steps in realm.yaml'),
  )
  .option(
    '--effort <low|medium|high|xhigh|max>',
    "How hard --model, or the workflow's 'defaults.model', is asked to think, on the steps that name neither a model nor an effort. By default nothing is asked, and the model keeps its own way. Not with --provider-module.",
    parseEffort,
  )
  .option(
    '--bind <asked>=<sent>',
    'For this run only: the steps that ask for the first model are sent to the second, for example claude-sonnet-4-6=openai:gpt-6.1. Several times. To say it for every run, write it under runner.models in realm.yaml.',
    parseBind,
  )
  .option(
    '--force-model <model>',
    'For this run only: every agent step is sent to this model, whatever it asks for. An id, one with its vendor (openai:gpt-6.1), or a name of realm.yaml.',
    parseForceModel,
  )
  .option(
    '--allow-vendor <vendor>',
    "For this run only: anthropic or openai may receive this run's data too, also when runner.vendors in realm.yaml leaves it out. Several times.",
    parseAllowVendor,
  )
  .option(
    '--base-url <url>',
    'Base URL for OpenAI-compatible endpoints (e.g. DeepSeek, Qwen, Groq)',
  )
  .option(
    '--strict-base-url',
    'Attest that the --base-url endpoint genuinely enforces structured-output strict mode. ' +
      'Without this, strict is never sent to a compat endpoint (it may accept and ignore it) ' +
      'and every strict-declared step records compat_endpoint.',
  )
  .option(
    '--provider-module <path>',
    'Path to a custom LlmProvider module (default export must be an instance extending LlmProvider)',
  )
  .option(
    '--register',
    'Persist the workflow definition to ~/.realm/workflows/ (same as realm workflow register)',
  )
  .option(
    '--extensions-module <path>',
    "CODE override: module that REPLACES the workflow's declared 'extensions' modules (repair tool)",
  )
  .option(
    '--project <dir>',
    'CONFIG anchor: deployment root whose realm.yaml applies to definitions without a stored trust_root (default: current directory)',
  )
  .option(
    '--mint-writer-nonce',
    'Mint a fresh writer_nonce (UUIDv4) per step-attempt for faithful trace attribution (issue ' +
      "#197) — opt-in; default OFF (today's behavior). No caller-supplied value is accepted.",
    false,
  )
  .option(
    '--schema-retries <n>',
    "Number of in-drive repair attempts when an agent step's output is rejected by " +
      'output_schema/input_schema validation (issue #217) — the drive re-prompts the same step ' +
      "with the validator's errors appended. 0 disables (today's behavior).",
    parseSchemaRetries,
    SCHEMA_RETRIES_DEFAULT,
  )
  .option(
    '--llm-timeout <seconds>',
    'Per-attempt ceiling for each model request, in seconds (issue #401). A step that authors ' +
      "its own `llm_timeout_seconds` WINS; this fills in for every step that doesn't. Default " +
      '600, or 3600 for a step whose effort is xhigh or max. When the ceiling fires the drive stops and records why, naming this lever.',
    parseLlmTimeout,
    // NO default argument, deliberately (issue #401 DQ5). The help text above stays true —
    // run-agent's own fallback is 600, or 3600 — but a Commander default would hand the
    // drive 600 whether or not an operator typed it, and the drive would then record
    // `declared_per_attempt_ms: 600000` for a value nobody chose. Unset means unset, which is
    // what lets the recorded provenance tell a declaration from a fallback.
  )
  // issue #600 PR 2: no Commander default — an unstated flag must stay unstated, so the drive can
  // record `runner_default` and the re-attach command never repeats a value nobody typed.
  .option(
    '--prompt-cache <setting>',
    // eslint-disable-next-line no-restricted-syntax -- help prose naming the setting, not a command to copy (#729 PR-3, L-2); #898: its numbers come from the provider's constants.
    `What Anthropic is asked to cache: auto, short, long or off. auto (the default) chooses per step, from that step's own earlier runs in the last 7 days: off, short or long, priced from the runner's price file (runner.cache.economics); a step that calls tools asks for short. A step with no earlier run asks for short on a drive realm agent starts and long on a drive realm listen starts. With no usable prices, it asks for long when a recent gap is under ${autoFallbackWindowText()}, else off. short: Anthropic's 5 minutes. long: Anthropic's 1 hour. off: Anthropic is asked to cache nothing. With \`--provider openai\`, Realm sends a cache key, a hint: to OpenAI's own endpoint under every setting but \`off\`, and to another endpoint only for a setting you state other than \`off\`. On GPT-5.6 and later at OpenAI's own address, Realm also asks OpenAI to cache the fixed part of each step without tools for 30 minutes, the one lifetime Realm can ask OpenAI for (\`short\` and \`long\` alike); \`auto\` chooses between that and no caching per step, as for Anthropic, and without usable prices asks for 30 minutes when a recent gap is under 27 minutes; \`off\` turns OpenAI's caching off. Other providers' own caching applies.`,
    parsePromptCache,
  )
  // Caching 3-M (B2b): no Commander default — unstated means on where it can act, and stays unstated.
  .option(
    '--cache-diagnostics <on|off>',
    "Whether to ask Anthropic why a request missed the cache: on or off. On by default at Anthropic's own address, for a request marked for caching. Each request that asks leaves a short-lived fingerprint of what it sent at Anthropic.",
    parseCacheDiagnostics,
  )
  // Gap 1, unit A1: Commander's negated flag, so `recordModelText` is true unless it is given.
  .option(
    '--no-record-model-text',
    "Do not keep the text of each model call on the run's record. The step notes that recording was off.",
  )
  // issue #620 PR-C: the repo's first hidden option. `realm listen` appends it to every child it
  // spawns (buildAgentArgv): listen tells the operator once at startup, so a child per webhook
  // must not repeat the release-line advisory. Hidden because it is listen's, not an operator's.
  .addOption(new Option('--no-release-line-advisory').hideHelp())
  // issue #600 PR 2: listen's own, never an operator's. `realm listen` appends it to every child it
  // spawns (buildAgentArgv), so a step with no earlier run asks for the long lifetime, its runner is
  // recorded as `realm listen`, and a setting it cannot apply is disclosed, not refused.
  .addOption(new Option('--spawned-by-listen').hideHelp())
  // The folder that listen itself was started in: its `.env` counts for the workflows below it.
  .addOption(new Option('--started-in <folder>').hideHelp())
  // #729 PR-3 (L-1): this drive's output is a shared log — the broadcast audience, as under
  // listen: a run's values print as their shapes, secrets are hidden as on a log (a gate's
  // question at the declared tier), and one disclosure line is printed per run. Not repeated by the
  // re-attach command (an output choice, not the drive's).
  .option(
    '--log-mode',
    "Print as a shared log, as realm listen's drives do: a run's values print as their type and size, and one line per run counts what was hidden",
  )
  .action(
    async (opts: {
      workflow?: string;
      runId?: string;
      params: string;
      provider?: ProviderName;
      model?: string;
      effort?: Effort;
      bind?: Record<string, string>;
      forceModel?: string;
      allowVendor?: ModelVendor[];
      baseUrl?: string;
      strictBaseUrl?: boolean;
      providerModule?: string;
      register?: boolean;
      extensionsModule?: string;
      project?: string;
      mintWriterNonce?: boolean;
      schemaRetries: number;
      llmTimeout: number;
      promptCache?: PromptCacheSetting;
      cacheDiagnostics?: CacheDiagnosticsSetting;
      spawnedByListen?: boolean;
      startedIn?: string;
      logMode?: boolean;
      releaseLineAdvisory: boolean;
      recordModelText: boolean;
    }) => {
      if (!opts.workflow && !opts.runId) {
        console.error('Error: one of --workflow or --run-id is required');
        exitProcess(1);
      }
      if (opts.workflow && opts.runId) {
        console.error('Error: --workflow and --run-id are mutually exclusive');
        exitProcess(1);
      }
      if (opts.params !== '{}' && opts.runId) {
        console.error(
          'Error: --params cannot be used with --run-id; the run already has params from creation time',
        );
        exitProcess(1);
      }
      // U1b (S1): in log mode the drive runs in a second process, which this one relays and masks —
      // decided here, after the refusals that need no identity and before the identity and the
      // store; this process then never returns from it.
      await relayIfLogged();
      setSettingsDoor(opts.spawnedByListen === true ? 'silent' : 'asks');
      // issue #625 (holder slice): this program's name, made once, before any other output of the
      // drive. A name that cannot be used prints one line and exits 1 here; nothing has been started.
      const driver = resolveProgramIdentity('agent');
      // The closing sentence of every refusal below: what happened to the run, which only this
      // command knows.
      const tail =
        opts.runId !== undefined
          ? `If run ${opts.runId} exists, it was not changed.`
          : 'Nothing was started.';
      // issue #600 PR 2 (C1): the caching setting, resolved once — the provider is built with it
      // and the drive's start line names it.
      const promptCache = resolvePromptCache({
        flag: opts.promptCache,
        spawnedByListen: opts.spawnedByListen === true,
      });
      // issue #600 PR 2 (C3e): a stated setting the workflow has no step to apply to is refused
      // (an operator's `realm agent` only: listen's flag is fleet-wide and cannot be judged per
      // workflow, so its child discloses instead).
      const refuseInertPromptCache = (definition: WorkflowDefinition): void => {
        if (opts.promptCache === undefined || opts.spawnedByListen === true) return;
        const counts = cacheableStepCounts(definition);
        if (counts.singleShot + counts.withTools > 0) return;
        console.error(
          `Error: --prompt-cache has nothing to apply to: workflow '${definition.id}' has no agent step, so the flag would change nothing. Remove --prompt-cache. ${tail}`,
        );
        exitProcess(1);
      };
      // Caching 3-M (B2b): a stated `on` that cannot act is refused at load, with its reason (the
      // inert-config policy); `off` is true everywhere. A drive `realm listen` started is neither
      // refused nor disclosed: a refusal would exit a child after listen has answered 202, so it
      // simply does not ask (a named narrowing of design-d4 §D4.13).
      const refusesDiagnosticsOn = opts.cacheDiagnostics === 'on' && opts.spawnedByListen !== true;
      const nothingToAskFor = (why: string, remedy: string): never => {
        console.error(
          `Error: --cache-diagnostics on has nothing to act on: ${why} ${remedy} ${tail}`,
        );
        exitProcess(1);
      };
      // Last of the load's refusals, once the definition is read, as `--prompt-cache`'s own.
      const refuseInertCacheDiagnostics = (definition: WorkflowDefinition): void => {
        if (!refusesDiagnosticsOn) return;
        const counts = cacheableStepCounts(definition);
        if (counts.singleShot + counts.withTools > 0) return;
        nothingToAskFor(
          `workflow '${definition.id}' has no agent step, so the flag would change nothing.`,
          'Remove --cache-diagnostics.',
        );
      };
      let exitCode: number;
      try {
        // #616 PR-2a (iii): the one door, opened once. Its trace buffer sits beside the run store and
        // fences against it (issue #207 PR-2's mixed-wiring gap; #616 PR-0's reader): without it,
        // `realm agent`'s driver never adopted/fenced a step's streamed WAL trace at all.
        const home = await openCliHome();
        const workflowStore = home.workflowStore;
        const store = home.runStore;
        const traceBufferStore = home.traceBufferStore;
        // Q1 (#592) unit c: a refusal for want of something the drive needs (a key, a model, a usable
        // --base-url, a provider module that loads) is a startup death. With --run-id it is recorded on
        // the run first, and this returns the refusal's closing sentence for what the write did; with
        // --workflow there is no run, and it returns undefined (the refusal ends as it always has).
        const markStartup = async (message: string): Promise<string | undefined> =>
          opts.runId === undefined
            ? undefined
            : recordStartupFailure(store, opts.runId, {
                provider: opts.provider,
                message,
                recordModelText: opts.recordModelText !== false,
              });
        /** What the project's `.env` files say; absent until they are read, and when one was named. */
        let settings: Settings | undefined = undefined;
        /** Refuses the start, with each reason on its own line, and marks a run that exists. */
        const refuseStart = async (reasons: readonly string[]): Promise<never> => {
          // Q1 (#592) unit c: with --run-id the closing sentence says what the mark did.
          const closing = (await markStartup(reasons.join('\n'))) ?? tail;
          const move = opts.runId !== undefined ? moveCommand(opts.runId) : undefined;
          const said = reasons.map((why) => `Error: ${withPaths(why, settings)}`);
          console.error(
            withCommand(
              reasons.length === 1 ? `${said[0]} ${closing}` : [...said, closing].join('\n'),
              move,
              writerCtx(),
            ),
          );
          exitProcess(1);
        };
        /** The models of the steps a drive can still run, each with its adapter; or why it must not go on. */
        type DriveModels = Pick<
          AgentDeps,
          | 'provider'
          | 'stepModels'
          | 'modelChoices'
          | 'modelRefusals'
          | 'moduleModels'
          | 'efforts'
          | 'modelWarning'
        >;
        /** The run is being driven: what follows is no start any more. */
        let isUnderway = false;
        /** The lines under `runner.steps` that were said not to be used. */
        const saidOfLines = new Set<string>();
        /** `--effort`, as long as a step of the run's version uses it: a printed command repeats it. */
        let printedEffort: Effort | undefined;
        /** The addresses that have answered in this drive, the start's look for models included. */
        const answered = new Set<string>();
        let modelsFor: (
          definition: WorkflowDefinition | undefined,
          run: RunRecord | undefined,
        ) => Promise<DriveModels>;
        // An ended run is refused as such: its steps are not judged.
        const hasEnded = (run: RunRecord | undefined): boolean =>
          run?.terminal_state === true && !reattachable(run);
        /** The agent steps a drive of `run`, or of a new run, can still send to a model. */
        const agentStepsToCome = (
          definition: WorkflowDefinition,
          run: RunRecord | undefined,
        ): string[] => {
          if (hasEnded(run)) return [];
          const toCome = run === undefined ? undefined : new Set(stillToCome(definition, run));
          return agentStepsOf(definition).filter((step) => toCome?.has(step) !== false);
        };
        // `realm agent` is operator-launched: cwd is a legitimate deployment-root default.
        const projectDir = resolve(opts.project ?? process.cwd());
        // The run as it stands, and its version of the workflow. Reads only: a read that fails leaves
        // the judgement to resolveRunAttach, which raises its own error.
        const begun =
          opts.runId === undefined
            ? undefined
            : await store.get(opts.runId).then(
                ({ record }) => record,
                () => undefined,
              );
        const itsVersion =
          begun === undefined
            ? undefined
            : await getWorkflowForRun(workflowStore, begun, {
                retryVerb: 're-attach',
                verb: 're-attach',
              }).catch(() => undefined);
        // The project's `.env`, before anything reads a key, an address or a line of the project's code.
        const itsFile = opts.workflow === undefined ? undefined : workflowFileOf(opts.workflow);
        const itsProject = itsFile === undefined ? itsVersion : definitionIn(itsFile);
        settings =
          itsProject === undefined
            ? undefined
            : await bringIn(itsProject, { projectDir, run: begun, also: opts.startedIn }).catch(
                (err: unknown) => {
                  if (err instanceof SettingsRefusal) return refuseStart([err.message]);
                  throw err;
                },
              );
        // What realm.yaml says about models, read once: the drive keeps to it, also after a move.
        const project = forOneRun(
          readProjectRunner(
            opts.workflow !== undefined
              ? findTrustRoot(resolve(dirname(workflowFileOf(opts.workflow))))
              : (itsVersion?.trust_root ?? projectDir),
          ),
          opts,
        );
        // Caching 3-M (D-2): under `auto`, the provider's rule for each step's choice.
        const autoRules = new Map<LlmProvider, AutoStepRule>();
        // issue #898 (C.1): whether the provider applies --prompt-cache: every built-in one does.
        let appliesPromptCache = true;
        // issue #313: a third-party provider cannot declare a `providerId` capability (realm
        // does not know its dialect), so its identity travels separately and evidence can still
        // name it. In-repo providers declare their own and this stays undefined.
        let moduleProviderId: `module:${string}` | undefined;
        const { bind, forceModel, allowVendor } = opts;
        const isAnyForRun = [bind, forceModel, allowVendor].some((given) => given !== undefined);
        if (forceModel !== undefined && (opts.model !== undefined || bind !== undefined)) {
          console.error(
            'Error: --force-model sends every step to one model, so it cannot be combined with --model or --bind.',
          );
          exitProcess(1);
        }
        if (opts.providerModule !== undefined && isAnyForRun) {
          console.error(
            'Error: --bind, --force-model and --allow-vendor choose among the models of OpenAI, Anthropic and realm.yaml. With --provider-module, the module chooses the model.',
          );
          exitProcess(1);
        }
        if (opts.providerModule !== undefined) {
          if (
            opts.provider !== undefined ||
            opts.model !== undefined ||
            opts.effort !== undefined ||
            opts.baseUrl !== undefined ||
            opts.strictBaseUrl === true ||
            opts.promptCache !== undefined ||
            refusesDiagnosticsOn
          ) {
            console.error(
              'Error: --provider-module cannot be combined with --provider, --model, --effort, --base-url, --strict-base-url, --prompt-cache, or --cache-diagnostics on',
            );
            exitProcess(1);
          }
          const modulePath = resolve(opts.providerModule);
          const moduleUrl = pathToFileURL(modulePath).href;
          let mod: { default?: unknown };
          try {
            mod = (await import(moduleUrl)) as { default?: unknown };
          } catch (err) {
            const message = `failed to import provider module '${opts.providerModule}': ${err instanceof Error ? err.message : String(err)}`;
            const closing = await markStartup(message);
            console.error(`Error: ${message}`);
            if (closing !== undefined) console.error(closing);
            exitProcess(1);
          }
          if (!(mod.default instanceof LlmProvider)) {
            // issue #620 PR-C: say which copy the provider's LlmProvider came from. Core composes
            // the text; this command prints it.
            const unrecognised = describeUnrecognised(mod.default, LlmProvider);
            if (unrecognised.kind === 'foreign_line') {
              const lines = describeForeignProvider(unrecognised);
              const closing = await markStartup(withoutErrorPrefix(lines.join('\n')));
              for (const line of lines) console.error(line);
              if (closing !== undefined) console.error(closing);
              exitProcess(1);
            }
            // The hedged clause ends the first line in place of its period.
            const ending =
              unrecognised.kind === 'unbranded_copy'
                ? unbrandedClause(unrecognised.className)
                : '.';
            const message =
              `provider module default export must be an instance extending LlmProvider${ending}\n` +
              `Import LlmProvider from '@sensigo/realm-cli/agent' and export 'export default new MyProvider()'.`;
            const closing = await markStartup(message);
            console.error(`Error: ${message}`);
            if (closing !== undefined) console.error(closing);
            exitProcess(1);
          }
          const provider = mod.default;
          const { promptCache: itsCaching, stepModel, stepEffort } = provider.capabilities();
          appliesPromptCache = itsCaching !== undefined;
          const file = basename(modulePath);
          moduleProviderId = moduleVendor(file);
          const usesStepModel = stepModel === true;
          modelsFor = async (definition, run) => {
            if (definition === undefined) return { provider };
            const steps = agentStepsToCome(definition, run);
            const hasLine = steps.some((s) => lineOfStep(project.runner, definition.id, s));
            if (!namesAModel(definition) && !hasLine) return { provider };
            if (steps.length === 0) return { stepModels: [] };
            const vendor = { module: file, usesStepModel, usesStepEffort: stepEffort === true };
            const got = stepModels({ definition, vendor, steps, runner: project.runner });
            if ('refusals' in got) {
              return {
                modelRefusals: got.refusals.flatMap((r) => ('message' in r ? [r.message] : [])),
              };
            }
            const moduleModels = Object.fromEntries(
              Object.entries(got.models).map(([step, { model }]) => [step, model]),
            );
            const efforts = effortsSent(got.efforts);
            if (usesStepModel) {
              const byModel = await stepsByModel(steps, got.models, async () => provider);
              const modelChoices = got.models;
              return { provider, stepModels: byModel, modelChoices, moduleModels, efforts };
            }
            // It may run something else: the steps ask for one model, or for none.
            const asked = got.models[steps[0]!]?.model;
            if (asked === undefined) return { provider, efforts };
            const modelWarning =
              `The workflow asks for the model ${capText(asked)}. The provider module ` +
              `'${capText(file)}' doesn't say that it uses it, so the steps can run on another one.`;
            return { provider, moduleModels, efforts, modelWarning };
          };
        } else {
          // issue #676: the vendor and --base-url are checked before the workflow is read, the key and
          // the models once it is: a refusal happens before any run is created or attached. The
          // message is the check's; the closing sentence says what happened to the run, which only
          // this command knows.
          const flags = { provider: opts.provider, baseUrl: opts.baseUrl, env: readProviderKeys() };
          const checked = project.isUsed
            ? vendorOfRun(flags, project.runner)
            : checkProvider(flags);
          if (!checked.ok && (project.isUsed || checked.message === BASE_URL_IS_OPENAIS)) {
            return refuseStart([checked.message]);
          }
          // Where realm.yaml is used, whose a bare id is depends on the workflow, read later.
          const chosen = !project.isUsed && checked.ok ? checked.provider : undefined;
          // issue #680: a missing key stops only a drive that has a step for a model.
          const noKey = checked.ok ? undefined : checked.message;
          // issue #313 (dead-config cell 1): the attestation only means anything for a compat
          // endpoint. Silently accepting it alone would let an author believe they had changed
          // something when nothing changed at all.
          if (opts.strictBaseUrl === true && opts.baseUrl === undefined) {
            console.error(
              '  ⚠ --strict-base-url has no effect without --base-url — it attests that a ' +
                'COMPAT endpoint enforces strict, and native OpenAI endpoints already do.',
            );
          }
          // Caching 3-M (B2b): the chosen provider, never `--provider`, and (below) the address from
          // the built provider, never the variable (the SDK treats an empty one as unset).
          if (refusesDiagnosticsOn) {
            if (chosen !== undefined && chosen !== 'anthropic') {
              nothingToAskFor(
                `only Anthropic answers this question, and this drive uses ${chosen}.`,
                'Remove --cache-diagnostics, or use --provider anthropic.',
              );
            }
            if (opts.promptCache === 'off') {
              nothingToAskFor(
                '--prompt-cache off asks for no caching, so no request can miss.',
                'Remove --cache-diagnostics, or choose another --prompt-cache.',
              );
            }
          }
          // One adapter for each model at its place, made when a step first needs it and kept for the drive.
          const adapters = new Map<string, LlmProvider>();
          const adapterFor = async (place: Omit<Place, 'at'>): Promise<LlmProvider> => {
            const made = adapters.get(place.id);
            if (made !== undefined) return made;
            const { provider, autoRule } = await resolveProvider({
              provider: place.vendor,
              model: place.model,
              // An o1 model doesn't take it, and that is said there.
              baseUrl:
                place.vendor === 'openai' && place.own === undefined && isO1Model(place.model)
                  ? opts.baseUrl
                  : place.baseUrl,
              own: place.own,
              strictBaseUrl: opts.strictBaseUrl === true,
              promptCache,
              cacheDiagnostics: opts.cacheDiagnostics,
            });
            const isCustom = provider.capabilities().endpoint === 'custom';
            if (refusesDiagnosticsOn && !project.isUsed && isCustom) {
              nothingToAskFor(
                "only Anthropic's own address answers this question, and ANTHROPIC_BASE_URL points elsewhere.",
                'Remove --cache-diagnostics, or unset ANTHROPIC_BASE_URL.',
              );
            }
            adapters.set(place.id, provider);
            if (autoRule !== undefined) autoRules.set(provider, autoRule);
            return provider;
          };
          const model = hasText(opts.model) ? opts.model : undefined;
          // Given, but empty: `--model "$REALM_MODEL"` with the variable unset.
          const isModelEmpty = opts.model !== undefined && model === undefined;
          /** The models the vendor was already asked about; a run moved to others has those asked. */
          const asked = new Set<string>();
          /** By place: the efforts its model takes, as the vendor says. */
          const takenAt = new Map<string, readonly Effort[]>();
          const isElsewhereSaid = new Set<ModelVendor>();
          let areOwnSaid = false;
          const saidOfAddresses = new Set<string>();
          /**
           * Why these steps can't have their models, as the vendor says it, and the models with the
           * effort that each really takes; warns of an announced end.
           */
          const judgeByVendor = async (
            { models, via, efforts }: Parameters<typeof judgeEfforts>[0],
            places: Readonly<Record<string, Place>>,
            run: RunRecord | undefined,
            isRefused = false,
          ): Promise<{ reasons: string[]; models: Record<string, ModelChoice> }> => {
            const asks = questionsOf(
              Object.entries(places).filter(([, place]) => !asked.has(place.id)),
            );
            for (const place of Object.values(places)) asked.add(place.id);
            const looks = await Promise.all(
              [...asks].map(async ([of, { place, uses }]) => {
                const { vendor: by, own, baseUrl } = place;
                const look = await lookAtModels(by, uses, { baseUrl, own, answered });
                return { of, by, uses, look };
              }),
            );
            for (const place of Object.values(places)) {
              const { look } = looks.find(({ of }) => of === askOf(place)) ?? {};
              const taken = look?.takes.get(place.model);
              if (taken !== undefined) takenAt.set(place.id, taken);
              const adapter = adapters.get(place.id);
              const room = look?.rooms.get(place.model);
              if (room !== undefined && adapter !== undefined && hasOutputRoom(adapter)) {
                adapter.outputRoom = room;
              }
            }
            const judged = judgeEfforts({ models, via, efforts }, (step) =>
              takenAt.get(places[step]?.id ?? ''),
            );
            const together = judged.refusals.flatMap(saidBy);
            // Beside a refusal, only what stops the start is said.
            const isStopped = isRefused || together.length > 0;
            if (!isStopped && looks.every(({ look }) => look.gone.size === 0)) {
              for (const { by, uses, look } of looks) {
                for (const end of look.ending) console.warn(`⚠ ${end}`);
                for (const line of look.unanswered) console.warn(line);
                if (look.isElsewhere && !isElsewhereSaid.has(by)) {
                  console.warn(notAsked(by, looks.length > 1 ? [...uses.keys()] : []));
                }
                if (look.isElsewhere) isElsewhereSaid.add(by);
              }
              const own = new Set(Object.values(places).flatMap((of) => of.ownAddress ?? []));
              if (own.size > 0 && !areOwnSaid) console.warn(notAskedAtOwn([...own]));
              areOwnSaid ||= own.size > 0;
            }
            const wayOn = (of: RunRecord): string => {
              if (heldVersionHash(of) === undefined) {
                return ' Name another model in the workflow and register it: this run takes the newest version.';
              }
              return ` This run keeps its version: name another model in the workflow, register it, then ${moveCommand(of.id)}.`;
            };
            const gone = looks.flatMap(({ uses, look }) =>
              [...look.gone].flatMap(([id, why]) =>
                goneReasons(uses.get(id)!, id, why, { models, via }, run && wayOn(run)),
              ),
            );
            return { reasons: [...gone, ...together], models: judged.models };
          };
          modelsFor = async (definition, run) => {
            // The loader says what is wrong with realm.yaml, before anything is sent.
            if (project.broken !== undefined) return { stepModels: [] };
            const names = definition !== undefined && namesAModel(definition);
            const steps = definition === undefined ? [] : agentStepsToCome(definition, run);
            const id = definition?.id ?? run?.workflow_id;
            const { vendor, runner } = forWorkflow(project, flags, id);
            // Where realm.yaml speaks of models, the keys alone no longer say whose model it would be.
            const said = project.isUsed ? { ...flags, provider: vendor } : flags;
            const noModel = vendor === undefined ? NO_DEFAULT_MODEL : missingModelMessage(said);
            // At another address a bare id is that service's.
            const whose = opts.baseUrl === undefined ? vendor : undefined;
            const isOpen = definition !== undefined && !hasEnded(run);
            const asks = isOpen ? { definition, model, runner } : undefined;
            const noOneAsks = asks === undefined ? [] : unusedBinds(asks, whose);
            const { effort } = opts;
            const notUsed = asks && effortNotUsed({ ...asks, vendor, effort });
            printedEffort = notUsed === undefined ? effort : undefined;
            // A child of `realm listen` got it for all of listen's workflows.
            if (notUsed !== undefined && opts.spawnedByListen !== true) noOneAsks.push(notUsed);
            // Once the drive is under way, a move can take away what an option was given for.
            if (isUnderway) for (const why of noOneAsks) console.warn(`⚠ ${why}`);
            else if (noOneAsks.length > 0) return { modelRefusals: noOneAsks };
            // Only an agent step needs a model.
            const isNoneNeeded =
              names || model === undefined || project.isUsed || noKey !== undefined;
            if (definition !== undefined && steps.length === 0 && isNoneNeeded) {
              return isModelEmpty && !hasEnded(run)
                ? { modelRefusals: [EMPTY_MODEL] }
                : { stepModels: [] };
            }
            if (noKey !== undefined) {
              // Without its version nothing says what the run needs: the attach refuses it.
              return definition === undefined ? { stepModels: [] } : { modelRefusals: [noKey] };
            }
            if (steps.length === 0 || definition === undefined) {
              if (model === undefined) return { modelRefusals: [noModel] };
              // Without its version nothing says where the run's steps go: the attach refuses it.
              return vendor === undefined || project.isUsed
                ? { stepModels: [] }
                : {
                    provider: await adapterFor({ id: model, model, vendor, baseUrl: opts.baseUrl }),
                  };
            }
            const judged = {
              definition,
              vendor,
              steps,
              ...(model !== undefined ? { model } : {}),
              effort,
              hasOtherAddress: opts.baseUrl !== undefined,
              runner,
            };
            const got = stepModels(judged);
            // The steps that do have a model are looked at too: every reason is said at once.
            const each =
              'models' in got ? [got] : steps.map((s) => stepModels({ ...judged, steps: [s] }));
            const found = each.flatMap((one) => ('models' in one ? [one] : []));
            const modelChoices: Record<string, ModelChoice> = Object.assign(
              {},
              ...found.map(({ models }) => models),
            );
            const via: Record<string, RunnerLine> = Object.assign(
              {},
              ...found.map((one) => one.via),
            );
            const efforts: Record<string, StepEffort> = Object.assign(
              {},
              ...found.map((one) => one.efforts),
            );
            const toJudge = { models: modelChoices, via, efforts };
            const { places, refusals: noKeys } = placesOfSteps(modelChoices, via, project, flags);
            const keyless = noKeys.map(({ why }) => why);
            const wrong = addressRefusals(Object.values(places), settings);
            // Nobody is asked: the question itself would take the key along.
            if (wrong.length > 0) return { modelRefusals: [...keyless, ...wrong] };
            if ('refusals' in got || isModelEmpty || keyless.length > 0) {
              const refusals = 'refusals' in got ? got.refusals : [];
              const isOnAStep = Object.values(definition.steps).some(
                (step) => step.model !== undefined,
              );
              const messageOf = (refusal: StepModelRefusal): string => {
                if (refusal.code === 'no_vendor') {
                  return noVendorMessage(refusal.value, flags, runner);
                }
                if (refusal.code !== 'no_model') return refusal.message;
                return (
                  (isOnAStep ? `Step '${refusal.step}' names no model. ` : '') +
                  noModel +
                  // A run that exists keeps its version: a changed file is not its way on.
                  (run === undefined ? ` ${NAME_ONE_IN_THE_WORKFLOW}` : '')
                );
              };
              const modelRefusals = [...new Set(refusals.map(messageOf)), ...keyless];
              if (isModelEmpty && !refusals.some(({ code }) => code === 'no_model')) {
                modelRefusals.push(EMPTY_MODEL);
              }
              // While it is open whom the run may send to, nobody is asked.
              const isOpenWhom = refusals.some(
                ({ code }) => code === 'no_vendor' || code === 'vendor_not_allowed',
              );
              if (!project.isUsed || !isOpenWhom) {
                modelRefusals.push(...(await judgeByVendor(toJudge, places, run, true)).reasons);
              }
              return { modelRefusals };
            }
            const isAnyVia = Object.keys(via).length > 0;
            const isOnePlace = new Set(Object.values(places).map(({ at }) => at)).size === 1;
            const placeOf = (step: string): { id: string; at?: string } =>
              isOnePlace && !isAnyVia ? { id: places[step]!.id } : places[step]!;
            const providerOf = (step: string): Promise<LlmProvider> => adapterFor(places[step]!);
            // The adapters first: one that can't be made is refused before anyone is asked.
            const byModel =
              names || isAnyVia || Object.keys(efforts).length > 0
                ? await stepsByModel(steps, modelChoices, providerOf, placeOf)
                : undefined;
            const provider = byModel?.[0]!.provider ?? (await providerOf(steps[0]!));
            const isAnyAtAnthropic = [...adapters.values()].some((one) => {
              const { providerId, endpoint } = one.capabilities();
              return providerId === 'anthropic' && endpoint === 'default';
            });
            if (refusesDiagnosticsOn && project.isUsed && !isAnyAtAnthropic) {
              nothingToAskFor(
                "no step of this run goes to Anthropic's own address.",
                'Remove --cache-diagnostics.',
              );
            }
            if (opts.spawnedByListen !== true) {
              const all = Object.values(places);
              for (const line of addressLines(definition.id, all, settings)) {
                if (!saidOfAddresses.has(line)) console.warn(withPaths(line, settings));
                saidOfAddresses.add(line);
              }
            }
            const { reasons, models } = await judgeByVendor(toJudge, places, run);
            if (reasons.length > 0) return { modelRefusals: reasons };
            return {
              provider,
              modelChoices: models,
              efforts: effortsSent(models),
              ...(byModel ? { stepModels: byModel } : {}),
            };
          };
          // caching 3-B (row 4): every built-in provider applies the setting (Anthropic asks for a
          // lifetime; OpenAI decides by it whether to send the cache key), so no stated setting is
          // refused here; `--provider-module` with `--prompt-cache` is refused above (G18).
        }
        // issue #600 PR 2 (C6): the re-attach command repeats a stated setting only when this
        // provider applies it — a listen child that picked OpenAI was given the flag, and repeating
        // it would print a command C3b refuses. #729 PR-0: the rule is the builder's; this caller
        // says only where the setting came from and whether the provider applies it.
        const reattachFlags = (): string =>
          buildReattachFlags({
            ...opts,
            effort: printedEffort,
            promptCacheSource: 'stated',
            providerAppliesPromptCache: appliesPromptCache,
          });
        // issue #600 PR 2: the setting the provider was built with, for the start line. A
        // `--provider-module` run has none: the module asks for what it asks.
        const promptCacheFor = (): { promptCache?: typeof promptCache } =>
          moduleProviderId !== undefined ? {} : { promptCache };
        // Caching 3-M (D-2): under `auto`, for a provider that takes a lifetime, each agent step's
        // lifetime is chosen from its gaps in the earlier runs, beside the one read of the runner's
        // price file (issue #898, after the definition and `realm.yaml` load and before the drive);
        // nothing needing a price, no file is opened. A stated setting and any other provider choose
        // nothing here.
        const chooseFromPriceFile = async (
          definition: WorkflowDefinition,
          earlier: { earlierRuns?: EarlierRuns },
          economicsPath: string | undefined,
          byModel: readonly StepsOfModel[] | undefined,
          provider: LlmProvider | undefined,
        ): Promise<{ stepCacheChoices: StepCacheChoices | undefined }> => {
          const readFile = priceFileOnce();
          const choices = new Map<string, CallCacheChoice>();
          const warnings = new Set<string>();
          // A workflow that names no model has one for all its steps.
          const models = byModel ?? [{ model: opts.model ?? '', steps: undefined, provider }];
          for (const { model, steps, provider: its } of models) {
            const rule = its === undefined ? undefined : autoRules.get(its);
            if (rule === undefined || model === undefined) continue;
            const outcome = await chooseStepCaches({
              definition: steps === undefined ? definition : onlySteps(definition, steps),
              earlierRuns: earlier.earlierRuns,
              rule,
              economicsPath,
              model,
              readFile,
            });
            if (outcome.warning !== undefined) warnings.add(outcome.warning);
            for (const [step, choice] of outcome.choices) choices.set(step, choice);
          }
          for (const warning of warnings) console.error(warning);
          return { stepCacheChoices: autoRules.size > 0 ? choices : undefined };
        };
        // Caching 3-M (piece C2): the one read of the workflow's earlier runs, here because the
        // driver's store has no `scan`. No read when nothing can use it: a stated `off` asks for no
        // caching, and a provider module's requests are not this comparison's.
        const earlierRunsFor = async (
          definition: WorkflowDefinition,
          ownRunId: string | undefined,
        ): Promise<{ earlierRuns?: EarlierRuns }> => {
          if (opts.promptCache === 'off' || moduleProviderId !== undefined) return {};
          const earlierRuns = await readEarlierRuns(store, definition, ownRunId);
          return earlierRuns !== undefined ? { earlierRuns } : {};
        };
        const extensionOpts = {
          ...(opts.extensionsModule !== undefined ? { overrideModule: opts.extensionsModule } : {}),
          projectDir,
          ...(opts.releaseLineAdvisory === false
            ? { onReleaseLineWarning: collectReleaseLineWarnings }
            : {}),
        };
        // What a drive needs, with what is made from its version of the workflow.
        const driveDeps = async (
          definition: WorkflowDefinition,
          loaded: LoadedProjectExtensions,
          run: RunRecord | undefined,
        ): Promise<AgentDeps> => {
          const models = await modelsFor(definition, run);
          const { provider, stepModels: byModel, modelChoices, modelRefusals } = models;
          for (const line of [
            ...stepLinesNotUsed(definition, project.runner, 'this run'),
            ...(await workflowLinesNotUsed(definition.id, project.runner, workflowStore)),
          ]) {
            if (!saidOfLines.has(line)) console.warn(`⚠ ${line}`);
            saidOfLines.add(line);
          }
          const { moduleModels, efforts, modelWarning } = models;
          const earlierRuns = await earlierRunsFor(definition, run?.id);
          const { stepCacheChoices } = await chooseFromPriceFile(
            definition,
            earlierRuns,
            loaded.cacheEconomicsPath,
            byModel,
            provider,
          );
          const gateHandler = buildManifestGateHandler(loaded.notifiers, {
            store,
            definition,
            provider,
            registry: loaded.registry,
            reread,
            ...(driver !== undefined ? { driver } : {}),
            home: home.path,
          });
          return {
            store,
            workflowStore,
            provider,
            // Said also when there are none: a drive that goes on with a moved run drops its old ones.
            stepModels: byModel,
            modelChoices,
            moduleModels,
            efforts,
            modelWarning,
            ...(modelRefusals !== undefined ? { modelRefusals } : {}),
            ...(moduleProviderId !== undefined ? { providerId: moduleProviderId } : {}),
            registry: loaded.registry,
            reread,
            traceBufferStore,
            // #729 CW-5a: named when a lease cannot be taken there.
            leaseFolder: claimLeasesFolder(home.path),
            ...(driver !== undefined ? { driver } : {}),
            // issue #197 PR-2: default OFF; the strict-flip (REALM_REQUIRE_WRITER_NONCE) force-
            // enables minting even without the flag — resolved once in run-agent.ts's loop.
            mintWriterNonce: opts.mintWriterNonce === true,
            // issue #217: default 2, threaded exactly like mintWriterNonce above. Commander
            // always supplies a value (the option's own default), so this is never undefined.
            schemaRetries: opts.schemaRetries,
            llmTimeoutSeconds: opts.llmTimeout,
            reattachFlags: reattachFlags(),
            ...(loaded.waitForModel !== undefined
              ? { modelWaits: { ...loaded.waitForModel, answered } }
              : {}),
            // Gap 1, unit A1: `--no-record-model-text` keeps no model text.
            recordModelText: opts.recordModelText !== false,
            ...promptCacheFor(),
            ...earlierRuns,
            stepCacheChoices,
            ...(gateHandler ? { gateHandler } : {}),
            ...(loaded.secretValues !== undefined ? { redactionValues: loaded.secretValues } : {}),
          };
        };
        type Drive = AgentDeps & { definition: WorkflowDefinition };
        let last: Drive;
        const drive = async (
          definition: WorkflowDefinition,
          loaded: LoadedProjectExtensions,
          run: RunRecord | undefined,
        ): Promise<Drive> => (last = { ...(await driveDeps(definition, loaded, run)), definition });
        /** Refuses a start whose models can't be worked out, before anything is written. */
        const refuseWithoutModels = async (of: Pick<AgentDeps, 'modelRefusals'>): Promise<void> => {
          if (of.modelRefusals !== undefined) await refuseStart(of.modelRefusals);
        };
        // What the run goes on with after a wait: the version it was moved to meanwhile, read as
        // `--run-id` reads it, else this one; and the code it was started with, wherever that now
        // is. The same as before when neither changed.
        const reread = async (run: RunRecord): Promise<Drive> => {
          isUnderway = true;
          const held = heldVersionHash(run);
          const isMoved =
            held !== undefined &&
            held !== workflowVersionOf(last.definition).hash &&
            (await workflowStore.getVersion(run.workflow_id, held)) !== undefined;
          const { definition, ...loaded } = isMoved
            ? await resolveRunAttach(run.id, { store, workflowStore }, extensionOpts)
            : {
                definition: last.definition,
                ...(await loadProjectExtensions(last.definition, {
                  ...extensionOpts,
                  forRun: { run },
                })),
              };
          return !isMoved && loaded.registry === last.registry
            ? last
            : drive(definition, loaded, run);
        };

        let result: import('../agent/run-agent.js').AgentRunResult;

        if (opts.runId !== undefined) {
          // issue #600 PR 2 (C3e), BEFORE resolveRunAttach, which can write (it re-opens a run that
          // ended with extensions_load_failed). An unreadable run or definition fails there exactly as
          // it does without the flag; the models are then judged by `--model` alone.
          await refuseWithoutModels(await modelsFor(itsVersion, begun));
          if (itsVersion !== undefined) {
            refuseInertPromptCache(itsVersion);
            refuseInertCacheDiagnostics(itsVersion);
          }
          // #729 PR-3 correction 4 (I-11): an ended run is refused below with its stored values, so
          // its manifest is read first, as `attempts` reads it — the reason is masked with the run's
          // declared values, and shown as its type and size while they cannot all be read (no flag
          // here: the line names the command that takes it). A run re-attached, or one that cannot
          // be read, is left to resolveRunAttach.
          const ended = (await store.get(opts.runId).catch(() => undefined))?.record;
          if (ended !== undefined && ended.terminal_state && !reattachable(ended)) {
            const endedDefinition = await getWorkflowForRun(workflowStore, ended, {
              retryVerb: 're-attach',
              verb: 're-attach',
              terminalOk: true,
            }).catch(() => undefined);
            await noteRunManifest(endedDefinition, ended);
            withholdUnlessAccepted(false);
            const withheld = valuesWithheldFor();
            // #625 A1b-2: when the refusal prints a stored value — its `Reason:` line, or a reason or
            // message inside its sentence (the composer says whether it quoted one).
            if (withheld !== undefined && refusalPrintsStoredValue(ended))
              console.error(
                valuesWithheldLine(
                  withheld,
                  writerCtx().cmd(`realm run inspect ${opts.runId} --accept-partial-disclosure`),
                ),
              );
          }
          // --run-id path: attach to existing run, load definition from store.
          // resolveRunAttach loads project extensions + manifest BEFORE the run is claimed
          // and carries the extensions_load_failed write / re-attach semantics.
          const { definition, ...loaded } = await resolveRunAttach(
            opts.runId,
            // eslint-disable-next-line no-restricted-syntax -- #729 PR-3 correction 3 (H-8''): the ended-run refusal this context marks is thrown before the run is claimed and printed only by this command's own catch below; nothing keeps it.
            { store, workflowStore, ctx: writerCtx() },
            extensionOpts,
          );
          const { record: run } = await store.get(opts.runId);
          // Again: it can have been moved to another version since it was read above.
          await refuseWithoutModels(await modelsFor(definition, run));
          result = await runAgent(await drive(definition, loaded, run), {
            existingRunId: opts.runId,
            definition,
            params: {},
          });
        } else {
          const params = JSON.parse(opts.params) as Record<string, unknown>;

          // Resolve and load workflow definition before starting a run.
          const inputPath = opts.workflow!;
          const definition = loadWorkflowFromFile(workflowFileOf(inputPath));
          await refuseWithoutModels(await modelsFor(definition, undefined));
          // issue #600 PR 2 (C3e): before params, extensions and the run.
          refuseInertPromptCache(definition);
          refuseInertCacheDiagnostics(definition);

          // issue #586: apply a declared `params_schema` BEFORE the run is created (the run is
          // minted inside `runAgent` below). No local catch: the outer catch already renders a
          // non-`Invalid workflow:` WorkflowError as `Error: <message>` and exits 1, which is
          // exactly the voice `realm run` prints one file over — a second render here would be a
          // duplicated composer.
          if (definition.params_schema !== undefined) {
            validateRunParams(params, definition.params_schema, definition.id);
          }

          // Load project extensions + deployment manifest BEFORE the run is created
          // (fail-before-create); the loader registry flows directly into the run.
          // issue #465 — a failure here gets the sentence run/validate/register/watch print
          // (run.ts's arm, verbatim) instead of riding the outer catch to a bare `Error:`. The
          // workflow's own warnings already printed, above, on the core's lenient load.
          let loaded: LoadedProjectExtensions;
          try {
            loaded = await loadProjectExtensions(definition, {
              ...extensionOpts,
              forRun: { starting: true },
            });
          } catch (err) {
            console.error(
              `Error loading extensions: ${err instanceof Error ? err.message : String(err)}`,
            );
            // #729 PR-3 correction 2 (C4): this exit skips the `finally` below, so the drive's
            // `Disclosure:` line is printed here.
            printDriveReceipt();
            exitProcess(1);
          }
          result = await runAgent(await drive(definition, loaded, undefined), {
            definition,
            params,
            register: opts.register === true,
            sourcePath: inputPath,
          });
        }

        exitCode = result === 'completed' ? 0 : 1;
      } catch (err) {
        // issue #425 — THE FAMILY SPLIT. An `Invalid workflow:` message announces itself, so it
        // renders verbatim through the shared helper (which also lists a multi-error throw one per
        // line). Everything else this catch can see — a store failure, a provider failure —
        // announces nothing on its own, so it keeps the prefix that earns its place (#417). The
        // predicate carries the colon, byte-matching the helper's own check.
        // This catch wraps the ENTIRE drive, so the else-arm carries provider failures, store
        // errors and everything else a run can hit — dropping the prefix here wholesale would
        // strip it from all of them.
        if (err instanceof WorkflowError && err.message.startsWith('Invalid workflow:')) {
          console.error(renderLoadFailure(err));
        } else {
          console.error(`Error: ${errorWithCommand(err, writerCtx())}`);
        }
        exitCode = 1;
      } finally {
        printDriveReceipt();
      }
      exitProcess(exitCode);
    },
  );
