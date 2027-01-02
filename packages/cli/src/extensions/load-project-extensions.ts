// load-project-extensions.ts — the ONE project loader: workflow-declared extension CODE
// modules (#117) plus the deployment MANIFEST (`<deployment root>/realm.yaml`, v0.14) that
// owns ALL deployment configuration — adapter construction (built-in catalog + custom
// factories), handler/processor construction config, secret bindings, gate-notifier config.
//
// Every step-executing or config-validating CLI entry point (run, agent, listen, serve,
// mcp, test, validate, register, watch) resolves through this function. Core validates
// SHAPES and stores PATHS only — fs, dynamic import, secret resolution, and construction
// live here, in the CLI composition layer.
//
// Anchor mechanics (v6 §1): definitions WITH trust_root → manifest at
// `<trust_root>/realm.yaml`, loaded iff present (absent = defaults only; no walking).
// Definitions WITHOUT trust_root (agent-origin, from-string) → the DAEMON's deployment
// root via `--project` (default cwd for serve/agent/run ONLY; `realm mcp` has NO default —
// its stdio cwd is CLIENT-controlled, a recorded security decision).
//
// Trust model: manifest-write = credential-redirection = code-write-equivalent. Extension
// module paths and manifest `use:` refs originate ONLY from operator-registered definitions,
// the operator's deployment root, or operator-typed flags — never from request data.
import { createRequire } from 'node:module';
import { readFileSync, realpathSync, existsSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  createDefaultRegistry,
  ExtensionRegistry,
  WorkflowError,
  parseDeploymentManifest,
  collectManifestSecretRefs,
  interpolateConfigTree,
  findSecretRefSites,
  VERSION,
  GitHubAdapter,
  SlackAdapter,
  GenericHttpAdapter,
  AirtableAdapter,
  GorgiasAdapter,
  ShopifyAdapter,
  NotionAdapter,
  ParcelPanelAdapter,
  FileSystemAdapter,
  MockAdapter,
  engineReleaseLine,
  releaseLineAdvisoryMessage,
  renderLoaderWarning,
  resolveSeverity,
  buildDisclosureSet,
  manifestSecretsBlockHash,
  modelWaitOf,
  disclose,
  unmaskableWarning,
  noteFailureWords,
  carriesFailureWords,
  noteRealmProvider,
  setOldCodeWords,
  setListedFilesKeeper,
  setLookAtProgram,
  setProjectCodeKeeper,
  unmetCapabilities,
} from '@sensigo/realm';
import type {
  CodeSource,
  LoaderWarning,
  PriceSource,
  ProjectSource,
  DeploymentManifest,
  ExtensionFactory,
  ExtensionIdentityEntry,
  ExtensionManifest,
  ExtensionModuleRef,
  ManifestEntry,
  SlackGateNotifierConfig,
  WorkflowDefinition,
} from '@sensigo/realm';
import {
  COPY_RULES,
  collectSignals,
  computeExtensionIdentity,
  realOrSelf,
  errorExtensionIdentityEntry,
  sha256HexOf,
} from './extension-identity.js';
// #828 unit 1: the per-process map of the code's hashes, taken just before the code first loads.
import {
  beginCodeHashLoad,
  clearCodeHashes,
  type CodeHashLoad,
} from '@sensigo/realm-mcp/code-hashes';
import { oldCodeWords } from './code-change.js';
import { keepListedFiles, keepProjectCode, type KeptCode } from './keep-project-code.js';
import { lookAtProgram } from './program-look.js';
import { manifestError, resolveManifestSecrets, type SecretMode } from './manifest-secrets.js';
import { importOldCode, type Copy, type Folder } from './old-code.js';
import { isModuleRef } from './project-code.js';
import { codeForRun, isCodeRefused, jitiDoesNotFit, type ForRun } from './run-code.js';
import { namesSlackAccount } from '../agent/gate/slack-accounts.js';
import { shownEnvironment } from '../lib/settings-file.js';
import { bringIn, environmentFor, noticesFor, runsHere } from '../lib/settings-in.js';
import { setOf, type Settings } from '../lib/settings-file.js';
import type { Environment } from '../lib/settings-start.js';
import {
  addDeclaredDisclosure,
  noteDeclaredStanding,
  noteLoadedEnvironment,
  writerSynced,
  warnManifestNotSecretUnset,
} from '../output/writer.js';

export interface LoadProjectExtensionsOptions {
  /**
   * Operator-typed module path that REPLACES the workflow's declared extension CODE
   * modules (repair/override tool). Containment does not apply to an operator-typed path.
   * The deployment manifest (config) still loads — `--project` is the manifest override.
   */
  overrideModule?: string;
  /**
   * The daemon's deployment root (`--project <dir>`), used for definitions WITHOUT
   * trust_root. Absent → no manifest for such definitions (defaults only).
   */
  projectDir?: string;
  /**
   * 'real' (default): secrets resolve from the declared sources — any miss is a loud
   * aggregated error, construction failures are errors (fail-before-create).
   * 'sentinel' (validate/test; register/watch degrade-with-WARN): `${secret:}` refs
   * resolve to `<sentinel:NAME>` labels and construction failures downgrade to warnings.
   */
  secretMode?: SecretMode;
  /**
   * What the code is loaded for: a run whose code has changed since gets the copy it was started with
   * (`run-code.ts`). Absent: the folder's, for a program that runs no step with it.
   */
  forRun?: ForRun;
  /**
   * issue #620 PR-C: where a `REALM_RELEASE_LINE_MISMATCH` advisory goes. Fired at the two return
   * points (a cache hit and a fresh load) — never inside an attempt that throws, so the sentinel
   * retry (a second load under another cache key) does not fire twice. Absent → the default sink:
   * the rendered warning on stderr, once per distinct copy per process. A surface that collects
   * the warnings from `releaseLineWarnings` passes a sink that does nothing.
   */
  onReleaseLineWarning?: (warning: LoaderWarning) => void;
}

export interface LoadedProjectExtensions {
  registry: ExtensionRegistry;
  manifest: ExtensionManifest;
  /** The code is the copy the run keeps, not the folder's. */
  isCopy?: true;
  /** Secret-resolved notifier configs from the deployment manifest, when declared. */
  notifiers?: { slack_gate?: SlackGateNotifierConfig['config'] };
  /** Sentinel-mode construction warnings (entries skipped, listed — never silent). */
  sentinelWarnings?: string[];
  /**
   * Fix 1, piece 4: the handler and adapter names the deployment manifest (`realm.yaml`) declares,
   * built or not — sentinel mode skips an entry it cannot build. The loader counts each as provided.
   * Absent when no manifest was read.
   */
  declaredNames?: { handlers: string[]; adapters: string[] };
  /**
   * issue #620 PR-C: one `REALM_RELEASE_LINE_MISMATCH` per distinct `@sensigo/realm` copy the
   * loaded modules import that is not the running one. Stored on the cached result, so a cache hit
   * returns it too.
   */
  releaseLineWarnings?: LoaderWarning[];
  /**
   * REAL resolved manifest-secret VALUES (values only, frozen, never names→values;
   * sentinel-mode values excluded; values < 4 chars excluded). Consumed by the agent
   * redaction pass — must never ride any persisted or serialized structure.
   */
  secretValues?: readonly string[];
  /**
   * issue #625 PR-2a (decision C209): the deployment manifest (`realm.yaml`) this load read — absent
   * when the deployment root holds none, or there is no deployment root. The project words of
   * `realm run advance` and `realm run respond` name a `realm.yaml` only when one was read.
   */
  manifestPath?: string;
  /**
   * Issue #600 caching PR P: the runner's economics file that `realm.yaml` names
   * (`runner.cache.economics`), resolved against the manifest's folder (an absolute path stays as
   * given). Absent when the manifest names none, or there is no manifest. The file is not read
   * here: a price-source host reads it.
   */
  cacheEconomicsPath?: string;
  /** How long a step may wait for a model that doesn't answer (`runner.wait_for_model`). Absent: not at all. */
  waitForModel?: ModelWaitTime;
}

/** `runner.wait_for_model`, in milliseconds and as `realm.yaml` writes it. */
export interface ModelWaitTime {
  readonly limitMs: number;
  readonly said: string;
}

/** Registration surfaces of a declarative extension module, keyed by export map name. */
const EXTENSION_SURFACES = [
  { mapKey: 'adapters', type: 'adapter', probeMembers: ['fetch', 'create', 'update'] },
  { mapKey: 'handlers', type: 'handler', probeMembers: ['execute'] },
  { mapKey: 'processors', type: 'processor', probeMembers: ['process'] },
] as const;

const PROBE_MEMBERS: Record<'adapter' | 'handler' | 'processor', readonly string[]> = {
  adapter: ['fetch', 'create', 'update'],
  handler: ['execute'],
  processor: ['process'],
};

/**
 * The built-in adapter catalog: name → factory wrapping the constructor. The factory
 * contract is the ONE construction shape: `({ id, config }) => instance`.
 * `filesystem` and `mock` are config-less — declaring `config:` for them is an ERROR.
 */
