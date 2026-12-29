// runner-models.ts — what `runner` in the project's `realm.yaml` says about models, for a program that
// sends steps to them: whose a bare id is, where each step's model goes, and with which key.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  capText,
  collectManifestSecretRefs,
  MODEL_VENDORS,
  parseDeploymentManifest,
  vendorsOfLines,
  type DeploymentManifest,
  type ModelChoice,
  type ModelVendor,
  type NamedModel,
  type RunnerLine,
  type RunnerModels,
} from '@sensigo/realm';
import type { OwnPlace } from '../agent/providers/own-place.js';
import {
  BASE_URL_IS_OPENAIS,
  checkProvider,
  hasText,
  type ProviderFlags,
} from '../agent/providers/llm-provider.js';
import { vendorName } from '../agent/model-look.js';
import { ManifestSecretsError, resolveManifestSecrets } from '../extensions/manifest-secrets.js';

type RunFlags = Omit<ProviderFlags, 'model'>;

/** The project's `realm.yaml`, as far as it speaks of models. */
export interface ProjectRunner {
  runner: RunnerModels;
  /** It says something about them, or can't be read, so that nobody knows. */
  isUsed: boolean;
  /** It is there and can't be read: the project's loader refuses it, with the reason. */
  isBroken: boolean;
  /** A name's key, or why it has none; `where` begins the sentence. */
  keyOf(name: string, where: string): { key?: string } | { refusal: string };
}

/** Reads `<root>/realm.yaml`. Runs no code of the project, and says nothing. */
export function readProjectRunner(root: string): ProjectRunner {
  let document: DeploymentManifest | undefined;
  let isBroken = false;
  try {
    const parsed = parseDeploymentManifest(readFileSync(join(root, 'realm.yaml'), 'utf8'));
    if ('document' in parsed) document = parsed.document;
    isBroken = 'error' in parsed;
  } catch {
    // No such file, or one that can't be read: as the loader has it, there is none.
  }
  const { models, vendors } = document?.runner ?? {};
  const runner = { ...(models ? { models } : {}), ...(vendors ? { vendors } : {}) };
  return {
    runner,
    isUsed: isBroken || vendors !== undefined || Object.keys(models ?? {}).length > 0,
    isBroken,
    keyOf(name, where) {
      const refs = collectManifestSecretRefs({ version: 1, runner });
      const its = refs.filter(({ path }) => path === `runner.models.${name}.key`);
      if (its[0] === undefined) return {};
      try {
        const { values, searched } = resolveManifestSecrets(its, document?.secrets, root, 'real');
        const key = values[its[0].name];
        if (hasText(key)) return { key };
        const refusal =
          `${where} uses '${name}' of realm.yaml, and its key \${secret:${its[0].name}} is not set. ` +
          `Searched sources (in precedence order): ${searched.join(', ')}. Add it to your dotenv ` +
          `file, or declare 'env' in secrets.sources and export it.`;
        return { refusal };
      } catch (err) {
        if (err instanceof ManifestSecretsError) return { refusal: err.message };
        throw err;
      }
    },
  };
}

/**
 * Whose a bare id is, in a run whose `realm.yaml` speaks of models. A key no longer has to be there:
 * the steps say which they need. `provider` is absent when nothing says it.
 */
export function vendorOfRun(
  { provider, baseUrl, env }: RunFlags,
  runner: RunnerModels,
): { ok: true; provider?: ModelVendor } | { ok: false; message: string } {
  const { vendors: listed } = runner;
  if (provider !== undefined && listed?.includes(provider) === false) {
    const message =
      `--provider ${provider} was given, and runner.vendors in realm.yaml lists only ` +
      `${listed.join(', ')}. Add ${provider} to it, or start with --provider ${listed[0]}.`;
    return { ok: false, message };
  }
  const said = provider ?? (listed?.length === 1 ? listed[0] : undefined);
  if (baseUrl !== undefined) {
    return said === 'anthropic'
      ? { ok: false, message: BASE_URL_IS_OPENAIS }
      : { ok: true, provider: 'openai' };
  }
  if (said !== undefined) return { ok: true, provider: said };
  const [first, second] = MODEL_VENDORS.filter((vendor) => hasText(env[KEYS[vendor]]));
  if (second === undefined) return { ok: true, ...(first ? { provider: first } : {}) };
  // With both keys set, a key says nothing any more once realm.yaml uses more than one place.
  const isManyPlaces = listed !== undefined || vendorsOfLines(runner).length > 0;
  return { ok: true, ...(isManyPlaces ? {} : { provider: 'openai' }) };
}

