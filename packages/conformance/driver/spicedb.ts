// SpiceDB driver (CHECKLIST §5.3) — the independent third oracle, over SpiceDB's HTTP gateway via
// fetch (no gRPC SDK; consistent with the no-SDK OpenFGA driver and robust under Deno). Lives in
// conformance (honest-oracle boundary; no `@zanzibar-ts/core` import).
//
// Two pieces of real translation logic (matrix §3): (1) the model is lowered to a zed schema with the
// blended→split rule (`@/translate/ofga-to-spicedb.ts`); (2) `writeTuples` REMAPS a write aimed at a
// blended OpenFGA relation `<name>` to the synthetic storable `<name>_assigned`. Checks / listObjects
// use the canonical OpenFGA name (SpiceDB's permission). Expand is exposed `flattened` (the expand
// decision, matrix §5) — it is not structurally cross-compared.

import { match, P } from 'ts-pattern';
import type {
  CheckRequest,
  Driver,
  EngineResult,
  ExpandMode,
  ExpandRequest,
  ListObjectsRequest,
} from '#driver/types.ts';
import type { ExpandTree, Subject, SubjectString, Tuple } from '#ir/types.ts';
import type { OpenFgaJsonModel } from '#ir/openfga-model.ts';
import type { ErrorCategory } from '#normalize/errors.ts';
import { parseObject, parseSubject } from '#ir/subject.ts';
import { sortUnique } from '#normalize/order.ts';
import {
  assignedName,
  spiceRel,
  spiceType,
  translateToSpiceDb,
} from '#translate/ofga-to-spicedb.ts';

const SPICEDB_URL = 'http://localhost:8443';
const PRESHARED_KEY = 'zts-dev-key';

const FULLY_CONSISTENT = { fullyConsistent: true };

