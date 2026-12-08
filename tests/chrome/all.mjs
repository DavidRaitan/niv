#!/usr/bin/env node
// npm run test:chrome: every real-Chrome check, one after another, with
// made-up samples only. Exit 0 only when all of them pass.
//
//   1. open.mjs on tests/chrome/samples/made-up-book.md (the file reader is ready)
//   2. library.mjs (the library folder)
//   3. highlights.mjs (highlights and memory)
//   4. stream.mjs (following an AI answer that is still being written)
//   5. handoff.mjs (the GitHub copy hands its notes to the Store copy)
//
// Uses Google Chrome from the usual place for this computer, or CHROME=/path
// (CI sets it to Chrome for Testing). Extra arguments go to every check,
// e.g. --timeout 90000.
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const extra = process.argv.slice(2);
const checks = [
  ["open", [join(here, "open.mjs"), join(here, "samples", "made-up-book.md")]],
  ["library", [join(here, "library.mjs")]],
  ["highlights", [join(here, "highlights.mjs")]],
  ["stream", [join(here, "stream.mjs")]],
  ["handoff", [join(here, "handoff.mjs")]]
];

const run = args => new Promise(done => {
  const child = spawn(process.execPath, [...args, ...extra], { stdio: "inherit" });
  child.on("exit", (code, signal) => done(code ?? (signal ? 1 : 0)));
  child.on("error", error => { console.error(error.message); done(1); });
});

const failed = [];
for (const [name, args] of checks) {
  console.log(`--- ${name}`);
  const started = Date.now();
  const code = await run(args);
  console.log(`--- ${name}: ${code === 0 ? "pass" : `FAIL (exit ${code})`} in ${((Date.now() - started) / 1000).toFixed(1)} s`);
  if (code !== 0) failed.push(name);
}
console.log(failed.length ? `Failed: ${failed.join(", ")}` : `All ${checks.length} Chrome checks passed.`);
process.exit(failed.length ? 1 : 0);
