// prepublishOnly guard — publishing is CI-ONLY (the release workflow, via npm trusted publishing).
// A local `pnpm publish` refuses here, before npm even talks to the registry; `--dry-run` (the
// publish:dry packaging gate) is allowed anywhere. The registry enforces the same boundary
// independently (per-package "Require two-factor authentication and disallow tokens" + trusted
// publisher) — this guard exists so the failure is instant, local, and explains itself.
if (process.env.npm_config_dry_run === 'true' || process.env.GITHUB_ACTIONS === 'true') {
  process.exit(0);
}
console.error('✗ publishing is CI-only — releases ship from the release workflow:');
console.error('    bump the version, land it on main (or `gh workflow run release`).');
console.error('  `pnpm publish --dry-run` is allowed locally; see CONTRIBUTING "Releasing".');
process.exit(1);
