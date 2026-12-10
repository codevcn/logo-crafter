import Module, { register } from "node:module";

const blockedRaw = process.env.LC_TEST_FAIL_DEP ?? "";
const blocked = new Set(
  blockedRaw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),
);

if (blocked.size > 0) {
  const origLoad = Module._load;
  Module._load = function patchedLoad(request, parent, isMain) {
    if (blocked.has(request)) {
      const err = new Error(`SIMULATED_MISSING_DEPENDENCY: ${request}`);
      err.code = "MODULE_NOT_FOUND";
      throw err;
    }
    return origLoad.apply(this, arguments);
  };

  const hookSource = `
let blockedSet = new Set();
export function initialize(data) {
  blockedSet = new Set(data?.blocked ?? []);
}
export async function resolve(specifier, context, nextResolve) {
  if (blockedSet.has(specifier)) {
    const err = new Error('SIMULATED_MISSING_DEPENDENCY: ' + specifier);
    err.code = 'ERR_MODULE_NOT_FOUND';
    throw err;
  }
  return nextResolve(specifier, context);
}
`;
  const hookUrl = `data:text/javascript;base64,${Buffer.from(hookSource, "utf8").toString("base64")}`;
  register(hookUrl, import.meta.url, { data: { blocked: [...blocked] } });
}
