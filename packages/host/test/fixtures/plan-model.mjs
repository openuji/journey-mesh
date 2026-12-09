import { readFile } from "node:fs/promises";

// A model whose source is the plan's operations as JSON, so a test states exactly the plan it needs.
export const journeyMeshPlugin = {
  kind: "model",
  parse() {},
  create() {
    return {
      resolveOperation(plan, selector) {
        const operation = plan.operations.find((op) => op.id === selector);
        if (!operation) throw new Error("Unknown fixture operation");
        return operation;
      },
      async compile(source) {
        return { id: "stated-plan", operations: JSON.parse(await readFile(source, "utf8")) };
      }
    };
  }
};
