import type { EntryBindingRef, EntryOpening } from "@journey-mesh/execution-model";

import { unsupported } from "../../errors.js";
import type { UjgModel } from "../../model/model.js";
import { required, type Id } from "../../modules/core.js";
import { entryBindingsOf } from "../../modules/entry-binding.js";
import { entryRef } from "../refs.js";

/** The EntryBinding that opens an entry, if one is declared. */
export function entryBindingFor(model: UjgModel, entryId: Id): EntryBindingRef | undefined {
  const bindings = entryBindingsOf(model.entryBinding, entryId);
  if (bindings.length > 1) unsupported(`Expected at most one EntryBinding for ${entryId}, found ${bindings.length}`);
  return bindings.length ? { id: bindings[0].id, label: bindings[0].label, value: bindings[0].value } : undefined;
}

/** The entry and binding an operation opens when the frame to open is not its own entry. */
export function entryOpeningFor(model: UjgModel, entryId: Id): EntryOpening {
  const entryBinding = entryBindingFor(model, entryId);
  if (!entryBinding) unsupported(`${entryId} has no EntryBinding to open`);
  return { entry: entryRef(required(model.graph.entries, entryId, "JourneyEntry")), entryBinding };
}
