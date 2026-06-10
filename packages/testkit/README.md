# `@zanzibar-ts/testkit`

The four [`@std/assert`](https://jsr.io/@std/assert)-style assertion functions, implemented over
Node's `node:assert/strict`: `assertEquals`, `assert` (a narrowing truthiness assertion),
`assertThrows`, and `assertRejects`. **Zero dependencies**, runner-agnostic (vitest, node:test,
anything that runs a function), fully typed.

It exists because the [zanzibar-ts](https://github.com/skmtc/zanzibar-ts) test suites were written
in the `@std/assert` vocabulary, and `node:assert/strict` turned out to be signature-compatible —
this package pins that mapping. Use it if you like `assertEquals(actual, expected)` over matcher
chains, or are porting Deno-flavored tests to Node.

```ts
import { deepStrictEqual } from 'node:assert/strict';
import { assert, assertEquals, assertRejects, assertThrows } from '@zanzibar-ts/testkit';

// deep structural equality:
assertEquals({ ok: true, value: [1, 2] }, { ok: true, value: [1, 2] });

// truthiness that NARROWS — after the assert, `maybe` is typed `string`:
const maybe: string | undefined = ['a'].at(0);
assert(maybe !== undefined, 'expected a value');
assertEquals(maybe.toUpperCase(), 'A');

// throws/rejects: assert the class, optionally a message substring, and get the error back typed:
const err = assertThrows(
  () => {
    throw new RangeError('depth 300 exceeds the cap');
  },
  RangeError,
  'exceeds the cap',
);
assertEquals(err instanceof RangeError, true);

await assertRejects(() => Promise.reject(new Error('boom')), Error, 'boom');

// it IS node:assert underneath — same failure type (AssertionError), same semantics:
assertEquals(deepStrictEqual.name, 'deepStrictEqual');
```

## License

MIT
