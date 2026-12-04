import { characterizeExecutor, type Platform } from "./characterization/executor.js";
import { normalized } from "./characterization/normalize.js";
import { characterizePlugin } from "./characterization/plugin.js";
import { characterizeQueries } from "./characterization/queries.js";
import { characterizeServer } from "./characterization/server.js";

/** Everything the Appium package does for one platform that the Android/iOS consolidation must keep, as its JSON record. */
export async function characterize(platform: Platform): Promise<unknown> {
  return normalized({
    executor: await characterizeExecutor(platform),
    queries: characterizeQueries(platform),
    plugin: await characterizePlugin(platform),
    server: await characterizeServer(platform)
  }, []);
}
