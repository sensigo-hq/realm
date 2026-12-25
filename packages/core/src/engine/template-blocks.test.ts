// template-blocks.test.ts — text loops, piece 1: the two limits that span a whole text, on the
// renderer (the limit of one loop runs through `realm agent`: cli/src/agent/text-loops.test.ts).
import { describe, expect, it } from 'vitest';
import { renderTemplate } from './render-template.js';

const render = (template: string, params: Record<string, unknown>): string =>
  renderTemplate(template, { evidenceByStep: {}, runParams: params });

describe('text loops: the limits of one text', () => {
  it('stops at 10,000 items, the items of every loop counted', () => {
    // Eleven outer items, each with 999 inner ones: ten outer items make exactly 10,000.
    const out = render(
      '{% for g in run.params.groups %}\n{% for n in g %}\n.\n{% endfor %}\n{% endfor %}\n',
      { groups: Array.from({ length: 11 }, () => new Array(999).fill(0)) },
    );
    // (a) red when only each loop's own limit holds (10,989 lines, no sentence), or when inner
    //     items are not counted; (b) prints the count of lines and the last two.
    const lines = out.split('\n');
    expect({
      items: lines.filter((l) => l === '.').length,
      end: lines.slice(-3),
    }).toEqual({ items: 9990, end: ['.', '…[cut: 10 of 11 items]', ''] });
  });

  it('stops after the last whole item that fits in 400,000 characters made by loops', () => {
    // Each item makes 1,001 characters: 399 fit.
    const out = render('A\n{% for n in run.params.list %}\n{{ n }}\n{% endfor %}\nB', {
      list: new Array(500).fill('x'.repeat(1000)),
    });
    // (a) red when there is no character limit (500 items), or the last item is cut in the middle;
    //     (b) prints the number of whole items, the other lines and the length.
    const lines = out.split('\n');
    expect({
      whole: lines.filter((l) => l.length === 1000).length,
      others: lines.filter((l) => l.length !== 1000),
    }).toEqual({ whole: 399, others: ['A', '…[cut: 399 of 500 items]', 'B'] });
  });
});
