import { validateHref } from "@openuji/journey-run-record";
import { reportModelFormat, testModelFormat, type ReportModel, type TestModel } from "./types.js";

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

function checkHrefs(items: readonly { href: string }[] | undefined): void {
  for (const item of items ?? []) validateHref(item.href);
}

function checkComparisonHrefs(comparison: ReportModel["comparison"]): void {
  if (!comparison) return;
  for (const side of ["baseline", "candidate"] as const) {
    const directory = comparison.subjects?.[side]?.directory;
    if (directory !== null && directory !== undefined) validateHref(directory);
  }
}

function checkReportModel(raw: unknown): ReportModel {
  const model = raw as Partial<ReportModel> | null;
  if (!model || model.format !== reportModelFormat || model.version !== 1) {
    throw new Error("Expected a Journey Mesh report model (report/report.json, version 1). Build it with `journey-mesh report <run>`.");
  }
  const validKind = model.kind === "suite" || model.kind === "comparison";
  if (!validKind || typeof model.ok !== "boolean" || !Array.isArray(model.tests) || !Array.isArray(model.files)) {
    throw new Error("Invalid Journey Mesh report model (report/report.json).");
  }
  if (model.kind === "comparison" && !model.comparison) {
    throw new Error("Comparison report model must include comparison data");
  }
  checkHrefs(model.files);
  checkHrefs(model.tests);
  checkComparisonHrefs(model.comparison);
  return model as ReportModel;
}

function checkTestModel(raw: unknown, id: string, expectedOk: boolean): TestModel {
  const test = raw as Partial<TestModel> | null;
  if (!test || test.format !== testModelFormat || test.version !== 1 || test.id !== id || typeof test.ok !== "boolean") {
    throw new Error(`Invalid test model for ${id}`);
  }
  if (test.ok !== expectedOk) {
    throw new Error(`Test model ${id} verdict (${String(test.ok)}) does not match report.json (${String(expectedOk)})`);
  }
  checkHrefs(Object.values(test.views ?? {}));
  checkHrefs(test.data);
  checkHrefs(test.files);
  return test as TestModel;
}

/** Open `report/report.json` of a run or comparison directory. Tests and subjects load on demand. */
export async function loadReportModel(read: JsonReader, base = ""): Promise<LoadedReport> {
  const json = async <T>(href: string) => { validateHref(href); return await read(base + href) as T; };
  const model = checkReportModel(await json<unknown>("report/report.json"));
  return {
    model, base, readJson: json,
    async loadTest(id) {
      const entry = model.tests.find((item) => item.id === id);
      if (!entry) throw new Error(`Unknown report test ${id}`);
      return checkTestModel(await json<unknown>(entry.href), id, entry.ok);
    },
    async loadSubject(side) {
      const directory = model.comparison?.subjects[side].directory;
      return directory ? loadReportModel(read, `${base}${directory}/`) : null;
    }
  };
}
