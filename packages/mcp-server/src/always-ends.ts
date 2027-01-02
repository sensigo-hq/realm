// always-ends.ts — so that `realm-mcp` ends (the `realm` programs have their own copy, packages/cli/src/lib).
//
// A Node before 26.15.1 can stay for ever in process.exit() while V8 compiles in the background
// (nodejs/node#64274; the fix is nodejs/node#66171, first in 26.15.1). So each program switches off
// the two compilers that do it, which Node 22 has off already.
//
// It is the program's first import, because a statement below the imports runs only after every
// module has loaded, and it imports nothing of Realm. No library reaches it: a program that uses
// Realm's packages keeps its own settings. It goes when the lowest Node we support has the fix.
import { setFlagsFromString } from 'node:v8';

const [major = 0, minor = 0, patch = 0] = process.versions.node.split('.').map((n) => parseInt(n));
const fixed = major > 26 || (major === 26 && (minor > 15 || (minor === 15 && patch >= 1)));
if (!fixed) {
  setFlagsFromString('--no-maglev');
  setFlagsFromString('--no-concurrent-sparkplug');
}
