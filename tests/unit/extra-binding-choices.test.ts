import { describe, expect, it } from "vitest";
import { extraBindingRows, requestExtraBindings } from "../../src/web/extra-binding-choices.js";
import { declaredExtraBindings } from "../../src/web/config-inputs.js";
import type { InventoryEnvelope, ReleaseResourceName } from "../../src/web/api.js";

const declared = declaredExtraBindings(JSON.stringify({ extraBindings: [{ kind: "r2", label: "File buckets" }, { kind: "kv" }, { kind: "queue" }] }));
const release: ReleaseResourceName[] = [{ key: "r2:system", kind: "r2", name: "system", bindings: [{ unitId: "main", binding: "R2_STORAGE" }] }];
const inventory: InventoryEnvelope = {
  accountId: "a",
  names: { r2: ["photos", "system", "videos"], kv: ["cache"] },
  bindings: [
    { binding: "R2_STORAGE", kind: "r2", name: "system" },
    { binding: "R2_PHOTOS", kind: "r2", name: "photos" },
    { binding: "KV_GONE", kind: "kv", name: "gone" },
  ],
};

describe("declaredExtraBindings", () => {
  it("reads the allowed kinds with their limit and label, and ignores kinds it cannot bind", () => {
    expect(declared).toEqual([{ kind: "r2", label: "File buckets" }, { kind: "kv", label: null }, { kind: "queue", label: null }]);
  });
});

describe("extraBindingRows", () => {
  it("never offers what the app itself uses, and starts empty on install", () => {
    const [r2, kv] = extraBindingRows(declared, release, "install", inventory, {});
    expect(r2).toMatchObject({ label: "File buckets", options: ["photos", "videos"], bound: [], selected: [], missing: [] });
    expect(kv).toMatchObject({ label: "KV namespaces", options: ["cache"], selected: [] });
    expect(requestExtraBindings([r2!, kv!])).toBeUndefined();
  });
  it("shows what an upgrade target is bound to as bound, not offered again and not sent again", () => {
    const [r2, kv] = extraBindingRows(declared, release, "upgrade", inventory, {});
    expect(r2).toMatchObject({ bound: ["photos"], options: ["videos"], selected: [] });
    expect(kv).toMatchObject({ bound: ["gone"], selected: [] });
    expect(requestExtraBindings([r2!, kv!])).toBeUndefined();
  });
  it("sends only the new picks, and flags a pick that is no longer in the account", () => {
    const draft = (name: string) => ({ name, mode: "existing" as const, dimensions: "", metric: "cosine" as const });
    const [r2] = extraBindingRows(declared, release, "upgrade", inventory, { r2: [draft("videos"), draft("deleted")] });
    expect(r2!.missing).toEqual(["deleted is not available in this account."]);
    expect(requestExtraBindings([r2!])).toEqual([{ kind: "r2", name: "videos", mode: "existing" }, { kind: "r2", name: "deleted", mode: "existing" }]);
  });
});
