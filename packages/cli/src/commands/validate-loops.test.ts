// Text loops, piece 3 — `{% for %}` and `{% if %}` judged when the file loads, through the built
// `realm workflow validate`. A right loop gets no finding; a wrong one is refused with the way to
// write it; a prompt that teaches the model to write templates gets one warning.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const CLI = fileURLToPath(new URL('../../dist/index.js', import.meta.url));
const LIST = 'context.resources.review.findings';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const text = (type: string): Record<string, unknown> => ({ type });
const REVIEW = {
  type: 'object',
  additionalProperties: false,
  required: ['title', 'findings'],
  properties: {
    title: text('string'),
    notes: { type: 'array', items: text('string') },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['location', 'issue', 'severity', 'score'],
        properties: {
          location: text('string'),
          issue: text('string'),
          severity: text('string'),
          score: text('number'),
          note: text('string'),
          tags: { type: 'array', items: text('string') },
        },
      },
    },
  },
};

/** `validate` on a `review` step and one step after it with these fields; a gate with `message`. */
function validate(fields: { prompt?: string; message?: string }): {
  status: number | null;
  findings: string[];
} {
  const dir = mkdtempSync(join(tmpdir(), 'realm-validate-loops-'));
  dirs.push(dir);
  const workflow = {
    id: 'loops',
    name: 'loops',
    version: 1,
    steps: {
      review: { execution: 'agent', description: 'Review.', output_schema: REVIEW },
      report: {
        execution: 'agent',
        description: 'Report.',
        depends_on: ['review'],
        ...(fields.prompt !== undefined ? { prompt: fields.prompt } : {}),
        ...(fields.message !== undefined
          ? { trust: 'human_confirmed', gate: { choices: ['ok'], message: fields.message } }
          : {}),
      },
    },
  };
  // A YAML file may be written as JSON.
  writeFileSync(join(dir, 'workflow.yaml'), JSON.stringify(workflow), 'utf8');
  const run = spawnSync('node', [CLI, 'workflow', 'validate', join(dir, 'workflow.yaml')], {
    encoding: 'utf8',
    env: { ...process.env, HOME: dir },
  });
  const findings = `${run.stdout}\n${run.stderr}`
    .split('\n')
    .filter((line) => line.startsWith('⚠ '))
    .map((line) => line.replace(/ \(line \d+\)$/, ''));
  return { status: run.status, findings };
}

/** What each finding names: the words a fix is found by. */
const named = (
  result: ReturnType<typeof validate>,
  ...words: string[]
): { status: number | null; findings: number; names: boolean[] } => ({
  status: result.status,
  findings: result.findings.length,
  names: words.map((word) => result.findings.join('\n').includes(word)),
});

describe('realm workflow validate — loops and conditions in a text', () => {
  it('check 7: wrong loops are refused with the way to write them, and a prompt that teaches Jinja is warned', () => {
    // (1) red when a finding is missing, doubled or stops naming the fix — an item's path judged
    // without its list's schema lets 'isue' pass; (2) prints the status, count and which words.
    expect({
      overText: named(
        validate({ prompt: '{% for f in context.resources.review.title %}{{ f }}{% endfor %}' }),
        'it is text',
        'a loop needs a list',
      ),
      misspelled: named(
        validate({
          prompt: `{% for f in ${LIST} %}\n{{ f.isue }}\n{% if f.isue %}x{% endif %}\n{% endfor %}`,
        }),
        "'{{ f.isue }}'",
        "'{% if f.isue %}'",
        "Did you mean 'issue'?",
      ),
      stepName: named(
        validate({ prompt: '{% for f in review.findings %}\n{{ f.issue }}\n{% endfor %}' }),
        `Write it as '${LIST}'.`,
      ),
      unquoted: named(
        validate({
          prompt: `{% for f in ${LIST} %}{% if f.severity == high %}x{% endif %}{% endfor %}`,
        }),
        "write 'high' in quotes",
      ),
      noEnd: named(
        validate({ prompt: `{% for f in ${LIST} %}\n{{ f.issue }}` }),
        "has no '{% endfor %}'",
      ),
      teaching: named(
        validate({
          prompt: 'Write:\n{% for item in items %}\n{% if item.ok %}y{% endif %}\n{% endfor %}',
        }),
        "'{% for item in items %}', which is not Realm's",
      ),
    }).toEqual({
      overText: { status: 1, findings: 1, names: [true, true] },
      misspelled: { status: 1, findings: 2, names: [true, true, true] },
      stepName: { status: 1, findings: 1, names: [true] },
      unquoted: { status: 1, findings: 1, names: [true] },
      noEnd: { status: 1, findings: 1, names: [true] },
      teaching: { status: 0, findings: 1, names: [true] },
    });
  }, 60_000);

  it("check 7: the right loop of check 2 gets no finding, in a prompt and in a question, an item's optional field and an optional list under their own if included", () => {
    const loops = [
      `{% for f in ${LIST} %}`,
      "{% if f.severity == 'high' %}",
      '- {{ f.location }}: {{ f.issue }}',
      '{% else %}',
      'minor',
      '{% endif %}',
      '{% endfor %}',
      `{% for f in ${LIST} | where: "severity", "high" | sort: "score", "down" | limit: 1 %}`,
      '- {{ f.location }}: {{ f.issue }} {{ loop.index }}',
      '{% if f.note %}({{ f.note }}){% endif %}',
      "{% if f.note != null and f.severity == 'high' %}{{ f.note }}{% endif %}",
      '{% if f.tags %}{% for t in f.tags %}{{ t }}{% endfor %}{% endif %}',
      '{% endfor %}',
      '{% if context.resources.review.notes %}',
      'Notes:',
      '{% for n in context.resources.review.notes %}',
      '- {{ n }}',
      '{% endfor %}',
      '{% endif %}',
    ].join('\n');
    // (1) red when an item is judged as a place in its list that may be missing, `loop.index` as a
    // path, or a field or a loop's list its own `if` tests as missing; (2) prints the findings.
    expect({
      prompt: validate({ prompt: loops }),
      question: validate({ message: loops }),
    }).toEqual({
      prompt: { status: 0, findings: [] },
      question: { status: 0, findings: [] },
    });
  }, 60_000);

  it('a question is still refused for an optional field where the if around it did not test that it is there', () => {
    const under = (open: string, close = '{% endif %}'): ReturnType<typeof validate> =>
      validate({
        message: `{% for f in ${LIST} %}${open}{{ f.note }}${close}{% endfor %}`,
      });
    const refused = { status: 1, findings: 1, names: [true] };
    // (1) red when `not`, `or`, `== null` or an `else` branch counts as a test that the field is
    // there; (2) prints each status and count.
    expect({
      not: named(under('{% if not f.note %}'), "'note' is optional"),
      or: named(under('{% if f.note or f.issue %}'), "'note' is optional"),
      isNull: named(under('{% if f.note == null %}'), "'note' is optional"),
      otherBranch: named(under('{% if f.note %}{% else %}'), "'note' is optional"),
      list: named(
        validate({
          message: `{% for f in ${LIST} %}{% if not f.tags %}{% for t in f.tags %}{{ t }}{% endfor %}{% endif %}{% endfor %}`,
        }),
        "'tags' is optional",
        "put it inside '{% if f.tags %}'",
      ),
    }).toEqual({
      not: refused,
      or: refused,
      isNull: refused,
      otherBranch: refused,
      list: { status: 1, findings: 1, names: [true, true] },
    });
  }, 60_000);
});
