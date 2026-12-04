import { runOwnedProcess } from "@openuji/journey-plugin/node";
import { lstat, mkdir, mkdtemp, realpath, rename, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { serviceBinding, type BindingService } from "@openuji/journey-plugin";

export type Command = (command: string, args: readonly string[], cwd: string, signal?: AbortSignal) => Promise<string>;
export const execute: Command = (command, args, cwd, signal) => runOwnedProcess(command, args, { cwd, signal, stdoutOnly: true });
export type GitOptions = Readonly<{ repository: string; directory: string; sha?: string; pullRequest?: number }>;
export function validateGitSource(options: GitOptions): void {
  const url = new URL(options.repository);
  if (url.protocol !== "https:" || url.username || url.password) throw new Error("repository must be an HTTPS URL without credentials");
  if ((options.sha === undefined) === (options.pullRequest === undefined)) throw new Error("Choose exactly one of sha or pullRequest");
  if (options.sha !== undefined && !/^[a-f0-9]{40}$/.test(options.sha)) throw new Error("sha must be an exact commit");
  if (options.pullRequest !== undefined && (!Number.isSafeInteger(options.pullRequest) || options.pullRequest < 1)) throw new Error("pullRequest must be a positive integer");
}
async function exists(path: string): Promise<boolean> {
  try { await lstat(path); return true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return false; throw error; }
}

type Git = (directory: string, ...args: string[]) => Promise<string>;

async function resolveRevision(options: GitOptions, root: string, git: Git): Promise<string> {
  if (options.sha) return options.sha;
  const ref = `refs/pull/${options.pullRequest}/head`;
  const result = await git(root, "ls-remote", "--exit-code", "--refs", options.repository, ref);
  const [sha, name] = result.trim().split(/\s+/);
  if (!sha || !/^[a-f0-9]{40}$/.test(sha) || name !== ref) throw new Error(`Cannot resolve ${ref} to a commit`);
  return sha;
}

async function verifyCheckout(directory: string, repository: string, sha: string, git: Git): Promise<void> {
  if (await git(directory, "rev-parse", "--show-toplevel") !== await realpath(directory)) throw new Error("Invalid source checkout directory");
  if (await git(directory, "config", "--get", "remote.origin.url") !== repository) throw new Error("Checkout origin does not match repository");
  if (await git(directory, "rev-parse", "HEAD") !== sha) throw new Error("Source SHA mismatch");
  if (await git(directory, "--no-optional-locks", "status", "--porcelain", "--untracked-files=all", "--ignored", "--ignore-submodules=none")) {
    throw new Error("Refusing to use a modified source checkout");
  }
  if (/^[-+U]/m.test(await git(directory, "submodule", "status", "--recursive"))) throw new Error("Source submodules do not match the pinned commit");
}

/** Publish a complete checkout by rename. Concurrent producers can only reuse the verified winner. */
async function publishRevision(root: string, directory: string, repository: string, sha: string, git: Git): Promise<void> {
  const staging = await mkdtemp(join(root, ".checkout-"));
  try {
    await git(staging, "init", "--quiet");
    await git(staging, "remote", "add", "origin", repository);
    await git(staging, "fetch", "--depth", "1", "origin", sha);
    await git(staging, "checkout", "--detach", "FETCH_HEAD");
    await git(staging, "submodule", "update", "--init", "--recursive", "--depth", "1");
    await verifyCheckout(staging, repository, sha, git);
    try { await rename(staging, directory); }
    catch (error) {
      if (!["EEXIST", "ENOTEMPTY"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
      await verifyCheckout(directory, repository, sha, git);
    }
  } finally { await rm(staging, { recursive: true, force: true }); }
}

export function gitSource(options: GitOptions, run: Command = execute): BindingService {
  options = structuredClone(options);
  validateGitSource(options);
  return {
    name: "git-source",
    async resolve({ signal }) {
      const git: Git = (directory, ...args) => run("git", args, directory, signal);
      const root = join(options.directory, createHash("sha256").update(options.repository).digest("hex"));
      await mkdir(root, { recursive: true });
      const sourceSha = await resolveRevision(options, root, git);
      const directory = join(root, sourceSha);
      if (await exists(directory)) await verifyCheckout(directory, options.repository, sourceSha, git);
      else await publishRevision(root, directory, options.repository, sourceSha, git);
      const identity = { repository: options.repository, sourceSha, ...(options.pullRequest === undefined ? {} : { pullRequest: options.pullRequest }) };
      return serviceBinding({ source: { directory, identity }, identity }, identity);
    }
  };
}
