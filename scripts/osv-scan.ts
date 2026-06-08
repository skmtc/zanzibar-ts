// §9.16 — supply-chain vulnerability scan (docs/08 §4.8, blind spot B9). OSV-Scanner ships no extractor for
// Deno lockfiles (deno.lock v5), so this parses the lockfile directly and queries OSV.dev — the SAME
// vulnerability database OSV-Scanner uses — for every resolved npm dependency (direct + transitive). It needs
// only network access, so it runs anywhere Deno + the internet are available (the `security.yml` CI lane).
// Exit 1 on any known vulnerability ⇒ a vulnerable dependency fails the build.
//
// Scope: the npm graph (the real third-party surface — @openfga/sdk, axios, ajv, antlr4, fast-check, …). The
// three jsr deps are first-party Deno std (`@std/*`); OSV has no JSR ecosystem, so they are reported as
// out-of-scope rather than silently skipped. An accepted/triaged advisory can be allow-listed in IGNORE.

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

/** Split a deno.lock npm key (`name@version`, e.g. `@openfga/sdk@0.9.0`) at the LAST `@`. */
function parseKey(key: string): NpmPkg {
  const at = key.lastIndexOf('@');
  return { name: key.slice(0, at), version: key.slice(at + 1) };
}

function npmPackages(lock: unknown): NpmPkg[] {
  const npm = field(lock, 'npm');
  if (typeof npm !== 'object' || npm === null) return [];
  return Object.keys(npm).map(parseKey).filter((p) => p.name.length > 0 && p.version.length > 0);
}

function jsrCount(lock: unknown): number {
  const jsr = field(lock, 'jsr');
  return typeof jsr === 'object' && jsr !== null ? Object.keys(jsr).length : 0;
}

async function queryOsv(pkg: NpmPkg): Promise<Vuln[]> {
  const res = await fetch(OSV_QUERY, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ package: { name: pkg.name, ecosystem: 'npm' }, version: pkg.version }),
  });
  if (!res.ok) {
    throw new Error(`OSV query failed for ${pkg.name}@${pkg.version}: HTTP ${res.status}`);
  }
  const vulns = field(await res.json(), 'vulns');
  if (!Array.isArray(vulns)) return [];
  return vulns
    .map((v): Vuln => ({ id: str(field(v, 'id')), summary: str(field(v, 'summary')) }))
    .filter((v) => v.id.length > 0 && !IGNORE.has(v.id));
}

const lockPath = new URL('../deno.lock', import.meta.url);
const lock: unknown = JSON.parse(await Deno.readTextFile(lockPath));
const pkgs = npmPackages(lock);

console.log(
  `Scanning ${pkgs.length} npm dependencies against OSV.dev (${
    jsrCount(lock)
  } jsr deps out of scope)…`,
);

const findings = await Promise.all(
  pkgs.map(async (pkg) => ({ pkg, vulns: await queryOsv(pkg) })),
);
const vulnerable = findings.filter((f) => f.vulns.length > 0);

if (vulnerable.length === 0) {
  console.log(`✓ no known vulnerabilities in ${pkgs.length} npm dependencies (OSV.dev)`);
  Deno.exit(0);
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
Deno.exit(1);