const BUILTIN_ADAPTER_CATALOG: Record<string, { factory: ExtensionFactory; configless?: boolean }> =
  {
    github: { factory: ({ id, config }) => new GitHubAdapter(id, config as never) },
    slack: { factory: ({ id, config }) => new SlackAdapter(id, config as never) },
    http: { factory: ({ id, config }) => new GenericHttpAdapter(id, config as never) },
    airtable: { factory: ({ id, config }) => new AirtableAdapter(id, config as never) },
    gorgias: { factory: ({ id, config }) => new GorgiasAdapter(id, config as never) },
    shopify: { factory: ({ id, config }) => new ShopifyAdapter(id, config as never) },
    notion: { factory: ({ id, config }) => new NotionAdapter(id, config as never) },
    parcelpanel: { factory: ({ id, config }) => new ParcelPanelAdapter(id, config as never) },
    filesystem: { factory: ({ id }) => new FileSystemAdapter(id), configless: true },
    mock: { factory: ({ id }) => new MockAdapter(id, {}), configless: true },
  };

const DEFAULT_REGISTRY_CACHE_KEY = '\u0000default-registry\u0000';

interface CacheEntry {
  result: LoadedProjectExtensions;
  /**
   * Memory-only freshness hash = sha256(manifest bytes ‖ dotenv bytes), re-checked per
   * load: a mismatch rebuilds-and-REPLACES the entry (dotenv rotation reaches the next
   * run without a restart; the rebuild resets rate-limiter buckets). NEVER recorded in
   * drift evidence. Module CODE stays restart-required (ESM cache). undefined = no
   * manifest (module-only entries never rebuild). Concurrent rebuilds race benignly
   * (last-wins).
   */
  freshness?: string;
}

const cache = new Map<string, CacheEntry>();

/**
 * @internal Test-only: clears the process-lifetime registry cache, and the code's kept hashes with it
 * (#828 unit 1): a cleared cache stands for a new process.
 */
export function clearProjectExtensionsCache(): void {
  cache.clear();
  clearCodeHashes();
}

/** #729 PR-3 correction 3 (H-10): a manifest read that failed (parse, schema or a secret). */
const MANIFEST_LOAD_FAILED = { declared: 'unknown', declaredCause: 'load_failed' } as const;

function emptyManifest(): ExtensionManifest {
  return { modules: [], adapters: [], handlers: [], processors: [] };
}

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function realpathOrFail(path: string, what: string): string {
  try {
    return realpathSync(path);
  } catch (err) {
    throw new Error(`Cannot resolve ${what}: ${errMsg(err)}`, { cause: err });
  }
}

/** True when `child` is `root` or lives underneath it (both must be realpaths). */
function isContainedIn(child: string, root: string): boolean {
  return child === root || child.startsWith(root + sep);
}

function normalizeDeclared(extensions: string | string[] | undefined): string[] | undefined {
  if (extensions === undefined) return undefined;
  return typeof extensions === 'string' ? [extensions] : extensions;
}

/**
 * issue #625 PR-2a (decision C209): whether the definition declares extension CODE modules — what a
 * load without `--extensions-module` imports. With the override, the declared modules are not
 * loaded, so whether the project holds code is read here, not from the registry.
 */
export function declaresExtensionModules(
  definition: Pick<WorkflowDefinition, 'extensions'>,
): boolean {
  return (normalizeDeclared(definition.extensions) ?? []).length > 0;
}

interface ManifestContext {
  document: DeploymentManifest;
  path: string;
  realPath: string;
  dir: string;
  rootReal: string;
  bytes: Buffer;
  contentHash: string;
  dotenvBytes: Buffer;
  /** Where `use:` modules are, when that is a kept copy and not the manifest's folder. */
  codeRoot?: string;
}

/**
 * Orphaned-manifest guard (#123): throws when a `realm.yaml` sits anywhere in the span
 * `[sourceDir, trustRoot)` — from the workflow directory walking UP to, but NOT including,
 * the trust root. Such a manifest is silently ignored by the strict-single-location loader,
 * so surfacing it loudly turns a confusing downstream `adapter 'X' not registered` (or total
 * silence under validate/sentinel/fixture paths) into an actionable placement error.
 *
 * Path-keyed (takes the two directories, NOT a definition) so callers that don't stamp a
 * definition — `realm workflow validate` on an extension-free workflow — can reuse it with a
 * `findTrustRoot(workflowDir)` result. Callers guarantee both paths are known: the loader
 * calls it only when a definition carries both source_dir and trust_root (agent-origin /
 * from-string definitions have no source_dir → never scanned). A workflow dir that is its
 * own trust root has an empty span (no-op). Never scans at or above trust_root — a stray at
 * trust_root IS the loaded manifest; Case C (above trust_root) is deliberately out of #123.
 */
export function checkForOrphanedManifests(sourceDir: string, trustRoot: string): void {
  if (sourceDir === trustRoot) return; // empty span

  const orphans: string[] = [];
  let current = sourceDir;
  // Walk [source_dir, trust_root): stop BEFORE trust_root; guard against a source_dir that
  // is not actually under trust_root (never terminates otherwise).
  while (current !== trustRoot) {
    const candidate = join(current, 'realm.yaml');
    if (existsSync(candidate)) orphans.push(candidate);
    const parent = dirname(current);
    if (parent === current) break; // hit the filesystem root without meeting trust_root
    current = parent;
  }

  if (orphans.length === 0) return;
  const found =
    orphans.length === 1
      ? `Deployment manifest at '${orphans[0]!}'`
      : `Deployment manifests at ${orphans.map((o) => `'${o}'`).join(', ')}`;
  const nearest = orphans[0]!;
  // Throw WorkflowError (VALIDATION class — the same class the yaml-loader raises for
  // structural validation failures) so every command treats it as a load failure rather than a
  // stack trace. WHICH sentence renders it depends on how the command reached this guard
  // (issue #445): validate's extension-FREE arm calls checkForOrphanedManifests directly and
  // renders `Invalid:`; a load that comes THROUGH loadProjectExtensions surfaces via each
  // command's own extension-load catch as `Error loading extensions:` — every CLI surface that
  // reaches this loader renders the failure that way (issue #466 closed the census: run, test,
  // validate, register, watch, agent, respond, drain). serve/mcp resolve through this loader too
  // (via makeRegistryProvider) but render via their MCP protocol envelopes, not a CLI sentence —
  // out of this list by kind, not by omission.
  throw new WorkflowError(
    `${found} will NOT be loaded — manifests are read only from the deployment root ` +
      `'${join(trustRoot, 'realm.yaml')}'. Move it to '${join(trustRoot, 'realm.yaml')}' ` +
      `(the nearest package.json/.git ancestor of the workflow), or add a package.json/.git ` +
      `at '${dirname(nearest)}' to make that the deployment root.`,
    {
      code: 'VALIDATION_WORKFLOW_SCHEMA',
      category: 'VALIDATION',
      agentAction: 'report_to_user',
      retryable: false,
    },
  );
}

/**
 * Resolves the deployment root and loads+validates the manifest document when present.
 * Definitions WITH trust_root anchor there; definitions WITHOUT it anchor at the daemon's
 * `--project` root (absent → no manifest, defaults only — NO walking, NO error).
 */
function loadManifestContext(
  definition: WorkflowDefinition,
  projectDir: string | undefined,
): ManifestContext | undefined {
  const root = definition.trust_root ?? projectDir;
  if (root === undefined) return undefined;

  // Orphaned-manifest guard (#123): manifests load ONLY from <trust_root>/realm.yaml.
  // A realm.yaml placed anywhere in the span [source_dir, trust_root) — the workflow dir
  // or an intermediate dir below the resolved trust_root — is silently ignored, which is
  // the common misplacement (workflow in a repo subdir whose package.json/.git is an
  // ancestor). Detect it and fail loud BEFORE loading, consistent with the invalid-YAML /
  // schema-error throws below. Runs before the trust_root load: a correctly-placed
  // manifest does NOT excuse a stray one below it (the stray is still ignored, still
  // operator error). Detection-only — LOADING semantics stay strict-single-location.
  // Case C (realm.yaml ABOVE trust_root) is deliberately NOT scanned (see #123).
  //
  // Scan only when the definition carries both source_dir and trust_root: agent-origin /
  // from-string definitions have no source_dir (and reach the manifest via `--project`),
  // and `root === trust_root` here whenever trust_root is defined (root = trust_root ??
  // projectDir), so passing definition.trust_root preserves the previous trust_root===root
  // gate — the `--project`-fallback path never scans.
  if (definition.source_dir !== undefined && definition.trust_root !== undefined) {
    checkForOrphanedManifests(definition.source_dir, definition.trust_root);
  }

  const manifestPath = join(root, 'realm.yaml');
  let bytes: Buffer;
  try {
    bytes = readFileSync(manifestPath);
  } catch {
    return undefined; // absent manifest = defaults only, valid for config-free projects
  }
  // issue #600 caching PR P: `realm.yaml` is parsed in one place, core's `parseDeploymentManifest`;
  // its two kinds of failure have their two texts in `manifestError`.
  const parsed = parseDeploymentManifest(bytes.toString('utf8'));
  if ('error' in parsed) {
    // #729 PR-3 correction 3 (H-10): the writer's standing says the manifest failed, not that
    // there is none.
    noteDeclaredStanding(manifestPath, MANIFEST_LOAD_FAILED);
    throw manifestError(manifestPath, parsed.error);
  }
  const document: DeploymentManifest = parsed.document;

  // dotenv bytes participate in the freshness hash ONLY (rotation detection) — never in
  // drift evidence.
  const dotenvPath = join(dirname(manifestPath), document.secrets?.dotenv ?? '.env');
  let dotenvBytes: Buffer;
  try {
    dotenvBytes = readFileSync(dotenvPath);
  } catch {
    dotenvBytes = Buffer.alloc(0);
  }

  return {
    document,
    path: manifestPath,
    realPath: realpathOrFail(manifestPath, `deployment manifest '${manifestPath}'`),
    dir: dirname(manifestPath),
    rootReal: realpathOrFail(root, `deployment root '${root}'`),
    bytes,
    contentHash: sha256HexOf(bytes),
    dotenvBytes,
  };
}

