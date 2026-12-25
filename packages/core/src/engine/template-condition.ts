// template-condition.ts — the condition of `{% if %}` and `{% elif %}`: names and values compared as
// `when` compares them (`compareValues`), joined with `not`, `and`, `or`. A side the reader may not
// see gives no answer.
import { compareValues, parseWhenRhs, type ComparisonOp } from './comparison-expr.js';
import { hidesAnswer } from './list-filters.js';

type Operand = { name: string } | { value: unknown; isBareNull: boolean };

export type Condition =
  | { join: 'and' | 'or'; of: Condition[] }
  | { not: Condition }
  | { name: string; op?: ComparisonOp; right?: Operand };

const TOKEN = /("[^"]*"|'[^']*')|(==|!=|>=|<=|>|<)|([^\s"'<>=!|()[\]{},]+)|(\S)/g;
const NAME = /^[A-Za-z_$][\w$-]*(\.[\w$-]+)*$/;
const WORDS: readonly string[] = ['not', 'and', 'or', 'in', 'is', 'true', 'false', 'null'];
const isName = (word: string): boolean => NAME.test(word) && !WORDS.includes(word);

/** The words of a condition outside its quoted texts: where a name of Realm's may be. */
export function conditionWords(text: string): string[] {
  return [...text.matchAll(TOKEN)].flatMap((m) => (m[3] !== undefined ? [m[3]] : []));
}

/** `undefined`: Realm cannot read it. */
export function parseCondition(text: string): Condition | undefined {
  const tokens = [...text.matchAll(TOKEN)];
  let at = 0;
  let bad = false;
  const word = (): string | undefined => tokens[at]?.[3];
  const fail = (): Condition => {
    bad = true;
    return { name: '' };
  };
  const operand = (): Operand | undefined => {
    const token = tokens[at++];
    const literal = token?.[1] ?? token?.[3];
    if (literal === undefined) return undefined;
    if (isName(literal)) return { name: literal };
    const parsed = parseWhenRhs(literal);
    return token![3] !== undefined && typeof parsed.value === 'string' ? undefined : parsed;
  };
  const one = (): Condition => {
    if (word() === 'not') {
      at++;
      return { not: one() };
    }
    const name = word();
    if (name === undefined || !isName(name)) return fail();
    at++;
    const op = tokens[at]?.[2] as ComparisonOp | undefined;
    if (op === undefined) return { name };
    at++;
    const right = operand();
    return right === undefined ? fail() : { name, op, right };
  };
  const joined = (join: 'and' | 'or', next: () => Condition): Condition => {
    const of = [next()];
    while (word() === join) {
      at++;
      of.push(next());
    }
    return of.length === 1 ? of[0]! : { join, of };
  };
  const condition = joined('or', () => joined('and', one));
  return bad || at !== tokens.length ? undefined : condition;
}

export function conditionNames(condition: Condition): string[] {
  if ('join' in condition) return condition.of.flatMap(conditionNames);
  if ('not' in condition) return conditionNames(condition.not);
  const { name, right } = condition;
  return right !== undefined && 'name' in right ? [name, right.name] : [name];
}

/** One name's value: as it is, and (asked only when it matters) as the reader is shown it. */
export interface NameRead {
  value: unknown;
  shown: () => unknown;
}

/** How a name alone counts: as `when` counts it, except that an empty list or map is false. */
const countsAsTrue = (value: unknown): boolean =>
  typeof value === 'object' && value !== null ? Object.keys(value).length > 0 : Boolean(value);

/** `null`: the answer needs a hidden value. */
export function evaluateCondition(
  condition: Condition,
  read: (name: string) => NameRead,
): boolean | null {
  if ('not' in condition) {
    const answer = evaluateCondition(condition.not, read);
    return answer === null ? null : !answer;
  }
  if ('join' in condition) {
    const answers = condition.of.map((c) => evaluateCondition(c, read));
    // A side that decides alone: the others, hidden or not, don't matter.
    const decides = condition.join === 'or';
    if (answers.includes(decides)) return decides;
    return answers.includes(null) ? null : !decides;
  }
  const { name, op, right } = condition;
  const left = read(name);
  const hidden = (side: NameRead): boolean => hidesAnswer(side.shown(), side.value);
  if (op === undefined || right === undefined) {
    // Missing, `null`, a list or a map: what it counts as is visible.
    if (left.value === undefined || left.value === null || typeof left.value === 'object') {
      return countsAsTrue(left.value);
    }
    return hidden(left) ? null : countsAsTrue(left.value);
  }
  const other = 'name' in right ? read(right.name) : undefined;
  if (other !== undefined && (left.value === undefined || other.value === undefined)) return false;
  const value = other !== undefined ? other.value : (right as { value: unknown }).value;
  const isBareNull = 'isBareNull' in right && right.isBareNull;
  // A missing side, or a `null` one, asks only whether the other is there.
  if (left.value !== undefined && left.value !== null && value !== null) {
    if (hidden(left) || (other !== undefined && hidden(other))) return null;
  }
  return compareValues(op, left.value, value, isBareNull);
}
