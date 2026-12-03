import { lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { JourneyArtifact, JourneyArtifactStore } from "@openuji/journey-plugin";
import { validateHref } from "./paths.js";

const inside = (root: string, path: string) => {
  const child = relative(root, path);
  return child !== "" && child !== ".." && !child.startsWith(`..${sep}`) && !isAbsolute(child);
};

async function assertNoSymlinksBelow(root: string, target: string): Promise<void> {
  let current = root;
  for (const part of relative(root, target).split(sep)) {
    current = join(current, part);
    const info = await lstat(current).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    if (!info) return;
    if (info.isSymbolicLink()) throw new Error("Evidence path escapes its store (symlinks are not allowed)");
  }
}

export type SealableEvidenceStore = Readonly<{
  store: JourneyArtifactStore;
  /** Immediately close admission, then drain accepted I/O. Failed content writes reject sealing.
   * Repeated calls return the same promise; rejection is observed even if shutdown initiates it without awaiting.
   */
  seal(): Promise<void>;
}>;

/** Evidence below root/prefix, with run-relative hrefs and an owned asynchronous sealing barrier. */
export function sealableEvidenceStore(root: string, prefix = ""): SealableEvidenceStore {
  if (prefix !== "") validateHref(prefix);
  const base = resolve(root);
  const directory = resolve(base, prefix);
  if (directory !== base && !inside(base, directory)) throw new Error("Evidence store prefix must stay inside its root");
  const entries = new Map<string, JourneyArtifact>();
  const pending = new Set<Promise<unknown>>();
  const failures: Error[] = [];
  let sealed = false;
  let draining: Promise<void> | undefined;
  const href = (path: string) => relative(base, path).split(sep).join("/");

  function accept<T>(work: () => Promise<T>): Promise<T> {
    if (sealed) {
      const rejected = Promise.reject<T>(new Error("Evidence store is sealed"));
      void rejected.catch(() => {});
      return rejected;
    }
    const task = work();
    pending.add(task);
    void task.then(() => pending.delete(task), () => pending.delete(task));
    return task;
  }

  async function write(input: Parameters<JourneyArtifactStore["write"]>[0]): Promise<JourneyArtifact> {
    const { name, data, contentType, scope, format } = input;
    const path = resolve(directory, name);
    if (!inside(directory, path)) throw new Error("Evidence path must stay inside its store");
    validateHref(href(path));
    await assertNoSymlinksBelow(base, path);
    await mkdir(dirname(path), { recursive: true });
    try { await writeFile(path, data); }
    catch (error) {
      failures.push(new Error(`Evidence content write failed: ${href(path)}`, { cause: error }));
      throw error;
    }
    const artifact: JourneyArtifact = Object.freeze({ name, href: href(path), contentType,
      ...(scope ? { scope: Object.freeze({ ...scope }) } : {}), ...(format ? { format } : {}) });
    entries.set(artifact.href, artifact);
    return artifact;
  }

  async function read(artifact: Pick<JourneyArtifact, "href">): Promise<Uint8Array> {
    validateHref(artifact.href);
    const path = resolve(base, artifact.href);
    if (!inside(directory, path)) throw new Error("Evidence path must stay inside its store");
    await assertNoSymlinksBelow(base, path);
    return readFile(path);
  }

  const store: JourneyArtifactStore = {
    get files() { return Object.freeze([...entries.values()]); },
    write(input) { return accept(() => write(input)); },
    read(artifact) { return accept(() => read(artifact)); }
  };
  return Object.freeze({ store, seal() {
    sealed = true;
    draining ??= Promise.allSettled([...pending]).then(() => {
      if (failures.length) throw new AggregateError(failures, failures.map((error) => error.message).join("; "));
    });
    void draining.catch(() => {});
    return draining;
  } });
}

/** Nothing is created until written, so validation never touches the output directory. */
export function fileEvidenceStore(root: string, prefix = ""): JourneyArtifactStore {
  return sealableEvidenceStore(root, prefix).store;
}