/** Where the project's folder is in a kept copy. */
const rootInCopy = ({ copy, root }: KeptCode): string => join(copy, root);

/** The definition with its `extensions:` looked for in the copy. */
function definitionInCopy(definition: WorkflowDefinition, kept: KeptCode): WorkflowDefinition {
  const { trust_root, source_dir } = definition;
  if (trust_root === undefined || source_dir === undefined) return definition;
  const root = rootInCopy(kept);
  return {
    ...definition,
    trust_root: root,
    source_dir: join(root, relative(trust_root, source_dir)),
  };
}

/** A path in the copy, as the project's own. */
const inProject = ({ copy }: KeptCode, path: string): string =>
  path.startsWith(`${copy}/`) ? path.slice(copy.length) : path;

/** The hashes a run records of its copy's files: those the project's had, not the copy's own. */
function hashesOfCopy(taken: CodeHashLoad, kept: KeptCode): CodeHashLoad {
  const entryHash = (entry: string): string | undefined =>
    kept.files.find(({ path }) => path === inProject(kept, entry))?.sha ?? taken.entryHash(entry);
  return Object.assign(Object.create(taken) as CodeHashLoad, { entryHash });
}

/**
 * What a run records of code loaded from its copy: the project's paths. The tree was swept in the copy,
 * which has the code files only, so it goes under rules of its own; today's lockfile says nothing of
 * that code.
 */
function identityOfCopy(
  { lockfile: _todays, ...identity }: ExtensionIdentityEntry,
  kept: KeptCode,
): ExtensionIdentityEntry {
  const { modules, tree } = identity;
  return {
    ...identity,
    modules: modules.map((module) => ({ ...module, resolved: inProject(kept, module.resolved) })),
    tree: {
      ...tree,
      roots: tree.roots.map((root) => inProject(kept, root)),
      rules: `${COPY_RULES}${tree.rules}`,
    },
  };
}

/** Today's manifest with the copy's `use:` lines; an entry that exists only today is left out. */
function manifestOfCopy(ctx: ManifestContext, kept: KeptCode): ManifestContext {
  const document = { ...ctx.document };
  for (const section of ['adapters', 'handlers', 'processors'] as const)
    document[section] = Object.fromEntries(
      Object.entries(kept.uses[section] ?? {}).map(([name, use]) => [
        name,
        { ...ctx.document[section]?.[name], use },
      ]),
    );
  return { ...ctx, document, codeRoot: rootInCopy(kept) };
}

/**
 * Loads the project extensions and deployment configuration for a definition:
 * workflow-declared CODE modules + the deployment manifest's constructed instances,
 * one registry, one namespace, one collision map. No extensions, no manifest → the
 * process-stable filesystem-only default registry.
 *
 * CONTRACT: returned registries are shared process-lifetime cache entries. The only
 * permitted mutation is `getOrCreateRateLimiter` (serve bucket persistence, by design).
 */
export async function loadProjectExtensions(
  definition: WorkflowDefinition,
  opts?: LoadProjectExtensionsOptions,
): Promise<LoadedProjectExtensions> {
  const { projectDir, forRun: whatFor } = opts ?? {};
  const settings = await bringIn(definition, {
    projectDir,
    run: whatFor?.run,
    many: whatFor?.many,
  });
  const its = settings && setOf(settings);
  const forRun = opts?.overrideModule === undefined ? whatFor : undefined;
  if (forRun === undefined) return loadFrom(undefined, definition, settings, opts);
  const { kept, said, name } = await codeForRun(definition, projectDir, { ...forRun, its });
  if (kept !== undefined && forRun.reading === true) return namesOf(kept, definition, opts);
  const loaded = await loadFrom(kept, definition, settings, opts).catch((err: unknown) => {
    // Old code is refused with a way out, and only here is the run known, or that there is none yet.
    const jiti = err instanceof WorkflowError && err.details['project_code_jiti'];
    if (typeof jiti === 'string') throw jitiDoesNotFit(jiti, forRun.run?.id);
    if (err instanceof Error && kept !== undefined && forRun.run !== undefined)
      err.message = err.message.replace('realm run move <run>', `realm run move ${forRun.run.id}`);
    throw err;
  });
  // The run records the code that was loaded for it, not what the folder has a moment later.
  if (said !== undefined) setProjectCodeKeeper(loaded.registry, async () => said);
  const { identity } = loaded.registry;
  if (name !== undefined && identity !== undefined && identity.project_code === undefined)
    loaded.registry.setIdentity({ ...identity, project_code: name });
  return loaded;
}

/**
 * What a copy has, by name only. The names in a module that the workflow's `extensions:` lists are
 * known once it is loaded: what the workflow needs is taken to be there, as when the run began.
 */
function namesOf(
  kept: KeptCode,
  definition: WorkflowDefinition,
  opts: LoadProjectExtensionsOptions | undefined,
): LoadedProjectExtensions {
  const registry = createDefaultRegistry();
  const named: Array<{ kind: 'adapter' | 'handler'; name: string }> = [
    ...Object.keys(kept.uses['adapters'] ?? {}).map((name) => ({ kind: 'adapter' as const, name })),
    ...Object.keys(kept.uses['handlers'] ?? {}).map((name) => ({ kind: 'handler' as const, name })),
    ...(definition.extensions !== undefined ? unmetCapabilities(definition, registry) : []),
  ];
  for (const { kind, name } of named)
    registry.register(kind as 'handler', name, { id: name } as never);
  const manifestCtx = loadManifestContext(definition, opts?.projectDir);
  return { registry, manifest: emptyManifest(), ...runnerSettingsOf(manifestCtx) };
}

