import { validateHref } from "@openuji/journey-run-record";
import type { ReportModel, TestModel } from "./types.js";
import { validateReportModel, validateTestModel } from "./validate.js";

/** Reads bytes of a file; `href` is relative to the directory being read (a run or a comparison). */
export type ByteReader = (href: string) => Promise<Uint8Array>;
/** Reads and parses a JSON file; `href` is relative to the directory being read. */
export type JsonReader = (href: string) => Promise<unknown>;

/** A JSON reader over plain bytes. Consumers that store the model differently pass their own `JsonReader`. */
export const jsonReader = (read: ByteReader): JsonReader => async (href) => {
  validateHref(href);
  return JSON.parse(new TextDecoder().decode(await read(href)));
};

export type LoadedReport = Readonly<{
  model: ReportModel;
  /** Prefix of this report's run directory within what `read` reads (`""`, or `subjects/<side>/`). */
  base: string;
  loadTest(id: string): Promise<TestModel>;
  /** The run report of a comparison subject, or null. */
  loadSubject(side: "baseline" | "candidate"): Promise<LoadedReport | null>;
  readJson<T = unknown>(href: string): Promise<T>;
}>;

/** Open `report/report.json` of a run or comparison directory. Tests and subjects load on demand. */
export async function loadReportModel(read: JsonReader, base = ""): Promise<LoadedReport> {
  const json = async <T>(href: string) => { validateHref(href); return await read(base + href) as T; };
  const model = validateReportModel(await json<unknown>("report/report.json"));
  return {
    model, base, readJson: json,
    async loadTest(id) {
      const entry = model.tests.find((item) => item.id === id);
      if (!entry) throw new Error(`Unknown report test ${id}`);
      const test = validateTestModel(await json<unknown>(entry.href), id);
      if (test.ok !== entry.ok) {
        throw new Error(`Test model ${id} verdict (${String(test.ok)}) does not match report.json (${String(entry.ok)})`);
      }
      return test;
    },
    async loadSubject(side) {
      const directory = model.comparison?.subjects[side].directory;
      return directory ? loadReportModel(read, `${base}${directory}/`) : null;
    }
  };
}
