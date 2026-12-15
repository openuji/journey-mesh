// ED context term mappings, generated from the contexts of openuji/spec-ujg at 90da66b788336fc68249839c14eda48d65011552
// (specs/ed/**/<module>.context.jsonld). No remote context is fetched while compiling a document.
export const specCommit = "90da66b788336fc68249839c14eda48d65011552";
export const specVersion = "ed";
export const contextRoot = "https://ujg.specs.openuji.org/ed/ns/";
export type TermKind = "reference" | "literal" | "json" | "nodes";
/** The modules this binding reads, by their context file name. */
export const modules = ["core", "graph", "surface", "scenario", "l10n", "observability", "entry-binding", "operability", "effect", "artifact", "condition"] as const;
export type EdModule = (typeof modules)[number];
/** Compact IRI prefixes the contexts define, by the module that defines them. */
export const prefixes: Readonly<Record<string, EdModule>> = {"ujg": "core", "ujgartifact": "artifact", "ujgcond": "condition", "ujgeffect": "effect", "ujgentrybinding": "entry-binding", "ujggraph": "graph", "ujgl10n": "l10n", "ujgobservability": "observability", "ujgoperability": "operability", "ujgscenario": "scenario", "ujgsurface": "surface"};
/** Each class with the module whose context defines it. */
export const classes: Readonly<Record<string, EdModule>> = {"AccessibleFeature": "observability", "AccessibleLocator": "observability", "AccessibleRelation": "observability", "ActivationStep": "operability", "AdjacentTransition": "graph", "Artifact": "artifact", "Command": "graph", "CompositeState": "graph", "CompositionTransition": "graph", "Condition": "condition", "ConditionalTransitionSet": "condition", "CustomLocator": "observability", "Effect": "effect", "EffectResource": "effect", "EntryBinding": "entry-binding", "EntrySelector": "graph", "FallbackTransitionMaterialization": "operability", "FocusMoveKind": "operability", "InputModality": "observability", "InputModalityProfile": "observability", "InvokingTransition": "graph", "Journey": "graph", "JourneyEntry": "graph", "JourneyEntryIndex": "graph", "JourneyExit": "graph", "Locale": "l10n", "MaterializationDirection": "operability", "Message": "l10n", "MessageMeta": "l10n", "MoveKind": "operability", "MoveStep": "operability", "Node": "core", "ObservableCondition": "observability", "ObservationBinding": "observability", "ObservationEvent": "observability", "OutgoingTransition": "graph", "Persona": "surface", "Scenario": "scenario", "ShortcutStep": "operability", "State": "graph", "StateCollection": "graph", "Step": "scenario", "Surface": "surface", "SurfaceInstance": "surface", "SurfaceInstanceResolver": "observability", "Touchpoint": "surface", "Transition": "graph", "TransitionMaterialization": "operability", "UJGDocument": "core"};
/** Classes whose instances also satisfy a range of another class. */
export const superclasses: Readonly<Record<string, readonly string[]>> = { "Artifact": ["EffectResource"], "ObservableCondition": ["Condition"] };
export type Term = Readonly<{ module: EdModule; kind: TermKind; set: boolean; domain?: readonly string[]; range?: readonly string[] }>;
/**
 * Each property with the module whose context defines it, how its values are read, whether the context declares
 * it a set, and its rdfs:domain and rdfs:range from the module ontology. A missing domain or range means ujg:Node.
 */