/** Loads from the project's folder, or from `kept`, with what the project's `.env` says. */
async function loadFrom(
  kept: KeptCode | undefined,
  definition: WorkflowDefinition,
  settings: Settings | undefined,
  opts: LoadProjectExtensionsOptions | undefined,
): Promise<LoadedProjectExtensions> {
  const secretMode: SecretMode = opts?.secretMode ?? 'real';
  const moduleRefs = resolveModuleRefs(
    kept !== undefined ? definitionInCopy(definition, kept) : definition,
    opts?.overrideModule,
  );
  const todays = loadManifestContext(definition, opts?.projectDir);
  const manifestCtx =
    kept !== undefined && todays !== undefined ? manifestOfCopy(todays, kept) : todays;

  if (moduleRefs === undefined && manifestCtx === undefined) {
    // Extension-free, manifest-free fallback: process-stable default registry.
    let entry = cache.get(DEFAULT_REGISTRY_CACHE_KEY);
    if (entry === undefined) {
      entry = { result: { registry: createDefaultRegistry(), manifest: emptyManifest() } };
      setListedFilesKeeper(entry.result.registry, keepListedFiles);
      setLookAtProgram(entry.result.registry, lookAtProgram);
      setOldCodeWords(entry.result.registry, oldCodeWords());
      cache.set(DEFAULT_REGISTRY_CACHE_KEY, entry);
    }
    return entry.result;
  }

  // Resolve manifest `use:` module refs up front — they are part of the cache key.
  const useModuleRefs =
    manifestCtx !== undefined ? resolveUseModuleRefs(manifestCtx) : new Map<string, string>();

  const its = settings && setOf(settings);
  // `on`: the program of its own that the code runs in.
  let on: Copy | Folder | undefined = kept && { ...kept, ...its };
  if (kept === undefined && (moduleRefs !== undefined || useModuleRefs.size > 0)) {
    const folder =
      opts?.overrideModule !== undefined
        ? moduleRefs![0]!.resolved
        : (definition.trust_root ?? opts?.projectDir ?? '');
    if (!(await runsHere(settings))) on = { folder, ...its! };
  }

  const cacheKey = [
    `mode:${secretMode}`,
    `set:${its?.set}`,
    ...(kept?.node !== undefined ? [`node:${kept.node}`] : []),
    `manifest:${manifestCtx?.realPath ?? '\u0000none'}`,
    `root:${manifestCtx?.rootReal ?? '\u0000none'}`,
    ...(moduleRefs ?? []).map((m) => `ext:${m.resolved}`),
    ...[...useModuleRefs.values()].sort().map((p) => `use:${p}`),
  ].join('\n');

  const freshness =
    manifestCtx !== undefined
      ? sha256HexOf(
          Buffer.concat([manifestCtx.bytes, Buffer.from('\u0000'), manifestCtx.dotenvBytes]),
        )
      : undefined;

  const cached = cache.get(cacheKey);
  if (cached !== undefined && cached.freshness === freshness) {
    emitReleaseLineWarnings(cached.result, opts);
    return cached.result;
  }
  // freshness mismatch → rebuild-and-REPLACE (dotenv rotation / manifest edit reaches
  // the next run without restart; rate-limiter buckets reset with the new registry).

  const registry = createDefaultRegistry();
  setListedFilesKeeper(registry, keepListedFiles);
  setLookAtProgram(registry, lookAtProgram);
  if (opts?.overrideModule === undefined) {
    setProjectCodeKeeper(registry, (started) => keepProjectCode(started, opts?.projectDir));
    setOldCodeWords(registry, oldCodeWords(opts?.projectDir));
  }
  const builtinNames = {
    adapter: new Set(registry.names('adapter')),
    handler: new Set(registry.names('handler')),
    processor: new Set(registry.names('processor')),
  };
  const claimedBy = new Map<string, string>();
  const manifest: ExtensionManifest = {
    modules: moduleRefs ?? [],
    adapters: [],
    handlers: [],
    processors: [],
  };

  // #828 unit 1 (correction 1): the code's hashes are taken just before each first import, through
  // one load of the per-process map: a module's own file and its folder's sweep before its import;
  // an import that throws drops what this load read in its folder, so the retry reads it again.
  // #828 PR B: the project's folder, realpath(trust_root ?? projectDir), where the lockfile's walk
  // starts (fail-soft: the path as given when it cannot be resolved). With neither, no lockfile.
  const projectRoot = definition.trust_root ?? opts?.projectDir;
  const taken = beginCodeHashLoad({
    ...(definition.trust_root !== undefined ? { trustRoot: definition.trust_root } : {}),
    readSignals: collectSignals,
    ...(projectRoot !== undefined ? { projectFolder: realOrSelf(resolve(projectRoot)) } : {}),
  });
  const hashes = kept === undefined ? taken : hashesOfCopy(taken, kept);
  const importTracked: ImportModule = async (resolvedPath, label) => {
    hashes.beforeImport(resolvedPath);
    let imported: Awaited<ReturnType<ImportModule>>;
    try {
      imported =
        on === undefined
          ? await importModuleNamespace(resolvedPath, label)
          : await importOldCode(on, resolvedPath, label);
    } catch (err) {
      hashes.importFailed(resolvedPath);
      throw err;
    }
    hashes.imported(resolvedPath);
    return imported;
  };

  const moduleFormats = new Map<string, 'esm' | 'cjs' | 'ts-jiti'>();
  // #828 unit 2b: how these modules were declared, for each entry's source (`--extensions-module`
  // replaces the workflow's `extensions:` list whole, so one load has one or the other).
  const moduleVia: ProjectSource['via'] =
    opts?.overrideModule !== undefined ? 'override_flag' : 'extensions_file';
  for (const ref of moduleRefs ?? []) {
    const { namespace, format } = await importTracked(ref.resolved, ref.declared);
    moduleFormats.set(ref.resolved, format);
    applyModule(
      defaultExportOf(namespace, ref.declared),
      ref,
      registry,
      builtinNames,
      claimedBy,
      manifest,
      moduleSourceOf(ref.declared, ref.resolved, moduleVia, hashes),
    );
  }
  // U1b correction 1 (C1): in a relay's worker, what these modules' top-level code put into the
  // environment reaches the relay before this process prints next.
  noteLoadedEnvironment();
  await writerSynced();

  const sentinelWarnings: string[] = [];
  let notifiers: LoadedProjectExtensions['notifiers'];
  let secretValues: readonly string[] | undefined;
  const identityModules: Array<{
    declared: string;
    resolved: string;
    format: 'esm' | 'cjs' | 'ts-jiti';
  }> = (moduleRefs ?? []).map((ref) => ({
    declared: ref.declared,
    resolved: ref.resolved,
    format: moduleFormats.get(ref.resolved) ?? 'esm',
  }));
  let secretNames: string[] = [];

  if (manifestCtx !== undefined) {
    const applied = await applyDeploymentManifest(
      manifestCtx,
      useModuleRefs,
      importTracked,
      hashes,
      registry,
      builtinNames,
      claimedBy,
      manifest,
      secretMode,
      sentinelWarnings,
      environmentFor(settings),
      on !== undefined,
    );
    notifiers = applied.notifiers;
    // All that today's realm.yaml names, also for a handler that a copy doesn't have.
    secretNames =
      kept === undefined || todays === undefined
        ? applied.secretNames
        : [...new Set(collectManifestSecretRefs(todays.document).map(({ name }) => name))].sort();
    secretValues = applied.secretValues;
    for (const [use, real] of useModuleRefs) {
      identityModules.push({
        declared: use,
        resolved: real,
        format: moduleFormats.get(real) ?? applied.useFormats.get(real) ?? 'esm',
      });
    }
  }

  // #828 unit 2b correction 1: this load's imports are done, so each project entry's source takes
  // its hashes again now, from the sweeps the identity reads next.
  settleProjectSources(registry, moduleRefs ?? [], useModuleRefs, hashes);

  // Drift evidence: identity captured ONCE per cache entry at module-LOAD time. The
  // manifest contributes its content hash (never a sweep root); `use:`-resolved module
  // FILES contribute sweep roots exactly like extension-list modules; secret NAMES are
  // recorded, never compared; the freshness hash is NEVER recorded.
  // issue #620 PR-C: which @sensigo/realm each loaded module imports — every module realpath of
  // both kinds, before the identity is computed.
  const releaseLineWarnings = releaseLineWarningsFor(identityModules.map((m) => m.resolved));

  const overrideActive = opts?.overrideModule !== undefined;
  try {
    const identity = computeExtensionIdentity(identityModules, {
      ...(definition.trust_root !== undefined ? { trustRoot: definition.trust_root } : {}),
      ...(overrideActive ? { overrideActive: true } : {}),
      values: {
        entryHash: (resolvedPath) => hashes.entryHash(resolvedPath),
        tree: (roots) => hashes.tree(roots),
        signals: () => hashes.signals(),
        lockfile: () => hashes.lockfile(),
      },
      ...(manifestCtx !== undefined
        ? {
            manifest: {
              path: manifestCtx.path,
              content_hash: manifestCtx.contentHash,
              // #729 PR-3 (D-12): what decides the run's declared values, beside the names.
              secrets_block_hash: manifestSecretsBlockHash(manifestCtx.document),
            },
          }
        : {}),
      secretNames,
    });
    registry.setIdentity(kept === undefined ? identity : identityOfCopy(identity, kept));
  } catch (err) {
    // F3 (D-9; RECORD 01 #19): the failure's text is masked at its source with the set built for
    // the `log` audience — the manifest's values, the environment and the patterns, every tier —
    // before it is printed or stored as the entry's `error`.
    const masked = disclose(
      `identity capture failed: ${errMsg(err)}`,
      buildDisclosureSet({
        env: shownEnvironment(),
        cwd: process.cwd(),
        declared: Object.fromEntries(
          (secretValues ?? []).map((value, i) => [`manifest#${i + 1}`, value]),
        ),
        declaredState: 'resolved',
        audience: 'log',
        ...(manifestCtx?.document.disclosure?.not_secret !== undefined
          ? { notSecret: manifestCtx.document.disclosure.not_secret }
          : {}),
      }).set,
      'all',
    ).text;
    console.error(
      `[realm] extension ${masked} — drift evidence will carry an error entry for this load.`,
    );
    registry.setIdentity(
      errorExtensionIdentityEntry(masked, overrideActive ? { overrideActive: true } : {}),
    );
  }

  const result: LoadedProjectExtensions = {
    registry,
    manifest,
    ...(kept !== undefined ? { isCopy: true } : {}),
    ...(notifiers !== undefined ? { notifiers } : {}),
    ...(sentinelWarnings.length > 0 ? { sentinelWarnings } : {}),
    ...(releaseLineWarnings.length > 0 ? { releaseLineWarnings } : {}),
    ...(secretValues !== undefined && secretValues.length > 0 ? { secretValues } : {}),
    ...(manifestCtx !== undefined ? { manifestPath: manifestCtx.path } : {}),
    ...(manifestCtx !== undefined
      ? {
          declaredNames: {
            handlers: Object.keys(manifestCtx.document.handlers ?? {}),
            adapters: Object.keys(manifestCtx.document.adapters ?? {}),
          },
        }
      : {}),
    ...runnerSettingsOf(manifestCtx),
  };
  cache.set(cacheKey, { result, ...(freshness !== undefined ? { freshness } : {}) });
  emitReleaseLineWarnings(result, opts);
  return result;
}

/**
 * What `realm.yaml` says under `runner`. Issue #600 caching PR P: `cache.economics` is resolved against
 * the manifest's folder (the `secrets.dotenv` precedent); an absolute path stays as given.
 */
function runnerSettingsOf(
  ctx: ManifestContext | undefined,
): Pick<LoadedProjectExtensions, 'cacheEconomicsPath' | 'waitForModel'> {
  const runner = ctx?.document.runner;
  if (ctx === undefined || runner === undefined) return {};
  const named = runner.cache?.economics;
  const limitMs = modelWaitOf(runner.wait_for_model) ?? 0;
  return {
    ...(named !== undefined
      ? { cacheEconomicsPath: isAbsolute(named) ? named : join(ctx.dir, named) }
      : {}),
    ...(limitMs > 0 ? { waitForModel: { limitMs, said: String(runner.wait_for_model) } } : {}),
  };
}

