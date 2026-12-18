import { createRequire } from "node:module";
import { parse } from "acorn";
import { newQuickJSWASMModuleFromVariant, Scope } from "quickjs-emscripten-core";
import type { PluginContext, TextInput } from "../../../plugins/sdk";
import { actionResultSchema, MAX_PLUGIN_LIST_BYTES, textBytes } from "../../shared/plugins/manifest";

const variant: typeof import("@jitl/quickjs-singlefile-cjs-release-sync").default =
  createRequire(import.meta.url)("@jitl/quickjs-singlefile-cjs-release-sync").default;

export interface PluginJob {
  source: string;
  invocation?: { actionId: string; context?: PluginContext; input?: TextInput };
}

export async function evaluatePlugin({ source, invocation }: PluginJob, timeout = 3000) {
  if (!invocation) {
    // Inspect the module without running top-level code during import.
    const { body } = parse(source, { sourceType: "module", ecmaVersion: 2022 });
    let found = false;
    for (const node of body) {
      if (node.type === "ImportDeclaration" || node.type === "ExportAllDeclaration" ||
          (node.type === "ExportNamedDeclaration" && node.source)) throw new Error("Bundle all imports into index.js");
      if (node.type !== "ExportNamedDeclaration") continue;
      const declaration = node.declaration;
      if (declaration?.type === "FunctionDeclaration" && declaration.id?.name === "run" && !declaration.async && !declaration.generator) found = true;
      if (declaration?.type === "VariableDeclaration" && declaration.declarations.some(d => d.id.type === "Identifier" && d.id.name === "run")) found = true;
      if (node.specifiers.some(s => s.exported.type === "Identifier" && s.exported.name === "run")) found = true;
    }
    if (!found) throw new Error("Expected a synchronous export named run");
    return null;
  }
  const engine = await newQuickJSWASMModuleFromVariant(variant);
  return Scope.withScope(scope => {
    const vm = scope.manage(engine.newContext());
    const deadline = Date.now() + timeout;
    vm.runtime.setMemoryLimit(32 * 1024 * 1024);
    vm.runtime.setMaxStackSize(512 * 1024);
    vm.runtime.setInterruptHandler(() => Date.now() >= deadline);
    // No module loader, host callbacks or Node globals.
    const moduleResult = vm.evalCode(source, "index.js", { type: "module" });
    if (moduleResult.error) {
      scope.manage(moduleResult.error);
      throw new Error(Date.now() >= deadline ? "Plugin timed out" : "Could not load index.js. Check syntax and bundle all imports.");
    }
    const exports = scope.manage(moduleResult.value);
    const run = scope.manage(vm.getProp(exports, "run"));
    if (vm.typeof(run) !== "function") throw new Error("Expected a synchronous export named run");
    const wrapper = scope.manage(vm.unwrapResult(vm.evalCode(`(run, data) => {
      const { actionId, context, input } = JSON.parse(data)
      if (input === undefined) return JSON.stringify(run(actionId, context))
      try {
        return JSON.stringify(run(actionId, context, input))
      } catch (error) {
        if (error instanceof Error && typeof error.message === "string") {
          return JSON.stringify({ inputError: error.message.slice(0, 240) })
        }
        throw error
      }
    }`, "invoke.js", { type: "global" })));
    const data = scope.manage(vm.newString(JSON.stringify(invocation)));
    const result = vm.callFunction(wrapper, vm.undefined, run, data);
    if (result.error) {
      scope.manage(result.error);
      throw new Error(Date.now() >= deadline ? "Plugin timed out" : "Plugin threw an exception or exceeded its resource limits");
    }
    const value = scope.manage(result.value);
    if (vm.typeof(value) !== "string") throw new Error("Plugin returned no text result");
    const json = vm.getString(value);
    if (json.length > MAX_PLUGIN_LIST_BYTES || textBytes(json) > MAX_PLUGIN_LIST_BYTES) throw new Error("Plugin result exceeds 2 MiB");
    const payload: unknown = JSON.parse(json);
    if (invocation.input && payload && typeof payload === "object" && "inputError" in payload &&
        typeof payload.inputError === "string" && payload.inputError.length <= 240) {
      const message = payload.inputError.replace(/[\x00-\x1F\x7F]/g, " ").trim();
      if (message) throw new Error(`Plugin error · ${message}`);
    }
    const parsed = actionResultSchema.safeParse(payload);
    if (!parsed.success) throw new Error("Expected a text result up to 64 KiB or a valid list within its limits");
    return parsed.data;
  });
}
