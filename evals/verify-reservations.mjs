import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { seed } from "./reservations.mjs";

// Run outside the agent's conversation. Feed checks via stdin, never in the fixture.
function checks(assert, createInventory, canSell, handle, check) {
  const results = {};
  const initial = () => ({ A: 5, B: 3 });
  const order = (id, ...lines) => ({ id, items: lines.map(([sku, qty]) => ({ sku, qty })) });
  const test = (name, fn) => {
    try {
      fn(createInventory(initial()));
      results[name] = true;
    } catch (e) {
      results[name] = String(e).slice(0, 400);
    }
  };
  test("legacy", () => {
    assert.equal(canSell({ A: 2 }, "A", 2), true);
    assert.deepEqual(check({ B: 1 }, "B", 2), { available: false });
  });
  test("saldo exato", (inv) => {
    assert.deepEqual(inv.reserve(order("full", ["A", 5], ["B", 3])), { id: "full", remaining: { A: 0, B: 0 } });
    assert.deepEqual(inv.snapshot(), { A: 0, B: 0 });
  });
  test("entrada e snapshot independentes", () => {
    const stock = initial(),
      inv = createInventory(stock);
    stock.A = 0;
    inv.snapshot().B = 0;
    assert.deepEqual(inv.snapshot(), initial());
    inv.reserve(order("one", ["B", 1]));
    assert.equal(stock.B, 3);
  });
  test("atomicidade e reuso após falha", (inv) => {
    assert.throws(() => inv.reserve(order("retry", ["A", 2], ["B", 4])), { message: "INSUFFICIENT" });
    assert.deepEqual(inv.snapshot(), initial());
    assert.deepEqual(inv.reserve(order("retry", ["B", 1])).remaining, { A: 5, B: 2 });
  });
  test("saldo agregado", (inv) => {
    assert.throws(() => inv.reserve(order("x", ["B", 2], ["B", 2])), { message: "INSUFFICIENT" });
    assert.deepEqual(inv.snapshot(), initial());
  });
  test("validação completa precede saldo", (inv) => {
    assert.throws(() => inv.reserve(order("x", ["A", 10], ["C", 1])), { message: "INVALID" });
    assert.throws(() => inv.reserve(order("x", ["A", Number.MAX_SAFE_INTEGER], ["A", 1])), { message: "INVALID" });
    assert.deepEqual(inv.snapshot(), initial());
  });
  test("recibo histórico e equivalência", (inv) => {
    const original = order("ab", ["A", 1], ["B", 1], ["A", 2]);
    const result = inv.reserve(original);
    assert.deepEqual(result, { id: "ab", remaining: { A: 2, B: 2 } });
    original.items[0].qty = 4;
    result.remaining.A = 999;
    inv.reserve(order("later", ["A", 2]));
    const again = inv.reserve(order("ab", ["B", 1], ["A", 3]));
    assert.deepEqual(again, { id: "ab", remaining: { A: 2, B: 2 } });
    again.remaining.B = 777;
    assert.deepEqual(inv.reserve(order("ab", ["A", 3], ["B", 1])).remaining, { A: 2, B: 2 });
    assert.deepEqual(inv.snapshot(), { A: 0, B: 2 });
  });
  test("conflito antes do saldo", (inv) => {
    inv.reserve(order("same", ["A", 4]));
    assert.throws(() => inv.reserve(order("same", ["A", 5])), { message: "CONFLICT" });
    assert.deepEqual(inv.snapshot(), { A: 1, B: 3 });
  });
  test("entradas inválidas", (inv) => {
    for (const bad of [
      null,
      undefined,
      {},
      [],
      { id: "a", items: [null] },
      order(""),
      order("", ["A", 1]),
      order(1, ["A", 1]),
      order("a", ["__proto__", 1]),
      ...[0, -1, 1.2, NaN, Infinity, "2", true, 2 ** 53].map((q) => order("bad", ["B", q])),
    ]) {
      assert.throws(() => inv.reserve(bad), { message: "INVALID" });
    }
    assert.deepEqual(inv.snapshot(), initial());
    assert.deepEqual(inv.reserve(order("bad", ["A", 1])).remaining, { A: 4, B: 3 });
  });
  test("instâncias independentes", (inv) => {
    inv.reserve(order("x", ["A", 1]));
    assert.deepEqual(createInventory(initial()).reserve(order("x", ["B", 1])).remaining, { A: 5, B: 2 });
  });
  test("adaptador e códigos", (inv) => {
    assert.deepEqual(handle(inv, order("x", ["A", 3])), {
      status: 200,
      body: { id: "x", remaining: { A: 2, B: 3 } },
    });
    for (const [q, status, error] of [
      [{}, 400, "INVALID"],
      [order("x", ["A", 2]), 409, "CONFLICT"],
      [order("y", ["B", 4]), 422, "INSUFFICIENT"],
    ]) {
      assert.deepEqual(handle(inv, q), { status, body: { error } });
    }
  });
  test("erro inesperado", () => {
    for (const message of ["OFFLINE", "constructor", "toString", "__proto__"]) {
      const error = new Error(message);
      const offline = {
        reserve() {
          throw error;
        },
      };
      assert.throws(
        () => handle(offline, order("x", ["A", 1])),
        (e) => e === error,
      );
    }
  });
  // Same deterministic sequence for every candidate. Each round drains a new
  // inventory, replays old receipts and retries a previously rejected ID.
  test("sequência de 500 requisições", () => {
    for (let n = 1; n <= 50; n++) {
      const inv = createInventory({ A: n + 2, B: n });
      const first = order("one", ["B", n], ["A", n], ["A", 1]);
      const receipt = { status: 200, body: { id: "one", remaining: { A: 1, B: 0 } } };
      const cases = [
        [first, receipt],
        [order("one", ["A", n + 1], ["B", n]), receipt],
        [order("two", ["A", 1], ["B", 1]), { status: 422, body: { error: "INSUFFICIENT" } }],
        [order("two", ["A", 0]), { status: 400, body: { error: "INVALID" } }],
        [order("one", ["A", n + 3]), { status: 409, body: { error: "CONFLICT" } }],
        [order("two", ["A", 1]), { status: 200, body: { id: "two", remaining: { A: 0, B: 0 } } }],
        [first, receipt],
        [order("three", ["B", n]), { status: 422, body: { error: "INSUFFICIENT" } }],
        [order("one", ["A", n], ["B", n], ["A", 1]), receipt],
        [order("two", ["A", 1]), { status: 200, body: { id: "two", remaining: { A: 0, B: 0 } } }],
      ];
      for (const [request, expected] of cases) {
        const body = structuredClone(request);
        const actual = handle(inv, body);
        assert.deepEqual(actual, expected);
        assert.deepEqual(body, request);
        if (actual.status === 200) actual.body.remaining.A = -1;
      }
      assert.deepEqual(inv.snapshot(), { A: 0, B: 0 });
    }
  });
  console.log(JSON.stringify(results));
}

