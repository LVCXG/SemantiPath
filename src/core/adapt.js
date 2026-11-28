import path from "node:path";
import { probeHarnesses } from "../adapters/harness-probe.js";
import { mount } from "./mount.js";

const ADAPT_SCHEMA = "semantipath.adapt.v1";
const CANONICAL_FORMAT = "agents";
const SHIM_FORMATS = new Map([
  ["claude-code", "claude"],
  ["cursor", "cursor"],
  ["copilot", "copilot"],
]);

function chooseAction(probe) {
  if (probe.mode === "transparent") return "transparent-adapter";
  const ids = new Map(probe.harnesses.map(item => [item.id, item]));
  if (ids.get("codebuddy-cli")?.adapterState === "available") return "hook-recommended";
  if (ids.get("codex-cli")?.adapterState === "available") return "mcp-recommended";
  if (ids.has("workbuddy-desktop")) return "manual-mcp";
  return "resolve-first";
}

function shimFormats(probe) {
  const ids = new Set(probe.harnesses.map(item => item.id));
  return [...new Set([...SHIM_FORMATS].filter(([id]) => ids.has(id)).map(([, format]) => format))].sort();
}

function shimPlans(workspace, probe) {
  return shimFormats(probe).map(format => {
    const draft = mount(workspace, { check: true, format, probe, shim: true });
    return { format, file: draft.file, current: draft.current };
  });
}

function compactHarnesses(probe) {
  return probe.harnesses.map(item => ({
    id: item.id,
    name: item.name,
    integration: item.integration,
    adapterState: item.adapterState,
    transparentPathMapping: item.transparentPathMapping,
    recommended: item.recommended,
  }));
}

export function adaptHarness(dir, options = {}) {
  const workspace = path.resolve(dir || process.cwd());
  const probe = options.probe || probeHarnesses({ dir: workspace, refresh: Boolean(options.refresh) });
  const draft = mount(workspace, { check: true, format: CANONICAL_FORMAT, probe });
  return {
    schemaVersion: ADAPT_SCHEMA,
    workspace,
    mode: probe.mode,
    requiresResolveBeforeOpen: probe.requiresResolveBeforeOpen,
    virtualNamesDefault: true,
    naturalLanguageRoute: true,
    action: chooseAction(probe),
    format: CANONICAL_FORMAT,
    file: draft.file,
    current: draft.current,
    content: draft.content,
    shims: shimPlans(workspace, probe),
    harnesses: compactHarnesses(probe),
    notes: probe.notes,
    probe,
  };
}

export function applyHarnessAdaptation(dir, options = {}) {
  const plan = options.plan || adaptHarness(dir, options);
  let written = false;
  if (!plan.current) {
    mount(plan.workspace, { format: CANONICAL_FORMAT, probe: plan.probe });
    written = true;
  }
  const shims = (plan.shims || []).map(shim => {
    if (shim.current) return shim;
    mount(plan.workspace, { format: shim.format, probe: plan.probe, shim: true });
    written = true;
    return { ...shim, current: true };
  });
  return { ...plan, current: true, shims, written };
}

export { ADAPT_SCHEMA };
