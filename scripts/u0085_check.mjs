#!/usr/bin/env node
// Harness for the U+0085 read-back mismatch (steward finding, 2026-12-17):
// Python str.strip() strips U+0085 (NEL) as whitespace, JavaScript
// String.trim() does not, so a joke submitted with a leading U+0085 was
// stored on-chain without it while the frontend lookup key still carried
// it — the read-back scan never matched and a successful submission was
// misreported as a consensus failure.
//
// This script bundles frontend/src/lib/genlayer.ts with esbuild (the
// module needs import.meta.env defined for config.ts) and checks the
// actual shipped code:
//   (a) a joke text with a leading U+0085 normalizes to the stripped text
//   (b) the read-back identity predicate matches a stored (stripped)
//       record against a submitted (U+0085-led) text
//   (c) a genuine UNDETERMINED finalization still reports consensus failure
//   (d) a successful finalization with no record after polling reports
//       the new READBACK_TIMEOUT error, not consensus failure
// Usage: node scripts/u0085_check.mjs   (exit 0 = all pass)
import { build } from '/home/hatch/workspace/jokes-launchpad/frontend/node_modules/esbuild/lib/main.js'
import { pathToFileURL } from 'node:url'
import fs from 'node:fs'

const OUT = '/tmp/u0085-genlayer.bundle.mjs'
await build({
  entryPoints: ['/home/hatch/workspace/jokes-launchpad/frontend/src/lib/genlayer.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile: OUT,
  logLevel: 'silent',
  define: {
    'import.meta.env.VITE_CHAIN_ID': '"61999"',
    'import.meta.env.VITE_CONTRACT_ADDRESS':
      '"0x78D8245F7Ae6449717533BA974a1b50BCcB370B8"',
  },
})

const lib = await import(pathToFileURL(OUT).href)

let failures = 0
function check(name, cond, extra = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${extra}`}`)
  if (!cond) failures++
}

// (a) U+0085 normalization — and proof the old JS trim() was the bug.
check(
  '(a) stripPythonWhitespace strips a leading U+0085',
  lib.stripPythonWhitespace('\u0085Hello joke') === 'Hello joke',
)
check(
  '(a) stripPythonWhitespace strips trailing U+0085 and U+00A0',
  lib.stripPythonWhitespace('Hello joke\u0085\u00a0') === 'Hello joke',
)
check(
  '(a) stripPythonWhitespace strips U+2003 / U+2028 like Python',
  lib.stripPythonWhitespace('\u2003Hello\u2028') === 'Hello',
)
check(
  '(a) normalizeJokeText matches the Python strip',
  lib.normalizeJokeText('\u0085Hello joke') === 'Hello joke',
)
check(
  '(a) plain JS trim() leaves the U+0085 in place (the original bug)',
  '\u0085Hello joke'.trim() !== 'Hello joke',
)
check(
  '(a) normalization changes nothing else (case, inner spaces kept)',
  lib.normalizeJokeText('\u0085Hello   World!') === 'Hello   World!',
)

// (b) Read-back identity: stored record is Python-stripped, submitted
// text carries a leading U+0085 — the scan must match it, not time out.
const stored = {
  id: 42,
  text: 'Hello joke',
  name: 'Test Name',
  symbol: 'TST',
  submitter: '0x9480bb0Dc7aAe5b13B239132105083481eE94f8C',
}
check(
  '(b) matchesSubmittedJoke matches U+0085-led submit to stripped record',
  lib.matchesSubmittedJoke(
    stored,
    '\u0085Hello joke',
    'Test Name',
    'TST',
    '0x9480bb0dc7aae5b13b239132105083481ee94f8c',
  ),
)
check(
  '(b) matchesSubmittedJoke rejects a different submitter',
  !lib.matchesSubmittedJoke(
    stored,
    '\u0085Hello joke',
    'Test Name',
    'TST',
    '0xca784a21cd131c46b2029315fee32183d75b6ba8',
  ),
)
check(
  '(b) matchesSubmittedJoke rejects different text',
  !lib.matchesSubmittedJoke(
    stored,
    '\u0085Other joke',
    'Test Name',
    'TST',
    '0x9480bb0dc7aae5b13b239132105083481ee94f8c',
  ),
)

// (c) Genuine consensus failure is still a consensus failure.
const consensusErr = new Error(
  'CONSENSUS_FAILED: validators could not reach consensus on this transaction (0x' +
    'a'.repeat(64) +
    '). No state changed on-chain and nothing was charged beyond the submit fee.',
)
check('(c) UNDETERMINED error is a consensus failure', lib.isConsensusFailure(consensusErr))
check('(c) UNDETERMINED error is NOT a read-back timeout', !lib.isReadbackTimeout(consensusErr))
check(
  '(c) humanizeError still says the joke was not saved',
  lib.humanizeError(consensusErr).includes('was not saved'),
)

// (d) Successful finalization, no record after polling: read-back timeout.
const timeoutErr = new Error(
  'READBACK_TIMEOUT: the submit transaction finalized (0x' +
    'b'.repeat(64) +
    ') but the joke could not be confirmed on the board after polling. It may already be saved — check the board before submitting again.',
)
check('(d) poll-timeout error is a read-back timeout', lib.isReadbackTimeout(timeoutErr))
check('(d) poll-timeout error is NOT a consensus failure', !lib.isConsensusFailure(timeoutErr))
check(
  '(d) humanizeError says it may already be saved, not "was not saved"',
  lib.humanizeError(timeoutErr).includes('may already be saved') &&
    !lib.humanizeError(timeoutErr).includes('was not saved'),
)

fs.unlinkSync(OUT)
console.log(failures === 0 ? 'ALL U+0085 CHECKS PASSED' : `${failures} CHECK(S) FAILED`)
process.exit(failures === 0 ? 0 : 1)
