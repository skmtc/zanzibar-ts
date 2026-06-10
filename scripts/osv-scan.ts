// §9.16 — supply-chain vulnerability scan (docs/08 §4.8, blind spot B9). Parses `pnpm-lock.yaml`
// directly and queries OSV.dev — the same vulnerability database OSV-Scanner uses — for every resolved
// npm dependency (direct + transitive). It needs only network access (the `security.yml` CI lane).
// Exit 1 on any known vulnerability ⇒ a vulnerable dependency fails the build.
//
// Workspace-internal packages (`@zanzibar-ts/*`) never appear under `packages:` (they live under `importers:`),
// so the scan covers exactly the third-party npm surface. An accepted/triaged advisory can be
// allow-listed in IGNORE.

import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

const OSV_QUERY = 'https://api.osv.dev/v1/query';

/** Advisory IDs deliberately accepted (triaged not-applicable). Keep each with a one-line justification. */
const IGNORE: ReadonlySet<string> = new Set([
  // (none yet)
]);

interface NpmPkg {
  readonly name: string;
  readonly version: string;
}
interface Vuln {
  readonly id: string;
  readonly summary: string;
}

function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined;
}
const str = (value: unknown): string => (typeof value === 'string' ? value : '');

/** Split a pnpm-lock `packages:` key (`name@version`, e.g. `@openfga/sdk@0.9.6` or
 * `pkg@1.0.0(peer@2.0.0)`) at the LAST `@` before any peer-suffix parenthetical. */
function parseKey(key: string): NpmPkg {
  const base = key.split('(', 2)[0] ?? key;
  const at = base.lastIndexOf('@');
  return { name: base.slice(0, at), version: base.slice(at + 1) };
}

function npmPackages(lock: unknown): NpmPkg[] {
  const packages = field(lock, 'packages');
  if (typeof packages !== 'object' || packages === null) return [];
  const seen = new Set<string>();
  const out: NpmPkg[] = [];
  for (const key of Object.keys(packages)) {
    const pkg = parseKey(key);
    if (pkg.name.length === 0 || pkg.version.length === 0) continue;
    const id = `${pkg.name}@${pkg.version}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(pkg);
  }
  return out;
}

/** One POST with retries — api.osv.dev occasionally times out from CI runners (observed
 * ETIMEDOUT 2026-06-10); a transient network blip must not fail the security lane. Retries are
 * for transport errors and 5xx/429 only — a clean 4xx is a real error and throws immediately. */
async function postWithRetry(body: string, attempts = 3): Promise<Response> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const res = await fetch(OSV_QUERY, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      });
      if (res.ok || (res.status < 500 && res.status !== 429)) return res;
      lastError = new Error(`HTTP ${res.status}`);
    } catch (e) {
      lastError = e;
    }
    if (attempt < attempts) await new Promise((r) => setTimeout(r, 1000 * 2 ** (attempt - 1)));
  }
  throw lastError;
}

async function queryOsv(pkg: NpmPkg): Promise<Vuln[]> {
  const res = await postWithRetry(
    JSON.stringify({ package: { name: pkg.name, ecosystem: 'npm' }, version: pkg.version }),
  );
  if (!res.ok) {
    throw new Error(`OSV query failed for ${pkg.name}@${pkg.version}: HTTP ${res.status}`);
  }
  const vulns = field(await res.json(), 'vulns');
  if (!Array.isArray(vulns)) return [];
  return vulns
    .map((v): Vuln => ({ id: str(field(v, 'id')), summary: str(field(v, 'summary')) }))
    .filter((v) => v.id.length > 0 && !IGNORE.has(v.id));
}

const lockPath = new URL('../pnpm-lock.yaml', import.meta.url);
const lock: unknown = parse(readFileSync(lockPath, 'utf8'));
const pkgs = npmPackages(lock);

console.log(`Scanning ${pkgs.length} npm dependencies against OSV.dev…`);

const findings = await Promise.all(pkgs.map(async (pkg) => ({ pkg, vulns: await queryOsv(pkg) })));
const vulnerable = findings.filter((f) => f.vulns.length > 0);

if (vulnerable.length === 0) {
  console.log(`✓ no known vulnerabilities in ${pkgs.length} npm dependencies (OSV.dev)`);
  process.exit(0);
}

console.error(`✗ ${vulnerable.length} vulnerable dependency(ies):`);
for (const { pkg, vulns } of vulnerable) {
  for (const v of vulns) {
    console.error(`  ${pkg.name}@${pkg.version}  ${v.id}  ${v.summary}`);
  }
}
console.error(
  '\nFix: bump the dependency, or (if triaged not-applicable) add the advisory ID to IGNORE.',
);
process.exit(1);
