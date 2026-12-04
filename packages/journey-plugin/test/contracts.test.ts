import assert from "node:assert/strict";
import test from "node:test";
import {
  arrayOf,
  assertContract,
  contract,
  httpUrlString,
  interfaceContract,
  nonemptyString,
  oneOf,
  plainObject,
  recordOf,
  safeInteger,
  serviceLifecycle,
  sourceCheckoutContract,
  sourceIdentityContract
} from "../src/index.js";
import { OwnedProcessError, runOwnedProcess } from "../src/node.js";

test("contract() and assertContract() fail closed without a nonempty id and parse function", () => {
  assert.throws(() => contract("", (v) => v), /nonempty string/);
  assert.throws(() => contract("   ", (v) => v), /nonempty string/);
  assert.throws(() => contract("valid/v1", undefined as never), /parse function/);
  assert.throws(() => assertContract({ id: "phantom-only" }, "plugin.output"), /nonempty id and parse\(\) function/);
  assert.throws(() => assertContract(null, "plugin.output"), /nonempty id and parse\(\) function/);

  const valid = contract("valid/v1", (value) => nonemptyString(value, "valid"));
  assert.equal(assertContract(valid, "plugin.output"), valid);
  assert.equal(valid.parse("ok"), "ok");
  assert.throws(() => valid.parse(42), /nonempty string/);
});

test("built-in data contracts validate exact fields and reject malformed payloads", () => {
  const validIdentity = {
    repository: "https://example.test/org/repo.git",
    sourceSha: "a".repeat(40),
    pullRequest: 12,
    version: "1.2.3"
  };
  assert.deepEqual(sourceIdentityContract.parse(validIdentity), validIdentity);
  assert.throws(() => sourceIdentityContract.parse({ ...validIdentity, repository: "http://insecure.test/repo" }), /repository/);
  assert.throws(() => sourceIdentityContract.parse({ ...validIdentity, sourceSha: "short" }), /sourceSha/);
  assert.throws(() => sourceIdentityContract.parse({ ...validIdentity, extra: true }), /unknown property/);

  const validCheckout = { directory: "/runtime/src", identity: validIdentity };
  assert.deepEqual(sourceCheckoutContract.parse(validCheckout), validCheckout);
  assert.throws(() => sourceCheckoutContract.parse({ directory: "", identity: validIdentity }), /directory/);

  assert.deepEqual(serviceLifecycle.parse({ phase: "ready" }), { phase: "ready" });
  assert.throws(() => serviceLifecycle.parse({ phase: "unknown" }), /must be one of/);
});

test("decoder helpers validate primitives, collections, URLs, and runtime capability interfaces", () => {
  assert.throws(() => plainObject([], "x"), /plain object/);
  assert.throws(() => plainObject(new Date(), "x"), /plain object/);
  assert.equal(safeInteger(5, "n", 1), 5);
  assert.throws(() => safeInteger(0, "n", 1), /at least 1/);
  assert.throws(() => safeInteger(1.5, "n"), /safe integer/);
  assert.equal(httpUrlString("https://example.test/api", "u"), "https://example.test/api");
  assert.throws(() => httpUrlString("file:///etc/passwd", "u"), /HTTP\(S\) URL/);
  assert.equal(oneOf(["a", "b"] as const, "mode")("a"), "a");
  assert.throws(() => oneOf(["a", "b"] as const, "mode")("c"), /must be one of/);
  assert.deepEqual(arrayOf(nonemptyString, "items")(["x"]), ["x"]);
  assert.deepEqual(recordOf(nonemptyString, "map")({ a: "1", b: undefined }), { a: "1" });

  const parseClient = interfaceContract<{ name: string; run(): void; opt?(): void }>("Client", {
    requiredStrings: ["name"],
    requiredMethods: ["run"],
    optionalMethods: ["opt"]
  });
  const good = { name: "demo", run() {} };
  assert.equal(parseClient(good), good);
  assert.throws(() => parseClient({ name: "demo" }), /Client\.run must be a function/);
  assert.throws(() => parseClient({ name: "demo", run() {}, opt: "bad" }), /Client\.opt must be a function/);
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
