// in-turns.ts — long work on the disk, written once as a generator that stops after each part: a command
// does it in one go, and a program that is open does it in turns and answers others in between.

/** Work that stops after each part. */
export type InParts<T> = Generator<void, T, void>;

/** Does `work` in one go. */
export function inOneGo<T>(work: InParts<T>): T {
  for (;;) {
    const part = work.next();
    if (part.done === true) return part.value;
  }
}

/** Does `work`, and lets others go first after each 20 ms of it. */
export async function inTurns<T>(work: InParts<T>): Promise<T> {
  let since = performance.now();
  for (;;) {
    const part = work.next();
    if (part.done === true) return part.value;
    if (performance.now() - since < 20) continue;
    await new Promise(setImmediate);
    since = performance.now();
  }
}
