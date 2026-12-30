// anthropic-in-parts.ts — a stand-in's answer sent in parts, with the events Anthropic sends and in its
// order, and the ways in which one goes wrong in the middle.
import type { ServerResponse } from 'node:http';

type Block = { type: string; [field: string]: unknown };
export interface WholeMessage {
  content: Block[];
  usage: { output_tokens: number; [counter: string]: unknown };
  stop_reason: string;
  [field: string]: unknown;
}
/**
 * What happens in the middle of the last block (a tool call's arguments, or the text): the connection
 * drops; the answer ends there, politely; Anthropic reports an overload; nothing more comes; only
 * keep-alives come for two seconds, then the rest; thinking comes for ever.
 */
export type Halfway = 'drop' | 'end' | 'overload' | 'silence' | 'keep-alives' | 'for ever';

const event = (type: string, more: object = {}): string =>
  `event: ${type}\ndata: ${JSON.stringify({ type, ...more })}\n\n`;
const halves = (text: string): [string, string] => {
  const half = Math.ceil(text.length / 2);
  return [text.slice(0, half), text.slice(half)];
};

/** A block as it starts, and what is then added to it. */
function partsOf(block: Block): [Block, object[]] {
  if (block.type === 'tool_use') {
    const pieces = ['', ...halves(JSON.stringify(block['input']))];
    const deltas = pieces.map((partial_json) => ({ type: 'input_json_delta', partial_json }));
    return [{ ...block, input: {} }, deltas];
  }
  const { type, signature } = block;
  const deltas: object[] = halves(String(block[type])).map((text) => ({
    type: `${type}_delta`,
    [type]: text,
  }));
  if (signature !== undefined) deltas.push({ type: 'signature_delta', signature });
  return [{ ...block, [type]: '', ...(signature === undefined ? {} : { signature: '' }) }, deltas];
}

/** Sends `message` in parts. */
export function sendInParts(res: ServerResponse, message: WholeMessage, halfway?: Halfway): void {
  const { content, stop_reason, usage } = message;
  res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
  // The figure of the first part is not the answer's: Anthropic counts on.
  const begun = {
    ...message,
    content: [],
    stop_reason: null,
    usage: { ...usage, output_tokens: 2 },
  };
  const events = [event('message_start', { message: begun }), event('ping')];
  let middle = 0;
  content.forEach((block, index) => {
    const [content_block, deltas] = partsOf(block);
    events.push(event('content_block_start', { index, content_block }));
    for (const delta of deltas) events.push(event('content_block_delta', { index, delta }));
    middle = events.length - 1;
    events.push(event('content_block_stop', { index }));
  });
  const { output_tokens } = usage;
  const delta = { stop_reason, stop_sequence: null };
  events.push(event('message_delta', { delta, usage: { output_tokens } }), event('message_stop'));
  if (halfway === undefined) return void res.end(events.join(''));

  const [first, rest] = [events.slice(0, middle).join(''), events.slice(middle).join('')];
  if (halfway === 'end') return void res.end(first);
  if (halfway === 'overload') {
    const error = { type: 'overloaded_error', message: 'Overloaded' };
    return void res.end(first + event('error', { error }));
  }
  res.write(first);
  if (halfway === 'drop') setTimeout(() => res.destroy(), 50);
  if (halfway !== 'keep-alives' && halfway !== 'for ever') return;
  const more = { index: 0, delta: { type: 'thinking_delta', thinking: 'And then. ' } };
  const next = halfway === 'for ever' ? event('content_block_delta', more) : event('ping');
  let left = halfway === 'for ever' ? Infinity : 10;
  const every = setInterval(() => {
    if (left-- > 0) return void res.write(next);
    clearInterval(every);
    res.end(rest);
  }, 200);
  res.on('close', () => clearInterval(every));
}
