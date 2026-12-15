// A web client that opens one local page for every entry: the source of a client plugin, written next to a suite.
export const localFileClient = (platformWeb: string): string => `
import { webClientContract } from ${JSON.stringify(platformWeb)};
export const journeyMeshPlugin = {
  kind: "client", clientContract: webClientContract, parse: (options) => options, structureInputs: () => ({}),
  create: ({ url }) => ({ name: "local-file", resolveEntry: () => ({ kind: "url", url }), resolveTransitionValue: () => undefined })
};`;
