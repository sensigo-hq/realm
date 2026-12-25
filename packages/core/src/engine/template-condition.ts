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

/** The names on the right of a comparison: where a text written without quotes lands. */
export function rightNames(condition: Condition): string[] {
  if ('join' in condition) return condition.of.flatMap(rightNames);
  if ('not' in condition) return rightNames(condition.not);
  const { right } = condition;
  return right !== undefined && 'name' in right ? [right.name] : [];
}

/** The names that are there wherever the condition holds: not under `not` or `or`, nor `== null`. */
export function testedNames(condition: Condition): string[] {
  if ('join' in condition) {
    return condition.join === 'and' ? condition.of.flatMap(testedNames) : [];
  }
  if ('not' in condition) return [];
  const { op, right } = condition;
  return op === '==' && right !== undefined && 'isBareNull' in right && right.isBareNull
    ? []
    : conditionNames(condition);
}

/** What to write in place of a condition {@link parseCondition} cannot read. */
export function conditionFix(text: string): string {
  const tokens = [...text.matchAll(TOKEN)];
  const has = (...words: string[]): boolean => tokens.some((m) => words.includes(m[0]));
  if (has('in')) return "Write 'or' for 'in', as in: x == 'a' or x == 'b'";
  if (has('is')) return "Write '== null' or '!= null' for 'is'";
  if (has('(', ')', '[', ']')) {
    return "Brackets are not read: write each comparison out and join them with 'and' or 'or' ('and' binds first)";
  }
  if (text.includes('&&')) return "Write 'and' for '&&'";
  if (text.includes('||')) return "Write 'or' for '||'";
  if (has('|')) return 'A condition takes no filters';
  if (has('=')) return "Write '==' to compare";
  if (has('!')) return "Write 'not' for '!'";
  if (tokens[0]?.[1] !== undefined)
    return 'A comparison starts with a name: put the text on the right';
  return "Write a name, or a name, one of == != > >= < <=, and a value or a name, with a text in quotes; join them with 'not', 'and', 'or'";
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
