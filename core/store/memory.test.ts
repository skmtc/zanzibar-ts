import { MemoryStore } from '@/store/memory.ts';
import { runStoreContract } from '@/store/contract.ts';

runStoreContract('MemoryStore', () => new MemoryStore());
