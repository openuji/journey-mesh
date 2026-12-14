import type { Frame, Page, Request } from "playwright";
import { TransitionAttemptError, type TransitionAttempt } from "@journey-mesh/runner";
import type { PlaywrightStepCommand } from "./materialization.js";

/**
 * What was observed of the application during one attempt at a transition. It reads the page and listens to
 * its requests, and never acts. No observed change is not proof that nothing happened: an effect that shows
 * neither in the page nor as a request that writes, such as a message on an open WebSocket, stays unseen.
 */
export type PlaywrightAttempt = Readonly<{
  /** Every input the attempt sends goes through here. */
  send(command: PlaywrightStepCommand, dispatch: () => Promise<void>): Promise<void>;
}>;
export type PlaywrightObservedAttempt = PlaywrightAttempt & Readonly<{
  /** Whether a change was observed since the first input. */
  observed(): Promise<TransitionAttempt>;
}>;

const readMethods: readonly string[] = ["GET", "HEAD", "OPTIONS"];

/** Run one attempt. When it fails, its failure says whether a change was observed since the first input. */
export async function withObservedAttempt(page: Page, work: (attempt: PlaywrightAttempt) => Promise<void>): Promise<void> {
  await withObservation(page, async ({ send, observed }) => {
    try { await work({ send }); }
    catch (error) { throw new TransitionAttemptError(error, await observed()); }
  });
}

/** Observe the application while `work` sends input to it. */
export async function withObservation<T>(page: Page, work: (attempt: PlaywrightObservedAttempt) => Promise<T>): Promise<T> {
  /** Read just before the first input, so that a page that is still settling does not count as a change. */
  let before: PageReading | undefined;
  let written: string | undefined;
  /** The first input after which no comparison can rule out a change. */
  let decisive: string | undefined;
  const onRequest = (request: Request) => { if (before && !readMethods.includes(request.method())) written ??= request.method(); };
  const send = async (command: PlaywrightStepCommand, dispatch: () => Promise<void>) => {
    before ??= await readApplicationState(page);
    if (command !== "move") decisive ??= `input that can take the transition was sent (${command})`;
    try { await dispatch(); }
    catch (error) { decisive ??= `sending a ${command} did not complete`; throw error; }
  };
  const observed = async (): Promise<TransitionAttempt> => {
    const reason = decisive ?? (before && changeObserved(before, await readApplicationState(page))) ?? (written && `the page sent a ${written} request during the moves`);
    return reason ? { kind: "uncertain", reason } : { kind: "observed-unchanged" };
  };
  page.context().on("request", onRequest);
  try { return await work({ send, observed }); }
  finally { page.context().off("request", onRequest); }
}

/** The state of the application apart from where the user is, or why it cannot be read. */
type PageReading =
  | Readonly<{ url: string; /** Changes with every loaded document. */ document: number; objects: string }>
  | Readonly<{ unreadable: string }>;

async function readApplicationState(page: Page): Promise<PageReading> {
  try {
    const document = await page.evaluate(() => performance.timeOrigin);
    return { url: page.url(), document, objects: (await Promise.all(page.frames().map(recognizedObjects))).join("\n") };
  } catch (error) {
    return { unreadable: error instanceof Error ? error.message : String(error) };
  }
}

/** Every object with its role, name, states and value. Focus is not part of it. */
async function recognizedObjects(frame: Frame): Promise<string> {
  const objects = await frame.locator("html").ariaSnapshot();
  // The snapshot leaves out the ARIA value and the current item, which arrow keys change in custom widgets.
  const values = await frame.locator("[aria-valuenow],[aria-valuetext],[aria-current]").evaluateAll((elements) =>
    elements.map((element) => ["aria-valuenow", "aria-valuetext", "aria-current"].map((name) => element.getAttribute(name))));
  return `${objects}\n${JSON.stringify(values)}`;
}

function changeObserved(before: PageReading, after: PageReading): string | undefined {
  if ("unreadable" in before || "unreadable" in after) return "the state of the page could not be read before and after the moves";
  if (before.document !== after.document || before.url !== after.url) return "the page navigated during the moves";
  return before.objects === after.objects ? undefined : "objects on the page changed during the moves";
}
