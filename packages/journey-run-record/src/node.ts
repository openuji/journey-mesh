import { access, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { JourneyArtifact, JourneyArtifactStore } from "@openuji/journey-plugin";
import { testRecordHref, validateHref } from "./paths.js";
import { loadSuiteRun, type RunReader } from "./read.js";
import { runRecordFormat, runRecordVersion, type EvidenceFile, type RunRecord, type SuiteRun } from "./types.js";

export * from "./index.js";

const inside = (root: string, path: string) => {
  const child = relative(root, path);
  return child !== "" && child !== ".." && !child.startsWith(`..${sep}`) && !isAbsolute(child);
};

const ignoreMissing = <T>(work: Promise<T>): Promise<T | undefined> =>
  work.catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });

async function assertNoSymlinksBelow(root: string, target: string): Promise<void> {
  const rel = relative(root, target);
  if (!rel) return;
  let current = root;
  for (const part of rel.split(sep)) {
    current = join(current, part);
    const info = await ignoreMissing(lstat(current));
    if (!info) return;
    if (info.isSymbolicLink()) throw new Error("Evidence path escapes its store (symlinks are not allowed)");
  }
}

export type SealableEvidenceStore = Readonly<{
  store: JourneyArtifactStore;
  /** Prevent any subsequent read or write from touching the filesystem. */
  seal(): void;
}>;

/**
 * Evidence files below `root/prefix`, registered with hrefs relative to `root` (the run directory),
 * with a `seal()` handle so workspace owners can reject detached late writes before publication
 * or workspace removal.
 */
export function sealableEvidenceStore(root: string, prefix = ""): SealableEvidenceStore {
  if (prefix !== "") validateHref(prefix);
  const base = resolve(root);
  const directory = resolve(base, prefix);
  if (directory !== base && !inside(base, directory)) throw new Error("Evidence store prefix must stay inside its root");
  const entries = new Map<string, JourneyArtifact>();
  let sealed = false;
  const assertOpen = () => { if (sealed) throw new Error("Evidence store is sealed"); };
  const href = (path: string) => relative(base, path).split(sep).join("/");
  const store: JourneyArtifactStore = {
    get files() { return Object.freeze([...entries.values()]); },
    async write({ name, data, contentType, scope, format }) {
      assertOpen();
      const path = resolve(directory, name);
      if (!inside(directory, path)) throw new Error("Evidence path must stay inside its store");
      validateHref(href(path));
      await assertNoSymlinksBelow(base, path);
      assertOpen();
      await mkdir(dirname(path), { recursive: true });
      assertOpen();
      await writeFile(path, data);
      const artifact: JourneyArtifact = Object.freeze({ name, href: href(path), contentType,
        ...(scope ? { scope: Object.freeze({ ...scope }) } : {}), ...(format ? { format } : {}) });
      entries.set(artifact.href, artifact);
      return artifact;
    },
    async read(artifact) {
      assertOpen();
      validateHref(artifact.href);
      const path = resolve(base, artifact.href);
      if (!inside(directory, path)) throw new Error("Evidence path must stay inside its store");
      await assertNoSymlinksBelow(base, path);
      assertOpen();
      return readFile(path);
    }
  };
  return Object.freeze({ store, seal() { sealed = true; } });
}

/**
 * Evidence files below `root/prefix`, registered with hrefs relative to `root` (the run directory).
 * Nothing is created until written, so validation never touches the output directory.
 */
export function fileEvidenceStore(root: string, prefix = ""): JourneyArtifactStore {
  return sealableEvidenceStore(root, prefix).store;
}

/** Read files of a run directory; references cannot escape it, including through symlinks. */
export function runReader(directory: string): RunReader {
  let root: Promise<string> | undefined;
  return async (href) => {
    validateHref(href);
    const base = await (root ??= realpath(directory));
    const source = await realpath(resolve(directory, href));
    if (!inside(base, source)) throw new Error("Reference escapes the run directory");
    return readFile(source);
  };
}

/** Accept a run directory or its `run.json`. */
export async function runDirectory(path: string): Promise<string> {
  const absolute = resolve(path);
  if ((await stat(absolute)).isDirectory()) return absolute;
  if (absolute.split(sep).pop() !== "run.json") throw new Error("Expected a run directory or its run.json");
  return dirname(absolute);
}

export async function readRunRecord(path: string): Promise<SuiteRun> {
  return loadSuiteRun(runReader(await runDirectory(path)));
}

const publicationMarkerFile = ".journey-mesh-publication.json";
const publicationMarker = JSON.stringify({ owner: "journey-mesh", kind: "publication", version: 1 });
const inPlaceEvidenceRoots = new Set(["tests", "services", "files", "diagnostics"]);

async function readJsonObject(path: string): Promise<Record<string, unknown> | undefined> {
  const raw = await ignoreMissing(readFile(path, "utf8"));
  if (!raw) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : undefined;
  } catch { return undefined; }
}

async function hasPublicationOwnership(target: string): Promise<boolean> {
  const marker = await readJsonObject(resolve(target, publicationMarkerFile));
  if (marker?.owner === "journey-mesh" && marker.kind === "publication" && marker.version === 1) return true;
  // Backward compatibility for run directories published before the dedicated ownership marker existed.
  const record = await readJsonObject(resolve(target, "run.json"));
  return record?.format === runRecordFormat;
}

const removeBestEffort = async (path: string, onError?: (error: unknown) => void): Promise<void> => {
  try {
    await rm(path, { recursive: true, force: true });
  } catch (error) {
    try { await onError?.(error); } catch { /* cleanup reporting must never mask the primary outcome */ }
  }
};