export const terms: Readonly<Record<string, Term>> = {
  "accessibleDescription": { module: "observability", kind: "reference", set: false, domain: ["AccessibleLocator"], range: ["MessageMeta"] },
  "accessibleFeatureName": { module: "observability", kind: "literal", set: false, domain: ["AccessibleFeature"] },
  "accessibleFeatureValue": { module: "observability", kind: "literal", set: false, domain: ["AccessibleFeature"] },
  "accessibleFeatures": { module: "observability", kind: "reference", set: true, domain: ["AccessibleLocator"], range: ["AccessibleFeature"] },
  "accessibleName": { module: "observability", kind: "reference", set: false, domain: ["AccessibleLocator"], range: ["MessageMeta"] },
  "accessibleRelationType": { module: "observability", kind: "literal", set: false, domain: ["AccessibleRelation"] },
  "accessibleRelations": { module: "observability", kind: "reference", set: true, domain: ["AccessibleLocator"], range: ["AccessibleRelation"] },
  "argumentNames": { module: "l10n", kind: "literal", set: true, domain: ["MessageMeta"] },
  "bindingValue": { module: "entry-binding", kind: "literal", set: false, domain: ["EntryBinding"] },
  "candidateJourneys": { module: "graph", kind: "reference", set: true, domain: ["EntrySelector"], range: ["Journey"] },
  "channel": { module: "surface", kind: "literal", set: false, domain: ["Touchpoint"] },
  "collection": { module: "observability", kind: "reference", set: false, domain: ["ObservableCondition"], range: ["StateCollection"] },
  "command": { module: "graph", kind: "reference", set: false, domain: ["CompositionTransition", "InvokingTransition", "OutgoingTransition", "Transition"], range: ["Command"] },
  "condition": { module: "condition", kind: "reference", set: false, domain: ["CompositionTransition", "InvokingTransition", "OutgoingTransition", "Transition"], range: ["Condition"] },
  "conditionTransitions": { module: "condition", kind: "reference", set: true, domain: ["ConditionalTransitionSet"], range: ["CompositionTransition", "InvokingTransition", "OutgoingTransition", "Transition"] },
  "conditions": { module: "scenario", kind: "reference", set: false, domain: ["Step"], range: ["Condition"] },
  "consumedResources": { module: "effect", kind: "reference", set: true, domain: ["Effect"], range: ["EffectResource"] },
  "contextLocators": { module: "observability", kind: "reference", set: true, domain: ["AccessibleLocator"], range: ["AccessibleLocator"] },
  "copy": { module: "l10n", kind: "reference", set: false, range: ["MessageMeta"] },
  "defaultEntry": { module: "graph", kind: "reference", set: false, domain: ["Journey"], range: ["JourneyEntry"] },
  "defaultLocale": { module: "l10n", kind: "reference", set: false, domain: ["MessageMeta"], range: ["Locale"] },
  "effect": { module: "effect", kind: "reference", set: false, domain: ["CompositionTransition", "InvokingTransition", "OutgoingTransition", "Transition"], range: ["Effect"] },
  "entries": { module: "graph", kind: "reference", set: true, domain: ["Journey", "JourneyEntryIndex"], range: ["JourneyEntry"] },
  "entry": { module: "entry-binding", kind: "reference", set: false, domain: ["EntryBinding"], range: ["JourneyEntry"] },
  "entrySelector": { module: "graph", kind: "reference", set: false, domain: ["InvokingTransition", "OutgoingTransition"], range: ["EntrySelector"] },
  "exits": { module: "graph", kind: "reference", set: true, domain: ["Journey"], range: ["JourneyExit"] },
  "expectedMatchCount": { module: "observability", kind: "literal", set: false, domain: ["ObservationBinding"] },
  "extensions": { module: "core", kind: "json", set: false },
  "fallbackLocales": { module: "l10n", kind: "reference", set: true, domain: ["MessageMeta"], range: ["Locale"] },
  "from": { module: "graph", kind: "reference", set: false, domain: ["AdjacentTransition", "Transition"], range: ["CompositeState", "State"] },
  "fromExit": { module: "graph", kind: "reference", set: false, domain: ["Transition"], range: ["JourneyExit"] },
  "graphNode": { module: "surface", kind: "reference", set: false, domain: ["Surface"], range: ["Command", "CompositeState", "State"] },
  "imports": { module: "core", kind: "reference", set: true, domain: ["UJGDocument"], range: ["UJGDocument"] },
  "inputModalities": { module: "observability", kind: "reference", set: true, domain: ["InputModalityProfile"], range: ["InputModality"] },
  "instanceKeyFeature": { module: "observability", kind: "reference", set: false, domain: ["SurfaceInstanceResolver"], range: ["AccessibleFeature"] },
  "journeys": { module: "surface", kind: "reference", set: true, domain: ["Touchpoint"], range: ["Journey"] },
  "label": { module: "graph", kind: "literal", set: false },
  "locale": { module: "l10n", kind: "reference", set: false, domain: ["Message"], range: ["Locale"] },
  "localeCode": { module: "l10n", kind: "literal", set: false, domain: ["Locale"] },
  "locators": { module: "observability", kind: "reference", set: true, domain: ["ObservableCondition", "ObservationBinding"], range: ["AccessibleLocator", "CustomLocator"] },
  "materializationDestinationLocator": { module: "operability", kind: "reference", set: false, domain: ["FallbackTransitionMaterialization", "TransitionMaterialization"], range: ["AccessibleLocator", "CustomLocator"] },
  "materializationDirection": { module: "operability", kind: "reference", set: false, domain: ["FallbackTransitionMaterialization", "TransitionMaterialization"], range: ["MaterializationDirection"] },
  "materializationModality": { module: "operability", kind: "reference", set: false, domain: ["FallbackTransitionMaterialization", "TransitionMaterialization"], range: ["InputModality"] },
  "materializationSourceLocator": { module: "operability", kind: "reference", set: false, domain: ["FallbackTransitionMaterialization", "TransitionMaterialization"], range: ["AccessibleLocator", "CustomLocator"] },
  "materializationSourceState": { module: "operability", kind: "reference", set: false, domain: ["FallbackTransitionMaterialization", "TransitionMaterialization"], range: ["State"] },
  "materializationStartLocator": { module: "operability", kind: "reference", set: false, domain: ["FallbackTransitionMaterialization", "TransitionMaterialization"], range: ["AccessibleLocator", "CustomLocator"] },
  "materializationSteps": { module: "operability", kind: "reference", set: true, domain: ["FallbackTransitionMaterialization", "TransitionMaterialization"], range: ["ActivationStep", "MoveStep", "ShortcutStep"] },
  "materializationTransition": { module: "operability", kind: "reference", set: false, domain: ["FallbackTransitionMaterialization", "TransitionMaterialization"], range: ["AdjacentTransition", "CompositionTransition", "InvokingTransition", "OutgoingTransition", "Transition"] },
  "memberState": { module: "graph", kind: "reference", set: false, domain: ["StateCollection"], range: ["CompositeState", "State"] },
  "memberTransitions": { module: "graph", kind: "reference", set: true, domain: ["StateCollection"], range: ["AdjacentTransition", "Transition"] },
  "members": { module: "core", kind: "reference", set: true, domain: ["UJGDocument"] },
  "messageMeta": { module: "l10n", kind: "reference", set: false, domain: ["Message"], range: ["MessageMeta"] },
  "messageValue": { module: "l10n", kind: "literal", set: false, domain: ["Message"] },
  "name": { module: "artifact", kind: "reference", set: false, domain: ["Artifact"], range: ["MessageMeta"] },
  "nodes": { module: "core", kind: "nodes", set: true, domain: ["UJGDocument"] },
  "observationEvent": { module: "observability", kind: "reference", set: false, domain: ["ObservationBinding"], range: ["ObservationEvent"] },
  "observeSurface": { module: "observability", kind: "reference", set: false, domain: ["ObservationBinding"], range: ["Surface"] },
  "previous": { module: "scenario", kind: "reference", set: false, domain: ["Step"], range: ["Step"] },
  "previousStep": { module: "operability", kind: "reference", set: false, domain: ["ActivationStep", "MoveStep", "ShortcutStep"], range: ["ActivationStep", "MoveStep", "ShortcutStep"] },
  "producedResources": { module: "effect", kind: "reference", set: true, domain: ["Effect"], range: ["EffectResource"] },
  "requiredInputModalityProfiles": { module: "observability", kind: "reference", set: true, domain: ["ObservationEvent"], range: ["InputModalityProfile"] },
  "role": { module: "observability", kind: "literal", set: false, domain: ["AccessibleLocator"] },
  "rtl": { module: "l10n", kind: "literal", set: false, domain: ["MessageMeta"] },
  "scenario": { module: "scenario", kind: "reference", set: false, domain: ["Step"], range: ["Scenario"] },
  "sourceTouchpoint": { module: "artifact", kind: "reference", set: false, domain: ["Artifact"], range: ["Touchpoint"] },
  "state": { module: "graph", kind: "reference", set: false, domain: ["JourneyEntry"], range: ["CompositeState", "State"] },
  "states": { module: "graph", kind: "reference", set: true, domain: ["Journey"], range: ["CompositeState", "State"] },
  "stepLocator": { module: "operability", kind: "reference", set: false, domain: ["ActivationStep", "MoveStep", "ShortcutStep"], range: ["AccessibleLocator", "CustomLocator"] },
  "stepMoveKind": { module: "operability", kind: "reference", set: false, domain: ["MoveStep"], range: ["FocusMoveKind", "MoveKind"] },
  "subject": { module: "scenario", kind: "reference", set: false, domain: ["Step"], range: ["CompositeState", "Scenario"] },
  "subjourneys": { module: "graph", kind: "reference", set: true, domain: ["CompositeState"], range: ["Journey"] },
  "surface": { module: "surface", kind: "reference", set: false, domain: ["SurfaceInstance"], range: ["Surface"] },
  "surfaceInstanceResolver": { module: "observability", kind: "reference", set: false, domain: ["ObservationBinding"], range: ["SurfaceInstanceResolver"] },
  "tags": { module: "graph", kind: "literal", set: true },
  "targetLocale": { module: "l10n", kind: "reference", set: false, domain: ["OutgoingTransition"], range: ["Locale"] },
  "targetLocator": { module: "observability", kind: "reference", set: false, domain: ["AccessibleRelation"], range: ["AccessibleLocator"] },
  "targetTouchpoints": { module: "artifact", kind: "reference", set: true, domain: ["Artifact"], range: ["Touchpoint"] },
  "to": { module: "graph", kind: "reference", set: false, domain: ["AdjacentTransition", "Transition"], range: ["CompositeState", "JourneyExit", "State"] },
  "toEntry": { module: "graph", kind: "reference", set: false, domain: ["CompositionTransition", "InvokingTransition", "OutgoingTransition", "Transition"], range: ["JourneyEntry"] },
  "toEntryTransitions": { module: "graph", kind: "reference", set: true, domain: ["State"], range: ["CompositionTransition", "InvokingTransition", "OutgoingTransition"] },
  "touchpoints": { module: "surface", kind: "reference", set: true, domain: ["Persona"], range: ["Touchpoint"] },
  "transitions": { module: "graph", kind: "reference", set: true, domain: ["Journey"], range: ["AdjacentTransition", "Transition"] },
};
