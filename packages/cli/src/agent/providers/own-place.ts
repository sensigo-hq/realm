// own-place.ts — the client of one vendor's SDK. For a name of `realm.yaml` with an address or a key of
// its own, nothing that the environment, or a login on this computer, says of the vendor goes along.
import type { ModelVendor } from '@sensigo/realm';
import type { Environment } from '../../lib/settings-start.js';

/** What a name in `realm.yaml` has of its own: an address, a key, or both. */
export interface OwnPlace {
  address?: string | undefined;
  key?: string | undefined;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the SDKs are optional packages.
type Client = any;

/** `make`, run while the settings of the two vendors are only those in `its`; they are put back in any case. */
function withSettingsOf(its: Environment, make: () => Client): Client {
  const settings = Object.entries(process.env).filter(([name]) =>
    /^(ANTHROPIC|OPENAI)_/i.test(name),
  );
  for (const [name] of settings) delete process.env[name];
  Object.assign(process.env, its);
  try {
    return make();
  } finally {
    for (const name of Object.keys(its)) delete process.env[name];
    for (const [name, value] of settings) process.env[name] = value;
  }
}

/**
 * A client of `vendor`'s SDK (`Sdk`, its class), with the key it sends. `env`: the settings of the vendors
 * when they are not this program's own.
 */
export function makeClient(
  Sdk: unknown,
  vendor: ModelVendor,
  options: Record<string, unknown>,
  own?: OwnPlace,
  env?: Environment,
): Client {
  const Made = Sdk as new (options: Record<string, unknown>) => Client;
  const word = vendor === 'anthropic' ? 'ANTHROPIC' : 'OPENAI';
  if (own === undefined) {
    const made = (): Client =>
      new Made({ apiKey: (env ?? process.env)[`${word}_API_KEY`], ...options });
    return env === undefined ? made() : withSettingsOf(env, made);
  }
  const { address, key } = own;
  const theirs = (env ?? process.env)[`${word}_BASE_URL`];
  const baseURL = address ?? (theirs === '' ? undefined : theirs);
  // With no key at all Anthropic's SDK looks for a login on this computer, and OpenAI's makes no client:
  // each gets a value that its header then leaves out.
  const noKey = {
    apiKey: vendor === 'anthropic' ? '' : 'none',
    defaultHeaders: { [vendor === 'anthropic' ? 'X-Api-Key' : 'Authorization']: null },
  };
  return withSettingsOf(
    {},
    () =>
      new Made({
        ...options,
        ...(baseURL !== undefined ? { baseURL } : {}),
        ...(key !== undefined ? { apiKey: key } : noKey),
        // The data goes to the address that was written, and not on to where that one points.
        ...(address !== undefined ? { fetchOptions: { redirect: 'manual' } } : {}),
      }),
  );
}
