import { describe, expect, it } from "vitest";
import { applyExtraBindings, parseExtraBindings } from "../../src/core/planning/extra-bindings.js";
import type { DeploySpec } from "../../src/core/deploy-spec.js";
import { assertConfigV3Safe, validateConfigV3Entry, type ConfigV3 } from "../../src/manifest/config-v3.js";

const config = { schemaVersion: 3, app: { id: "a/b", name: "B" }, source: { allowLocalZip: true }, capabilities: ["workers", "r2", "kv", "vectorize"], extraBindings: [{ kind: "r2" }, { kind: "kv" }, { kind: "vectorize" }] } as ConfigV3;
const spec = (): DeploySpec => ({
  schemaVersion: 1, project: { id: "a/b", version: "v" }, assets: [], inputs: {}, targetKind: "workers",
  cloudflare: { workerName: "w", r2: [{ binding: "R2_STORAGE", bucketName: "system", createIfMissing: true }], d1: [], kv: [], queues: [], hyperdrive: [], vectorize: [], secretsStore: [], runtimeBindings: [], cron: [], secrets: {} },
  wrangler: { r2_buckets: [], vars: {} },
} as unknown as DeploySpec);

describe("extra resource choices", () => {
  it("requires an explicit mode and refuses duplicates or undeclared kinds", () => {
    expect(parseExtraBindings(config, [{ kind: "r2", name: "x" }])).toMatchObject({ ok: false });
    expect(parseExtraBindings(config, [{ kind: "d1", name: "x", mode: "create" }])).toMatchObject({ ok: false });
    expect(parseExtraBindings(config, [{ kind: "r2", name: "x", mode: "create" }, { kind: "r2", name: "x", mode: "existing" }])).toMatchObject({ ok: false });
  });
  it("does not impose a configured quantity limit", () => {
    expect(parseExtraBindings(config, Array.from({ length: 20 }, (_, i) => ({ kind: "r2", name: `bucket-${i}`, mode: "existing" })))).toMatchObject({ ok: true });
  });
  it("requires a complete Vectorize schema only when creating", () => {
    expect(parseExtraBindings(config, [{ kind: "vectorize", name: "idx", mode: "create" }])).toMatchObject({ ok: false });
    expect(parseExtraBindings(config, [{ kind: "vectorize", name: "idx", mode: "create", dimensions: 768, metric: "cosine" }])).toMatchObject({ ok: true });
    expect(parseExtraBindings(config, [{ kind: "vectorize", name: "idx", mode: "existing", dimensions: 768 }])).toMatchObject({ ok: false });
  });
  it("projects existing and new choices into both sealed spec views", () => {
    const specs = { main: spec() };
    expect(applyExtraBindings(specs, config, [{ kind: "r2", name: "photos", mode: "create" }, { kind: "kv", name: "cache", mode: "existing" }])).toMatchObject({ ok: true });
    expect(specs.main.cloudflare.r2.at(-1)).toEqual({ binding: "R2_PHOTOS", bucketName: "photos", createIfMissing: true });
    expect(specs.main.cloudflare.kv[0]).toEqual({ binding: "KV_CACHE", namespaceName: "cache", createIfMissing: false });
    expect(specs.main.wrangler.r2_buckets).toContainEqual({ binding: "R2_PHOTOS", bucket_name: "photos" });
  });
  it("refuses binding the release's own resource twice", () => {
    expect(applyExtraBindings({ main: spec() }, config, [{ kind: "r2", name: "system", mode: "existing" }])).toMatchObject({ ok: false });
  });
  it("uses stable names and avoids existing binding names", () => {
    const taken = () => {
      const value = spec();
      value.cloudflare.r2.push({ binding: "R2_PHOTOS", bucketName: "other", createIfMissing: false });
      return value;
    };
    const choice = [{ kind: "r2", name: "photos", mode: "existing" }];
    expect(applyExtraBindings({ main: taken() }, config, choice)).toMatchObject({ ok: true, value: [{ binding: "R2_PHOTOS_2" }] });
    expect(applyExtraBindings({ main: taken() }, config, choice)).toMatchObject({ ok: true, value: [{ binding: "R2_PHOTOS_2" }] });
    expect(applyExtraBindings({ main: spec() }, config, choice)).toMatchObject({ ok: true, value: [{ binding: "R2_PHOTOS" }] });
  });
  it("requires a Worker and resolves an explicitly named target", () => {
    const choice = [{ kind: "r2", name: "photos", mode: "existing" }];
    expect(applyExtraBindings({ site: { ...spec(), targetKind: "pages" } }, config, choice)).toMatchObject({ ok: false });
    expect(applyExtraBindings({ a: spec(), b: spec() }, config, choice)).toMatchObject({ ok: false });
    expect(applyExtraBindings({ a: spec(), b: spec() }, { ...config, extraBindings: [{ kind: "r2", unit: "b" }] }, choice)).toMatchObject({ ok: true, value: [{ unitId: "b" }] });
  });
  it("requires declared capabilities and valid unit ownership", () => {
    const base = { ...config, capabilities: ["workers"] } as ConfigV3;
    expect(assertConfigV3Safe(base).map((issue) => issue.field)).toContain("extraBindings.r2");
    const two = { ...config, units: [{ id: "a", kind: "worker", wrangler: "a/w.jsonc" }, { id: "b", kind: "worker", wrangler: "b/w.jsonc" }] } as ConfigV3;
    expect(assertConfigV3Safe({ ...two, extraBindings: [{ kind: "r2" }] }).length).toBeGreaterThan(0);
    expect(assertConfigV3Safe({ ...two, extraBindings: [{ kind: "r2", unit: "b" }] })).toEqual([]);
    expect(assertConfigV3Safe({ ...two, extraBindings: [{ kind: "r2", unit: "zzz" }] }).length).toBeGreaterThan(0);
  });
  it("rejects the obsolete max configuration", () => {
    expect(validateConfigV3Entry({ ...config, extraBindings: [{ kind: "r2", max: 2 }] }).errors).not.toEqual([]);
  });
});
