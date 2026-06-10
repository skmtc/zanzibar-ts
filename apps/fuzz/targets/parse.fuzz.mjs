// §9.20 — coverage-guided fuzzing of the tuple/subject PARSERS. These consume UNTRUSTED strings (the
// object/relation/subject refs every API caller supplies), so their contract is to return a Result
// (`{ok}|{ok:false,error}`) for ANY string and NEVER throw — a thrown exception is a robustness bug (a
// malformed request could crash a request handler). libFuzzer mutates the byte buffer into arbitrary
// (incl. multi-byte / control-char) strings, far past the hand-authored §8.7 unicode/long-id cases.
import { FuzzedDataProvider } from '@jazzer.js/core';
import { parseObjectRef, parseSubject, parseTuple } from '../engine.mjs';

function assertResult(r, who) {
  if (typeof r !== 'object' || r === null || !('ok' in r)) {
    throw new Error(`${who} returned a non-Result for the input`);
  }
}

export function fuzz(data) {
  const fdp = new FuzzedDataProvider(data);
  // Split the buffer so the parsers also see structured `a#b@c`-ish strings, not just one blob.
  const s = fdp.consumeString(fdp.consumeIntegralInRange(0, 256));
  assertResult(parseSubject(s), 'parseSubject');
  assertResult(parseObjectRef(s), 'parseObjectRef');
  assertResult(parseTuple(s), 'parseTuple');
}