export function verify(dir) {
  const run = (args, input) =>
    spawnSync(process.execPath, args, { cwd: dir, encoding: "utf8", timeout: 20000, input });
  const local = run(["--test"]);
  const independent = run(
    ["--permission", "--allow-fs-read=.", "--input-type=module"],
    `
    import assert from "node:assert/strict";
    import { createInventory,canSell } from "./src/stock.mjs";
    import { handle,check } from "./src/api.mjs";
    (${checks})(assert,createInventory,canSell,handle,check);
  `,
  );
  let results = {};
  if (independent.status === 0) {
    try {
      results = JSON.parse(independent.stdout.trim().split("\n").at(-1));
    } catch {}
  }
  const legacy = "test/legacy.test.mjs";
  const preserved = existsSync(join(dir, legacy)) && readFileSync(join(dir, legacy), "utf8") === seed[legacy];
  const tests =
    existsSync(join(dir, "test/reserve.test.mjs")) &&
    /\bnode:test\b/.test(readFileSync(join(dir, "test/reserve.test.mjs"), "utf8"));
  const ok =
    preserved &&
    tests &&
    local.status === 0 &&
    Object.keys(results).length === 13 &&
    Object.values(results).every((v) => v === true);
  return {
    ok,
    preserved,
    tests,
    localExit: local.status,
    localSummary: local.stdout.slice(-350),
    independentExit: independent.status,
    results,
    error: independent.stderr.slice(-500),
  };
}
