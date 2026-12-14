// EntryBinding structural rules.
import { invalid } from "../../../errors.js";
import { has, type NodeRule } from "../graph.js";
import { requires } from "./core.js";

const checkValue: NodeRule = (item) => {
  if (has(item, "EntryBinding") && typeof item.bindingValue !== "string") invalid(`${item["@id"]}.bindingValue must be a string`);
};

export const entryBindingNodeRules: readonly NodeRule[] = [requires({ EntryBinding: ["entry"] }), checkValue];
