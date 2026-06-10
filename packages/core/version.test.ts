// The exported VERSION constant is a JSR-era survivor: with no package.json on that registry, the
// version shipped as code. On npm it now exists in TWO places — this gate pins them together so a
// release bump can't ship a stale constant (SECURITY.md tells reporters to cite `VERSION`).
import { readFileSync } from 'node:fs';
import { test } from 'vitest';
import { assert, assertEquals } from '@zanzibar-ts/testkit';
import { VERSION } from '#version.ts';

test('VERSION constant matches package.json (the published version)', () => {
  const pkg: unknown = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
  assert(typeof pkg === 'object' && pkg !== null && 'version' in pkg, 'package.json has a version');
  assertEquals<unknown>(pkg.version, VERSION);
});
