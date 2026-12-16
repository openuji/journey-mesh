import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { stringify } from "yaml";
import { linearJourney } from "./linear-journey.js";

const packages = fileURLToPath(new URL("../../../", import.meta.url));
const region = (name: string) => ({ role: "region", name }), button = (name: string) => ({ role: "button", name });
/** One path on which each button leads on. */
export const itemsSource = (...names: readonly string[]) => JSON.stringify(linearJourney(["Start", ...names.map((name) => `After ${name}`)].map(region), names.map(button)));

export type Json = Record<string, any>;

const configuration = (): Json => ({
  kind: "suite", model: { use: join(packages, "model-ujg/src/plugin.ts") },
  modalitySelectors: {
    keyboard: { use: join(packages, "modality-selectors/src/plugin.ts"), options: { preset: "keyboard-only", fallbackModalities: ["observability:pointer"] } },
    pointer: { use: join(packages, "modality-selectors/src/plugin.ts"), options: { preset: "default" } }
  },
  services: { shop: { use: "./service.mjs", options: { structure: { theme: "plain" }, content: "items.txt", port: 8080, password: "${SHOP_PASSWORD:-first}", sourceSha: "abc" } } },
  executors: { web: { use: "./executor.mjs", options: { page: "page.txt" }, client: { use: "./client.mjs", options: { structure: { start: "/" } } } } },
  tests: { buy: {
    materialisation: "./generated/buy.yaml", services: ["shop"], environment: { use: "./environment.mjs", options: { structure: { account: "member" } } },
    journeys: [{ id: "item", source: "./item.json", select: "urn:scenario:linear", executor: "web" }, { id: "order", source: "./order.json", select: "urn:scenario:linear", executor: "web" }],
    inputModes: [{ id: "keyboard", journeys: { item: "keyboard", order: "keyboard" } }, { id: "pointer", journeys: { item: "pointer", order: "pointer" } }]
  } }
});

/** A suite that can be materialised without a browser. `change` applies to every configuration, `configure` to the next ones only. */
export async function materialisableProject(change: (config: Json) => void = () => {}) {
  const directory = await mkdtemp(join(tmpdir(), "materialise-"));
  const config = join(directory, "mesh.yaml"), path = (name: string) => join(directory, name);
  const write = (name: string, content: string) => writeFile(path(name), content);
  const configure = (next: (config: Json) => void) => { const raw = configuration(); change(raw); next(raw); return write("mesh.yaml", stringify(raw)); };
  const plugins = { executor: "executor", native: "preparedOnly", client: "client", environment: "environment", service: "service", silent: "silentService" };
  for (const [name, exported] of Object.entries(plugins)) {
    await write(`${name}.mjs`, `export { ${exported} as journeyMeshPlugin } from ${JSON.stringify(new URL("../fixtures/materialising.mjs", import.meta.url).href)};`);
  }
  await write("item.json", itemsSource("Open", "Add"));
  await write("order.json", itemsSource("Pay"));
  await write("items.txt", "apple");
  await write("page.txt", "first");
  await configure(() => {});
  return {
    directory, config, path, write, configure,
    generated: async () => (await readdir(path("generated")).catch(() => [])).map((name) => name.replace(/[0-9a-f]{64}/, "<digest>")).sort(),
    /** What the components did since the last call. */
    async events() {
      const lines = (await readFile(path("events"), "utf8").catch(() => "")).split("\n").filter(Boolean);
      await rm(path("events"), { force: true });
      return lines;
    }
  };
}