/** Resolves every manifest `use:` module ref (realpathed + containment-checked). */
function resolveUseModuleRefs(ctx: ManifestContext): Map<string, string> {
  const resolvedRefs = new Map<string, string>();
  const sections: Array<Record<string, ManifestEntry> | undefined> = [
    ctx.document.adapters,
    ctx.document.handlers,
    ctx.document.processors,
  ];
  for (const section of sections) {
    for (const entry of Object.values(section ?? {})) {
      if (entry.use === undefined || !isModuleRef(entry.use)) continue;
      const modulePath = entry.use.split('#')[0]!;
      if (resolvedRefs.has(entry.use)) continue;
      const resolved = resolve(ctx.codeRoot ?? ctx.dir, modulePath);
      const real = realpathOrFail(
        resolved,
        `manifest module '${modulePath}' (from '${ctx.path}', resolved: ${resolved})`,
      );
      if (!isContainedIn(real, ctx.codeRoot ?? ctx.rootReal)) {
        throw new Error(
          `Deployment manifest module '${modulePath}' resolves to '${real}', which is OUTSIDE ` +
            `the deployment root '${ctx.rootReal}'. Manifest 'use:' modules must live within ` +
            `the deployment root — move the module inside it, or fix the reference in '${ctx.path}'.`,
        );
      }
      resolvedRefs.set(entry.use, real);
    }
  }
  return resolvedRefs;
}

/** Parses/constructs/registers everything the manifest declares. */
async function applyDeploymentManifest(
  ctx: ManifestContext,
  useModuleRefs: Map<string, string>,
  importModule: ImportModule,
  hashes: CodeHashLoad,
  registry: ExtensionRegistry,
  builtinNames: Record<'adapter' | 'handler' | 'processor', Set<string>>,
  claimedBy: Map<string, string>,
  manifest: ExtensionManifest,
  secretMode: SecretMode,
  sentinelWarnings: string[],
  env: Environment,
  isElsewhere: boolean,
): Promise<{
  notifiers?: LoadedProjectExtensions['notifiers'];
  secretNames: string[];
  secretValues: readonly string[];
  useFormats: Map<string, 'esm' | 'cjs' | 'ts-jiti'>;
}> {
  const refs = collectManifestSecretRefs(ctx.document);
  let resolved: ReturnType<typeof resolveManifestSecrets>;
  try {
    resolved = resolveManifestSecrets(refs, ctx.document.secrets, ctx.dir, secretMode, env);
  } catch (err) {
    // H-10: a secret it names could not be resolved — its declared values are not known.
    noteDeclaredStanding(ctx.path, MANIFEST_LOAD_FAILED);
    throw err;
  }
  const resolveName = (name: string): string => resolved.values[name] ?? '';
  // #729 PR-3 (RECORD 01 #19; D-9, F3): the loader's own failure messages are masked AT SOURCE with
  // the set built for the `log` audience — the values it just resolved (every form of each, its parts
  // included), the environment and the patterns — at tier `all`, before they are stored (an extension
  // identity's `error`) or printed. A value too short to hide is said at load, with the four clauses
  // (I8), naming the manifest and the `config` keys that refer to it (F37).
  const declared = buildDisclosureSet({
    env: shownEnvironment(),
    cwd: process.cwd(),
    declared: resolved.values,
    declaredState: 'resolved',
    audience: 'log',
    ...(ctx.document.disclosure?.not_secret !== undefined
      ? { notSecret: ctx.document.disclosure.not_secret }
      : {}),
  });
  const maskDeclared = (text: string): string => disclose(text, declared.set, 'all').text;
  if (!resolved.sentinel) {
    for (const source of declared.unmaskable) {
      const name = source.startsWith('declared:') ? source.slice('declared:'.length) : source;
      const keys = refs.filter((r) => r.name === name).map((r) => r.path);
      console.warn(`[realm] ${unmaskableWarning(source, { manifest: ctx.path, keys })}`);
    }
  }
  // #729 PR-3 correction 2 (C5): a listed name that is not set is said, as REALM_NOT_SECRET's is.
  warnManifestNotSecretUnset(ctx.path, ctx.document.disclosure?.not_secret);
  // The CLI writer's declared part (the union over every manifest this process loads) and the
  // manifest's not-secret names (RECORD 01 #5).
  addDeclaredDisclosure(
    resolved.sentinel ? {} : resolved.values,
    ctx.document.disclosure?.not_secret,
  );
  noteDeclaredStanding(ctx.path, { declared: 'resolved' });
  // U1b: in a relay's worker, the relay holds these declared values before a project module is
  // imported (a module's top-level code may print one, or start a program that does).
  await writerSynced();
  const useFormats = new Map<string, 'esm' | 'cjs' | 'ts-jiti'>();
  const secretBearingHandlers: string[] = [];
  const secretBearingProcessors: string[] = [];

  const sections = [
    { key: 'adapters' as const, type: 'adapter' as const },
    { key: 'handlers' as const, type: 'handler' as const },
    { key: 'processors' as const, type: 'processor' as const },
  ];

  for (const section of sections) {
    for (const [name, entry] of Object.entries(ctx.document[section.key] ?? {})) {
      const site = `${section.key}.${name}`;
      if (entry.use === undefined) {
        throw new Error(
          `Deployment manifest '${ctx.path}': ${site} needs 'use:' — a catalog name ` +
            `(adapters) or a module reference './path.js#Export'.`,
        );
      }

      const factory = await resolveEntryFactory(
        ctx,
        useModuleRefs,
        importModule,
        useFormats,
        section.type,
        name,
        entry,
        site,
      );

      const hasRefs = findSecretRefSites(entry.config, site).sites.length > 0;
      if (section.type === 'handler' && hasRefs) secretBearingHandlers.push(name);
      if (section.type === 'processor' && hasRefs) secretBearingProcessors.push(name);

      const config = interpolateConfigTree(entry.config ?? {}, resolveName);

      let instance: unknown;
      try {
        instance = factory({ id: name, config });
        if (isElsewhere) instance = await instance; // a stand-in comes from its process
      } catch (err) {
        const redacted = maskDeclared(
          `Deployment manifest '${ctx.path}': constructing ${site} (use: ${entry.use}) failed: ${errMsg(err)}`,
        );
        if (secretMode === 'sentinel') {
          // Sentinel degrade: warn-and-skip — never a hard failure, never silent.
          sentinelWarnings.push(`${redacted} (sentinel mode — entry skipped)`);
          continue;
        }
        // The cause carries the same redacted message (Node's `util.inspect` prints `[cause]`),
        // with the original's name; never the raw error.
        const cause = new Error(maskDeclared(errMsg(err)));
        cause.name = err instanceof Error ? err.name : 'Error';
        // Gap 2, unit (iv-b2b): the factory's own words, marked as a failure's words (same object).
        // The cause is the caught error redacted: a raw cause prints the secret.
        throw noteFailureWords(new Error(redacted, { cause }));
      }

      probeShape(instance, section.type, PROBE_MEMBERS[section.type], name, {
        declared: `${ctx.path}#${site}`,
        resolved: ctx.realPath,
      });

      const claimKey = `${section.type}:${name}`;
      const previousClaim = claimedBy.get(claimKey);
      if (previousClaim !== undefined) {
        throw new Error(
          `Extension ${section.type} '${name}' is declared by both '${previousClaim}' and the ` +
            `deployment manifest '${ctx.path}' — manifest entries and code-module exports ` +
            `share one namespace; names must be unique.`,
        );
      }
      claimedBy.set(claimKey, `manifest ${ctx.path}`);
      if (builtinNames[section.type].has(name)) {
        console.warn(
          `[realm] manifest ${section.type} '${name}' overrides the built-in ${section.type} '${name}'.`,
        );
      }
      registry.register(
        section.type as 'adapter',
        name,
        instance as never,
        manifestEntrySource(entry.use!, useModuleRefs, hashes),
      );
      manifest[section.key].push(name);
    }
  }
  // U1b correction 1 (C1): in a relay's worker, what the `use:` modules' top-level code (and their
  // factories) put into the environment reaches the relay before this process prints next.
  noteLoadedEnvironment();
  await writerSynced();

  if (secretBearingHandlers.length > 0) manifest.secret_bearing_handlers = secretBearingHandlers;
  if (secretBearingProcessors.length > 0)
    manifest.secret_bearing_processors = secretBearingProcessors;

  let notifiers: LoadedProjectExtensions['notifiers'];
  const slackGate = ctx.document.notifiers?.slack_gate;
  if (slackGate !== undefined) {
    const config = interpolateConfigTree(slackGate.config, resolveName);
    // #603 A3a (W7b): an `answerers` entry no Slack reply can match is refused, by the one predicate.
    // Named as written (a secret's value is never printed); a secret in sentinel mode is not judged.
    const written = slackGate.config.answerers ?? [];
    (config.answerers ?? []).forEach((entry, i) => {
      const raw = written[i] ?? entry;
      if (namesSlackAccount(entry) || (resolved.sentinel && raw.includes('${secret:'))) return;
      throw new Error(
        `Deployment manifest '${ctx.path}' is invalid:\n  notifiers.slack_gate: 'answerers' entry '${raw}' is not a Slack member ID (U… or W…, or its mention), so it would match no reply.`,
      );
    });
    notifiers = { slack_gate: config };
  }

  return {
    ...(notifiers !== undefined ? { notifiers } : {}),
    secretNames: [...new Set(refs.map((r) => r.name))].sort(),
    // Values-only, frozen, real-mode only: the agent redaction feed. Never persisted.
    secretValues: resolved.sentinel
      ? Object.freeze([])
      : Object.freeze([...new Set(Object.values(resolved.values))].filter((v) => v.length >= 4)),
    useFormats,
  };
}

/**
 * #828 unit 2b correction 1: after the load's last import, each project entry's source with its
 * hashes taken again. A later first import in a folder sweeps it again, so the hash an entry took
 * at registration can be older than the identity's. Each entry reads its own module (correction 2):
 * a manifest entry the one its `use:` text resolved to, as at registration; any other the listed
 * module with its `declared`. A manifest `use:` and a listed module can be spelled the same and be
 * two files, each resolved against its own folder. A listed entry whose module is not found keeps
 * its source.
 */
