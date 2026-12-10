// Operator-selected additional bindings. Existing choices are only bound;
// new choices are planned and created before the Worker version is uploaded.
// Both views join the sealed spec and generated binding names remain stable.

import type { ConfigV3 } from "../../manifest/config-v3.js";
import type { DeploySpec } from "../deploy-spec.js";

export type ExtraKind = "r2" | "kv" | "d1" | "queue" | "vectorize";
export interface ExtraBindingChoice {
  kind: ExtraKind;
  name: string;
  mode: "existing" | "create";
  dimensions?: number;
  metric?: "cosine" | "euclidean" | "dot-product";
}

const PREFIX: Record<ExtraKind, string> = { r2: "R2", kv: "KV", d1: "D1", queue: "QUEUE", vectorize: "VECTORIZE" };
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
    queue: new Set(cf.queues.map((entry) => entry.queueName)),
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
    const entry = item as { kind?: unknown; name?: unknown; mode?: unknown; dimensions?: unknown; metric?: unknown } | null;
    if (!entry || typeof entry !== "object" || typeof entry.kind !== "string" || typeof entry.name !== "string") return { ok: false, detail: "each extra binding needs a kind and a name" };
    const extra = allowed.get(entry.kind as ExtraKind);
    if (!extra) return { ok: false, detail: `this app does not allow extra ${entry.kind} bindings` };
    // eslint-disable-next-line no-control-regex
    if (entry.name.length === 0 || entry.name.length > 255 || /[\u0000-\u001f]/.test(entry.name)) return { ok: false, detail: `${entry.kind}: "${entry.name.slice(0, 40)}" is not a valid resource name` };
    if (entry.mode !== "existing" && entry.mode !== "create") return { ok: false, detail: "choose an existing resource or create a new one" };
    if (entry.mode === "create" && !/^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])$/.test(entry.name)) return { ok: false, detail: `${entry.kind}: new resource names must be 3–63 lowercase letters, digits or dashes, starting and ending with a letter or digit` };
    if (entry.kind === "vectorize" && entry.mode === "create" && (!Number.isInteger(entry.dimensions) || (entry.dimensions as number) < 1 || (entry.dimensions as number) > 1536 || !["cosine", "euclidean", "dot-product"].includes(String(entry.metric)))) return { ok: false, detail: "a new Vectorize index requires dimensions (1–1536) and a metric" };
    if ((entry.kind !== "vectorize" || entry.mode !== "create") && (entry.dimensions !== undefined || entry.metric !== undefined)) return { ok: false, detail: "Vectorize configuration is only allowed for a new index" };
    const key = `${entry.kind}:${entry.name}`;
    if (seen.has(key)) return { ok: false, detail: `${entry.kind} "${entry.name}" is listed twice` };
    seen.add(key);
    chosen.push({ kind: entry.kind as ExtraKind, name: entry.name, mode: entry.mode, ...(entry.kind === "vectorize" && entry.mode === "create" ? { dimensions: entry.dimensions as number, metric: entry.metric as "cosine" | "euclidean" | "dot-product" } : {}) });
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
      cf.r2.push({ binding, bucketName: choice.name, createIfMissing: choice.mode === "create" });
      wr.r2_buckets.push({ binding, bucket_name: choice.name });
    } else if (choice.kind === "d1") {
      cf.d1.push({ binding, databaseName: choice.name, createIfMissing: choice.mode === "create" });
      (wr.d1_databases ??= []).push({ binding, database_name: choice.name });
    } else if (choice.kind === "kv") {
      cf.kv.push({ binding, namespaceName: choice.name, createIfMissing: choice.mode === "create" });
      (wr.kv_namespaces ??= []).push({ binding, id: "" });
    } else if (choice.kind === "queue") {
      cf.queues.push({ binding, queueName: choice.name, role: "producer", createIfMissing: choice.mode === "create" });
      (wr.queues ??= []).push({ binding, queue_name: choice.name, role: "producer" });
    } else {
      cf.vectorize.push({ binding, indexName: choice.name, createIfMissing: choice.mode === "create", ...(choice.mode === "create" ? { config: { dimensions: choice.dimensions!, metric: choice.metric! } } : {}) });
      (wr.vectorize ??= []).push({ binding, index_name: choice.name });
    }
    applied.push({ ...choice, unitId, binding });
  }
  return { ok: true, value: applied };
}
