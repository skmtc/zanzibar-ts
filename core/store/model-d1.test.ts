// D1ModelStore passes the model-storage contract UNCHANGED (CHECKLIST §12.3) — same payoff as the tuple store:
// the contract is pinned once, both impls satisfy it. Backed by the node:sqlite shim so it runs offline. Plus a
// `D1ModelStore ≡ MemoryModelStore` differential over random put/read HISTORIES: the two impls (in-memory array
// vs SQLite TEXT round-trip) must be observationally identical — same ids, same get/latest/list — so the
// Worker's behaviour is invariant under the swap.

import { assertEquals } from '@std/assert';
import fc from 'fast-check';
import type { OpenFgaJsonModel } from '@zts/model/openfga-model';
import { runModelStoreContract } from '@/store/model-contract.ts';
import { MemoryModelStore } from '@/store/model-memory.ts';
import { D1ModelStore } from '@/store/model-d1.ts';
import { makeSqliteD1 } from '@/store/d1-sqlite.ts';

runModelStoreContract('D1ModelStore', () => new D1ModelStore(makeSqliteD1()));

// A small pool of distinct valid models — put order is what versioning must preserve, so the payload only has
// to vary observably (the relation name carries through the TEXT round-trip).
const model = (relation: string): OpenFgaJsonModel => ({
  schema_version: '1.1',
  type_definitions: [
    { type: 'user' },
    {
      type: 'document',
      relations: { [relation]: { this: {} } },
      metadata: { relations: { [relation]: { directly_related_user_types: [{ type: 'user' }] } } },
    },
  ],
});

const RELATIONS = ['viewer', 'editor', 'owner', 'member'] as const;

Deno.test('D1ModelStore ≡ MemoryModelStore over random put histories', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(fc.constantFrom(...RELATIONS), { minLength: 1, maxLength: 12 }),
      async (relations) => {
        const mem = new MemoryModelStore();
        const d1 = new D1ModelStore(makeSqliteD1());
        const ids: string[] = [];

        for (const r of relations) {
          const m = model(r);
          const memId = await mem.put(m);
          const d1Id = await d1.put(m);
          assertEquals(
            d1Id,
            memId,
            'both stores assign the same version id for the same put order',
          );
          ids.push(memId);

          // latest + list agree after every put
          assertEquals(await d1.latest(), await mem.latest());
          assertEquals(await d1.list(), await mem.list());
        }
        // every stored version is retrievable and identical across the two impls
        for (const id of ids) {
          assertEquals(await d1.get(id), await mem.get(id));
        }
      },
    ),
    { numRuns: 50 },
  );
});
