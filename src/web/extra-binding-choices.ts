import type { InventoryEnvelope, ReleaseResourceName } from "./api.js";
import type { DeclaredExtraBinding } from "./config-inputs.js";

export interface ExtraDraft {
  mode: "existing" | "create";
  name: string;
  dimensions: string;
  metric: "cosine" | "euclidean" | "dot-product";
}

export interface ExtraBindingRow {
  kind: DeclaredExtraBinding["kind"];
  label: string;
  options: string[];
  bound: string[];
  selected: ExtraDraft[];
  missing: string[];
}

export function extraBindingRows(
  declared: readonly DeclaredExtraBinding[],
  releaseResources: readonly ReleaseResourceName[],
  mode: "install" | "upgrade",
  inventory: InventoryEnvelope | null,
  chosen: Readonly<Record<string, readonly ExtraDraft[]>>,
): ExtraBindingRow[] {
  const releaseBindings = new Set(releaseResources.flatMap((item) => item.bindings.map((binding) => binding.binding)));
  return declared.map((extra) => {
    const own = new Set(releaseResources.filter((item) => item.kind === extra.kind).map((item) => item.name));
    const available = inventory?.names[extra.kind] ?? [];
    const bound = mode === "upgrade"
      ? [...new Set((inventory?.bindings ?? []).filter((live) => live.kind === extra.kind && !releaseBindings.has(live.binding) && !own.has(live.name)).map((live) => live.name))].sort()
      : [];
    const selected = [...(chosen[extra.kind] ?? [])];
    const seen = new Set<string>();
    const missing = selected.flatMap((choice) => {
      const name = choice.name.trim();
      const duplicate = seen.has(name);
      seen.add(name);
      if (!name) return ["Enter or select a resource name."];
      if (duplicate || own.has(name) || bound.includes(name)) return [`${name} is already selected or bound.`];
      if (choice.mode === "existing" && inventory && !available.includes(name)) return [`${name} is not available in this account.`];
      if (choice.mode === "create" && !/^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])$/.test(name)) return ["New names must be 3–63 lowercase letters, digits or dashes, starting and ending with a letter or digit."];
      if (choice.mode === "create" && available.includes(name)) return [`${name} already exists; select it instead or use another name.`];
      if (choice.mode === "create" && extra.kind === "vectorize" && (!/^\d+$/.test(choice.dimensions) || Number(choice.dimensions) < 1 || Number(choice.dimensions) > 1536)) return ["Enter Vectorize dimensions from 1 to 1536."];
      return [];
    });
    return { kind: extra.kind, label: extra.label ?? DEFAULT_LABEL[extra.kind], options: available.filter((name) => !own.has(name) && !bound.includes(name)), bound, selected, missing };
  });
}

const DEFAULT_LABEL = { r2: "R2 buckets", kv: "KV namespaces", d1: "D1 databases", queue: "Queues (producer)", vectorize: "Vectorize indexes" } as const;

export function requestExtraBindings(rows: readonly ExtraBindingRow[]): Array<{ kind: string; name: string; mode: "existing" | "create"; dimensions?: number; metric?: ExtraDraft["metric"] }> | undefined {
  const list = rows.flatMap((row) => row.selected.map((choice) => ({
    kind: row.kind, name: choice.name.trim(), mode: choice.mode,
    ...(row.kind === "vectorize" && choice.mode === "create" ? { dimensions: Number(choice.dimensions), metric: choice.metric } : {}),
  })));
  return list.length > 0 ? list : undefined;
}
