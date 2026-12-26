// diagnostics.test.ts — golden-format + did_you_mean coverage for the structured loader-warning
// channel (issue #169). This is the regression guard once the 4 loader console.warn sites moved
// to renderLoaderWarning-based printing wrappers: any change to the rendered text must show up
// here first.
import { describe, it, expect } from 'vitest';
import {
  DEFAULT_POLICY,
  resolveSeverity,
  findUnknownKeys,
  renderLoaderWarning,
  isExtensionKey,
  type LoaderWarning,
} from './diagnostics.js';

describe('DEFAULT_POLICY / resolveSeverity', () => {
  it('exactly sixteen codes are "error" — the issue #170 flip, the input_map path that can never be found (fix 1, unit 1), the two `when` codes (piece 2a), the two `params_map` codes (piece 2b), the three template codes (piece 3a-i), the two template path codes (piece 3a-ii-a) and the remember and recall paths that can never be found (gap 3, units 1b-i and 3c) and the blocks of a text Realm cannot run (text loops) and the value of the wrong type (#651), and nothing rode along with them', () => {
    // Written as a whole-table assertion rather than spot checks: the risk this guards is another
    // code quietly acquiring 'error' severity, which no per-code test would ever see.
    const errored = Object.entries(DEFAULT_POLICY)
      .filter(([, severity]) => severity === 'error')
      .map(([code]) => code)
      .sort();
    expect(errored).toEqual([
      'FIELD_TYPE_MISMATCH',
      'INPUT_MAP_PATH_UNRESOLVABLE',
      'PARAMS_MAP_REQUIRED_UNMAPPED',
      'PARAMS_MAP_UNKNOWN_PARAM',
      'RECALL_PATH_UNRESOLVABLE',
      'REMEMBER_PATH_UNRESOLVABLE',
      'TEMPLATED_FIELD_NOT_TEXT',
      'TEMPLATE_BLOCK_INVALID',
      'TEMPLATE_FILTER_ARGUMENT',
      'TEMPLATE_FILTER_UNKNOWN',
      'TEMPLATE_PATH_NO_DEFAULT',
      'TEMPLATE_PATH_UNRESOLVABLE',
      'UNKNOWN_STEP_KEY',
      'UNKNOWN_WORKFLOW_KEY',
      'WHEN_CHOICE_NOT_OFFERED',
      'WHEN_PATH_UNRESOLVABLE',
    ]);
  });

  it('resolveSeverity looks up the default policy when none is given', () => {
    expect(resolveSeverity('UNKNOWN_WORKFLOW_KEY')).toBe('error');
    expect(resolveSeverity('UNKNOWN_STEP_KEY')).toBe('error');
    // create_workflow stays lenient for agents FOREVER — a permanent design decision, not a code
    // the next flip is expected to reach. This is the negative half of #170.
    expect(resolveSeverity('UNKNOWN_CREATE_WORKFLOW_KEY')).toBe('warn');
  });

  it('resolveSeverity honors an explicit policy override', () => {
    // Driven on a code #170 did NOT flip, so the override is what makes it 'error' — on a
    // flipped code the assertion would pass without the override doing anything.
    const policy = { ...DEFAULT_POLICY, DUAL_SCHEMA_DECLARED: 'error' as const };
    expect(resolveSeverity('DUAL_SCHEMA_DECLARED', policy)).toBe('error');
    expect(resolveSeverity('DUAL_SCHEMA_DECLARED')).toBe('warn');
    // Unaffected codes in the same override keep their DEFAULT_POLICY value, which the spread
    // now carries as 'error' for the two flipped ones.
    expect(resolveSeverity('UNKNOWN_WORKFLOW_KEY', policy)).toBe('error');
    expect(resolveSeverity('RETRY_NO_TIMEOUT', policy)).toBe('warn');
  });
});

