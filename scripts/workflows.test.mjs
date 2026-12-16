import assert from "node:assert/strict";
import test from "node:test";
import { workflowViolations } from "./workflows.mjs";

test("rejects materialise invocations in automated regression workflows and shared scripts", () => {
  const hits = workflowViolations({
    "ci.yml": "on:\n  pull_request:\n  workflow_dispatch:\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: pnpm materialise:ios\n      - run: bash .github/workflows/run-ci.sh\n",
    "run-ci.sh": "#!/usr/bin/env bash\njourney-mesh materialise mesh.yaml\n"
  });
  assert.deepEqual(hits.map(({ file, line }) => `${file}:${line}`), ["ci.yml:8", "run-ci.sh:2"]);
});

test("permits explicit workflow_dispatch-only preparation workflows and their dedicated scripts", () => {
  const hits = workflowViolations({
    "prepare.yml": "on:\n  workflow_dispatch:\njobs:\n  prep:\n    runs-on: macos-latest\n    steps:\n      - run: pnpm --filter @journey-mesh/example-nextcloud-filesharing materialise\n      - run: bash .github/workflows/prepare.sh\n",
    "prepare.sh": "#!/usr/bin/env bash\njourney-mesh materialise mesh.yaml\n",
    "regression.yml": "on: [push]\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      # Do not run journey-mesh materialise here\n      - run: journey-mesh test mesh.yaml --materialisation baseline.yamlld\n"
  });
  assert.deepEqual(hits, []);
});

test("rejects a script called by both a regression workflow and a workflow_dispatch preparation workflow", () => {
  const hits = workflowViolations({
    "prepare.yml": "on: workflow_dispatch\njobs:\n  p:\n    steps:\n      - run: bash .github/workflows/shared.sh\n",
    "check.yml": "on:\n  schedule:\n    - cron: '0 0 * * *'\njobs:\n  c:\n    steps:\n      - run: bash .github/workflows/shared.sh\n",
    "shared.sh": "journey-mesh materialise mesh.yaml\n"
  });
  assert.deepEqual(hits.map(({ file, line }) => `${file}:${line}`), ["shared.sh:1"]);
});
