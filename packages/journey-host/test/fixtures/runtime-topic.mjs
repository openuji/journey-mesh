import { contract, plainObject } from "@openuji/journey-plugin";
export const topic = contract("fixture/resource-lifecycle", (value) => plainObject(value, "fixture/resource-lifecycle"));