async function assertPublishableDirectory(target: string, options: Readonly<{ allowInPlaceEvidence?: boolean }> = {}): Promise<void> {
  for (const marker of ["package.json", ".git"]) {
    if (await access(resolve(target, marker)).then(() => true, () => false)) {
      throw new Error("Publication cannot replace a source workspace");
    }
  }
  const entries = await ignoreMissing(readdir(target));
  if (!entries || entries.length === 0) return;
  if (await hasPublicationOwnership(target)) return;
  if (options.allowInPlaceEvidence && entries.every((name) => inPlaceEvidenceRoots.has(name))) return;
  throw new Error("Publication cannot replace a non-empty directory that is not owned by Journey Mesh");
}

/**
 * Build `destination` in a sibling staging directory and replace it only after `build` succeeded.
 * A failed build leaves the existing destination untouched.
 */
export async function publishAtomically<T>(destination: string, sources: readonly string[], build: (staging: string) => Promise<T>, replaceSource = false): Promise<T> {
  const target = resolve(destination);
  for (const source of sources.map((item) => resolve(item))) {
    if ((!replaceSource && source === target) || inside(target, source)) throw new Error("Publication cannot replace a directory that contains its source");
  }
  await assertPublishableDirectory(target, { allowInPlaceEvidence: replaceSource });
  await mkdir(dirname(target), { recursive: true });
  const staging = await mkdtemp(join(dirname(target), ".journey-staging-"));
  const backup = `${staging}.previous`;
  let moved = false;
  let committed = false;
  try {
    const result = await build(staging);
    await writeFile(resolve(staging, publicationMarkerFile), publicationMarker);
    try { await rename(target, backup); moved = true; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    try { await rename(staging, target); committed = true; }
    catch (error) { if (moved) await rename(backup, target); throw error; }
    if (moved) await removeBestEffort(backup);
    return result;
  } catch (error) {
    if (!committed) await removeBestEffort(staging);
    throw error;
  }
}

/** Copy registered files between run directories. Unregistered files are never published. */
export async function copyEvidence(files: readonly EvidenceFile[], source: string, target: string): Promise<void> {
  const read = runReader(source);
  for (const file of files) {
    validateHref(file.href);
    const path = resolve(target, file.href);
    if (!inside(resolve(target), path)) throw new Error("Reference escapes the run directory");
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, await read(file.href));
  }
}

async function writeJson(directory: string, href: string, value: unknown): Promise<void> {
  validateHref(href);
  const path = resolve(directory, href);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(value));
}

/** Write the records into `target` next to copies of the registered evidence in `source`. `run.json` is written last. */
export async function writeRunFiles(target: string, run: SuiteRun, source: string): Promise<void> {
  await copyEvidence([...run.files, ...run.tests.flatMap((test) => test.files)], source, target);
  for (const test of run.tests) await writeJson(target, testRecordHref(test.id), test);
  const { tests, ...summary } = run;
  const record: RunRecord = { format: runRecordFormat, version: runRecordVersion, ...summary,
    tests: tests.map((test) => ({ id: test.id, ok: test.ok, href: testRecordHref(test.id) })) };
  await writeJson(target, "run.json", record);
}

export type RunWorkspace = Readonly<{
  directory: string;
  /** Create a store scoped below the workspace; automatically sealed before publication and cleanup. */
  evidenceStore(prefix?: string): JourneyArtifactStore;
}>;

export type PublishRunOptions = Readonly<{
  /** Called if removing the temporary workspace fails; never masks a primary failure or post-commit result. */
  onCleanupError?: (error: unknown) => void;
}>;

/**
 * Run `produce` against a private sibling workspace, seal all workspace evidence stores once
 * `produce` settles, publish the resulting run record and registered evidence into `outputDir`,
 * and remove the workspace in `finally`.
 *
 * Isolates live writes so pre-publication failures leave an existing `outputDir` untouched and
 * detached callbacks cannot write or recreate the workspace after sealing. Because replacement
 * uses two directory renames, it is not crash-atomic across the swap or safe for concurrent publishers.
 */
export async function publishRun(
  outputDir: string,
  produce: (workDir: string, workspace: RunWorkspace) => Promise<SuiteRun>,
  options: PublishRunOptions = {}
): Promise<SuiteRun> {
  const target = resolve(outputDir);
  await assertPublishableDirectory(target);
  await mkdir(dirname(target), { recursive: true });
  const workDir = await mkdtemp(join(dirname(target), ".journey-work-"));
  const stores: SealableEvidenceStore[] = [];
  const sealAll = () => { for (const item of stores) item.seal(); };
  const workspace: RunWorkspace = Object.freeze({
    directory: workDir,
    evidenceStore(prefix = "") {
      const created = sealableEvidenceStore(workDir, prefix);
      stores.push(created);
      return created.store;
    }
  });
  try {
    const run = await produce(workDir, workspace);
    sealAll();
    await publishAtomically(target, [workDir], (staging) => writeRunFiles(staging, run, workDir), false);
    return run;
  } finally {
    sealAll();
    await removeBestEffort(workDir, options.onCleanupError);
  }
}

/**
 * Publish a finished run: its records and every registered evidence file already written below
 * `outputDir`. Unregistered and stale files, including derived reports, are removed.
 */
export async function writeRunRecord(outputDir: string, run: SuiteRun): Promise<void> {
  const target = resolve(outputDir);
  await mkdir(target, { recursive: true });
  await publishAtomically(target, [target], (staging) => writeRunFiles(staging, run, target), true);
}