function settleProjectSources(
  registry: ExtensionRegistry,
  listed: readonly { declared: string; resolved: string }[],
  useModuleRefs: Map<string, string>,
  hashes: CodeHashLoad,
): void {
  const resolvedOf = new Map(listed.map((m) => [m.declared, m.resolved]));
  for (const kind of ['adapter', 'handler', 'processor'] as const) {
    for (const name of registry.names(kind)) {
      const held = registry.entry(kind, name);
      const source = held?.source;
      if (held === undefined || source?.source !== 'project') continue;
      const resolved = resolvedOf.get(source.declared);
      const settled =
        source.via === 'manifest'
          ? manifestEntrySource(source.declared, useModuleRefs, hashes)
          : resolved !== undefined && moduleSourceOf(source.declared, resolved, source.via, hashes);
      if (settled) registry.register(kind as 'adapter', name, held.impl as never, settled);
    }
  }
}

/**
 * #828 unit 2b: a project module's source, with its hashes from this load's map: its own file's, and
 * its own folder's tree as the load last swept it. Taken again after the last import, these are the
 * values the run's identity reads; with one folder, `folder_tree_hash` is its `tree.tree_hash` (the
 * identity's tree joins every module's folder). With no hash for the file, or no sweep of its
 * folder, the hashes are absent.
 */
function moduleSourceOf(
  declared: string,
  resolved: string,
  via: ProjectSource['via'],
  hashes: CodeHashLoad,
): ProjectSource {
  const entryHash = hashes.entryHash(resolved);
  let folderTreeHash: string | undefined;
  try {
    folderTreeHash = hashes.tree([dirname(resolved)]).tree_hash;
  } catch {
    folderTreeHash = undefined;
  }
  return entryHash !== undefined && folderTreeHash !== undefined
    ? { source: 'project', declared, via, entry_hash: entryHash, folder_tree_hash: folderTreeHash }
    : { source: 'project', declared, via, absent: 'hashes_unavailable' };
}

/**
 * #828 unit 2b: a manifest entry's source: the catalog's entry for a catalog name, else the module's,
 * declared as the whole `use:` text (the identity's `declared` for it).
 */
function manifestEntrySource(
  use: string,
  useModuleRefs: Map<string, string>,
  hashes: CodeHashLoad,
): CodeSource {
  if (!isModuleRef(use)) return { source: 'catalog', use };
  const real = useModuleRefs.get(use) ?? useModuleRefs.get(use.split('#')[0]!);
  return real !== undefined
    ? moduleSourceOf(use, real, 'manifest', hashes)
    : { source: 'project', declared: use, via: 'manifest', absent: 'hashes_unavailable' };
}

/** Resolves an entry's factory: catalog name (adapters only) or module ref `#Export`. */
async function resolveEntryFactory(
  ctx: ManifestContext,
  useModuleRefs: Map<string, string>,
  importModule: ImportModule,
  useFormats: Map<string, 'esm' | 'cjs' | 'ts-jiti'>,
  type: 'adapter' | 'handler' | 'processor',
  name: string,
  entry: ManifestEntry,
  site: string,
): Promise<ExtensionFactory> {
  const use = entry.use!;
  if (!isModuleRef(use)) {
    if (type !== 'adapter') {
      throw new Error(
        `Deployment manifest '${ctx.path}': ${site} — there is no built-in catalog for ` +
          `${type}s; use a module reference './path.js#ExportName'.`,
      );
    }
    const catalogEntry = BUILTIN_ADAPTER_CATALOG[use];
    if (catalogEntry === undefined) {
      throw new Error(
        `Deployment manifest '${ctx.path}': ${site} — unknown catalog adapter '${use}'. ` +
          `Valid catalog names (realm v${VERSION}): ${Object.keys(BUILTIN_ADAPTER_CATALOG).join(', ')}. ` +
          `For a custom adapter use a module reference './path.js#ExportName'.`,
      );
    }
    if (catalogEntry.configless === true && entry.config !== undefined) {
      throw new Error(
        `Deployment manifest '${ctx.path}': ${site} — catalog adapter '${use}' takes no ` +
          `config; remove the 'config:' block.`,
      );
    }
    return catalogEntry.factory;
  }

  const [modulePath, exportName] = use.split('#') as [string, string | undefined];
  const real = useModuleRefs.get(use) ?? useModuleRefs.get(modulePath);
  if (real === undefined) {
    throw new Error(`Deployment manifest '${ctx.path}': ${site} — unresolved module '${use}'.`);
  }
  const { namespace, format } = await importModule(real, `${ctx.path}#${site}`);
  useFormats.set(real, format);

  const candidate = pickExport(namespace, exportName, use, ctx.path, site);
  if (typeof candidate !== 'function') {
    throw new Error(
      `Deployment manifest '${ctx.path}': ${site} — '${use}' must export a FACTORY ` +
        `(ctx: { id, config }) => instance; got ${typeof candidate}.`,
    );
  }
  return candidate as ExtensionFactory;
}

/** Picks the named (or default) export, naming the available exports on a miss. */
function pickExport(
  namespace: Record<string, unknown>,
  exportName: string | undefined,
  use: string,
  manifestPath: string,
  site: string,
): unknown {
  const unwrapped = unwrapCjsNamespace(namespace);
  const wanted = exportName ?? 'default';
  const candidate = unwrapped[wanted];
  if (candidate !== undefined) return candidate;
  const available = Object.keys(unwrapped).filter((k) => k !== '__esModule');
  throw new Error(
    `Deployment manifest '${manifestPath}': ${site} — module '${use}' has no ` +
      `${exportName !== undefined ? `export '${exportName}'` : 'default export'}. ` +
      `Available exports: ${available.length > 0 ? available.join(', ') : '(none)'}.`,
  );
}

/** Flattens the tsc-CJS `{ default: { __esModule, ...exports } }` interop wrapper. */
function unwrapCjsNamespace(namespace: Record<string, unknown>): Record<string, unknown> {
  const def = namespace['default'];
  if (
    typeof def === 'object' &&
    def !== null &&
    (def as Record<string, unknown>)['__esModule'] === true
  ) {
    return { ...namespace, ...(def as Record<string, unknown>) };
  }
  return namespace;
}

/** What a run already started needs after its workflow is registered again. */
const KEEPS_ITS_VERSION =
  'A run already started keeps its version until it is moved: realm run move <run-id> --force';

/**
 * Resolves the list of extension CODE modules. Returns undefined when none are declared.
 * Enforces the trust model: agent-origin refusal, re-register guidance when resolution
 * metadata is missing, and realpath containment within trust_root.
 */
function resolveModuleRefs(
  definition: WorkflowDefinition,
  overrideModule: string | undefined,
): ExtensionModuleRef[] | undefined {
  if (overrideModule !== undefined) {
    const resolved = resolve(overrideModule);
    const real = realpathOrFail(resolved, `--extensions-module '${overrideModule}'`);
    // Loud by design: the override replaces whatever the workflow declared.
    console.warn(
      `[realm] --extensions-module override active: loading '${overrideModule}' (resolved: ${real}). ` +
        `Declared workflow extensions are IGNORED.`,
    );
    return [{ declared: overrideModule, resolved: real }];
  }

  const declared = normalizeDeclared(definition.extensions);
  if (declared === undefined || declared.length === 0) return undefined;

  if (definition.origin === 'agent') {
    throw new Error(
      `Workflow '${definition.id}' was created by an agent (origin: 'agent') but declares 'extensions' — ` +
        `refusing to load extension code. Extensions are register-time and operator-only: ` +
        `register the workflow from its YAML file with 'realm workflow register <path>'.`,
    );
  }

  if (definition.source_dir === undefined || definition.trust_root === undefined) {
    throw new Error(
      `Workflow '${definition.id}' declares 'extensions' but its stored definition carries no ` +
        `source_dir/trust_root resolution metadata (registered by an older Realm version). ` +
        `Re-register this workflow: realm workflow register <path-to-workflow>. ${KEEPS_ITS_VERSION}`,
    );
  }

  const trustRootReal = realpathOrFail(
    definition.trust_root,
    `trust_root '${definition.trust_root}' of workflow '${definition.id}'`,
  );

  return declared.map((declaredPath) => {
    const resolved = resolve(definition.source_dir!, declaredPath);
    const real = realpathOrFail(
      resolved,
      `extension module '${declaredPath}' of workflow '${definition.id}' (resolved: ${resolved})`,
    );
    if (!isContainedIn(real, trustRootReal)) {
      throw new Error(
        `Extension module '${declaredPath}' resolves to '${real}', which is OUTSIDE the ` +
          `workflow's trust root '${trustRootReal}'. Extension modules must live within the ` +
          `project containing the workflow (nearest package.json/.git ancestor of the workflow ` +
          `directory). Move the module inside the project, or re-register the workflow from ` +
          `its real location. ${KEEPS_ITS_VERSION}`,
      );
    }
    return { declared: declaredPath, resolved: real };
  });
}

/** The loader's import of one module: `importModuleNamespace` with the code's hashes taken around it. */
type ImportModule = typeof importModuleNamespace;

