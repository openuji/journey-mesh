import assert from "node:assert/strict";
import test from "node:test";
import { contract, sourceIdentityContract } from "../src/index.js";
import { OwnedProcessError, runOwnedProcess } from "../src/node.js";

test("contract() accepts id-only compatibility contracts and optional parse() validators", () => {
  assert.throws(() => contract(""), /nonempty string/);
  assert.throws(() => contract("   "), /nonempty string/);
  assert.throws(() => contract("bad/v1", "not-a-fn" as never), /parse must be a function/);

  const idOnly = contract<{ value: string }>("id-only/v1");
  assert.equal(idOnly.id, "id-only/v1");
  assert.equal(idOnly.parse, undefined);

  const parsed = contract<string>("parsed/v1", (value) => {
    if (typeof value !== "string" || !value) throw new Error("expected nonempty string");
    return value;
  });
  assert.equal(parsed.parse?.("ok"), "ok");
  assert.throws(() => parsed.parse?.(42), /expected nonempty string/);
});

test("sourceIdentityContract validates public source identities", () => {
  const validIdentity = {
    repository: "https://example.test/org/repo.git",
    sourceSha: "a".repeat(40),
    pullRequest: 12,
    version: "1.2.3"
  };
  assert.deepEqual(sourceIdentityContract.parse?.(validIdentity), validIdentity);
  assert.throws(() => sourceIdentityContract.parse?.({ ...validIdentity, repository: "http://insecure.test/repo" }), /repository/);
  assert.throws(() => sourceIdentityContract.parse?.({ ...validIdentity, sourceSha: "short" }), /sourceSha/);
  assert.throws(() => sourceIdentityContract.parse?.({ ...validIdentity, extra: true }), /Unknown option/);
});

test("runOwnedProcess throws OwnedProcessError with concise message and private output", async () => {
  let caught: unknown;
  try {
    await runOwnedProcess(process.execPath, [
      "-e",
      "console.error('SECRET_TOKEN=super-secret-value'); process.exit(7);"
    ]);
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof OwnedProcessError);
  assert.equal(caught.exitCode, 7);
  assert.equal(caught.message, `${process.execPath} exited with 7`);
  assert.equal(caught.message.includes("super-secret-value"), false);
  assert.match(caught.output, /SECRET_TOKEN=super-secret-value/);
});
