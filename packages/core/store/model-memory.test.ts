// MemoryModelStore passes the parameterized model-storage contract (CHECKLIST §12.1) — the same point as the
// tuple-store contract: the D1 impl (§12.3) must pass this UNCHANGED. Plus an id-ordering check that the
// zero-padded sequence ids sort lexicographically in creation order (what `list` newest-first relies on).

import { test } from 'vitest';
import { assertEquals } from '@zanzibar-ts/testkit';
import { runModelStoreContract } from '#store/model-contract.ts';
import { MemoryModelStore } from '#store/model-memory.ts';
import { formatModelId } from '#store/model-types.ts';

runModelStoreContract('MemoryModelStore', () => new MemoryModelStore());

test('formatModelId: zero-padded ids sort lexicographically in creation order', () => {
  const ids = [1, 2, 10, 100].map(formatModelId);
  assertEquals([...ids].sort(), ids, 'lexicographic order must equal numeric (creation) order');
  assertEquals(formatModelId(1), '000000000001');
});
