// models-there.ts — test support: a `realm agent` or `realm listen` that a test starts at a vendor's own
// address asks the vendor about its models first. With this in the child's environment the answer is
// given inside the child, "there is such a model", and nothing leaves the machine. Any other request goes
// where it went.
const ANSWERS = `const ask = globalThis.fetch;
globalThis.fetch = (url, init) => {
  const id = /^https:\\/\\/api\\.(?:anthropic|openai)\\.com\\/v1\\/models\\/(.+)$/.exec(String(url))?.[1];
  return id === undefined ? ask(url, init) : Promise.resolve(Response.json({ id: decodeURIComponent(id) }));
};`;

export const MODELS_THERE = {
  NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(ANSWERS)}`,
};
