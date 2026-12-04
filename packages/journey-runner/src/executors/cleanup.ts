import { withDeadline } from "../deadlines.js";
import type { JourneyExecutorCloseInput, JourneyExecutorSession } from "./contracts.js";

// Only runner-owned composites may account for their children's individual cleanup windows.
const composites = new WeakSet<JourneyExecutorSession>();

export function compositeCleanup<T extends JourneyExecutorSession>(session: T): T {
  composites.add(session);
  return session;
}

export async function closeExecutorSession(
  session: JourneyExecutorSession,
  input: JourneyExecutorCloseInput,
  label = "Executor cleanup"
): Promise<void> {
  if (composites.has(session)) await session.close(input);
  else await withDeadline(() => session.close(input), { label, timeoutMs: input.timeoutMs });
}
