import assert from "node:assert/strict";
import test from "node:test";
import { journeyMeshPlugin as webClientPlugin } from "../src/web/plugin.js";
import { journeyMeshPlugin as androidClientPlugin } from "../src/android/plugin.js";
import { journeyMeshPlugin as iosClientPlugin } from "../src/ios/plugin.js";
import { journeyMeshPlugin as sharingEnvPlugin } from "../src/environments/federated-sharing/plugin.js";
import { journeyMeshPlugin as stackPlugin } from "../src/services/stack/plugin.js";

const context = {
  operations: [],
  resolvePath: (path: string) => `/workspace/${path}`
} as never;

test("Nextcloud client structureInputs fingerprint routes, strip host/port from deep-links, and exclude secrets", async () => {
  const base = {
    touchpoints: { a: { baseURL: "http://host-a:18081" } },
    users: { alice: { username: "alice", password: "super-secret-password" } },
    entries: { files: "/apps/files/" },
    transitionValues: { t1: { source: "user.username" } }
  };
  const webA = webClientPlugin.structureInputs!(await webClientPlugin.parse(base, context));
  const webB = webClientPlugin.structureInputs!(await webClientPlugin.parse({
    ...base,
    touchpoints: { a: { baseURL: "http://host-b:28081" } },
    users: { alice: { username: "alice", password: "different-secret-password" } }
  }, context));
  assert.deepEqual(webA, webB, "host, port and credentials never invalidate client materialisations");
  assert.doesNotMatch(JSON.stringify(webA), /super-secret|host-a|18081/);

  const webChanged = webClientPlugin.structureInputs!(await webClientPlugin.parse({
    ...base, entries: { files: "/apps/dashboard/" }
  }, context));
  assert.notDeepEqual(webA, webChanged, "structural entry route changes invalidate");

  const androidA = androidClientPlugin.structureInputs!(await androidClientPlugin.parse({
    ...base, entries: { app: "application", files: { kind: "deep-link", route: "https://192.168.1.10:18084/app/openFiles" } }
  }, context));
  const androidB = androidClientPlugin.structureInputs!(await androidClientPlugin.parse({
    ...base, entries: { app: "application", files: { kind: "deep-link", route: "https://10.0.0.2:29084/app/openFiles" } }
  }, context));
  assert.deepEqual(androidA, androidB, "HTTP/HTTPS deep-link host and port overrides preserve structureInputs");
  assert.doesNotMatch(JSON.stringify(androidA), /192\.168\.1\.10|18084|super-secret/);

  const iosA = iosClientPlugin.structureInputs!(await iosClientPlugin.parse({
    ...base, entries: { app: "application", files: { kind: "deep-link", route: "nextcloud://openFiles" } }
  }, context));
  const iosChanged = iosClientPlugin.structureInputs!(await iosClientPlugin.parse({
    ...base, entries: { app: "application", files: { kind: "deep-link", route: "nextcloud://openActivity" } }
  }, context));
  assert.notDeepEqual(iosA, iosChanged);
});

test("Nextcloud environment and stack structureInputs ignore version/image/ports/secrets while tracking fixture structure", async () => {
  const envBase = {
    sharerTouchpoint: { baseURL: "http://127.0.0.1:18081" },
    recipientTouchpoint: { baseURL: "http://127.0.0.1:18082" },
    sharerUser: { username: "alice", password: "alice-secret-password" },
    recipientUser: { username: "bob", password: "bob-secret-password" },
    fixturePath: "fixtures/report.pdf",
    fixtureFileName: "report.pdf",
    effectIds: { shareCreated: "urn:e:1", shareAccepted: "urn:e:2" }
  };
  const env1 = sharingEnvPlugin.structureInputs!(await sharingEnvPlugin.parse(envBase, context));
  const env2 = sharingEnvPlugin.structureInputs!(await sharingEnvPlugin.parse({
    ...envBase,
    sharerTouchpoint: { baseURL: "http://192.0.2.1:28081" },
    sharerUser: { username: "alice", password: "rotated-password" },
    timeoutMs: 99_000
  }, context));
  assert.deepEqual(env1, env2);
  assert.doesNotMatch(JSON.stringify(env1), /secret|127\.0\.0\.1|18081/);

  const envChanged = sharingEnvPlugin.structureInputs!(await sharingEnvPlugin.parse({
    ...envBase, fixtureFileName: "other.pdf"
  }, context));
  assert.notDeepEqual(env1, envChanged, "fixture file name affects observed rows and invalidates");

  const stackBase = {
    project: "proj-a",
    composeFiles: ["compose.yaml"],
    directory: ".runtime/a",
    image: "nextcloud:34.0.2-apache@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    expectedVersion: "34.0.2",
    environment: { POSTGRES_PASSWORD: "db-secret-password" },
    services: { alice: { baseURL: "http://127.0.0.1:18081", username: "alice", password: "alice-password" } },
    enabledApps: ["federation", "files_sharing"]
  };
  const stack1 = stackPlugin.structureInputs!(await stackPlugin.parse(stackBase, context));
  const stack2 = stackPlugin.structureInputs!(await stackPlugin.parse({
    ...stackBase,
    project: "proj-b",
    image: "nextcloud:34.0.3-apache@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    expectedVersion: "34.0.3",
    environment: { POSTGRES_PASSWORD: "other-db-secret-password" }
  }, context));
  assert.deepEqual(stack1, stack2, "application image/version changes remain testable with the same materialisation");
  assert.doesNotMatch(JSON.stringify(stack1), /secret|password|34\.0\.2|aaaa|proj-a/);

  const stackChanged = stackPlugin.structureInputs!(await stackPlugin.parse({
    ...stackBase, enabledApps: ["federation", "files_sharing", "calendar"]
  }, context));
  assert.notDeepEqual(stack1, stackChanged, "enabled apps affect UI structure and invalidate");
});