/**
 * Imports one module (jiti-bridged for TypeScript paths) and returns its full namespace
 * plus the load format (ts-jiti for TypeScript paths, cjs for .cjs / detected CJS-interop
 * wrappers, esm otherwise). `jitiFor`: load it with the jiti that loads that file.
 */
export async function importModuleNamespace(
  resolvedPath: string,
  label: string,
  jitiFor = resolvedPath,
): Promise<{ namespace: Record<string, unknown>; format: 'esm' | 'cjs' | 'ts-jiti' }> {
  const isTypescript = /\.(ts|mts|cts)$/.test(resolvedPath);
  let namespace: Record<string, unknown>;
  if (isTypescript) {
    namespace = await importViaJiti(resolvedPath, label, jitiFor);
  } else {
    try {
      namespace = (await import(pathToFileURL(resolvedPath).href)) as Record<string, unknown>;
    } catch (err) {
      // Gap 2, unit (iv-b2b): what the module threw at import, marked as a failure's words.
      throw noteFailureWords(
        new Error(`Failed to import module '${label}' (${resolvedPath}): ${errMsg(err)}`, {
          cause: err,
        }),
      );
    }
  }
  let format: 'esm' | 'cjs' | 'ts-jiti' = isTypescript
    ? 'ts-jiti'
    : resolvedPath.endsWith('.cjs')
      ? 'cjs'
      : 'esm';
  const def = namespace['default'];
  if (
    !isTypescript &&
    typeof def === 'object' &&
    def !== null &&
    (def as Record<string, unknown>)['__esModule'] === true
  ) {
    format = 'cjs';
  }
  return { namespace, format };
}

/** The workflow-extensions default-export contract: unwraps tsc-CJS interop, requires default. */
function defaultExportOf(namespace: Record<string, unknown>, declared: string): unknown {
  let exported = namespace['default'];
  // CJS-ESM interop: `import()` of a tsc-CommonJS build ("type" not "module") yields
  // namespace.default = module.exports = { __esModule: true, default: <manifest> }.
  if (
    typeof exported === 'object' &&
    exported !== null &&
    (exported as Record<string, unknown>)['__esModule'] === true &&
    'default' in (exported as Record<string, unknown>)
  ) {
    exported = (exported as Record<string, unknown>)['default'];
  }
  if (exported === undefined) {
    throw new Error(
      `Extension module '${declared}' has no default export — export a declarative object: ` +
        `export default { adapters: { name: instance }, handlers: { ... }, processors: { ... } }`,
    );
  }
  return exported;
}

let jitiOptions: { alias: Record<string, string>; cache: string } | undefined;
/** In the process of kept code: where jiti finds the project's own files, and keeps its compiled ones. */
export function setJitiOptions(options: NonNullable<typeof jitiOptions>): void {
  jitiOptions = options;
}

/**
 * TypeScript modules load through jiti resolved from the MODULE'S OWN directory (the consumer
 * project's node_modules) — never from the CLI install (npx/global installs carry no jiti).
 * Compiled JS is the documented default; jiti is a consumer-side optional peer.
 */
async function importViaJiti(
  resolvedPath: string,
  label: string,
  jitiFor: string,
): Promise<Record<string, unknown>> {
  const requireFromModule = createRequire(jitiFor);
  let jitiPath: string;
  try {
    jitiPath = requireFromModule.resolve('jiti');
  } catch {
    throw new Error(
      `Module '${label}' (${resolvedPath}) is TypeScript, but 'jiti' is not ` +
        `installed in your project. Install jiti in your project (npm install --save-dev jiti), ` +
        `or compile the module to JS and declare the compiled path.`,
    );
  }
  let jitiModule: Record<string, unknown>;
  try {
    jitiModule = (await import(pathToFileURL(jitiPath).href)) as Record<string, unknown>;
  } catch (err) {
    throw new Error(`Failed to load 'jiti' from '${jitiPath}': ${errMsg(err)}`, { cause: err });
  }
  try {
    // jiti v2: createJiti(parentPath).import(path) → module namespace.
    const createJiti = jitiModule['createJiti'];
    if (typeof createJiti === 'function') {
      const jiti = (
        createJiti as (p: string, opts?: object) => { import: (p: string) => Promise<unknown> }
      )(resolvedPath, jitiOptions);
      return (await jiti.import(resolvedPath)) as Record<string, unknown>;
    }
    // jiti v1: default export is a factory returning a require-like function.
    const factory = jitiModule['default'];
    if (typeof factory === 'function') {
      const jitiRequire = (factory as (parent: string, opts?: object) => (p: string) => unknown)(
        resolvedPath,
        { interopDefault: false, ...jitiOptions },
      );
      const required = jitiRequire(resolvedPath);
      if (typeof required === 'object' && required !== null && 'default' in required) {
        return required as Record<string, unknown>;
      }
      return { default: required };
    }
  } catch (err) {
    // Gap 2, unit (iv-b2b): what the module threw under jiti, marked as a failure's words.
    throw noteFailureWords(
      new Error(`Failed to import TypeScript module '${label}' via jiti: ${errMsg(err)}`, {
        cause: err,
      }),
    );
  }
  throw new Error(
    `Unrecognized 'jiti' package shape at '${jitiPath}' — upgrade jiti in your project, or ` +
      `compile the extension module to JS.`,
  );
}

/** Reads a property defensively — a throwing getter becomes a clean validation error. */
function safeGet(obj: object, key: string, context: string): unknown {
  try {
    return (obj as Record<string, unknown>)[key];
  } catch (err) {
    // Gap 2, unit (iv-b2b): what the module's getter threw, marked as a failure's words.
    throw noteFailureWords(
      new Error(`${context}: reading '${key}' threw: ${errMsg(err)}`, { cause: err }),
    );
  }
}

/**
 * Duck-validates and applies one module's declarative default export onto the registry.
 * Collision policy: overriding a BUILT-IN name → WARN and allow; the same name claimed twice
 * across declared modules → ERROR. Registration name = map key (a differing instance `id` WARNs).
 */
function applyModule(
  exported: unknown,
  ref: ExtensionModuleRef,
  registry: ExtensionRegistry,
  builtinNames: Record<'adapter' | 'handler' | 'processor', Set<string>>,
  claimedBy: Map<string, string>,
  manifest: ExtensionManifest,
  source: ProjectSource,
): void {
  const context = `Extension module '${ref.declared}'`;
  if (typeof exported !== 'object' || exported === null || Array.isArray(exported)) {
    throw new Error(
      `${context}: default export must be a plain object ({ adapters?, handlers?, processors? }), ` +
        `got ${Array.isArray(exported) ? 'array' : typeof exported}.`,
    );
  }
  // Reject registry-instance-like exports: the contract is declarative maps, not a registry.
  if (
    typeof safeGet(exported, 'register', context) === 'function' ||
    typeof safeGet(exported, 'getAdapter', context) === 'function'
  ) {
    throw new Error(
      `${context}: default export looks like an ExtensionRegistry instance. Export a declarative ` +
        `object instead: export default { adapters: { name: instance }, handlers: { ... }, ` +
        `processors: { ... } }`,
    );
  }
  const allowedKeys = new Set<string>(EXTENSION_SURFACES.map((s) => s.mapKey));
  for (const key of Object.keys(exported)) {
    if (!allowedKeys.has(key)) {
      throw new Error(
        `${context}: unknown key '${key}' in default export — allowed keys are ` +
          `'adapters', 'handlers', 'processors'.`,
      );
    }
  }

  for (const surface of EXTENSION_SURFACES) {
    const map = safeGet(exported, surface.mapKey, context);
    if (map === undefined) continue;
    if (typeof map !== 'object' || map === null || Array.isArray(map)) {
      throw new Error(
        `${context}: '${surface.mapKey}' must be an object map of name → instance, got ` +
          `${Array.isArray(map) ? 'array' : typeof map}.`,
      );
    }
    for (const name of Object.keys(map)) {
      const impl = safeGet(map, name, `${context}, ${surface.type} '${name}'`);
      probeShape(impl, surface.type, surface.probeMembers, name, ref);
      warnOnIdMismatch(impl as object, surface.type, name, ref);

      const claimKey = `${surface.type}:${name}`;
      const previousClaim = claimedBy.get(claimKey);
      if (previousClaim !== undefined) {
        throw new Error(
          `Extension ${surface.type} '${name}' is declared by both '${previousClaim}' and ` +
            `'${ref.declared}' — extension names must be unique across declared modules.`,
        );
      }
      claimedBy.set(claimKey, ref.declared);

      if (builtinNames[surface.type].has(name)) {
        console.warn(
          `[realm] extension ${surface.type} '${name}' from '${ref.declared}' overrides the ` +
            `built-in ${surface.type} '${name}'.`,
        );
      }

      // Safe: probeShape validated the minimal distinguishing members of each interface.
      registry.register(surface.type as 'adapter', name, impl as never, source);
      manifest[surface.mapKey].push(name);
    }
  }
}

/** Probes the minimal distinguishing members of the extension interface — no instanceof. */
function probeShape(
  impl: unknown,
  type: string,
  members: readonly string[],
  name: string,
  ref: ExtensionModuleRef,
): void {
  const context = `Extension ${type} '${name}' in '${ref.declared}'`;
  if (typeof impl !== 'object' || impl === null) {
    throw new Error(
      `${context}: expected an object instance, got ${impl === null ? 'null' : typeof impl}.`,
    );
  }
  for (const member of members) {
    const value = safeGet(impl, member, context);
    if (typeof value !== 'function') {
      throw new Error(
        `${context}: missing callable '${member}' — ${type}s must implement ` +
          `${members.map((m) => `'${m}'`).join('/')} per the @sensigo/realm ${
            type === 'adapter' ? 'ServiceAdapter' : type === 'handler' ? 'StepHandler' : 'Processor'
          } interface.`,
      );
    }
  }
}

