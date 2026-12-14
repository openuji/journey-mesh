import type { ConcreteMember, ConcreteScope, ConcreteStructure } from "../../src/graph/concrete.js";
import type { Recognition } from "../../src/modules/observability.js";
import type { RepresentationInput } from "../../src/representation.js";

export const concreteFiles = new URL("../fixtures/ed/semantics/concrete-files.yamlld", import.meta.url);
export const filesScope: ConcreteScope = [{ journey: "urn:j:app" }, { journey: "urn:j:files", via: "urn:s:frame" }];
export const optionsScope = (file: string): ConcreteScope => [...filesScope.slice(0, -1), { ...filesScope.at(-1)!, member: { collection: "urn:collection:files", key: file } }, { journey: "urn:j:options", via: "urn:s:row" }];
export const fileMember = (key: string): ConcreteMember => ({ collection: "urn:collection:files", scope: filesScope, key });
export const optionMember = (file: string, key: string): ConcreteMember => ({ collection: "urn:collection:options", scope: optionsScope(file), key });

/** A supplied expected order, never derived from recognition or collection membership. */
export function fileRepresentation(order: readonly string[] = ["a", "b", "c"]): RepresentationInput {
  const border = (members: readonly ConcreteMember[], transition: string): NonNullable<ConcreteStructure["movements"]> => members.flatMap((member, index) => (["forward", "backward"] as const).map((direction) => {
    const next = members[index + (direction === "forward" ? 1 : -1)];
    const vertex = member.collection === "urn:collection:files" ? "urn:s:row" : "urn:s:option";
    return { source: { scope: member.scope, vertex, member: member.key }, transition, direction, destinations: next ? [next] : [] };
  }));
  const files = order.map(fileMember);
  const options = order.flatMap((file) => [optionMember(file, "delete"), optionMember(file, "rename")]);
  const recognition: Recognition = [
    { collection: "urn:collection:files", scope: filesScope, members: files.map(({ key }) => ({ key, matches: { "urn:fixture:locator:file-b": key === "b" } })) },
    ...order.map((file) => ({ collection: "urn:collection:options", scope: optionsScope(file), members: [
      { key: "delete", matches: { "urn:locator:rename": false, "urn:locator:enabled": true } },
      { key: "rename", matches: { "urn:locator:rename": true, "urn:locator:enabled": true } }
    ] }))
  ];
  return {
    structure: {
      members: [...files, ...options],
      movements: [...border(files, "urn:t:row-border"), ...order.flatMap((file) => border(options.filter((item) => item.scope.at(-2)?.member?.key === file), "urn:t:option-border"))],
      arrivals: [
        { entry: "urn:e:files", scope: filesScope, members: [files[0]!] },
        ...order.map((file) => ({ entry: "urn:e:options", scope: optionsScope(file), members: [optionMember(file, "delete")] }))
      ],
      selections: order.map((file) => ({ selector: "urn:selector:edit", source: { scope: optionsScope(file), vertex: "urn:s:option", member: "rename" }, entries: [`urn:e:edit-${file}`] }))
    }, recognition
  };
}
export const memberOptions = { members: { "urn:collection:files": "urn:fixture:locator:file-b" } };
