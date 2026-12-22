import { expect, it } from "vitest";
import { windowsMcpStore } from "../../src/runtime/windows-mcp-store.js";

it("mantém tokens grandes no WinCred e preserva o login anterior durante uma falha de renovação", async () => {
  const data = new Map([["", "antigo"]]);
  let fail = false;
  const store = windowsMcpStore(key => ({
    getPassword: async () => data.get(key) ?? null,
    setPassword: async value => {
      if (value.length > 1280) throw new Error("Limite WinCred");
      if (fail && key.endsWith(".1")) throw new Error("Falha de escrita");
      data.set(key, value);
    },
    deleteCredential: async () => data.delete(key),
  }));

  expect(await store.getPassword()).toBe("antigo");
  await store.setPassword("x".repeat(1280));
  expect(data.size).toBe(1);
  const token = "x".repeat(1281);
  await store.setPassword(token);
  expect(await store.getPassword()).toBe(token);
  const saved = new Map(data);
  const refreshed = JSON.stringify({ access_token: "🔐".repeat(4096) });
  fail = true;
  await expect(store.setPassword(refreshed)).rejects.toThrow("Falha de escrita");
  expect(data).toEqual(saved);
  fail = false;
  await store.setPassword(refreshed);
  expect(await store.getPassword()).toBe(refreshed);
  for (const key of saved.keys()) if (key) expect(data.has(key)).toBe(false);
  expect(await store.deleteCredential()).toBe(true);
  expect(data.size).toBe(0);
});
