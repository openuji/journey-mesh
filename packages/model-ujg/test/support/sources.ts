// The binding's sources and what each of them imports, in every form TypeScript has: values, types, re-exports,
// dynamic imports and `import("…")` types.
import { readdir, readFile } from "node:fs/promises";
import { posix } from "node:path";
import ts from "typescript";

const packageRoot = new URL("../../", import.meta.url);

/** Source text by path below the folder it was read from, such as `graph/model.ts` below `src/`. */
export type Sources = ReadonlyMap<string, string>;

/** The sources below `folder` of this package: `src/`, or the package itself to follow tests into the sources. */
export async function readSources(folder = "src/"): Promise<Sources> {
  const root = new URL(folder, packageRoot);
  const names = (await readdir(root, { recursive: true })).filter((name) => name.endsWith(".ts") && !/(^|\/)(node_modules|dist)\//.test(name)).sort();
  return new Map(await Promise.all(names.map(async (name) => [name, await readFile(new URL(name, root), "utf8")] as const)));
}

/** What a source imports directly: other sources by path, packages by specifier. */
export const importsOf = (sources: Sources, file: string): string[] =>
  ts.preProcessFile(sources.get(file)!, true, true).importedFiles.map(({ fileName }) =>
    fileName.startsWith(".") ? posix.join(posix.dirname(file), fileName).replace(/\.js$/, ".ts") : fileName);

/** Every source and package that `file` depends on, directly or not, each with the import chain that leads there. */
export function reach(sources: Sources, file: string): ReadonlyMap<string, string> {
  const chains = new Map<string, string>();
  const pending: (readonly [string, string])[] = [[file, file]];
  for (const [from, chain] of pending) {
    if (!sources.has(from)) continue;
    for (const target of importsOf(sources, from)) if (target !== file && !chains.has(target)) {
      chains.set(target, `${chain} -> ${target}`);
      pending.push([target, `${chain} -> ${target}`]);
    }
  }
  return chains;
}
