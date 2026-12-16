/**
 * What an executor observed of the application during one failed attempt at a transition.
 * `observed-unchanged` is evidence, not proof: the executor saw no change and no input that takes the
 * transition was sent, but a side effect it cannot observe stays unknown.
 */
export type TransitionAttempt =
  | Readonly<{ kind: "observed-unchanged" }>
  | Readonly<{ kind: "uncertain"; reason: string }>;

/** The failure of an attempt together with what the executor observed. Any other failure reports nothing. */
export class TransitionAttemptError extends Error {
  constructor(failure: unknown, readonly attempt: TransitionAttempt) {
    super(failure instanceof Error ? failure.message : String(failure), { cause: failure });
    if (failure instanceof Error) {
      this.name = failure.name;
      if (failure.stack) this.stack = failure.stack;
    }
  }
}

/** An attempt without a report is uncertain. Read structurally, because an executor may bring its own copy of this package. */
export function attemptOf(failure: unknown): TransitionAttempt {
  const reported = (failure as { attempt?: Partial<TransitionAttempt> } | null | undefined)?.attempt;
  if (reported?.kind === "observed-unchanged") return { kind: "observed-unchanged" };
  if (reported?.kind === "uncertain" && typeof reported.reason === "string") return { kind: "uncertain", reason: reported.reason };
  return { kind: "uncertain", reason: "the executor reported nothing about the attempt" };
}