const KEYS = { anthropic: 'ANTHROPIC_API_KEY', openai: 'OPENAI_API_KEY' } as const;

/** Why the bare id `id` can't be sent: with both keys set it could be either vendor's, or no key is. */
export function noVendorMessage(id: string, flags: RunFlags): string {
  const checked = checkProvider(flags);
  if (!checked.ok) return checked.message;
  const shown = capText(id);
  return (
    'Both ANTHROPIC_API_KEY and OPENAI_API_KEY are set, and realm.yaml sends models to more than one ' +
    `place, so Realm can't tell whose model '${shown}' is. Start with --provider, or write it as ` +
    `'anthropic:${shown}' or 'openai:${shown}'.`
  );
}

export const notAskedAtOwn = (names: readonly string[]): string =>
  names.length === 1
    ? `Models not checked: ${names[0]} goes to its own address.`
    : `Models not checked: ${names.slice(0, -1).join(', ')} and ${names.at(-1)} go to their own addresses.`;

/** Where a step's model goes. */
export interface Place {
  /** Tells it apart from every other place and model of the run. */
  id: string;
  model: string;
  /** Whose service it is, or, at a name's own address, how it is spoken to. */
  vendor: ModelVendor;
  /** Where, as a person reads it. */
  at: string;
  /** The name of `realm.yaml` that has an address of its own. */
  ownAddress?: string | undefined;
  own?: OwnPlace | undefined;
  baseUrl?: string | undefined;
}

/** The place of each step in `models`, and why a step can't be sent there for want of a key. */
export function placesOfSteps(
  models: Readonly<Record<string, ModelChoice>>,
  via: Readonly<Record<string, RunnerLine>>,
  project: ProjectRunner,
  flags: RunFlags,
): { places: Record<string, Place>; refusals: string[] } {
  const places: Record<string, Place> = {};
  /** Said once for each key. */
  const refusals = new Map<string, string>();
  const refuse = (of: string, why: string): unknown => refusals.has(of) || refusals.set(of, why);
  for (const [step, { model, vendor: word }] of Object.entries(models)) {
    const where = `Step '${capText(step)}'`;
    const name = via[step]?.name;
    const named = name === undefined ? undefined : (project.runner.models![name] as NamedModel);
    const vendor = named?.provider ?? (word as ModelVendor);
    const key = name === undefined ? {} : project.keyOf(name, where);
    if ('refusal' in key) {
      refuse(name!, key.refusal);
      continue;
    }
    const address = named?.address;
    const own = address === undefined && key.key === undefined ? undefined : { address, ...key };
    const baseUrl = named === undefined && vendor === 'openai' ? flags.baseUrl : undefined;
    if (own === undefined && !hasText(flags.env[KEYS[vendor]])) {
      const goes =
        baseUrl === undefined
          ? `sends to ${vendorName(vendor)} (model '${capText(model)}'), and ${KEYS[vendor]}`
          : `goes to the --base-url address with ${KEYS[vendor]}, which`;
      refuse(vendor, `${where} ${goes} is not set or is empty. Set ${KEYS[vendor]}.`);
      continue;
    }
    const itsVendors = baseUrl === undefined ? vendorName(vendor) : 'the --base-url address';
    places[step] = {
      id: JSON.stringify([vendor, own === undefined ? '' : name, model]),
      model,
      vendor,
      at: address === undefined ? itsVendors : name!,
      ownAddress: address === undefined ? undefined : name,
      own,
      baseUrl,
    };
  }
  return { places, refusals: [...refusals.values()] };
}
