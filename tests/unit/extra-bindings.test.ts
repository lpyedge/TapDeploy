import { describe, expect, it } from "vitest";
import { applyExtraBindings, parseExtraBindings } from "../../src/core/planning/extra-bindings.js";
import type { DeploySpec } from "../../src/core/deploy-spec.js";
import { assertConfigV3Safe, validateConfigV3Entry, type ConfigV3 } from "../../src/manifest/config-v3.js";

const config = {
  schemaVersion: 3, app: { id: "a/b", name: "B" }, source: { allowLocalZip: true },
  capabilities: ["workers", "r2", "kv", "d1"],
  inputs: [{ key: "SECRET_ONE", type: "secret", label: "S" }],
  extraBindings: [{ kind: "r2", max: 2 }, { kind: "kv" }],
} as ConfigV3;

const spec = (): DeploySpec => ({
  schemaVersion: 1, project: { id: "a/b", version: "v" }, assets: [], inputs: {}, targetKind: "workers",
  cloudflare: {
    workerName: "w", r2: [{ binding: "R2_STORAGE", bucketName: "system", createIfMissing: true }], d1: [], kv: [], queues: [],
    hyperdrive: [], vectorize: [], secretsStore: [], runtimeBindings: [], cron: [], secrets: { SECRET_ONE: "prompt-on-install" },
  },
  wrangler: { r2_buckets: [], vars: { MODE: "x" } },
} as unknown as DeploySpec);

describe("parseExtraBindings", () => {
  it("accepts nothing, or a list within what the config allows", () => {
    expect(parseExtraBindings(config, undefined)).toEqual({ ok: true, value: [] });
    expect(parseExtraBindings(config, [{ kind: "r2", name: "photos" }, { kind: "kv", name: "My Cache" }])).toMatchObject({ ok: true });
  });
  it("refuses a kind the app does not allow, too many, duplicates and bad names", () => {
    expect(parseExtraBindings(config, [{ kind: "d1", name: "db" }])).toMatchObject({ ok: false });
    expect(parseExtraBindings(config, [{ kind: "r2", name: "a" }, { kind: "r2", name: "b" }, { kind: "r2", name: "c" }])).toMatchObject({ ok: false, detail: expect.stringContaining("at most 2") });
    expect(parseExtraBindings(config, [{ kind: "r2", name: "a" }, { kind: "r2", name: "a" }])).toMatchObject({ ok: false });
    expect(parseExtraBindings(config, [{ kind: "r2", name: "" }])).toMatchObject({ ok: false });
    expect(parseExtraBindings(config, "r2")).toMatchObject({ ok: false });
    expect(parseExtraBindings({ ...config, extraBindings: undefined }, [{ kind: "r2", name: "a" }])).toMatchObject({ ok: false });
  });
});

describe("applyExtraBindings", () => {
  it("binds existing resources under generated names and never asks to create them", () => {
    const specs = { main: spec() };
    const result = applyExtraBindings(specs, config, [{ kind: "r2", name: "my-photos" }, { kind: "kv", name: "My Cache" }]);
    expect(result).toEqual({ ok: true, value: [
      { kind: "kv", name: "My Cache", unitId: "main", binding: "KV_MY_CACHE" },
      { kind: "r2", name: "my-photos", unitId: "main", binding: "R2_MY_PHOTOS" },
    ] });
    expect(specs.main.cloudflare.r2.at(-1)).toEqual({ binding: "R2_MY_PHOTOS", bucketName: "my-photos", createIfMissing: false });
    expect(specs.main.cloudflare.kv[0]).toEqual({ binding: "KV_MY_CACHE", namespaceName: "My Cache", createIfMissing: false });
    expect(specs.main.cloudflare.r2[0]!.createIfMissing).toBe(true);
  });
  it("gives the same name to the same resource on every plan, and avoids names already in use", () => {
    const taken = () => {
      const value = spec();
      value.cloudflare.r2.push({ binding: "R2_PHOTOS", bucketName: "other", createIfMissing: false });
      return value;
    };
    expect(applyExtraBindings({ main: taken() }, config, [{ kind: "r2", name: "photos" }])).toMatchObject({ ok: true, value: [{ binding: "R2_PHOTOS_2" }] });
    expect(applyExtraBindings({ main: taken() }, config, [{ kind: "r2", name: "photos" }])).toMatchObject({ ok: true, value: [{ binding: "R2_PHOTOS_2" }] });
    expect(applyExtraBindings({ main: spec() }, config, [{ kind: "r2", name: "photos" }])).toMatchObject({ ok: true, value: [{ binding: "R2_PHOTOS" }] });
  });
  it("refuses the app's own resource, so the system bucket cannot be bound a second time", () => {
    expect(applyExtraBindings({ main: spec() }, config, [{ kind: "r2", name: "system" }])).toMatchObject({ ok: false, detail: expect.stringContaining("already used") });
  });
  it("needs a Worker to bind to", () => {
    const pages = { ...spec(), targetKind: "pages" } as DeploySpec;
    expect(applyExtraBindings({ site: pages }, config, [{ kind: "r2", name: "a" }])).toMatchObject({ ok: false });
    expect(applyExtraBindings({ a: spec(), b: spec() }, config, [{ kind: "r2", name: "a" }])).toMatchObject({ ok: false });
    expect(applyExtraBindings({ a: spec(), b: spec() }, { ...config, extraBindings: [{ kind: "r2", unit: "b" }] } as ConfigV3, [{ kind: "r2", name: "x" }])).toMatchObject({ ok: true, value: [{ unitId: "b" }] });
  });
});

describe("extraBindings in the config", () => {
  const base = { schemaVersion: 3, app: { id: "a/b", name: "B" }, source: { allowLocalZip: true }, capabilities: ["workers", "r2"] };
  it("validates against the schema and needs the kind's capability", () => {
    expect(validateConfigV3Entry({ ...base, extraBindings: [{ kind: "r2", max: 4, label: "Buckets" }] }).errors).toEqual([]);
    expect(validateConfigV3Entry({ ...base, extraBindings: [{ kind: "queue" }] }).errors).not.toEqual([]);
    expect(validateConfigV3Entry({ ...base, extraBindings: [{ kind: "r2", max: 99 }] }).errors).not.toEqual([]);
    expect(assertConfigV3Safe({ ...base, extraBindings: [{ kind: "kv" }] } as unknown as ConfigV3).map((i) => i.field)).toContain("extraBindings.kv");
    expect(assertConfigV3Safe({ ...base, extraBindings: [{ kind: "r2" }] } as unknown as ConfigV3)).toEqual([]);
  });
  it("needs a named unit when there are several Workers, and a Worker unit that exists", () => {
    const two = { ...base, units: [{ id: "a", kind: "worker", wrangler: "a/w.jsonc" }, { id: "b", kind: "worker", wrangler: "b/w.jsonc" }] };
    expect(assertConfigV3Safe({ ...two, extraBindings: [{ kind: "r2" }] } as unknown as ConfigV3).length).toBeGreaterThan(0);
    expect(assertConfigV3Safe({ ...two, extraBindings: [{ kind: "r2", unit: "b" }] } as unknown as ConfigV3)).toEqual([]);
    expect(assertConfigV3Safe({ ...two, extraBindings: [{ kind: "r2", unit: "zzz" }] } as unknown as ConfigV3).length).toBeGreaterThan(0);
  });
});