describe('findUnknownKeys', () => {
  const ALLOW_LIST = ['description', 'execution', 'depends_on', 'input_schema'] as const;

  it('returns one LoaderWarning per own-key not in the allow-list', () => {
    const warnings = findUnknownKeys(
      { description: 'x', execution: 'auto', rogue_key: 1, another_rogue: 2 },
      ALLOW_LIST,
      { scope: 'step', code: 'UNKNOWN_STEP_KEY', step: 'my-step' },
    );
    expect(warnings).toHaveLength(2);
    expect(warnings.map((w) => w.key).sort()).toEqual(['another_rogue', 'rogue_key']);
    for (const w of warnings) {
      expect(w.code).toBe('UNKNOWN_STEP_KEY');
      // Resolved at construction against DEFAULT_POLICY, so the #170 flip reaches the structured
      // warning itself, not only the boundary that reads it.
      expect(w.severity).toBe('error');
      expect(w.scope).toBe('step');
      expect(w.step).toBe('my-step');
    }
  });

  it('returns an empty array when every key is in the allow-list', () => {
    const warnings = findUnknownKeys({ description: 'x', execution: 'auto' }, ALLOW_LIST, {
      scope: 'step',
      code: 'UNKNOWN_STEP_KEY',
      step: 'my-step',
    });
    expect(warnings).toEqual([]);
  });

  it('did_you_mean: "dependson" (missing underscore) suggests "depends_on"', () => {
    const warnings = findUnknownKeys({ dependson: ['a'] }, ALLOW_LIST, {
      scope: 'step',
      code: 'UNKNOWN_STEP_KEY',
      step: 'my-step',
    });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]!.did_you_mean).toBe('depends_on');
  });

  it('did_you_mean: a far/unrelated key ("produces_state") suggests nothing', () => {
    const warnings = findUnknownKeys({ produces_state: 'done' }, ALLOW_LIST, {
      scope: 'step',
      code: 'UNKNOWN_STEP_KEY',
      step: 'my-step',
    });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]!.did_you_mean).toBeUndefined();
  });

  it('workflow-scope warnings carry id, not step', () => {
    const warnings = findUnknownKeys({ rogue: 1 }, ['id', 'name'], {
      scope: 'workflow',
      code: 'UNKNOWN_WORKFLOW_KEY',
      id: 'my-workflow',
    });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]!.id).toBe('my-workflow');
    expect(warnings[0]!.step).toBeUndefined();
  });

  // issue #559 — the `isExtension` ctx field: a key it accepts mints nothing at all.
  it('isExtension skips the matching key and still reports a non-matching one from the same object', () => {
    const warnings = findUnknownKeys({ 'x-a': 1, nope: 2 }, ['id'], {
      scope: 'workflow',
      code: 'UNKNOWN_WORKFLOW_KEY',
      id: 'w',
      isExtension: isExtensionKey,
    });
    expect(warnings.map((w) => w.key)).toEqual(['nope']);
  });

  it('without isExtension, behaviour is byte-identical to before issue #559 (control)', () => {
    const warnings = findUnknownKeys({ 'x-a': 1, nope: 2 }, ['id'], {
      scope: 'workflow',
      code: 'UNKNOWN_WORKFLOW_KEY',
      id: 'w',
    });
    expect(warnings.map((w) => w.key)).toEqual(['x-a', 'nope']);
  });
});

describe('isExtensionKey (issue #559)', () => {
  it('accepts a top-level author key like x-category-enum', () => {
    expect(isExtensionKey('x-category-enum')).toBe(true);
  });

  it('rejects the reserved x-realm- prefix', () => {
    expect(isExtensionKey('x-realm-anything')).toBe(false);
  });

  it('is case-sensitive: X-Foo is not an extension key', () => {
    expect(isExtensionKey('X-Foo')).toBe(false);
  });

  it('the dash is load-bearing: xtra is not an extension key', () => {
    expect(isExtensionKey('xtra')).toBe(false);
  });

  it('a bare "x-" is still the author\'s (an empty extension name)', () => {
    expect(isExtensionKey('x-')).toBe(true);
  });

  // issue #582: mixed case INSIDE the reserved part (`x-Realm-foo`, lowercase `x-` prefix but
  // `Realm` capitalized) DOES lowercase-match `x-realm-` — the reservation is matched in EVERY
  // capitalization, so no case-variant can sit beside a future realm key. `isExtensionKey` itself
  // now lowercases the RESERVED_EXTENSION_PREFIX comparison (not the whole key: `x-` stays a
  // case-sensitive prefix, per the "is case-sensitive: X-Foo is not an extension key" cell above)
  // — so this is NOT the author's key, and never was meant to be; the pre-#582 predicate was the
  // defect.
  it("mixed case inside the reserved part (x-Realm-foo) is NOT the author's key — the reservation holds in every capitalization (issue #582)", () => {
    expect(isExtensionKey('x-Realm-foo')).toBe(false);
  });

  it('the reservation holds for x-REALM-foo too (issue #582)', () => {
    expect(isExtensionKey('x-REALM-foo')).toBe(false);
  });

  it("CONTROL: x-realm (no trailing dash) is still the author's key", () => {
    expect(isExtensionKey('x-realm')).toBe(true);
  });
});

