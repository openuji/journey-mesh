import type { JourneyObserverOutput } from "@openuji/journey-core";
import type { NativeAccessibilityEvidence } from "./evidence.js";
import { nativeAccessibilityKind, type NativeAccessibilityKind, type NativePlatform } from "./platform.js";

/** What a native accessibility observer records for a test: capture settings and the journal. */
export type NativeRecordedEvidence<H, M> = Readonly<{
  reportId: string;
  createdAt: string;
  strict: boolean;
  journal: readonly NativeAccessibilityEvidence<H, M>[];
}>;

export type NativeAccessibilityObserverOutput<Id extends string, H, M> = JourneyObserverOutput & {
  kind: NativeAccessibilityKind<Id>;
  evidence: NativeRecordedEvidence<H, M>;
};

/** Recorded outputs are plain JSON: check the shape before relying on it. */
export function isNativeAccessibilityOutput<Id extends string, H, M>(
  platform: NativePlatform<Id>, output: JourneyObserverOutput
): output is NativeAccessibilityObserverOutput<Id, H, M> {
  const evidence = output.evidence as Partial<NativeRecordedEvidence<H, M>> | null;
  return output.kind === nativeAccessibilityKind(platform) && !!evidence && Array.isArray(evidence.journal) && typeof evidence.reportId === "string";
}
