/**
 * The identity of one native platform. Every platform-specific name an observer records or a report
 * shows derives from it, so the platforms differ only in their hierarchy rules.
 */
export type NativePlatform<Id extends string = string> = Readonly<{
  /** Lower-case identifier used in kinds, measurement IDs and file names, e.g. `android`. */
  id: Id;
  /** Name shown in labels and messages, e.g. `iOS`. */
  label: string;
  /** Prefix of error names, e.g. `Ios` for `IosCaptureError`. */
  typeName: string;
  /** The executor this observer observes; operations routed to another executor are not this observer's. */
  executorName: string;
}>;

/** `JourneyObserverOutput.kind` of a native accessibility observer. */
export type NativeAccessibilityKind<Id extends string> = `${Id}-accessibility`;

export function nativeAccessibilityKind<Id extends string>(platform: NativePlatform<Id>): NativeAccessibilityKind<Id> {
  return `${platform.id}-accessibility`;
}
