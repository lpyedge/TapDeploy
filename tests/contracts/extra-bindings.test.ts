import { afterEach, expect, it, vi } from "vitest";
import type { ConfigV3 } from "../../src/manifest/config-v3.js";
import { graphHonoFixture } from "./graph-hono-fixture.js";

afterEach(() => vi.unstubAllGlobals());

const enc = new TextEncoder();
const code = "export default { fetch() { return new Response('ok'); } };";
const config: ConfigV3 = {
  schemaVersion: 3, app: { id: "example/extras", name: "Extras" }, source: { allowLocalZip: true },
  capabilities: ["workers", "r2"], extraBindings: [{ kind: "r2" }],
};
const files = {
  "wrangler.jsonc": enc.encode(JSON.stringify({ name: "api", main: "worker/main.mjs", compatibility_date: "2026-10-17" })),
  "worker/main.mjs": enc.encode(code),
};

it("creates an explicitly new extra bucket before binding it to the Worker", async () => {
  const f = await graphHonoFixture({ ...config, extraBindings: [{ kind: "r2" }] }, files);
  const response = await f.plan({ extraBindings: [{ kind: "r2", name: "new-photos", mode: "create" }] });
  const body = await response.json() as typeof f.plannedBody;
  expect(response.status, JSON.stringify(body)).toBe(200);
  expect(body.graphPlan.blocked, JSON.stringify(body.graphPlan)).toBe(false);
  const step = f.makeStep(body);
  const created = await step("main", "r2", "create", "new-photos", "create-r2-buckets");
  expect(created.status, await created.clone().text()).toBe(200);
  const receipt = (await created.json() as { phaseReceipt: unknown }).phaseReceipt;
  const worker = await step("main", "worker", "create", "api", "create-worker", { receipts: [receipt] });
  expect(worker.status, await worker.clone().text()).toBe(200);
  expect(f.workers.get("api")?.versions[0]?.bindings).toContainEqual({ name: "R2_NEW_PHOTOS", type: "r2_bucket", bucket_name: "new-photos" });
});

it("refuses a new extra resource when its name already exists", async () => {
  const f = await graphHonoFixture({ ...config, extraBindings: [{ kind: "r2" }] }, files);
  f.buckets.push({ name: "photos", id: "bucket-photos" });
  const response = await f.plan({ extraBindings: [{ kind: "r2", name: "photos", mode: "create" }] });
  const body = await response.json() as typeof f.plannedBody;
  expect(response.status !== 200 || body.graphPlan.blocked).toBe(true);
  expect(f.writes()).toEqual([]);
});

it("refuses creation if a resource appears after approval, without adopting it", async () => {
  const f = await graphHonoFixture(config, files);
  const response = await f.plan({ extraBindings: [{ kind: "r2", name: "new-photos", mode: "create" }] });
  const body = await response.json() as typeof f.plannedBody;
  expect(body.graphPlan.blocked).toBe(false);
  f.buckets.push({ name: "new-photos", id: "someone-else" });
  const step = await f.makeStep(body)("main", "r2", "create", "new-photos", "create-r2-buckets");
  expect(step.status).toBe(409);
  expect(f.writes()).toEqual([]);
});

it("plans more than the former per-kind limit without modifying existing buckets", async () => {
  const f = await graphHonoFixture(config, files);
  const choices = Array.from({ length: 20 }, (_, i) => ({ kind: "r2", name: `shared-${i}`, mode: "existing" }));
  f.buckets.push(...choices.map(({ name }) => ({ name, id: `bucket-${name}` })));
  const response = await f.plan({ extraBindings: choices });
  const body = await response.json() as typeof f.plannedBody;
  expect(response.status, JSON.stringify(body)).toBe(200);
  expect(body.graphPlan.blocked, JSON.stringify(body.graphPlan)).toBe(false);
  expect(f.writes()).toEqual([]);
});

