import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { parseSkillMarkdown, SkillRegistry } from "../../src/core/skill-registry.js";

const signal = { signal: new AbortController().signal };
async function fixture(files: Record<string, string>, ids = Object.keys(files)) {
  const root = await mkdtemp(path.join(os.tmpdir(), "devx-provider-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const file = (id: string) => path.join(root, id, "SKILL.md");
  for (const [id, content] of Object.entries(files)) {
    await mkdir(path.dirname(file(id)), { recursive: true });
    await writeFile(file(id), content);
  }
  const registry = new SkillRegistry([root]);
  await registry.discover();
  const provider = registry.createScopedCopilotSkillProvider({ stageId: "test", allowedSkillIds: ids });
  return { file, ids, registry, provider };
}

it("preserva listas, comentários entre aspas e delimitadores indentados nas duas leituras", async () => {
  const { provider } = await fixture({
    a: [
      "---", "name: 'a # b' # nota", "description: |-", "  um", "  ---", "  dois",
      "argument-hint: 'd''água # literal'", "disable-model-invocation: true # manual",
      "user-invocable: false # interno", 'allowed-tools: ["a,b", view] # nota', "---  ", "corpo",
    ].join("\r\n"),
    b: "---\nallowed-tools: []\n---\nB",
  });
  expect(await provider.listSkills(signal)).toMatchObject([{
    name: "a # b", description: "um\n---\ndois", argumentHint: "d'água # literal",
    disableModelInvocation: true, userInvocable: false,
  }, { name: "b" }]);
  const raw = await provider.readSkill("a", signal);
  expect(parseSkillMarkdown(raw!, "a")).toMatchObject({
    metadata: { allowed_tools: ["a,b", "view"], disable_model_invocation: true, user_invocable: false },
    body: "corpo",
  });
  expect(await provider.readSkill("b", signal)).toContain("allowed-tools: []");
});

it.each([[">-", "a b\nc"], [">", "a b\nc\n"], [">+", "a b\nc\n\n"], ["|+", "a\nb\n\nc\n\n"]])(
  "respeita parágrafos e quebras finais de %s", (style, expected) => {
    const raw = `---\ndescription: ${style} # nota\n  a\n  b\n\n  c\n\n---\n`;
    expect(parseSkillMarkdown(raw, "test").metadata.description).toBe(expected);
  },
);

it.each(["disable-model-invocation: maybe", "user-invocable: []", "user_invocable: 1", "disableModelInvocation:"])(
  "rejeita booleano inválido em %s", field => {
    expect(() => parseSkillMarkdown(`---\n${field}\n---`, "x")).toThrow(/true ou false/);
  },
);

it.each(["x\ny", "a\x1b[0m", "x\r", "\x7f", "x\u2028y", "a".repeat(65)])(
  "rejeita nome inválido no YAML e no fallback %j", name => {
    expect(() => parseSkillMarkdown(`---\nname: ${JSON.stringify(name)}\n---`, "test")).toThrow();
    expect(() => parseSkillMarkdown("corpo", name)).toThrow();
  },
);

it("espera a linha toda no limite de bloco e recompõe UTF-8 antes de interpretar YAML", async () => {
  const start = "---\nnotes: ";
  const { provider, registry } = await fixture({
    a: start + "x".repeat(2048 - start.length - 4) + "\n---foo: x\ndescription: depois\n---\nA",
    b: start + "x".repeat(2047 - start.length) + "ç\nname: café\n---",
    c: start + "x".repeat(65536 - start.length - 4) + "\n---",
  });
  expect(await provider.listSkills(signal)).toMatchObject([{ description: "depois" }, { name: "café" }, { name: "c" }]);
  expect(registry.getDiskBodyReadCount()).toBe(0);
  expect(await provider.readSkill("a", signal)).toContain('description: "depois"');
});

it("rejeita cabeçalho aberto em 64 KiB inclusive na leitura obrigatória", async () => {
  const { provider, registry, ids } = await fixture({ a: "---\nnotes: " + "x".repeat(65536) + "\n---\nA" });
  await expect(provider.listSkills(signal)).rejects.toThrow(/64 KiB/);
  await expect(provider.readSkill("a", signal)).rejects.toThrow(/64 KiB/);
  await expect(registry.resolveAnnouncedSkillNames(ids)).rejects.toThrow(/64 KiB/);
  await expect(registry.loadSkill("a", { stageId: "s", trigger: "stage-required" })).rejects.toThrow(/64 KiB/);
});

it("rejeita pastas ambíguas antes de retornar o corpo de outra skill", async () => {
  // Raízes distintas permitem testar o caso também em volumes sem distinção de caixa.
  const a = await fixture({ Foo: "A" });
  const b = await fixture({ foo: "B" });
  const registry = new SkillRegistry([...a.registry.getDirectories(), ...b.registry.getDirectories()]);
  const ids = ["Foo", "foo"];
  const provider = registry.createScopedCopilotSkillProvider({ stageId: "s", allowedSkillIds: ids });
  await expect(provider.listSkills(signal)).rejects.toThrow(/ambíguas/);
  await expect(provider.readSkill("foo", signal)).rejects.toThrow(/ambíguas/);
  await expect(registry.resolveAnnouncedSkillNames(ids)).rejects.toThrow(/ambíguas/);
  expect(registry.getDiskBodyReadCount()).toBe(0);
});

it("compartilha política para IDs ausentes e trata remoção após anúncio como leitura nula", async () => {
  const { file, ids, provider, registry } = await fixture({
    a: "---\nname: b\n---\nA", c: "C", d: "D",
  }, ["a", "b", "c", "d"]);
  await rm(file("c"));
  const names = await registry.resolveAnnouncedSkillNames(ids);
  expect(names).toEqual(new Map([["a", "a"], ["d", "d"]]));
  expect((await provider.listSkills(signal)).map(d => d.name)).toEqual([...names.values()]);
  await rm(file("d"));
  for (const id of ["b", "c", "d"]) expect(await provider.readSkill(id, signal)).toBeNull();
  expect(await provider.readSkill("a", signal)).toContain("\nA\n");
});

it("fixa metadados e ferramentas da sessão mesmo após alteração em disco", async () => {
  const { file, provider } = await fixture({ a: "---\nname: old\nallowed-tools: []\n---\nA" });
  const listed = await provider.listSkills(signal);
  await writeFile(file("a"), "---\nname: new\ndescription: outra\nallowed-tools: [view]\n---\nB");
  const raw = await provider.readSkill("old", signal);
  expect(parseSkillMarkdown(raw!, "a")).toMatchObject({
    metadata: { name: "old", description: listed[0]!.description, allowed_tools: [] }, body: "B",
  });
  expect(await provider.listSkills(signal)).toEqual(listed);
  expect(await provider.readSkill("new", signal)).toBeNull();
});

it("compartilha a leitura simultânea entre branches e emite um evento por branch", async () => {
  const { registry, ids } = await fixture({ a: "---\nname: alias\n---\nA" });
  const providers = ["x", "y"].map(stageId => registry.createScopedCopilotSkillProvider({ stageId, allowedSkillIds: ids }));
  await Promise.all(providers.map(p => p.listSkills(signal)));
  await Promise.all(providers.map(p => p.readSkill("alias", signal)));
  expect(registry.getDiskBodyReadCount()).toBe(1);
  expect(registry.getLoadEvents().map(e => [e.id, e.fromCache])).toEqual([["a", false], ["a", true]]);
});

it("não limita o corpo sem cabeçalho nem trunca título UTF-8 na borda", async () => {
  const heading = "x".repeat(2045) + "ç final";
  const { provider } = await fixture({ a: "x".repeat(70000), b: "# " + heading + "\nB" });
  expect(await provider.listSkills(signal)).toMatchObject([{ description: "Skill a" }, { description: heading }]);
});

it("ignora uma abertura fora da coluna zero", () => {
  const raw = "  ---\nname: falso\n---\ncorpo";
  expect(parseSkillMarkdown(raw, "real").metadata.name).toBe("real");
});
