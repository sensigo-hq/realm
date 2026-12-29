// runner-models.ts — what may stand under `runner.models` in `realm.yaml`. Every wrong line is said, each
// with its right form.
import { capText } from '../utils/redaction.js';
import {
  effortRefusal,
  isEffort,
  isModelValue,
  lineLeftOut,
  MODEL_VENDORS,
  readModelValue,
  vendorOfLine,
  type ModelVendor,
  type NamedModel,
  type RunnerModels,
} from '../workflow/step-models.js';

const MEMBERS = ['provider', 'model', 'effort', 'address', 'key'];

const isText = (value: unknown): value is string =>
  typeof value === 'string' && value.trim() !== '' && !value.includes('${');

/** Why `value` is no address; `undefined` when it is one. */
function addressRefusal(value: unknown): string | undefined {
  const url = isText(value) && URL.canParse(value) ? new URL(value) : undefined;
  if (url === undefined || !['http:', 'https:'].includes(url.protocol)) {
    return "must be an http or https address, such as 'http://localhost:11434/v1'";
  }
  return url.username !== '' || url.password !== ''
    ? "must not hold a user name or a password; a key goes in 'key'"
    : undefined;
}

/** What is wrong with the block under a name. */
function blockErrors(at: string, block: object): string[] {
  const { provider, model, address, key, effort } = block as Record<string, unknown>;
  const errors = Object.keys(block)
    .filter((member) => !MEMBERS.includes(member))
    .map((member) => `${at}: unknown key '${capText(member)}'.`);
  if (!MODEL_VENDORS.some((vendor) => vendor === provider)) {
    errors.push(
      `${at}.provider must be ${MODEL_VENDORS.join(' or ')}: how the model is spoken to.`,
    );
  }
  if (!isText(model)) errors.push(`${at}.model must be the model's id, written out.`);
  if (effort !== undefined && !isEffort(effort)) errors.push(effortRefusal(`${at}.effort`, effort));
  const noAddress = address === undefined ? undefined : addressRefusal(address);
  if (noAddress !== undefined) errors.push(`${at}.address ${noAddress}.`);
  // Its value is never shown: it can be the key itself.
  const isSecret = typeof key === 'string' && /^\$\{secret:[A-Z0-9_]+\}$/.test(key);
  if (key !== undefined && !isSecret) {
    errors.push(`${at}.key must be one secret and nothing else: \${secret:NAME}.`);
  }
  return errors;
}

/** What is wrong with `runner.models` and `runner.steps`, a line that `runner.vendors` leaves out included. */
export function runnerModelErrors({ models = {}, vendors, steps = {} }: RunnerModels): string[] {
  const isName = (key: string): boolean =>
    Object.hasOwn(models, key) && typeof models[key] === 'object' && models[key] !== null;
  const leftOut = (at: string, vendor: ModelVendor | undefined): string[] =>
    vendor === undefined || vendors === undefined || vendors.includes(vendor)
      ? []
      : [lineLeftOut(at, vendor, vendors)];
  const ofModels = Object.entries(models).flatMap(([key, to]: [string, unknown]): string[] => {
    const at = `runner.models.${capText(key)}`;
    if (!isModelValue(key)) return [`${at} must be a model's id or a name.`];
    const isBlock = typeof to === 'object' && to !== null && !Array.isArray(to);
    if ('name' in readModelValue(key)) {
      if (!isBlock) {
        return [
          `${at}: a value of only letters and underscores is a name, and a name needs a block with ` +
            `'provider' and 'model'. To replace a model, write its full id.`,
        ];
      }
      const errors = blockErrors(at, to);
      if (errors.length > 0) return errors;
    } else {
      if (!isText(to) || !isModelValue(to)) {
        return [
          `${at} is a model's id, so its value is the model that takes its place, as text: an id, or ` +
            `a name. A name has only letters and underscores.`,
        ];
      }
      const target = readModelValue(to);
      if ('name' in target && !isName(target.name)) {
        return [`${at}: no name '${capText(target.name)}' is defined under runner.models.`];
      }
    }
    return leftOut(at, vendorOfLine(key, to as string | NamedModel));
  });
  const ofSteps = Object.entries(steps).flatMap(
    ([workflow, lines]: [string, unknown]): string[] => {
      const at = `runner.steps.${capText(workflow)}`;
      if (typeof lines !== 'object' || lines === null || Array.isArray(lines)) {
        return [`${at} must be a block: each step of the workflow by its name, with a model.`];
      }
      return Object.entries(lines).flatMap(([step, to]: [string, unknown]): string[] => {
        const its = `${at}.${capText(step)}`;
        if (!isText(to) || !isModelValue(to)) {
          return [`${its} must be the model the step is sent to, as text: an id, or a name.`];
        }
        const target = readModelValue(to);
        if ('id' in target) return leftOut(its, target.vendor);
        if (!isName(target.name)) {
          return [`${its}: no name '${capText(target.name)}' is defined under runner.models.`];
        }
        return leftOut(its, vendorOfLine(target.name, models[target.name]!));
      });
    },
  );
  return [...ofModels, ...ofSteps];
}
