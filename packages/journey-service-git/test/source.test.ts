import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { execute, gitSource, validateGitSource } from "../src/index.js";
import { journeyMeshPlugin } from "../src/plugin.js";
const repository = "https://example.test/repo.git";

test("concurrent pins and a moving PR publish stable checkouts inside the configured directory", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "git-revisions-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const origin = join(root, "origin");
  await mkdir(origin);
  const git = (...args: string[]) => execute("git", args, origin);
  await git("init");
  async function commit(contents: string) {
    await writeFile(join(origin, "source.txt"), contents);
    await git("add", "source.txt");
    await git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "commit", "-m", contents);
    return git("rev-parse", "HEAD");
  }
  const a = await commit("first");
  const b = await commit("second");
  const directory = join(root, "cache");
  await mkdir(directory);
  await execute("git", ["init"], directory);
  const run: typeof execute = (command, args, cwd, signal) =>
    execute(command, ["-c", `url.file://${origin}.insteadOf=${repository}`, ...args], cwd, signal);
  const pin = async (ref: { sha: string } | { pullRequest: number }) => {
    const binding = await gitSource({ repository, directory, ...ref }, run).resolve({});
    return binding.outputs.source as { directory: string; identity: { sourceSha: string } };
  };
  await git("update-ref", "refs/pull/42/head", a);
  const [first, second, concurrent] = await Promise.all([pin({ pullRequest: 42 }), pin({ sha: b }), pin({ sha: a })]);
  assert.equal(first.directory, concurrent.directory);
  assert.notEqual(first.directory, second.directory);
  await git("update-ref", "refs/pull/42/head", b);
  const moved = await pin({ pullRequest: 42 });
  assert.equal(moved.directory, second.directory);
  for (const [source, sha, contents] of [[first, a, "first"], [moved, b, "second"]] as const) {
    assert.ok(source.directory.startsWith(directory + sep));
    assert.equal(source.identity.sourceSha, sha);
    assert.equal(await execute("git", ["rev-parse", "HEAD"], source.directory), sha);
    assert.equal(await readFile(join(source.directory, "source.txt"), "utf8"), contents);
  }
  await assert.rejects(pin({ sha: "0".repeat(40) }));
  assert.deepEqual((await readdir(join(first.directory, ".."))).sort(), [a, b].sort());
  await writeFile(join(first.directory, "source.txt"), "modified");
  await assert.rejects(pin({ sha: a }), /modified source checkout/);
  assert.equal(await readFile(join(first.directory, "source.txt"), "utf8"), "modified");
});
test("source validation requires an exact SHA or positive PR and forbids credential URLs", () => {
  const options = { repository: "https://example.test/repo.git", directory: "/tmp/test" };
  assert.throws(() => validateGitSource(options), /exactly one/);
  assert.throws(() => validateGitSource({ ...options, sha: "main" }), /exact commit/);
  assert.throws(() => validateGitSource({ ...options, pullRequest: 1, sha: "a".repeat(40) }), /exactly one/);
  assert.throws(() => validateGitSource({ ...options, repository: "https://secret@example.test/repo.git", pullRequest: 1 }), /without credentials/);
  assert.throws(() => journeyMeshPlugin.parse({ ...options, pullRequest: true }, { resolvePath: (path: string) => path } as never), /positive integer/);
});
