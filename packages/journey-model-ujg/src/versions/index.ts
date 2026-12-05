import { compilerRegistry } from "./registry.js";
import { rc4Compiler } from "./1.0-rc4/index.js";
import { edCompiler } from "./ed/index.js";
export const registry = compilerRegistry([rc4Compiler, edCompiler]);
