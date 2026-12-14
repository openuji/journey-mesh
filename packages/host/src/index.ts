/**
 * The Journey Mesh host: load a suite configuration, load its plugins, compile and assemble
 * each test, execute them sequentially with journey-runner, and write one run record.
 * It knows nothing about reports: those are derived from the run record by the reporting layer.
 */
export { loadSuiteConfig, interpolate, JourneyConfigError } from "./config/load.js";
export type { Environment, LoadedSuiteConfig } from "./config/load.js";
export type {
  ExecutorConfig, ComponentConfig, EnvFileConfig, JourneyItemConfig, InputModeConfig, ModelConfig, ModelExtensionConfig, ServiceConfig, ServiceOutputRef, SuiteConfig, TestConfig
} from "./config/schema.js";
export { prepareSuite, runSuite, validateSuite } from "./suite.js";
export type { RunSuiteOptions } from "./suite.js";
export { executeSuite } from "./execute.js";
export type { PreparedSuite } from "./execute.js";
export { configuredServiceOptions } from "./services.js";
export { declareFindings } from "./discovery.js";
export type { DeclaredSource, SuiteDiscovery } from "./discovery.js";
export { materialiseSuite } from "./materialisation/materialise.js";
export type { CanonicalFailure, MaterialisedSuite, MaterialisedTest, MaterialiseOptions } from "./materialisation/materialise.js";
export { withManualEnvironment } from "./manual.js";
