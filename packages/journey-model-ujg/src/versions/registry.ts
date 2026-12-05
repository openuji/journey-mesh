import { invalid, UjgCompileError, type UjgVersionCompiler } from "../document.js";

const frozenContext = /^https:\/\/ujg\.specs\.openuji\.org\/tr\/([^/]+)\/ns\/[^/?#]+\.jsonld$/;
const editorsDraftContext = /^https:\/\/ujg\.specs\.openuji\.org\/ed\/ns\/[^/?#]+\.jsonld$/;

/** The specification version a context URL belongs to: a frozen release, or the editor's draft (`ed`). */
function versionOf(url: string): string {
  if (editorsDraftContext.test(url)) return "ed";
  const match = frozenContext.exec(url);
  if (!match) throw new UjgCompileError("unsupported-version", `Not a supported frozen UJG context: ${url}`);
  return match[1];
}

/** Only an editor's-draft document may add an inline context; its version parser decides what that may hold. */
function rejectInlineContexts(contexts: readonly unknown[]): void {
  const urls = contexts.filter((entry): entry is string => typeof entry === "string");
  if (urls.length === contexts.length || (urls.length && urls.every((url) => editorsDraftContext.test(url)))) return;
  throw new UjgCompileError("unsupported-feature", "Inline contexts, aliases, and scoped context overrides are not supported");
}

/** An immutable registry: adding a version never changes another version's implementation. */
export function compilerRegistry(compilers: readonly UjgVersionCompiler[]) {
  const versions = new Map(compilers.map((compiler) => [compiler.version, compiler]));
  if (versions.size !== compilers.length) throw new Error("Duplicate UJG compiler version");
  return Object.freeze({
    select(value: unknown): UjgVersionCompiler {
      if (!value || typeof value !== "object" || Array.isArray(value)) invalid("UJG document must be an object");
      const context = (value as Record<string, unknown>)["@context"];
      const contexts = typeof context === "string" ? [context] : context;
      if (!Array.isArray(contexts) || !contexts.length) invalid("UJG document must declare frozen @context URLs");
      rejectInlineContexts(contexts);
      const urls = contexts.filter((entry): entry is string => typeof entry === "string");
      const declared = new Set(urls.map(versionOf));
      if (declared.size !== 1) throw new UjgCompileError("unsupported-version", `Mixed UJG versions: ${[...declared].join(", ")}`);
      const version = [...declared][0];
      const compiler = versions.get(version);
      // The editor's draft is reached only through its own context path, never through a frozen-release path.
      const draft = urls.every((url) => editorsDraftContext.test(url));
      if (!compiler || (version === "ed") !== draft) throw new UjgCompileError("unsupported-version", `No UJG compiler for ${version}`);
      return compiler;
    }
  });
}
