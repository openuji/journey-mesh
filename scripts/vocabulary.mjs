/** Executions use input modes; only model InputModalityProfiles and Android deviceProfile use “profile”. */
const migrationLiterals = {
  "packages/journey-host/src/config/schema.ts": ['"profiles"'],
  "packages/journey-host/src/plugins/loader.ts": ['"profile"'],
  "packages/journey-toolkit-android/src/sdk.ts": ['"profile"', '"android target `profile` was renamed to `deviceProfile`"']
};

/** Inspect source, including comments and CSS, without exempting entire migration files. */
export function vocabularyViolations(source, file) {
  let checked = source;
  for (const literal of migrationLiterals[file] ?? []) checked = checked.replaceAll(literal, " ".repeat(literal.length));
  return [...checked.matchAll(/\b[\w$]*(?:profile|variant)[\w$]*\b/gi)]
    .filter(([token]) => /profile|variant/i.test(token
      .replace(/(?:[Ii]nputModalityProfile|[Dd]eviceProfile)s?/g, "").replace(/invariants?/gi, "")))
    .map((match) => ({ line: source.slice(0, match.index).split("\n").length, token: match[0] }));
}
