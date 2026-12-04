import type { JourneyArtifactStore } from "@openuji/journey-plugin";
import { withDeadline } from "@openuji/journey-runner";
import { sealableEvidenceStore, type SealableEvidenceStore } from "./evidence-store.js";

export type RunWorkspace = Readonly<{
  directory: string;
  /** Create a store owned by the workspace's sealing barrier. */
  evidenceStore(prefix?: string): JourneyArtifactStore;
  /** Create an owned store that may also close admission before workspace shutdown. */
  sealableEvidenceStore(prefix?: string): SealableEvidenceStore;
  /** Immediately close both factories and all stores, then await one bounded drain. */
  seal(): Promise<void>;
}>;

/** Internal construction; publishRun owns removal or retention of the directory. */
export function createRunWorkspace(directory: string, timeoutMs: number): RunWorkspace {
  const stores: SealableEvidenceStore[] = [];
  let closed = false;
  let sealing: Promise<void> | undefined;
  const createStore = (prefix = "") => {
    if (closed) throw new Error("Run workspace is sealed");
    const created = sealableEvidenceStore(directory, prefix);
    stores.push(created);
    return created;
  };
  return Object.freeze({
    directory,
    evidenceStore(prefix = "") { return createStore(prefix).store; },
    sealableEvidenceStore: createStore,
    seal() {
      closed = true;
      if (!sealing) {
        const drains = stores.map((store) => store.seal());
        sealing = withDeadline(async () => {
          const outcomes = await Promise.allSettled(drains);
          const failures = outcomes.filter((outcome) => outcome.status === "rejected");
          if (failures.length) {
            throw new AggregateError(failures.map((failure) => failure.reason), "Workspace evidence sealing failed");
          }
        }, { label: "Workspace evidence sealing", timeoutMs });
        void sealing.catch(() => {});
      }
      return sealing;
    }
  });
}