it.each([
  { kind: "kv" as const, capability: "kv" as const, name: "new-cache", resource: "kv", phase: "create-kv-namespaces", expected: { name: "KV_NEW_CACHE", type: "kv_namespace", namespace_id: "b".repeat(32) } },
  { kind: "d1" as const, capability: "d1" as const, name: "new-db", resource: "d1", phase: "create-d1-databases", expected: { name: "D1_NEW_DB", type: "d1", id: "d".repeat(32) } },
  { kind: "queue" as const, capability: "queues" as const, name: "new-queue", resource: "queue", phase: "create-queues", expected: { name: "QUEUE_NEW_QUEUE", type: "queue", queue_name: "new-queue" } },
  { kind: "vectorize" as const, capability: "vectorize" as const, name: "new-index", resource: "vectorize", phase: "create-vectorize-indexes", expected: { name: "VECTORIZE_NEW_INDEX", type: "vectorize", index_name: "new-index" } },
])("creates and binds a new $kind resource", async ({ kind, capability, name, resource, phase, expected }) => {
  const f = await graphHonoFixture({ ...config, capabilities: ["workers", capability], extraBindings: [{ kind }] }, files);
  const choice = { kind, name, mode: "create", ...(kind === "vectorize" ? { dimensions: 768, metric: "cosine" } : {}) };
  const response = await f.plan({ extraBindings: [choice], paidRiskConfirmed: true });
  const body = await response.json() as typeof f.plannedBody;
  expect(response.status, JSON.stringify(body)).toBe(200);
  expect(body.graphPlan.blocked, JSON.stringify(body.graphPlan)).toBe(false);
  const step = f.makeStep(body);
  const created = await step("main", resource, "create", name, phase);
  expect(created.status, await created.clone().text()).toBe(200);
  const receipt = (await created.json() as { phaseReceipt: unknown }).phaseReceipt;
  const worker = await step("main", "worker", "create", "api", "create-worker", { receipts: [receipt] });
  expect(worker.status, await worker.clone().text()).toBe(200);
  expect(f.workers.get("api")?.versions[0]?.bindings).toContainEqual(expected);
});

it("binds an existing queue as producer without changing its consumers", async () => {
  const f = await graphHonoFixture({ ...config, capabilities: ["workers", "queues"], extraBindings: [{ kind: "queue" }] }, files, "node", { queues: [{ name: "shared-queue", consumers: [{ script: "other-worker" }] }] });
  const response = await f.plan({ extraBindings: [{ kind: "queue", name: "shared-queue", mode: "existing" }], paidRiskConfirmed: true });
  const body = await response.json() as typeof f.plannedBody;
  expect(body.graphPlan.blocked, JSON.stringify(body.graphPlan)).toBe(false);
  const worker = await f.makeStep(body)("main", "worker", "create", "api", "create-worker");
  expect(worker.status, await worker.clone().text()).toBe(200);
  expect(f.workers.get("api")?.versions[0]?.bindings).toContainEqual({ name: "QUEUE_SHARED_QUEUE", type: "queue", queue_name: "shared-queue" });
  expect(f.writes().some((call) => call.path.includes("/queues"))).toBe(false);
});

it("binds an existing bucket the operator picked: no bucket is created, the version carries the binding", async () => {
  const f = await graphHonoFixture(config, files);
  f.buckets.push({ name: "photos", id: "bucket-photos" });
  const planned = await f.plan({ extraBindings: [{ kind: "r2", name: "photos", mode: "existing" }] });
  const body = await planned.json() as typeof f.plannedBody;
  expect(planned.status, JSON.stringify(body)).toBe(200);
  expect(body.graphPlan.blocked, JSON.stringify(body.graphPlan)).toBe(false);
  const created = await f.makeStep(body)("main", "worker", "create", "api", "create-worker");
  expect(created.status, await created.clone().text()).toBe(200);
  expect(f.workers.get("api")?.versions[0]?.bindings).toContainEqual({ name: "R2_PHOTOS", type: "r2_bucket", bucket_name: "photos" });
  expect(f.writes().some((call) => call.path.endsWith("/r2/buckets"))).toBe(false);
});

it("blocks the plan, before any write, when the picked bucket is not in the account: extras are never created", async () => {
  const f = await graphHonoFixture(config, files);
  const planned = await f.plan({ extraBindings: [{ kind: "r2", name: "nowhere", mode: "existing" }] });
  const body = await planned.json() as typeof f.plannedBody;
  expect(body.graphPlan.blocked).toBe(true);
  expect(f.writes()).toEqual([]);
});

