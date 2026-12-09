#!/usr/bin/env node
import { existsSync } from "node:fs";
const src = new URL("../src/runtime/cli.ts", import.meta.url);
if (existsSync(src)) {
  const { register } = await import("tsx/esm/api");
  register();
  const { main } = await import(src.href);
  process.exitCode = await main(process.argv.slice(2));
} else {
  const { main } = await import("../dist/runtime/cli.js");
  process.exitCode = await main(process.argv.slice(2));
}
