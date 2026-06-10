// Script: bake the C9–C11 (TTU) fixtures' goldens from live OpenFGA into ttu.golden.json.
// Run with the oracle up:
//   deno run --allow-net --allow-env --allow-write conformance/golden/bake-ttu.ts
// Commit the resulting JSON; the offline replay test then grounds the reference + ours in OpenFGA's
// own TTU answers (no Docker on the fast lane).

import { writeFile } from 'node:fs/promises';
import { ttuFixtures } from '#fixtures/ttu.ts';
import { OpenFgaDriver } from '#driver/openfga.ts';
import { bakeGoldens } from '#golden/bake.ts';
import { ENGINE_VERSIONS } from '#golden/versions.ts';

const suite = { tests: ttuFixtures.map((f) => f.case) };
const baked = await bakeGoldens(suite, new OpenFgaDriver(), {
  openfga: ENGINE_VERSIONS.openfga,
  syntaxTransformer: ENGINE_VERSIONS.syntaxTransformer,
});

const path = new URL('./ttu.golden.json', import.meta.url);
await writeFile(path, `${JSON.stringify(baked, null, 2)}\n`);
console.log(`baked ${baked.suite.tests.length} cases from ${baked.source} ${baked.stamp.openfga}`);