// SpiceDB has no per-case "store": schema + relationships are GLOBAL state, and a schema write fails
// if orphan relationships exist on a changed/removed definition. Isolation is therefore SELF-CLEANING
// and stateless: before each schema write we READ the live schema, discover its definitions, and
// delete their relationships. This is robust to any prior state (no cross-instance bookkeeping needed).
const DEFINITION_RE = /definition\s+(\S+)\s*\{/g;

class SpiceDbError extends Error {
  readonly category: ErrorCategory;
  constructor(category: ErrorCategory, message: string) {
    super(message);
    this.name = 'SpiceDbError';
    this.category = category;
  }
}

interface SpiceObject {
  readonly objectType: string;
  readonly objectId: string;
}
interface SpiceSubject {
  readonly object: SpiceObject;
  readonly optionalRelation?: string;
}

/** OpenFGA object string → SpiceDB object, mangling the type (ids are left as-is). */
function spiceObject(object: string): SpiceObject {
  const parsed = parseObject(object);
  if (!parsed.ok) throw new SpiceDbError('invalid_tuple', parsed.error);
  return { objectType: spiceType(parsed.value.type), objectId: parsed.value.id };
}

function spiceSubject(subject: SubjectString): SpiceSubject {
  const parsed = parseSubject(subject);
  if (!parsed.ok) throw new SpiceDbError('invalid_tuple', parsed.error);
  return match<Subject, SpiceSubject>(parsed.value)
    .with({ kind: 'direct' }, (s) => ({
      object: { objectType: spiceType(s.type), objectId: s.id },
    }))
    .with({ kind: 'userset' }, (s) => ({
      object: { objectType: spiceType(s.type), objectId: s.id },
      optionalRelation: spiceRel(s.relation),
    }))
    .with({ kind: 'wildcard' }, (s) => ({
      object: { objectType: spiceType(s.type), objectId: '*' },
    }))
    .exhaustive();
}

function categorize(reason: string, message: string): ErrorCategory {
  const text = `${reason} ${message}`.toLowerCase();
  return match(text)
    .with(
      P.when((t: string) => t.includes('unknown_relation') || t.includes('relation/permission')),
      (): ErrorCategory => 'relation_not_found',
    )
    .with(
      P.when((t: string) => t.includes('definition') && t.includes('not found')),
      (): ErrorCategory => 'type_not_found',
    )
    .with(
      P.when((t: string) => t.includes('relation')),
      (): ErrorCategory => 'relation_not_found',
    )
    .with(
      P.when((t: string) => t.includes('type')),
      (): ErrorCategory => 'type_not_found',
    )
    .otherwise((): ErrorCategory => 'internal');
}

function readErr(data: unknown): { reason: string; message: string } {
  const message = match(data)
    .with({ message: P.string }, (d) => d.message)
    .otherwise(() => '');
  const reason = match(data)
    .with({ details: P.array({ reason: P.string }) }, (d) => d.details[0]?.reason ?? '')
    .otherwise(() => '');
  return { reason, message };
}

export class SpiceDbDriver implements Driver {
  readonly name = 'spicedb';
  readonly expandMode: ExpandMode = 'flattened';
  readonly #apiUrl: string;
  #blended: ReadonlySet<string> = new Set();

  constructor(apiUrl: string = SPICEDB_URL) {
    this.#apiUrl = apiUrl;
  }

  async loadModel(model: OpenFgaJsonModel): Promise<void> {
    // Clean slate: clear every existing definition's relationships (orphans would block the write),
    // then install the new schema — the same fresh-state-per-case the OpenFGA driver gets per store.
    await this.#deleteAll();
    const { schema, blended } = translateToSpiceDb(model);
    await this.#post('/v1/schema/write', { schema });
    this.#blended = blended;
  }

  /** Model evolution (matrix §8.8): write the new schema WITHOUT clearing relationships, so tuples
   * persist. SpiceDB may REJECT a schema that orphans existing relationships (a removed type/relation) —
   * a by-design divergence (matrix §5); such cases are fenced from the SpiceDB leg by the runner. */
  async swapModel(model: OpenFgaJsonModel): Promise<void> {
    const { schema, blended } = translateToSpiceDb(model);
    await this.#post('/v1/schema/write', { schema });
    this.#blended = blended;
  }

  async writeTuples(tuples: readonly Tuple[]): Promise<void> {
    if (tuples.length === 0) return;
    // SpiceDB rejects a WriteRelationships that names the SAME relationship twice ("a relationship can
    // only be specified in an update once per overall request"), whereas OpenFGA / reference / ours treat
    // a write set idempotently. The generators legitimately emit duplicate tuples (idempotency is a valid
    // fuzz input), so dedup by the FINAL (remapped) relationship triple — a harness concern, not a
    // semantic divergence.
    const seen = new Set<string>();
    const updates: unknown[] = [];
    for (const t of tuples) {
      const parsed = parseObject(t.object);
      const rawType = parsed.ok ? parsed.value.type : '';
      // Remap (matrix §3): a write aimed at a blended relation lands on the synthetic `_assigned`
      // relation; otherwise the plain mangled relation. Blended keys are OpenFGA-named.
      const relation = this.#blended.has(`${rawType}#${t.relation}`)
        ? assignedName(t.relation)
        : spiceRel(t.relation);
      const resource = spiceObject(t.object);
      const subject = spiceSubject(t.user);
      const key = `${resource.objectType}:${resource.objectId}#${relation}@${subject.object.objectType}:${subject.object.objectId}#${
        subject.optionalRelation ?? ''
      }`;
      if (seen.has(key)) continue;
      seen.add(key);
      updates.push({
        operation: 'OPERATION_TOUCH', // idempotent upsert
        relationship: { resource, relation, subject },
      });
    }
    if (updates.length === 0) return;
    await this.#post('/v1/relationships/write', { updates });
  }

  check(request: CheckRequest): Promise<EngineResult<boolean>> {
    return this.#guard(async () => {
      const res = await this.#post('/v1/permissions/check', {
        consistency: FULLY_CONSISTENT,
        resource: spiceObject(request.object),
        permission: spiceRel(request.relation),
        subject: spiceSubject(request.user),
      });
      return match(res)
        .with({ permissionship: 'PERMISSIONSHIP_HAS_PERMISSION' }, () => true)
        .otherwise(() => false);
    });
  }

  listObjects(request: ListObjectsRequest): Promise<EngineResult<readonly string[]>> {
    return this.#guard(async () => {
      const lines = await this.#postStream('/v1/permissions/resources', {
        consistency: FULLY_CONSISTENT,
        resourceObjectType: spiceType(request.type),
        permission: spiceRel(request.relation),
        subject: spiceSubject(request.user),
      });
      const ids: string[] = [];
      for (const line of lines) {
        const id = match(line)
          .with({ result: { resourceObjectId: P.string } }, (l) => l.result.resourceObjectId)
          .otherwise(() => undefined);
        if (id !== undefined) ids.push(`${request.type}:${id}`);
      }
      return sortUnique(ids);
    });
  }

  /** Flattened expand (the expand decision, matrix §5): the resolved subject set via LookupSubjects. */
  expand(request: ExpandRequest): Promise<EngineResult<ExpandTree>> {
    return this.#guard(async () => {
      const lines = await this.#postStream('/v1/permissions/subjects', {
        consistency: FULLY_CONSISTENT,
        resource: spiceObject(request.object),
        permission: spiceRel(request.relation),
        subjectObjectType: spiceType('user'),
      });
      const users: string[] = [];
      for (const line of lines) {
        const id = match(line)
          .with(
            { result: { subject: { subjectObjectId: P.string } } },
            (l) => l.result.subject.subjectObjectId,
          )
          .otherwise(() => undefined);
        if (id !== undefined) users.push(`user:${id}`);
      }
      return { kind: 'leaf-users', users: sortUnique(users) };
    });
  }

  async reset(): Promise<void> {
    await this.#deleteAll();
    this.#blended = new Set();
  }

  /** Delete every relationship of every CURRENTLY-defined type (read from the live schema). */
  async #deleteAll(): Promise<void> {
    for (const type of await this.#liveTypes()) {
      await this.#post('/v1/relationships/delete', { relationshipFilter: { resourceType: type } });
    }
  }

  /** The (mangled) definition names in the live schema; empty if no schema has been written yet. */
  async #liveTypes(): Promise<readonly string[]> {
    const res = await fetch(`${this.#apiUrl}/v1/schema/read`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${PRESHARED_KEY}` },
      body: '{}',
    });
    if (!res.ok) {
      await res.body?.cancel(); // no schema defined yet — consume the body so it isn't leaked
      return [];
    }
    const data: unknown = await res.json().catch(() => ({}));
    const text = match(data)
      .with({ schemaText: P.string }, (d) => d.schemaText)
      .otherwise(() => '');
    return [...text.matchAll(DEFINITION_RE)].map((m) => m[1] ?? '').filter((n) => n.length > 0);
  }

  async #guard<T>(compute: () => Promise<T>): Promise<EngineResult<T>> {
    try {
      return { ok: true, value: await compute() };
    } catch (error) {
      if (error instanceof SpiceDbError) return { ok: false, error: error.category };
      throw error;
    }
  }

  async #post(path: string, body: unknown): Promise<unknown> {
    const res = await fetch(`${this.#apiUrl}${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${PRESHARED_KEY}`,
      },
      body: JSON.stringify(body),
    });
    const data: unknown = await res.json().catch(() => ({}));
    if (!res.ok) {
      const { reason, message } = readErr(data);
      throw new SpiceDbError(categorize(reason, message), message || `HTTP ${res.status}`);
    }
    return data;
  }

  /** Streaming endpoints (LookupResources / LookupSubjects): newline-delimited `{result|error}` JSON. */
  async #postStream(path: string, body: unknown): Promise<readonly unknown[]> {
    const res = await fetch(`${this.#apiUrl}${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${PRESHARED_KEY}`,
      },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    const lines = text
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    const parsed = lines.map((l): unknown => JSON.parse(l));
    for (const line of parsed) {
      const err = match(line)
        .with({ error: P.select() }, (e) => e)
        .with({ code: P.number, message: P.string }, (e) => e)
        .otherwise(() => undefined);
      if (err !== undefined) {
        const { reason, message } = readErr(err);
        throw new SpiceDbError(categorize(reason, message), message || 'stream error');
      }
    }
    if (!res.ok && parsed.length === 0) {
      throw new SpiceDbError('internal', `HTTP ${res.status}`);
    }
    return parsed;
  }
}
