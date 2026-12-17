/**
 * Everything a Journey Mesh plugin author needs: typed plugin kinds, option helpers, and the
 * evidence store contract. Execution-side only: nothing here knows about reports or rendering.
 * Types and pure helpers only, safe for browser bundles.
 */
export type * from "./artifacts.js";
export type {
  ExecutorDependencies, ExecutorMaterialisation, ExecutorPlugin, MaterialisingExecutor, Contract, ClientPlugin, EnvironmentPlugin, InputDeclarations, InputMetadata, ResolvedInputs, ServiceDependencies, ServiceBinding, ServiceRequest, ServiceAcquisition, BindingService, ManagedService, JourneyConfigContext, JourneyMeshPlugin, JourneyModelCompiler, JourneyModelView,
  JourneyObserverComponent, JourneyPluginContext, JourneyPluginKind, JourneyRunMode, JourneyService, ModelMaterialisation, ModelPlugin, ModelCompileRequest, ModelDependencies, ModelExtensionPlugin, ExecutorObserverPlugin,
  PluginOfKind, ModalitySelectorPlugin, ResolverSelection, ServicePlugin, RuntimeObserverPlugin, TransitionSelection
} from "./plugins.js";
export {
  contextSteps, contract, defineExecutorPlugin, defineClientPlugin, defineEnvironmentPlugin, defineModelPlugin, defineModelExtensionPlugin, defineExecutorObserverPlugin,
  defineModalitySelectorPlugin, defineServicePlugin, defineRuntimeObserverPlugin
} from "./plugins.js";
export { serviceBinding } from "./service-binding.js";
export { observedOperations, routedElsewhere } from "./observations.js";
export type { ObservationFact, ObservedOperation } from "./observations.js";
export { booleanOption, knownOptions, maxTimeoutMs, noOptions, optionalString, optionsObject, positiveNumber, requiredString, stringArray, timeoutMs } from "./options.js";
export { declaredEffectIds, requireEffectCoverage } from "./effects.js";

export { sourceCheckoutContract, sourceIdentityContract, sourceIdentity } from "./services.js";
export type { SourceIdentity, SourceCheckout } from "./services.js";
export { serviceLifecycle } from "./runtime-observations.js";
export type { ObservationPublisher, RuntimeObservation, RuntimeObservationSource, RuntimeObserver, ServiceLifecycleObservation } from "./runtime-observations.js";
export { MaterialisationError, memberName } from "./materialisation.js";
export type {
  Acquire, DerivedLocator, DerivedMaterialisation, DerivedMovement, DerivedStep, DerivedWays, FoundWay, MaterialisationFailure, MaterialisationInputs, MaterialisationProvider,
  MaterialisedMovement, MemberRecognition, MovementCompletion, MovementModalities, PathFrontier, PathStop, RecognizedMember, RecognizedMembers, RecognizedSelection, RequiredMovement, ResolvedPath, ResolvedPathStep, ResolvedStep,
  SelectionRecognition, Unrecognized
} from "./materialisation.js";