describe('renderLoaderWarning — golden format', () => {
  it('UNKNOWN_WORKFLOW_KEY, no suggestion', () => {
    const w: LoaderWarning = {
      code: 'UNKNOWN_WORKFLOW_KEY',
      severity: 'warn',
      scope: 'workflow',
      id: 'my-wf',
      key: 'produces_state',
      message:
        "workflow 'my-wf': unknown key 'produces_state' — ignored (not a recognized workflow field).",
    };
    expect(renderLoaderWarning(w)).toBe(
      "⚠ workflow 'my-wf': unknown key 'produces_state' — ignored (not a recognized workflow field).",
    );
  });

  it('UNKNOWN_STEP_KEY, did_you_mean form', () => {
    const warnings = findUnknownKeys({ dependson: ['a'] }, ['depends_on'], {
      scope: 'step',
      code: 'UNKNOWN_STEP_KEY',
      step: 'my-step',
    });
    expect(renderLoaderWarning(warnings[0]!)).toBe(
      "⚠ step 'my-step': unknown key 'dependson' — ignored (did you mean 'depends_on'?)",
    );
  });

  it('UNKNOWN_RETRY_KEY (issue #140) renders with the "retry" noun, not "step" or "workflow"', () => {
    const warnings = findUnknownKeys({ rogue_field: 1 }, ['max_attempts', 'on_timeout'], {
      scope: 'step',
      code: 'UNKNOWN_RETRY_KEY',
      step: 'my-step',
      noun: 'retry',
    });
    expect(renderLoaderWarning(warnings[0]!)).toBe(
      "⚠ step 'my-step': unknown key 'rogue_field' — ignored (not a recognized retry field).",
    );
  });

  it('UNKNOWN_RETRY_KEY did_you_mean still resolves against the passed-in retry allow-list', () => {
    const warnings = findUnknownKeys({ on_timout: true }, ['on_timeout', 'max_attempts'], {
      scope: 'step',
      code: 'UNKNOWN_RETRY_KEY',
      step: 'my-step',
      noun: 'retry',
    });
    expect(renderLoaderWarning(warnings[0]!)).toBe(
      "⚠ step 'my-step': unknown key 'on_timout' — ignored (did you mean 'on_timeout'?)",
    );
  });

  it('UNKNOWN_CREATE_WORKFLOW_KEY renders the same templated shape as UNKNOWN_STEP_KEY', () => {
    const warnings = findUnknownKeys({ rogue_field: 1 }, ['id', 'description'], {
      scope: 'step',
      code: 'UNKNOWN_CREATE_WORKFLOW_KEY',
      step: 'step-a',
    });
    expect(renderLoaderWarning(warnings[0]!)).toBe(
      "⚠ step 'step-a': unknown key 'rogue_field' — ignored (not a recognized step field).",
    );
  });

  it('an advisory code renders ⚠ + its message, same as every other code (issue #444)', () => {
    const idempotentWarning: LoaderWarning = {
      code: 'IDEMPOTENT_INERT_IN_FINALIZER',
      severity: 'warn',
      scope: 'step',
      step: 'my-step',
      message:
        "Step 'my-step': 'idempotent: true' is inert in a finalizer-bearing workflow (its claim " +
        "carries no deadline, so 'realm run reclaim --all' can never select it). Recover it with " +
        "'realm run reclaim --step my-step --force'.",
    };
    expect(renderLoaderWarning(idempotentWarning)).toBe(`⚠ ${idempotentWarning.message}`);
    // Mint hygiene: the message carries no prefix of its own, so the two cannot compose.
    expect(idempotentWarning.message).not.toMatch(/^⚠/);

    const dualSchemaWarning: LoaderWarning = {
      code: 'DUAL_SCHEMA_DECLARED',
      severity: 'warn',
      scope: 'step',
      step: 'my-step',
      message:
        "Step 'my-step': declares both input_schema and output_schema; the agent's submitted " +
        'output is validated against both — prefer one to avoid divergence.',
    };
    expect(renderLoaderWarning(dualSchemaWarning)).toBe(`⚠ ${dualSchemaWarning.message}`);
    // Mint hygiene: the message carries no prefix of its own, so the two cannot compose.
    expect(dualSchemaWarning.message).not.toMatch(/^⚠/);
  });

  it('the two formerly-baked codes carry no prefix of their own any more (issue #444)', () => {
    // These two used to bake a two-space `⚠  ` into the message at the mint, so the renderer had
    // to leave them alone — which is how one block came to print three different grammars. The
    // mints are bare now and the renderer prefixes every code alike; the `not.toMatch` conjuncts
    // are what stop a future mint from re-baking one and producing `⚠ ⚠  …`.
    const retryWarning: LoaderWarning = {
      code: 'RETRY_NO_TIMEOUT',
      severity: 'warn',
      scope: 'step',
      step: 'my-step',
      message:
        "Step 'my-step': declares 'retry' but no 'timeout_seconds' — each attempt is bounded.",
    };
    expect(renderLoaderWarning(retryWarning)).toBe(`⚠ ${retryWarning.message}`);
    expect(retryWarning.message).not.toMatch(/^⚠/);

    const sentinelWarning: LoaderWarning = {
      code: 'EXTENSION_SENTINEL',
      severity: 'warn',
      scope: 'workflow',
      message: 'Using sentinel credentials for adapter X.',
    };
    expect(renderLoaderWarning(sentinelWarning)).toBe(`⚠ ${sentinelWarning.message}`);
    expect(sentinelWarning.message).not.toMatch(/^⚠/);
  });
});