it("refuses a kind the config does not allow and a bucket the app already uses", async () => {
  const f = await graphHonoFixture(config, files);
  for (const extraBindings of [
    [{ kind: "kv", name: "cache", mode: "existing" }],
  ]) {
    const response = await f.plan({ extraBindings });
    expect(response.status).toBe(400);
    expect((await response.json() as { error: string }).error).toBe("INVALID_EXTRA_BINDING");
  }
  const withOwn = await graphHonoFixture(
    { ...config, resources: [{ kind: "r2", name: "system" }] },
    { ...files, "wrangler.jsonc": enc.encode(JSON.stringify({ name: "api", main: "worker/main.mjs", compatibility_date: "2026-10-17", r2_buckets: [{ binding: "R2_STORAGE", bucket_name: "system" }] })) },
  );
  const own = await withOwn.plan({ extraBindings: [{ kind: "r2", name: "system", mode: "existing" }] });
  expect(own.status).toBe(400);
});

it("binds an existing KV namespace by its resolved id", async () => {
  const f = await graphHonoFixture({ ...config, capabilities: ["workers", "kv"], extraBindings: [{ kind: "kv" }] }, files);
  f.namespaces.push({ title: "Shared Cache", id: "kv-shared" });
  const planned = await f.plan({ extraBindings: [{ kind: "kv", name: "Shared Cache", mode: "existing" }] });
  const body = await planned.json() as typeof f.plannedBody;
  expect(body.graphPlan.blocked, JSON.stringify(body.graphPlan)).toBe(false);
  const created = await f.makeStep(body)("main", "worker", "create", "api", "create-worker");
  expect(created.status, await created.clone().text()).toBe(200);
  expect(f.workers.get("api")?.versions[0]?.bindings).toContainEqual({ name: "KV_SHARED_CACHE", type: "kv_namespace", namespace_id: "kv-shared" });
  expect(f.writes().some((call) => call.path.endsWith("/storage/kv/namespaces"))).toBe(false);
});

it("an upgrade carries over what the Worker is already bound to, adds a new pick, and never creates or touches a bucket", async () => {
  const f = await graphHonoFixture(config, files);
  f.buckets.push({ name: "photos", id: "bucket-photos" }, { name: "videos", id: "bucket-videos" });
  // Install, activated: the Worker serves a version with the first extra binding.
  const first = await (await f.plan({ extraBindings: [{ kind: "r2", name: "photos", mode: "existing" }] })).json() as typeof f.plannedBody;
  const created = await f.makeStep(first)("main", "worker", "create", "api", "create-worker");
  const createdBody = await created.json() as { phaseReceipt: unknown; result: { versionId: string } };
  expect((await f.makeStep(first)("main", "deployment", "create", "api", "activate", { versionId: createdBody.result.versionId, receipts: [createdBody.phaseReceipt] })).status).toBe(200);

  const upgrade = async (extraBindings?: unknown) => {
    const planned = await f.plan({ mode: "upgrade", ...(extraBindings ? { extraBindings } : {}) });
    const body = await planned.json() as typeof f.plannedBody;
    expect(planned.status, JSON.stringify(body)).toBe(200);
    expect(body.graphPlan.blocked, JSON.stringify(body.graphPlan)).toBe(false);
    const step = f.makeStep(body);
    const version = await step("main", "worker", "update", "api", "create-version");
    expect(version.status, await version.clone().text()).toBe(200);
    const versionBody = await version.json() as { phaseReceipt: unknown; result: { versionId: string } };
    expect((await step("main", "deployment", "create", "api", "activate", { versionId: versionBody.result.versionId, receipts: [versionBody.phaseReceipt] })).status).toBe(200);
    return f.workers.get("api")!.versions[0]!.bindings;
  };

  // Nothing sent: the binding the Worker has is carried over, not dropped.
  expect(await upgrade()).toContainEqual({ name: "R2_PHOTOS", type: "r2_bucket", bucket_name: "photos" });
  // A new pick is added next to it.
  const both = await upgrade([{ kind: "r2", name: "videos", mode: "existing" }]);
  expect(both).toContainEqual({ name: "R2_PHOTOS", type: "r2_bucket", bucket_name: "photos" });
  expect(both).toContainEqual({ name: "R2_VIDEOS", type: "r2_bucket", bucket_name: "videos" });
  expect(f.buckets.map((bucket) => bucket.name)).toEqual(["photos", "videos"]);
  expect(f.writes().some((call) => call.path.endsWith("/r2/buckets"))).toBe(false);
});
