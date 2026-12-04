/**
 * Everything a Journey Mesh plugin author needs: typed plugin kinds, option helpers, and the
 * evidence store contract. Execution-side only: nothing here knows about reports or rendering.
 * Types and pure helpers only, safe for browser bundles.
 */
export type * from "./artifacts.js";
export type {
  ExecutorDependencies, ExecutorDiscovery, ExecutorPlugin, Contract, ClientPlugin, EnvironmentPlugin, InputDeclarations, InputMetadata, ResolvedInputs, ServiceDependencies, StartedService, JourneyConfigContext, JourneyMeshPlugin, JourneyModelCompiler, JourneyModelView,
  JourneyObserverComponent, JourneyPluginContext, JourneyPluginKind, JourneyService, ModelPlugin, ExecutorObserverPlugin,
  PluginOfKind, ModalitySelectorPlugin, ServicePlugin, RuntimeObserverPlugin
} from "./plugins.js";
export {
  assertContract, contract, defineExecutorPlugin, defineClientPlugin, defineEnvironmentPlugin, defineModelPlugin, defineExecutorObserverPlugin,
  defineModalitySelectorPlugin, defineServicePlugin, defineRuntimeObserverPlugin
} from "./plugins.js";
export {
  arrayOf, finiteNumber, httpUrlString, interfaceContract, knownFields, nonemptyString, oneOf, optionalNonemptyString, plainObject, recordOf, safeInteger,
  type InterfaceContractSpec
} from "./contract-parsers.js";
export { startedService } from "./started-service.js";
export { observedOperations, routedElsewhere } from "./observations.js";
export type { ObservationFact, ObservedOperation } from "./observations.js";
export { booleanOption, knownOptions, maxTimeoutMs, noOptions, optionalString, optionsObject, positiveNumber, requiredString, stringArray, timeoutMs } from "./options.js";
export { declaredEffectIds, requireEffectCoverage } from "./effects.js";

export { sourceCheckout, sourceCheckoutContract, sourceIdentityContract, sourceIdentity } from "./services.js";
export type { SourceIdentity, SourceCheckout } from "./services.js";
export { serviceLifecycle } from "./runtime-observations.js";
export type { ObservationPublisher, RuntimeObservation, RuntimeObservationSource, RuntimeObserver, ServiceLifecycleObservation } from "./runtime-observations.js";
export type {
  ExecutorDiscoveryInput, DeclaredMaterializations, DiscoveredMaterialization, DiscoveredMaterializationStep, DiscoveryFinding, DiscoveryFindings,
  JourneyRunMode, MaterializationWrite
} from "./discovery.js";
