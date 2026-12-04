import { validateHref } from "./paths.js";
import { runRecordFormat, testRecordFormat, type RunRecord, type SuiteRun, type TestRecord } from "./types.js";

/** Reads the bytes of a file of a run directory; `href` is relative to the run directory. */
export type RunReader = (href: string) => Promise<Uint8Array>;
export type RunRecordHandle = Readonly<{ run: RunRecord; loadTest(id: string): Promise<TestRecord> }>;

const json = async (read: RunReader, href: string): Promise<unknown> => {
  validateHref(href);
  return JSON.parse(new TextDecoder().decode(await read(href)));
};

/** Open `run.json`; test records load on demand. Works with filesystem reads and HTTP fetches. */
export async function openRunRecord(read: RunReader): Promise<RunRecordHandle> {
  const raw = await json(read, "run.json") as { format?: unknown; tests?: unknown } | null;
  if (raw?.format !== runRecordFormat || !Array.isArray(raw.tests)) {
    throw new Error("Expected a Journey Mesh run record (run.json).");
  }
  const run = raw as RunRecord;
  return {
    run,
    async loadTest(id) {
      const entry = run.tests.find((item) => item.id === id);
      if (!entry) throw new Error(`Unknown test ${id}`);
      const test = await json(read, entry.href) as { format?: unknown; id?: unknown } | null;
      if (test?.format !== testRecordFormat || test.id !== id) throw new Error(`Invalid test record for ${id}`);
      return test as TestRecord;
    }
  };
}

/** Load every test record of a run. */
export async function loadSuiteRun(read: RunReader): Promise<SuiteRun> {
  const { run, loadTest } = await openRunRecord(read);
  const { format: _format, version: _version, tests: entries, ...summary } = run;
  const tests: TestRecord[] = [];
  for (const entry of entries) tests.push(await loadTest(entry.id));
  return { ...summary, tests };
}
