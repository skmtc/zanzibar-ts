// Script: bake the C1–C8 fixtures' goldens from live OpenFGA into common-core.golden.json.
// Run with the oracle up:
//   deno run --allow-net --allow-env --allow-write conformance/golden/bake-common-core.ts
// Commit the resulting JSON; the offline replay test then checks the reference against it.

import { writeFile } from 'node:fs/promises';
import { commonCoreFixtures } from '#fixtures/common-core.ts';
import { OpenFgaDriver } from '#driver/openfga.ts';
import { bakeGoldens } from '#golden/bake.ts';
import { ENGINE_VERSIONS } from '#golden/versions.ts';

const suite = { tests: commonCoreFixtures.map((f) => f.case) };
const baked = await bakeGoldens(suite, new OpenFgaDriver(), {
  openfga: ENGINE_VERSIONS.openfga,
  syntaxTransformer: ENGINE_VERSIONS.syntaxTransformer,
});

const path = new URL('./common-core.golden.json', import.meta.url);
await writeFile(path, `${JSON.stringify(baked, null, 2)}\n`);
console.log(`baked ${baked.suite.tests.length} cases from ${baked.source} ${baked.stamp.openfga}`);
