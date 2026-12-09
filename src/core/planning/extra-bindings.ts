// Extra bindings: existing account resources the operator adds to the app's Worker next to what the release
// declares (config `extraBindings` says which kinds and how many).
//
// They are bindings only. TapDeploy never creates, renames or owns these resources, so every other service
// keeps using them: a missing one blocks the plan (`createIfMissing: false`). The binding names are generated
// (`R2_<NAME>`, `KV_<NAME>`, `D1_<NAME>`, `VECTORIZE_<NAME>`) and stable for a given resource, because an
// upgrade sends the same list again. The app finds them by type, not by name.
// Applied to the sealed specs after they are built, like markChangeableOnUpgrade, so nothing in the
// release, its digest or the resource-creating steps changes.

import type { ConfigV3 } from "../../manifest/config-v3.js";
import type { DeploySpec } from "../deploy-spec.js";

export type ExtraKind = "r2" | "kv" | "d1" | "vectorize";
export interface ExtraBindingChoice {
  kind: ExtraKind;
  name: string;
}

const DEFAULT_MAX = 8;
const PREFIX: Record<ExtraKind, string> = { r2: "R2", kv: "KV", d1: "D1", vectorize: "VECTORIZE" };
const MAX_BINDING_LENGTH = 64;

type Checked<T> = { ok: true; value: T } | { ok: false; detail: string };

/** The binding names a Worker already uses, so a generated one never collides with them. */
function usedBindingNames(spec: DeploySpec, config: ConfigV3): Set<string> {
  const cf = spec.cloudflare;
  const names = new Set<string>(["ASSETS"]);
  for (const list of [cf.r2, cf.d1, cf.kv, cf.queues, cf.vectorize, cf.hyperdrive, cf.secretsStore, cf.runtimeBindings, cf.workflows ?? []]) {
    for (const entry of list) if (entry.binding) names.add(entry.binding);
  }
  for (const name of Object.keys(cf.secrets)) names.add(name);
  for (const name of Object.keys(spec.wrangler.vars ?? {})) names.add(name);
  for (const input of config.inputs ?? []) names.add(input.key);
  return names;
}

function bindingName(kind: ExtraKind, resource: string, used: Set<string>): string {
  const body = resource.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "X";
  const base = `${PREFIX[kind]}_${body}`.slice(0, MAX_BINDING_LENGTH - 4);
  let candidate = base;
  for (let n = 2; used.has(candidate); n++) candidate = `${base}_${n}`;
  used.add(candidate);
  return candidate;
}

/** The release resource names the app already binds, per kind: an extra may not alias them (the system bucket, say). */
function releaseNames(spec: DeploySpec): Record<ExtraKind, Set<string>> {
  const cf = spec.cloudflare;
  return {
    r2: new Set(cf.r2.map((entry) => entry.bucketName)),
    d1: new Set(cf.d1.map((entry) => entry.databaseName)),
    kv: new Set(cf.kv.map((entry) => entry.namespaceName)),
    vectorize: new Set(cf.vectorize.map((entry) => entry.indexName)),
  };
}

/** The request's `extraBindings`, checked against the config. */
export function parseExtraBindings(config: ConfigV3, raw: unknown): Checked<ExtraBindingChoice[]> {
  if (raw === undefined) return { ok: true, value: [] };
  if (!Array.isArray(raw)) return { ok: false, detail: "extraBindings must be a list" };
  const allowed = new Map((config.extraBindings ?? []).map((extra) => [extra.kind as ExtraKind, extra]));
  const chosen: ExtraBindingChoice[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const entry = item as { kind?: unknown; name?: unknown } | null;
    if (!entry || typeof entry !== "object" || typeof entry.kind !== "string" || typeof entry.name !== "string") return { ok: false, detail: "each extra binding needs a kind and a name" };
    const extra = allowed.get(entry.kind as ExtraKind);
    if (!extra) return { ok: false, detail: `this app does not allow extra ${entry.kind} bindings` };
    // eslint-disable-next-line no-control-regex
    if (entry.name.length === 0 || entry.name.length > 255 || /[\u0000-\u001f]/.test(entry.name)) return { ok: false, detail: `${entry.kind}: "${entry.name.slice(0, 40)}" is not a valid resource name` };
    const key = `${entry.kind}:${entry.name}`;
    if (seen.has(key)) return { ok: false, detail: `${entry.kind} "${entry.name}" is listed twice` };
    seen.add(key);
    chosen.push({ kind: entry.kind as ExtraKind, name: entry.name });
  }
  for (const [kind, extra] of allowed) {
    const count = chosen.filter((choice) => choice.kind === kind).length;
    if (count > (extra.max ?? DEFAULT_MAX)) return { ok: false, detail: `at most ${extra.max ?? DEFAULT_MAX} extra ${kind} bindings are allowed` };
  }
  return { ok: true, value: chosen };
}

/**
 * Add the chosen resources as bindings of the Worker unit the config names (or its only Worker).
 * Mutates `specs`, like markChangeableOnUpgrade. Returns the generated bindings for the caller to show.
 */
export function applyExtraBindings(
  specs: Record<string, DeploySpec>,
  config: ConfigV3,
  raw: unknown,
): Checked<Array<ExtraBindingChoice & { unitId: string; binding: string }>> {
  const parsed = parseExtraBindings(config, raw);
  if (!parsed.ok) return parsed;
  const workers = Object.entries(specs).filter(([, spec]) => spec.targetKind === "workers");
  const applied: Array<ExtraBindingChoice & { unitId: string; binding: string }> = [];
  const used = new Map<string, Set<string>>();
  for (const choice of [...parsed.value].sort((a, b) => `${a.kind}:${a.name}`.localeCompare(`${b.kind}:${b.name}`))) {
    const wanted = config.extraBindings?.find((extra) => extra.kind === choice.kind)?.unit;
    const target = wanted !== undefined ? workers.find(([id]) => id === wanted) : workers.length === 1 ? workers[0] : undefined;
    if (!target) return { ok: false, detail: `extra ${choice.kind} bindings have no Worker unit to bind to` };
    const [unitId, spec] = target;
    if (releaseNames(spec)[choice.kind].has(choice.name)) return { ok: false, detail: `${choice.kind} "${choice.name}" is already used by the app itself; extra bindings are for other resources` };
    if (!used.has(unitId)) used.set(unitId, usedBindingNames(spec, config));
    const binding = bindingName(choice.kind, choice.name, used.get(unitId)!);
    // Both views of the spec: `cloudflare` is what the plan checks and resolves against the account, `wrangler` is
    // what goes into the Worker version. The KV id is resolved from the name at upload time (steps.ts).
    const cf = spec.cloudflare;
    const wr = spec.wrangler;
    if (choice.kind === "r2") {
      cf.r2.push({ binding, bucketName: choice.name, createIfMissing: false });
      wr.r2_buckets.push({ binding, bucket_name: choice.name });
    } else if (choice.kind === "d1") {
      cf.d1.push({ binding, databaseName: choice.name, createIfMissing: false });
      (wr.d1_databases ??= []).push({ binding, database_name: choice.name });
    } else if (choice.kind === "kv") {
      cf.kv.push({ binding, namespaceName: choice.name, createIfMissing: false });
      (wr.kv_namespaces ??= []).push({ binding, id: "" });
    } else {
      cf.vectorize.push({ binding, indexName: choice.name, createIfMissing: false });
      (wr.vectorize ??= []).push({ binding, index_name: choice.name });
    }
    applied.push({ ...choice, unitId, binding });
  }
  return { ok: true, value: applied };
}
