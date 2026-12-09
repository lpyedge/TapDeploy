// Configure-step choices for the app's extra bindings (config `extraBindings`): existing account resources the
// operator binds to the Worker next to the release's own. Nothing is chosen until the operator ticks something.
// An upgrade carries over every binding the live Worker has and the release does not declare (see createVersion), so
// what the Worker is bound to today is shown as already bound and is not sent again; only new picks go to the plan.
// The server re-validates the list.

import type { InventoryEnvelope, ReleaseResourceName } from "./api.js";
import type { DeclaredExtraBinding } from "./config-inputs.js";

export interface ExtraBindingRow {
  kind: DeclaredExtraBinding["kind"];
  label: string;
  max: number;
  /** Existing resources the operator may pick: the account's, minus what the app uses or is already bound to. */
  options: string[];
  /** Upgrade: resources the live Worker is bound to besides the release's own. They stay bound. */
  bound: string[];
  /** New picks: the only ones sent with the plan. */
  selected: string[];
  /** Selected but no longer in the account (or not readable): shown, and refused by the server's plan. */
  missing: string[];
}

export function extraBindingRows(
  declared: readonly DeclaredExtraBinding[],
  releaseResources: readonly ReleaseResourceName[],
  mode: "install" | "upgrade",
  inventory: InventoryEnvelope | null,
  chosen: Readonly<Record<string, readonly string[]>>,
): ExtraBindingRow[] {
  const releaseBindings = new Set(releaseResources.flatMap((item) => item.bindings.map((binding) => binding.binding)));
  return declared.map((extra) => {
    const own = new Set(releaseResources.filter((item) => item.kind === extra.kind).map((item) => item.name));
    const available = inventory?.names[extra.kind] ?? [];
        const bound = mode === "upgrade"
      ? [...new Set((inventory?.bindings ?? []).filter((live) => live.kind === extra.kind && !releaseBindings.has(live.binding) && !own.has(live.name)).map((live) => live.name))].sort()
      : [];
    const selected = [...new Set(chosen[extra.kind] ?? [])].sort();
    return {
      kind: extra.kind,
      label: extra.label ?? DEFAULT_LABEL[extra.kind],
      max: extra.max,
      options: available.filter((name) => !own.has(name) && !bound.includes(name)),
      bound,
      selected,
      missing: inventory ? selected.filter((name) => !available.includes(name)) : [],
    };
  });
}

const DEFAULT_LABEL = { r2: "R2 buckets", kv: "KV namespaces", d1: "D1 databases", vectorize: "Vectorize indexes" } as const;

/** The plan request's `extraBindings`: every new pick, or undefined when there is none. */
export function requestExtraBindings(rows: readonly ExtraBindingRow[]): Array<{ kind: string; name: string }> | undefined {
  const list = rows.flatMap((row) => row.selected.map((name) => ({ kind: row.kind, name })));
  return list.length > 0 ? list : undefined;
}
