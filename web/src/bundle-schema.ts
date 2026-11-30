// Browser parity with the Rust bundle schema contract: integer 1 is the
// permanent legacy spelling and stable major-one release semver remains
// compatible. Pre-release schemas are not covered by the additive-field
// commitment.
export function compatibleBundleSchemaVersion(schemaVersion: unknown): boolean {
  if (schemaVersion === 1) return true;
  if (typeof schemaVersion !== 'string') return false;
  const [core, build, ...extra] = schemaVersion.split('+');
  if (extra.length || core.includes('-')) return false;
  if (build !== undefined) {
    const validBuild = build.length > 0 && build.split('.').every(part => /^[0-9A-Za-z-]+$/.test(part));
    if (!validBuild) return false;
  }
  const parts = core.split('.');
  if (parts.length !== 3) return false;
  if (!parts.every(part => /^(0|[1-9][0-9]*)$/.test(part))) return false;
  return Number(parts[0]) === 1;
}
