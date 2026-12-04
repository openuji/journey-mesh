import { validateHref } from "./paths.js";
import type { RunRecord, SuiteRun, TestRecord } from "./types.js";
import { validateRunRecord, validateTestRecord } from "./validate.js";

/** Reads the bytes of a file of a run directory; `href` is relative to the run directory. */
export type RunReader = (href: string) => Promise<Uint8Array>;
export type RunRecordHandle = Readonly<{ run: RunRecord; loadTest(id: string): Promise<TestRecord> }>;

const json = async (read: RunReader, href: string): Promise<unknown> => {
  validateHref(href);
  return JSON.parse(new TextDecoder().decode(await read(href)));
};

/** Open `run.json`; test records load on demand. Works with filesystem reads and HTTP fetches. */
export async function openRunRecord(read: RunReader): Promise<RunRecordHandle> {
  const run = validateRunRecord(await json(read, "run.json"));
  return {
    run,
    async loadTest(id) {
      const entry = run.tests.find((item) => item.id === id);
      if (!entry) throw new Error(`Unknown test ${id}`);
      const test = validateTestRecord(await json(read, entry.href), id);
      if (test.ok !== entry.ok) {
        throw new Error(`Test record ${id} verdict (${String(test.ok)}) does not match run.json (${String(entry.ok)})`);
      }
      return test;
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