/** Registration name = map key; a differing instance `id` is evidence worth surfacing. */
function warnOnIdMismatch(impl: object, type: string, name: string, ref: ExtensionModuleRef): void {
  let id: unknown;
  try {
    id = (impl as Record<string, unknown>)['id'];
  } catch {
    return; // a throwing id getter is not worth failing the load over — probe already passed
  }
  if (typeof id === 'string' && id !== name) {
    console.warn(
      `[realm] extension ${type} registered as '${name}' (map key) but its instance id is ` +
        `'${id}' (module '${ref.declared}'). The registration name is the map key.`,
    );
  }
}

/**
 * Builds a `registryProvider` for the MCP server (serve / mcp stdio): resolves each
 * definition through the process-lifetime project loader. `--extensions-module` overrides
 * CODE modules; `projectDir` anchors the manifest for definitions without trust_root
 * (`realm mcp` passes it ONLY when --project was given — no cwd default there).
 */
export function makeRegistryProvider(
  overrideModule?: string,
  projectDir?: string,
  onReleaseLineWarning?: (warning: LoaderWarning) => void,
): ReturnType<typeof makeProjectProviders>['registryProvider'] {
  return makeProjectProviders(overrideModule, projectDir, onReleaseLineWarning).registryProvider;
}

/**
 * Issue #600 caching PR P: the two per-definition providers a server passes its tools — the
 * registry, and the prices (`loadPriceSource` with the economics file the deployment's
 * `realm.yaml` names). The registry is asked for first, for one run, and leaves its promise for the
 * prices, which take it once: a `get_run_state` that asks both reads and hashes `realm.yaml` once. A
 * provider called again on its own loads again (the loader's own cache and freshness check decide
 * what is rebuilt). The registry never takes a load made for prices: that one is for no run. A load that
 * fails rejects the registry (as before) and prices nothing: every request is
 * `economics_unreachable`, with the loader's message. `deps.load` is a test seam.
 */
export function makeProjectProviders(
  overrideModule?: string,
  projectDir?: string,
  onReleaseLineWarning?: (warning: LoaderWarning) => void,
  deps?: { load?: typeof loadProjectExtensions },
): {
  registryProvider: (
    definition: WorkflowDefinition,
    forRun?: Pick<ForRun, 'run' | 'reading'>,
  ) => Promise<ExtensionRegistry>;
  priceSourceProvider: (definition: WorkflowDefinition) => Promise<PriceSource>;
  noticesFor: (definition: WorkflowDefinition) => Promise<string[]>;
} {
  const load = deps?.load ?? loadProjectExtensions;
  const opts: LoadProjectExtensionsOptions = {
    ...(overrideModule !== undefined ? { overrideModule } : {}),
    ...(projectDir !== undefined ? { projectDir } : {}),
    ...(onReleaseLineWarning !== undefined ? { onReleaseLineWarning } : {}),
  };
  /** What a call's registry was loaded from: its prices are in the same settings. */
  const left = new WeakMap<WorkflowDefinition, Promise<LoadedProjectExtensions>>();
  const loadFor = (
    definition: WorkflowDefinition,
    forRun: ForRun = {},
  ): Promise<LoadedProjectExtensions> =>
    load(definition, { ...opts, forRun: { ...forRun, many: true } });
  // Gap 2, unit (iv-b2b): both are Realm's own providers, so a throw the loader did not mark is
  // Realm's own sentence; a load that failed on the project's code marks the price source it gives.
  return {
    noticesFor: (definition) => noticesFor(definition, projectDir),
    registryProvider: noteRealmProvider(
      async (definition: WorkflowDefinition, forRun?: Pick<ForRun, 'run' | 'reading'>) => {
        const promise = loadFor(definition, {
          ...forRun,
          starting: forRun !== undefined && forRun.run === undefined,
        });
        left.set(definition, promise);
        return (await promise).registry;
      },
    ),
    priceSourceProvider: noteRealmProvider(async (definition: WorkflowDefinition) => {
      let loaded: LoadedProjectExtensions;
      try {
        const registrys = left.get(definition);
        left.delete(definition);
        loaded = await (registrys?.catch((err: unknown) => {
          if (!isCodeRefused(err)) throw err;
          return loadFor(definition); // prices are today's, whatever became of the run's code
        }) ?? loadFor(definition));
      } catch (err) {
        const result = { not_priced: 'economics_unreachable' as const, detail: errMsg(err) };
        const source: PriceSource = { price: () => result };
        return carriesFailureWords(err) ? noteFailureWords(source) : source;
      }
      const { loadPriceSource } = await import('@sensigo/realm-mcp');
      return loadPriceSource(
        loaded.cacheEconomicsPath !== undefined ? { economicsPath: loaded.cacheEconomicsPath } : {},
      );
    }),
  };
}

// --- issue #620 PR-C: which @sensigo/realm the project's code imports ---------------------------

/**
 * The nearest `node_modules/@sensigo/realm/package.json` above `modulePath`, read by path — the
 * copy that module's `import '@sensigo/realm'` resolves to under Node's rules. Module resolution is
 * not used: `@sensigo/realm`'s `exports` do not expose `package.json`
 * (`createRequire(...).resolve` throws `ERR_PACKAGE_PATH_NOT_EXPORTED`), and `module.findPackageJSON`
 * is newer than the engines floor. Any filesystem error counts as not found at that level.
 */
function findRealmCopyAbove(
  modulePath: string,
): { packageJson: string; version: string } | undefined {
  let dir = dirname(modulePath);
  for (;;) {
    const candidate = join(dir, 'node_modules', '@sensigo', 'realm', 'package.json');
    try {
      const pkg: unknown = JSON.parse(readFileSync(candidate, 'utf8'));
      const version = (pkg as { version?: unknown } | null)?.version;
      if (typeof version === 'string') return { packageJson: candidate, version };
    } catch {
      // not found (or unreadable) at this level — keep walking up
    }
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/**
 * Who installed the copy, as data: the package between the last two `node_modules` of
 * `packageJson` (`@sensigo/realm-cli`), else `'project'` (the project's own copy).
 */
function installedBy(packageJson: string): string {
  const parts = packageJson.split(sep);
  const nm: number[] = [];
  parts.forEach((p, i) => {
    if (p === 'node_modules') nm.push(i);
  });
  // Nothing between two `node_modules` (one level, or two in a row) is the project's own copy.
  const between = nm.length < 2 ? [] : parts.slice(nm[nm.length - 2]! + 1, nm[nm.length - 1]);
  return between.length > 0 ? between.join('/') : 'project';
}

/** One `REALM_RELEASE_LINE_MISMATCH` per distinct copy (package.json path, version) not the running one. */
function releaseLineWarningsFor(modulePaths: readonly string[]): LoaderWarning[] {
  const engine = engineReleaseLine();
  const seen = new Set<string>();
  const out: LoaderWarning[] = [];
  for (const modulePath of modulePaths) {
    const found = findRealmCopyAbove(modulePath);
    if (found === undefined || found.version === engine.version) continue;
    const id = `${found.packageJson}\u0000${found.version}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const facts = {
      project: {
        version: found.version,
        path: dirname(found.packageJson),
        installed_by: installedBy(found.packageJson),
      },
      engine,
    };
    out.push({
      code: 'REALM_RELEASE_LINE_MISMATCH',
      severity: resolveSeverity('REALM_RELEASE_LINE_MISMATCH'),
      scope: 'workflow',
      message: releaseLineAdvisoryMessage(facts),
      release_line: facts,
    });
  }
  return out;
}

/** The (path, version) pairs the default sink has printed in this process. */
const printedReleaseLines = new Set<string>();

/** The default sink: the rendered warning on stderr, once per distinct copy per process. */
export function defaultReleaseLineSink(warning: LoaderWarning): void {
  const key = releaseLineKeyOf(warning);
  if (printedReleaseLines.has(key)) return;
  printedReleaseLines.add(key);
  console.error(renderLoaderWarning(warning));
}

/** A sink that passes each distinct copy to `sink` once (listen's logger). */
export function onceReleaseLineSink(
  sink: (warning: LoaderWarning) => void,
): (warning: LoaderWarning) => void {
  const seen = new Set<string>();
  return (warning) => {
    const key = releaseLineKeyOf(warning);
    if (seen.has(key)) return;
    seen.add(key);
    sink(warning);
  };
}

function releaseLineKeyOf(warning: LoaderWarning): string {
  const p = warning.release_line?.project;
  return p !== undefined ? `${p.path}\u0000${p.version}` : warning.message;
}

/** A sink that drops every advisory: for surfaces that collect them from the result. */
export const collectReleaseLineWarnings = (_warning: LoaderWarning): void => {};

function emitReleaseLineWarnings(
  result: LoadedProjectExtensions,
  opts: LoadProjectExtensionsOptions | undefined,
): void {
  const sink = opts?.onReleaseLineWarning ?? defaultReleaseLineSink;
  for (const warning of result.releaseLineWarnings ?? []) sink(warning);
}

/** @internal Test-only: forgets which copies the default sink has printed. */
export function clearReleaseLineSinkMemory(): void {
  printedReleaseLines.clear();
}
