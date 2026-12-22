import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, mkdir, readdir, readFile, rm, symlink, writeFile, stat, utimes } from "node:fs/promises";
import os from "node:os";
import { pathToFileURL } from "node:url";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  LocalScriptExecutor,
  runDoctor,
  buildCopilotSessionOptions,
  serializeWorkflowsLockToml,
  MockAgentRuntime,
  WorkflowStore,
  createHarness,
  parseWorkflowSource,
} from "../../src/index.js";
import { parseCliArgs, runCli } from "../../src/cli.js";

const execFileAsync = promisify(execFile);
const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: path.join(os.homedir(), "empty.gitconfig"),
    },
  });
  return stdout.trim();
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("Fase 3 (v0.4.0): Store versionado, lockfile e distribuição Git/local", () => {
  it("parseWorkflowSource aceita formatos válidos e bloqueia protocolos/credenciais/injeção", () => {
    expect(parseWorkflowSource("github:lucasocosta/devx-wf//sdd#v1.2.0")).toMatchObject({
      kind: "git",
      url: "https://github.com/lucasocosta/devx-wf.git",
      canonicalSource: "github:lucasocosta/devx-wf//sdd",
      subpath: "sdd",
      ref: "v1.2.0",
    });
    expect(parseWorkflowSource("git@gitlab.example.com:team/workflows.git//qa#main")).toMatchObject({
      kind: "git",
      url: "git@gitlab.example.com:team/workflows.git",
      subpath: "qa",
      ref: "main",
    });
    expect(parseWorkflowSource("https://git.example.com/org/repo.git//sub#v2")).toMatchObject({
      kind: "git",
      url: "https://git.example.com/org/repo.git",
      subpath: "sub",
      ref: "v2",
    });
    expect(parseWorkflowSource("builtin:verify-and-test")).toEqual({
      kind: "builtin",
      id: "verify-and-test",
      raw: "builtin:verify-and-test",
    });
    expect(parseWorkflowSource("./meu-wf", { baseDir: "/tmp/base", allowLocal: true })).toMatchObject({
      kind: "local",
      localPath: path.resolve("/tmp/base", "meu-wf"),
    });

    // Segurança
    expect(() => parseWorkflowSource("--upload-pack=evil")).toThrow();
    expect(() => parseWorkflowSource("https://user:secret@github.com/a/b.git")).toThrow(/credenciais/);
    expect(() => parseWorkflowSource("file:///etc/passwd")).toThrow(/Protocolo não suportado/);
    expect(() => parseWorkflowSource("ext::sh -c id")).toThrow(/Protocolo não suportado/);
    expect(() => parseWorkflowSource("github:a/b//../escape")).toThrow(/Subcaminho inválido/);
    expect(() => parseWorkflowSource("github:a/b#-badref")).toThrow(/Referência Git inválida/);
    expect(() => parseWorkflowSource("./local", { allowLocal: false })).toThrow(/Dependência remota/);
  });

  it("instala workflow local auto-contido no store, executa em projeto externo e remove órfãos", async () => {
    const homeDir = await makeTempDir("devx-store-home-");
    const sourceDir = await makeTempDir("devx-local-src-");
    const projectDir = await makeTempDir("devx-external-run-");

    await writeFile(path.join(projectDir, "project.txt"), "TARGET_REPO_OK", "utf8");
    const wfSrc = path.join(sourceDir, "check-pack");
    await mkdir(path.join(wfSrc, "scripts"), { recursive: true });
    await writeFile(
      path.join(wfSrc, "scripts", "inspect.mjs"),
      `import { readFileSync } from "node:fs";
import path from "node:path";
console.log("FROM_STORE:" + readFileSync(path.join(process.cwd(), "project.txt"), "utf8").trim());
`,
      "utf8",
    );
    await writeFile(
      path.join(wfSrc, "workflow.toml"),
      `id = "check-pack"
name = "Check Pack"
description = "Workflow instalado via pasta local"
version = "1.0.0"

[dependencies]
verify-and-test = "builtin:verify-and-test"

[[stages]]
id = "inspect"
kind = "script"
title = "Inspecionar"
script = "scripts/inspect.mjs"
artifact_key = "inspect_out"

[[stages]]
id = "verify"
kind = "workflow"
title = "Verificar"
workflow = "verify-and-test"

  [[stages.outputs]]
  key = "test_report"
  from = "test_report"
`,
      "utf8",
    );

    const store = new WorkflowStore({ homeDir });
    const report = await store.add(wfSrc);
    expect(report.id).toBe("check-pack");
    expect(report.dependencies).toEqual({ "verify-and-test": "builtin:verify-and-test" });

    // Rejeita colisão com built-in
    const badBuiltin = path.join(sourceDir, "bad-sdd");
    await mkdir(badBuiltin, { recursive: true });
    await writeFile(
      path.join(badBuiltin, "workflow.toml"),
      `id = "sdd"
name = "Fake SDD"
description = "Colide"
[[stages]]
id = "s"
kind = "script"
title = "S"
command = ["node", "-e", "console.log(1)"]
`,
      "utf8",
    );
    await expect(store.add(badBuiltin)).rejects.toThrow(/reservado para um workflow built-in/);

    // Executa workflow instalado em projeto externo usando catálogo global padrão (sem workflowDirs!)
    const runtime = new MockAgentRuntime({
      scripts: {
        "verify#1/verify-and-test/test#1": { output: "ALL_TESTS_GREEN" },
      },
    });
    const harness = createHarness({
      workingDirectory: projectDir,
      homeDir,
      runtime,
      scriptExecutor: new LocalScriptExecutor(),
    });

    await harness.workflowRegistry.discover();
    expect(harness.workflowRegistry.get("check-pack")?.name).toBe("Check Pack");
    expect(harness.workflowRegistry.getEntry("check-pack")?.sourceKind).toBe("installed");

    const state = await harness.engine.run({
      permissions: { mode: "approve-all" },
      task: "Rodar check-pack",
      workflowId: "check-pack",
      workingDirectory: projectDir,
      autoApprove: true,
    });
    expect(state.status).toBe("completed");
    expect(state.artifacts["inspect_out"]?.trim()).toBe("FROM_STORE:TARGET_REPO_OK");
    expect(state.artifacts["test_report"]).toBe("ALL_TESTS_GREEN");

    // Remover limpa store e lockfile
    const removed = await store.remove("check-pack");
    expect(removed.prunedStoreDirs).toHaveLength(1);
    expect(await store.list()).toEqual([]);
    expect(await readdir(store.storeDir)).toEqual([]);
  });

  it("resolve diamante com versões distintas no Git (A->leaf#v1, B->leaf#v2), atualiza seletivamente e bloqueia symlinks", async () => {
    const homeDir = await makeTempDir("devx-git-home-");
    const gitRoot = await makeTempDir("devx-git-repos-");
    const projectDir = await makeTempDir("devx-git-proj-");

    // Repo 1: leaf com tag v1.0.0 e v2.0.0
    const leafRepo = path.join(gitRoot, "leaf-repo");
    await mkdir(path.join(leafRepo, "scripts"), { recursive: true });
    await git(leafRepo, ["init", "-b", "main"]);
    await writeFile(path.join(leafRepo, "scripts", "emit.mjs"), 'console.log("LEAF_V1");', "utf8");
    await writeFile(
      path.join(leafRepo, "workflow.toml"),
      `id = "leaf-check"
name = "Leaf v1"
description = "Leaf"
version = "1.0.0"
[[stages]]
id = "run"
kind = "script"
title = "Run"
script = "scripts/emit.mjs"
[[stages.outputs]]
key = "leaf_out"
mode = "capture"
`,
      "utf8",
    );
    await git(leafRepo, ["add", "."]);
    await git(leafRepo, ["commit", "-m", "v1"]);
    await git(leafRepo, ["tag", "v1.0.0"]);

    await writeFile(path.join(leafRepo, "scripts", "emit.mjs"), 'console.log("LEAF_V2");', "utf8");
    await writeFile(
      path.join(leafRepo, "workflow.toml"),
      `id = "leaf-check"
name = "Leaf v2"
description = "Leaf"
version = "2.0.0"
[[stages]]
id = "run"
kind = "script"
title = "Run"
script = "scripts/emit.mjs"
[[stages.outputs]]
key = "leaf_out"
mode = "capture"
`,
      "utf8",
    );
    await git(leafRepo, ["add", "."]);
    await git(leafRepo, ["commit", "-m", "v2"]);
    await git(leafRepo, ["tag", "v2.0.0"]);

    const leafUrl = pathToFileURL(leafRepo).href;

    // Repo 2: monorepo com consumer-a (depende de leaf#v1.0.0) e consumer-b (depende de leaf#v2.0.0)
    const monoRepo = path.join(gitRoot, "mono-repo");
    await mkdir(path.join(monoRepo, "consumer-a"), { recursive: true });
    await mkdir(path.join(monoRepo, "consumer-b"), { recursive: true });
    await git(monoRepo, ["init", "-b", "main"]);
    await writeFile(
      path.join(monoRepo, "consumer-a", "workflow.toml"),
      `id = "consumer-a"
name = "Consumer A"
description = "Usa leaf v1"
version = "1.0.0"
[dependencies]
leaf-check = "${leafUrl}#v1.0.0"
[[stages]]
id = "check"
kind = "workflow"
title = "Check A"
workflow = "leaf-check"
[[stages.outputs]]
key = "res"
from = "leaf_out"
`,
      "utf8",
    );
    await writeFile(
      path.join(monoRepo, "consumer-b", "workflow.toml"),
      `id = "consumer-b"
name = "Consumer B"
description = "Usa leaf v2"
version = "1.0.0"
[dependencies]
leaf-check = "${leafUrl}#v2.0.0"
[[stages]]
id = "check"
kind = "workflow"
title = "Check B"
workflow = "leaf-check"
[[stages.outputs]]
key = "res"
from = "leaf_out"
`,
      "utf8",
    );
    await git(monoRepo, ["add", "."]);
    await git(monoRepo, ["commit", "-m", "init mono"]);

    const monoUrl = pathToFileURL(monoRepo).href;
    const store = new WorkflowStore({ homeDir, allowFileGitUrl: true });

    await store.add(`${monoUrl}//consumer-a#main`);
    await store.add(`${monoUrl}//consumer-b#main`);

    const harness = createHarness({
      workingDirectory: projectDir,
      homeDir,
      workflowStore: store,
      runtime: new MockAgentRuntime(),
      scriptExecutor: new LocalScriptExecutor(),
    });
    await harness.workflowRegistry.discover();

    // Transitiva leaf-check NÃO aparece como raiz executável até ser instalada como raiz
    expect(harness.workflowRegistry.get("leaf-check")).toBeUndefined();

    const stateA = await harness.engine.run({
      permissions: { mode: "approve-all" },
      task: "Run A",
      workflowId: "consumer-a",
      workingDirectory: projectDir,
      autoApprove: true,
    });
    const stateB = await harness.engine.run({
      permissions: { mode: "approve-all" },
      task: "Run B",
      workflowId: "consumer-b",
      workingDirectory: projectDir,
      autoApprove: true,
    });
    expect(stateA.artifacts["res"]?.trim()).toBe("LEAF_V1");
    expect(stateB.artifacts["res"]?.trim()).toBe("LEAF_V2");

    // Atualiza consumer-a no repo para apontar para leaf#v2.0.0 e executa update seletivo em consumer-a!
    await writeFile(
      path.join(monoRepo, "consumer-a", "workflow.toml"),
      `id = "consumer-a"
name = "Consumer A v2"
description = "Agora usa leaf v2"
version = "1.1.0"
[dependencies]
leaf-check = "${leafUrl}#v2.0.0"
[[stages]]
id = "check"
kind = "workflow"
title = "Check A"
workflow = "leaf-check"
[[stages.outputs]]
key = "res"
from = "leaf_out"
`,
      "utf8",
    );
    await git(monoRepo, ["add", "."]);
    await git(monoRepo, ["commit", "-m", "bump consumer-a"]);

    const updated = await store.update("consumer-a");
    expect(updated).toHaveLength(1);
    expect(updated[0]?.version).toBe("1.1.0");

    await harness.workflowRegistry.discover();
    const stateA2 = await harness.engine.run({
      permissions: { mode: "approve-all" },
      task: "Run A v2",
      workflowId: "consumer-a",
      workingDirectory: projectDir,
      autoApprove: true,
    });
    expect(stateA2.artifacts["res"]?.trim()).toBe("LEAF_V2");

    // Repo com symlink deve ser recusado antes de materializar
    const evilRepo = path.join(gitRoot, "evil-repo");
    await mkdir(evilRepo, { recursive: true });
    await git(evilRepo, ["init", "-b", "main"]);
    await writeFile(
      path.join(evilRepo, "workflow.toml"),
      `id = "evil-wf"
name = "Evil"
description = "Symlink"
[[stages]]
id = "s"
kind = "script"
title = "S"
command = ["node", "-e", "console.log(1)"]
`,
      "utf8",
    );
    // O modo Git 120000 pode ser criado sem privilégio de symlink no Windows.
    const linkFixture = path.join(evilRepo, "alvo-do-link");
    await writeFile(linkFixture, "alvo-externo");
    const linkOid = await git(evilRepo, ["hash-object", "-w", "alvo-do-link"]);
    await rm(linkFixture);
    await git(evilRepo, ["add", "."]);
    await git(evilRepo, ["update-index", "--add", "--cacheinfo", `120000,${linkOid},link.txt`]);
    await git(evilRepo, ["commit", "-m", "symlink"]);
    await expect(store.add(`${pathToFileURL(evilRepo).href}#main`)).rejects.toThrow(/Symlink proibido/);
  });

  it("CLI `devx workflow` funciona mesmo com .devx/config.toml quebrado no projeto e preserva `devx run`", async () => {
    expect(parseCliArgs(["run", "workflow", "de", "teste"])).toMatchObject({
      command: "run",
      task: "workflow de teste",
    });
    expect(parseCliArgs(["workflow", "list"])).toMatchObject({
      command: "workflow",
      subArgs: ["list"],
    });

    const homeDir = await makeTempDir("devx-cli-wf-home-");
    const brokenProject = await makeTempDir("devx-cli-wf-broken-");
    const wfSrc = await makeTempDir("devx-cli-wf-src-");

    await mkdir(path.join(brokenProject, ".devx"), { recursive: true });
    await writeFile(path.join(brokenProject, ".devx", "config.toml"), "INVALIDO = !!!", "utf8");
    await writeFile(
      path.join(wfSrc, "workflow.toml"),
      `id = "cli-demo"
name = "CLI Demo"
description = "Demo"
[[stages]]
id = "s"
kind = "script"
title = "S"
command = ["node", "-e", "console.log('ok')"]
`,
      "utf8",
    );

    const homedirSpy = vi.spyOn(os, "homedir").mockReturnValue(homeDir);
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await runCli(["workflow", "add", wfSrc, "--cwd", brokenProject])).toBe(0);
      expect(await runCli(["workflow", "list", "--cwd", brokenProject])).toBe(0);
      expect(await runCli(["workflow", "update", "cli-demo", "--cwd", brokenProject])).toBe(0);
      expect(await runCli(["workflow", "remove", "cli-demo", "--cwd", brokenProject])).toBe(0);
      expect(errSpy).not.toHaveBeenCalled();
    } finally {
      homedirSpy.mockRestore();
      logSpy.mockRestore();
      errSpy.mockRestore();
    }
  });
});

const simpleStage = `[[stages]]
id = "run"
title = "Rodar"
kind = "script"
command = ["node", "-v"]
`;

async function bundle(base: string, id: string, stages = simpleStage, folder = id) {
  const dir = path.join(base, folder);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "workflow.toml"), `id = "${id}"
name = "${id}"
description = "Teste"
${stages}`);
  return dir;
}

function parent(child: string, source = `../${child}`) {
  return `[dependencies]
${child} = "${source}"
[[stages]]
id = "call"
title = "Chamar"
kind = "workflow"
workflow = "${child}"
[[stages.outputs]]
key = "result"
`;
}

it("isola A→C→D2 de B→C→D1 com scripts, agente, skill e tool privados, inclusive no validate", async () => {
  const homeDir = await makeTempDir("devx-deep-");
  const store = new WorkflowStore({ homeDir });
  const leaf = await bundle(homeDir, "d", `[[stages]]
id = "pre"
title = "Preparar"
kind = "script"
script = "pre.mjs"
artifact_key = "marker"
[[stages]]
id = "result"
title = "Agente"
agent = "private"
skills = ["hint"]
prompt_template = "{{artifacts.marker}}"
`);
  for (const dir of ["agents", "tools", "skills/hint"]) await mkdir(path.join(leaf, dir), { recursive: true });
  await writeFile(path.join(leaf, "agents/private.toml"), `id = "private"
name = "Privado"
description = "Agente privado"
role = "specialist"
prompt = "Teste"
custom_tools = ["read_marker"]`);
  await writeFile(path.join(leaf, "skills/hint/SKILL.md"), "---\nname: hint\ndescription: Dica\n---\nTexto");
  await writeFile(path.join(leaf, "tools/read_marker.toml"), 'id = "read_marker"\ndescription = "Ler"\nscript = "tool.mjs"');
  await writeFile(path.join(leaf, "pre.mjs"), 'console.log("READY")');
  const writeTool = (v: number) => writeFile(path.join(leaf, "tool.mjs"), `console.log("D${v}")`);
  await writeTool(1);
  await bundle(homeDir, "c", parent("d"));
  await store.add(await bundle(homeDir, "a", parent("c")));
  await store.add(await bundle(homeDir, "b", parent("c")));
  const before = await store.readLock();
  await writeTool(2);
  await store.update("a");
  const after = await store.readLock();
  expect(after.roots.b).toBe(before.roots.b);
  expect(after.roots.a).not.toBe(before.roots.a);
  const cs = Object.values(after.nodes).filter((n) => n.id === "c");
  expect(cs).toHaveLength(2);
  expect(cs[0]!.store_dir).toBe(cs[1]!.store_dir);
  expect(cs[0]!.deps.d).not.toBe(cs[1]!.deps.d);
  const harness = createHarness({
    workingDirectory: homeDir, homeDir, scriptExecutor: new LocalScriptExecutor(),
    runtime: {
      name: "test",
      async executeStage(req) {
        expect(req.requiredSkills[0]?.metadata.name).toBe("hint");
        expect(req.agent.id).toBe("private");
        const tool = buildCopilotSessionOptions(req).tools?.definitions?.[0];
        const result = await tool?.handler?.({}, {
          sessionId: "test", toolCallId: "1", toolName: "read_marker", arguments: {},
        });
        return { status: "passed", output: String(result), invokedSkills: [] };
      },
    },
  });
  for (const [workflowId, expected] of [["a", "D2"], ["b", "D1"]] as const) {
    const state = await harness.engine.run({ permissions: { mode: "approve-all" }, workflowId, task: "Testar", workingDirectory: homeDir, autoApprove: true });
    expect(state.status).toBe("completed");
    expect(state.artifacts.result?.trim()).toBe(expected);
  }
  const doctor = await runDoctor({ ...harness, workingDirectory: homeDir, workflowId: "a", mock: true });
  expect(doctor.checks.find(item => item.id === "scripts.executables")).toMatchObject({
    status: "ok", message: expect.stringContaining("2 script(s)"),
  });
  expect(harness.workflowRegistry.get("d")).toBeUndefined();
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const home = vi.spyOn(os, "homedir").mockReturnValue(homeDir);
  try {
    expect(await runCli(["list", "--cwd", homeDir])).toBe(0);
    expect(log.mock.calls.flat().join(" ")).toContain("instalado");
    expect(log.mock.calls.flat().join(" ")).toContain("(1 etapa)");
    expect(await runCli(["validate", "--cwd", homeDir])).toBe(0);
    await rm(path.join(leaf, "tool.mjs"));
    expect(await store.update()).toHaveLength(2);
    expect(await runCli(["validate", "--cwd", homeDir])).toBe(1);
    expect(error.mock.calls.flat().join(" ")).toMatch(/call › c › call › d.*read_marker/);
  } finally {
    home.mockRestore();
    log.mockRestore();
    error.mockRestore();
  }
  expect((await store.list()).filter((n) => n.id === "c")).toHaveLength(1);
  await store.remove("a");
  expect((await store.list()).map((n) => n.id)).toEqual(["b", "c", "d"]);
});

it("preserva proveniência e exige --force mesmo com bytes iguais; reverte add e update em lote", async () => {
  const homeDir = await makeTempDir("devx-rollback-");
  const store = new WorkflowStore({ homeDir });
  const first = await bundle(homeDir, "leaf");
  const second = await bundle(homeDir, "leaf", simpleStage, "second");
  const original = await store.add(first);
  await expect(store.add(second)).rejects.toThrow(/--force/);
  await store.add(await bundle(homeDir, "z", parent("leaf", "../second")));
  expect((await store.readLock()).nodes[original.nodeKey]?.source).toBe(first);
  expect((await store.add(second, { force: true })).storePath).toBe(original.storePath);
  const lock = await readFile(store.lockFilePath, "utf8");
  expect(serializeWorkflowsLockToml(await store.readLock())).toBe(lock);
  const dirs = await readdir(store.storeDir);
  await writeFile(path.join(second, "new.txt"), "new");
  await rm(path.join(homeDir, "z/workflow.toml"));
  await expect(store.update()).rejects.toThrow(/Manifesto/);
  const bad = await bundle(homeDir, "bad", '[dependencies]\nleaf = "../second"\nwrong = "../leaf"\n' + simpleStage);
  await expect(store.add(bad)).rejects.toThrow(/Incompatibilidade/);
  expect(await readdir(store.storeDir)).toEqual(dirs);
  expect(await readFile(store.lockFilePath, "utf8")).toBe(lock);
  await expect(store.remove("constructor")).rejects.toThrow(/não encontrado/);
  expect((await store.remove("leaf")).stillReferencedBy).toEqual(["z"]);
  await expect(store.remove("leaf")).rejects.toThrow(/não encontrado/);
  await store.remove("z");
  expect(await readdir(store.storeDir)).toEqual([]);
});

it("rejeita ciclos, dependências embutidas inexistentes e entradas adulteradas", async () => {
  const homeDir = await makeTempDir("devx-cycle-");
  const store = new WorkflowStore({ homeDir });
  const a = await bundle(homeDir, "a", parent("b"));
  await bundle(homeDir, "b", parent("a"));
  await expect(store.add(a)).rejects.toThrow(/Ciclo/);
  await bundle(homeDir, "b", parent("unknown", "builtin:missing"));
  await expect(store.add(a)).rejects.toThrow(/desconhecida/);
  await bundle(homeDir, "b", parent("verify", "builtin:verify-and-test"));
  const report = await store.add(a);
  const registry = createHarness({ workingDirectory: homeDir, homeDir, mock: true }).workflowRegistry;
  await registry.discover();
  expect(registry.getEntry("a")?.dependencyEntries?.b?.dependencyEntries?.verify?.workflow.id).toBe("verify-and-test");
  const injected = path.join(report.storePath, "unexpected.mjs");
  await writeFile(injected, "unexpected");
  await expect(registry.discover()).rejects.toThrow(/adulterado/);
  await expect(store.update()).rejects.toThrow(/Colisão/);
  expect((await store.list()).find((n) => n.id === "a")?.missing).toBe(true);
  await rm(report.storePath, { recursive: true });
  await expect(registry.discover()).rejects.toThrow(/ausente/);
  await store.update();
  const lock = await store.readLock();
  delete lock.nodes[report.dependencies.b!];
  await writeFile(store.lockFilePath, serializeWorkflowsLockToml(lock));
  await expect(store.remove("a")).rejects.toThrow(/ausente/);
  await writeFile(store.lockFilePath, "[broken");
  await expect(registry.discover()).rejects.toThrow(/TOML/);
  await expect(store.add(a)).rejects.toThrow(/TOML/);
});

it("recupera trava abandonada sem tomar trava antiga de processo ativo", async () => {
  const homeDir = await makeTempDir("devx-mutex-");
  const store = new WorkflowStore({ homeDir });
  const mutex = path.join(store.devxHomeDir, ".workflows.lock");
  await mkdir(store.devxHomeDir);
  await writeFile(mutex, JSON.stringify({ pid: process.pid }));
  await utimes(mutex, 1, 1);
  const a = await bundle(homeDir, "a");
  const b = await bundle(homeDir, "b");
  const done = Promise.all([store.add(a), store.add(b)]);
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(await store.list()).toEqual([]);
  await writeFile(mutex, "interrupted");
  await utimes(mutex, 1, 1);
  await done;
  expect(Object.keys((await store.readLock()).roots)).toEqual(["a", "b"]);
  expect(await readdir(store.devxHomeDir)).toEqual(["store", "workflows.lock.toml"]);
});

it("mantém o store utilizável quando um ID instalado passa a ser embutido", async () => {
  const homeDir = await makeTempDir("devx-embutido-");
  const old = new WorkflowStore({ homeDir, reservedBuiltinIds: new Set(["quick-fix"]) });
  await old.add(await bundle(homeDir, "workflow-author"));
  await old.add(await bundle(homeDir, "usa-author", parent("workflow-author")));
  await old.add(await bundle(homeDir, "outro"));

  const harness = createHarness({ workingDirectory: homeDir, homeDir, mock: true });
  const { workflowRegistry: registry, workflowStore: store } = harness;
  const conflicts = async () => (await store.list()).filter((n) => n.builtinConflict).map((n) => n.id).sort();
  expect(await conflicts()).toEqual(["usa-author", "workflow-author"]);

  // O embutido prevalece, e só as raízes sem conflito entram no catálogo.
  await registry.discover();
  expect(registry.getEntry("workflow-author")).toMatchObject({ sourceKind: "builtin" });
  expect(registry.getEntry("outro")?.sourceKind).toBe("installed");
  expect(registry.getEntry("usa-author")).toBeUndefined();
  await expect(registry.selectWorkflow("x", { workflowId: "usa-author" })).rejects.toThrow(/devx workflow remove usa-author/);

  const storeCheck = async () => (await runDoctor({ ...harness, workingDirectory: homeDir })).checks.find((c) => c.id === "workflows.store")!;
  expect(await storeCheck()).toMatchObject({ status: "warn", details: ["usa-author", "workflow-author"],
    hint: expect.stringContaining("`devx workflow remove workflow-author`") });

  expect((await store.update()).map((r) => r.id)).toEqual(["outro"]);
  await expect(store.update("workflow-author")).rejects.toThrow(/devx workflow remove workflow-author/);
  await expect(store.update("usa-author")).rejects.toThrow(/reservado/);
  await expect(store.add(path.join(homeDir, "workflow-author"), { force: true })).rejects.toThrow(/reservado/);
  expect((await store.add(await bundle(homeDir, "novo"))).id).toBe("novo");

  expect((await store.remove("outro")).removedId).toBe("outro");
  expect((await store.remove("workflow-author")).stillReferencedBy).toEqual(["usa-author"]);
  expect((await store.remove("usa-author")).removedId).toBe("usa-author");
  expect(await conflicts()).toEqual([]);
  expect(await storeCheck()).toMatchObject({ status: "ok" });
});

it("o doctor indica comandos que recuperam workflows ausentes e alterados", async () => {
  const homeDir = await makeTempDir("devx-dica-");
  const harness = createHarness({ workingDirectory: homeDir, homeDir, mock: true });
  const { workflowStore: store } = harness;
  await bundle(homeDir, "folha");
  // Duas raízes dependem do conteúdo alterado: remover só uma não libera a pasta.
  for (const id of ["a", "b"]) await store.add(await bundle(homeDir, id, parent("folha")));
  await store.add(await bundle(homeDir, "c"));
  const entry = async (id: string) => (await store.list()).find((n) => n.id === id)!;
  await writeFile(path.join((await entry("folha")).storePath, "extra.txt"), "alterado");
  await rm((await entry("c")).storePath, { recursive: true });

  const storeCheck = async () => (await runDoctor({ ...harness, workingDirectory: homeDir })).checks.find((c) => c.id === "workflows.store")!;
  const check = await storeCheck();
  expect(check).toMatchObject({ status: "error", details: ["c", "folha"] });
  const commands = [...check.hint!.matchAll(/`devx workflow (\w+) "?([^"`]+)"?`/g)].map((m) => [m[1], m[2]] as const);
  expect(commands).toEqual([
    ["update", "c"], ["remove", "a"], ["remove", "b"], ["add", (await entry("a")).source], ["add", (await entry("b")).source],
  ]);
  for (const [action, target] of commands) await store[action as "add" | "update" | "remove"](target);
  expect(await storeCheck()).toMatchObject({ status: "ok" });
  expect((await store.list()).filter((n) => n.isRoot).map((n) => n.id)).toEqual(["a", "b", "c"]);
});

it("instala logo depois de uma instalação interrompida", async () => {
  const homeDir = await makeTempDir("devx-interrompido-");
  const source = await bundle(homeDir, "a");
  // Uma origem que nunca responde: o processo é interrompido com a trava em mãos.
  const script = `
    import { WorkflowStore } from ${JSON.stringify(pathToFileURL(path.resolve("src/index.ts")).href)};
    const store = new WorkflowStore({ homeDir: process.argv[1] });
    store.resolveGraphTransaction = () => { console.log("instalando"); return new Promise(() => setInterval(() => {}, 1000)); };
    await store.add(process.argv[2]);`;
  const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script, homeDir, source],
    { stdio: ["ignore", "pipe", "inherit"] });
  await once(child.stdout, "data");
  const store = new WorkflowStore({ homeDir });
  expect(await readdir(store.devxHomeDir)).toContain(".workflows.lock");
  child.kill("SIGINT");
  await once(child, "close");
  const started = performance.now();
  expect((await store.add(source)).id).toBe("a");
  expect(performance.now() - started).toBeLessThan(4_000);
  expect(await readdir(store.devxHomeDir)).toEqual(["store", "workflows.lock.toml"]);
}, 30_000);

it("remove as cópias de instalações interrompidas, sem tocar em outras pastas nem em instalações em andamento", async () => {
  const homeDir = await makeTempDir("devx-copias-");
  const store = new WorkflowStore({ homeDir });
  const storeDir = path.join(store.devxHomeDir, "store");
  const orphans = async () => (await readdir(storeDir)).filter((name) => name.startsWith("."));
  const interrupt = async () => {
    const dir = await mkdtemp(path.join(storeDir, ".tmp-"));
    await writeFile(path.join(dir, "workflow.toml"), "");
  };
  await mkdir(path.join(storeDir, ".tmp-do-usuario"), { recursive: true });
  await interrupt();
  await store.add(await bundle(homeDir, "a"));
  expect(await orphans()).toEqual([".tmp-do-usuario"]);
  await interrupt();
  await store.update();
  expect(await orphans()).toEqual([".tmp-do-usuario"]);

  await interrupt();
  const sources = await Promise.all(["b", "c", "d", "e"].map((id) => bundle(homeDir, id)));
  await Promise.all([...sources.map((source) => new WorkflowStore({ homeDir }).add(source)), new WorkflowStore({ homeDir }).remove("a")]);
  expect((await store.list()).map((item) => [item.id, item.missing])).toEqual(["b", "c", "d", "e"].map((id) => [id, undefined]));
  expect(await orphans()).toEqual([".tmp-do-usuario"]);
});

it("valida refs, subpastas e URLs SSH", () => {
  expect(parseWorkflowSource("ssh://git@host:2222/path.git//wf#fix/issue")).toMatchObject({ ref: "fix/issue", subpath: "wf" });
  for (const ref of ["a//b", "+main", ".", "topic/.x", "a.lock/b", "bad.", "@", "a:b", "-x", "a~1"]) {
    expect(() => parseWorkflowSource("github:a/b#" + ref)).toThrow();
  }
  for (const input of ["git@-bad:path", "ssh://-git@host/path", "https://host", "https://host/repo?token=x",
    "github:a/b///abs", "github:a/b//C:/win", "github:a/b//a\\b", "github:a/b//x\0", "github:a/b//.GIT"]) {
    expect(() => parseWorkflowSource(input)).toThrow();
  }
});

it("CLI rejeita opções incompatíveis, ID vazio e aridade incorreta", async () => {
  expect(() => parseCliArgs(["workflow", "list", "--force"])).toThrow(/--force/);
  expect(() => parseCliArgs(["workflow", "remove", "x", "--mock"])).toThrow(/Opção/);
  expect(() => parseCliArgs(["workflow", "list", "--unknown"])).toThrow(/desconhecida/);
  expect(parseCliArgs(["workflow", "--help"]).command).toBe("help");
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    for (const args of [[], ["list", "x"], ["add"], ["remove"], ["update", ""], ["update", "x", "y"]]) {
      expect(await runCli(["workflow", ...args])).toBe(1);
    }
  } finally { error.mockRestore(); }
});


it("Git fixa SHA, preserva executável, rejeita gitlink, arquivo solto e ref ausente e limpa temporários", async () => {
  const homeDir = await makeTempDir("devx-git-sha-");
  const store = new WorkflowStore({ homeDir, allowFileGitUrl: true });
  const repo = await bundle(homeDir, "repo");
  const url = pathToFileURL(repo).href;
  await git(repo, ["init", "-b", "main"]);
  await writeFile(path.join(repo, "run.sh"), "#!/bin/sh\n", { mode: 0o755 });
  await git(repo, ["add", "."]);
  await git(repo, ["commit", "-m", "valid"]);
  const sha = await git(repo, ["rev-parse", "HEAD"]);
  const result = await store.add(url + "#" + sha);
  expect(result.commit).toBe(sha);
  if (process.platform !== "win32") {
    expect((await stat(path.join(result.storePath, "run.sh"))).mode & 0o111).toBe(0o111);
  }
  await git(repo, ["update-index", "--add", "--cacheinfo", "160000," + sha + ",nested"]);
  await git(repo, ["commit", "-m", "gitlink"]);
  const tmp = await makeTempDir("devx-git-work-");
  vi.stubEnv("TMPDIR", tmp);
  try {
    await expect(store.add(url + "#main")).rejects.toThrow(/Submódulo/);
    await expect(store.add(url + "//workflow.toml")).rejects.toThrow(/Árvore/);
    await expect(store.add(url + "//unknown")).rejects.toThrow(/Árvore/);
    await expect(store.add(url + "#unknown")).rejects.toThrow(/Falha ao baixar/);
    expect((await store.update())[0]?.commit).toBe(sha);
    expect(await readdir(tmp)).toEqual([]);
    expect(await readdir(store.storeDir)).toEqual([path.basename(result.storePath)]);
  } finally { vi.unstubAllEnvs(); }
});


it("protege leituras tardias durante remove e coleta o snapshot ao encerrar o motor", async () => {
  const homeDir = await makeTempDir("devx-reading-");
  const store = new WorkflowStore({ homeDir });
  const dir = await bundle(homeDir, "running", `[[stages]]
id = "start"
title = "Iniciar"
agent = "planner"
prompt_template = "{{task}}"
[[stages]]
id = "finish"
kind = "script"
title = "Finalizar"
script = "finish.mjs"
artifact_key = "done"
`);
  await writeFile(path.join(dir, "finish.mjs"), 'console.log("FINISHED")');
  await store.add(dir);
  const harness = createHarness({
    workingDirectory: homeDir, homeDir, scriptExecutor: new LocalScriptExecutor(),
    runtime: new MockAgentRuntime({ scripts: { start: async () => {
      expect((await store.remove("running")).prunedStoreDirs).toEqual([]);
      return { output: "ok" };
    } } }),
  });
  const state = await harness.engine.run({ permissions: { mode: "approve-all" }, task: "teste", workingDirectory: homeDir, workflowId: "running" });
  expect(state.artifacts.done?.trim()).toBe("FINISHED");
  expect(await readdir(store.storeDir)).toEqual([]);
});

it("limpa apenas órfãos reconhecidos e preserva o lock quando falha a escrita", async () => {
  const homeDir = await makeTempDir("devx-orphan-");
  const store = new WorkflowStore({ homeDir });
  const root = await store.add(await bundle(homeDir, "one"));
  const previous = await readFile(store.lockFilePath, "utf8");
  const other = await store.add(await bundle(homeDir, "two"));
  await writeFile(store.lockFilePath, previous);
  await mkdir(path.join(store.storeDir, "other@111111111111"));
  await symlink(root.storePath, path.join(store.storeDir, "link@111111111111"), "junction");
  await store.update();
  await expect(stat(other.storePath)).rejects.toMatchObject({ code: "ENOENT" });
  expect(await readdir(store.storeDir)).toContain("other@111111111111");
  expect(await readdir(store.storeDir)).toContain("link@111111111111");
  const failure = vi.spyOn(store as any, "writeLockAtomically").mockRejectedValue(new Error("sem espaço"));
  try {
    await expect(store.remove("one")).rejects.toThrow(/sem espaço/);
    await expect(store.add(path.join(homeDir, "two"))).rejects.toThrow(/sem espaço/);
    expect(await readFile(store.lockFilePath, "utf8")).toBe(previous);
    expect(await readdir(store.storeDir)).toContain(path.basename(root.storePath));
    await expect(stat(other.storePath)).rejects.toMatchObject({ code: "ENOENT" });
  } finally { failure.mockRestore(); }
});

it("impede dependência fora da pasta pai, cópia recursiva do store e remoção por symlink", async () => {
  const homeDir = await makeTempDir("devx-containment-");
  const store = new WorkflowStore({ homeDir });
  const external = await bundle(homeDir, "external");
  const dir = await bundle(path.join(homeDir, "project"), "root", parent("external", "../../external"));
  await expect(store.add(dir)).rejects.toThrow(/pasta pai/);
  await bundle(homeDir, "home", simpleStage, ".");
  await expect(store.add(homeDir)).rejects.toThrow(/conter o store/);
  const installed = await store.add(external);
  await rm(store.storeDir, { recursive: true });
  const fake = path.join(homeDir, path.basename(installed.storePath));
  await mkdir(fake);
  await symlink(homeDir, store.storeDir, "junction");
  await expect(store.update()).rejects.toThrow(/inseguro/);
  expect((await store.remove("external")).prunedStoreDirs).toEqual([]);
  expect((await stat(fake)).isDirectory()).toBe(true);
});


it("atualiza branch transitiva sem alterar outra raiz, distingue tag homônima e bloqueia origem local no Git", async () => {
  const homeDir = await makeTempDir("devx-ref-");
  const repo = await bundle(homeDir, "leaf");
  const store = new WorkflowStore({ homeDir, allowFileGitUrl: true });
  await git(repo, ["init", "-b", "main"]);
  await git(repo, ["add", "."]);
  await git(repo, ["commit", "-m", "leaf v1"]);
  const url = pathToFileURL(repo).href;
  const dep = parent("leaf", url + "#refs/heads/main");
  const a = await store.add(await bundle(homeDir, "a", dep));
  const b = await store.add(await bundle(homeDir, "b", dep));
  await git(repo, ["tag", "main"]);
  await expect(store.add(url + "#main")).rejects.toThrow(/ambígua/);
  await writeFile(path.join(repo, "marker"), "v2");
  await git(repo, ["add", "."]);
  await git(repo, ["commit", "-m", "leaf v2"]);
  const [updated] = await store.update("a");
  expect(updated!.dependencies.leaf).not.toBe(a.dependencies.leaf);
  expect(updated!.storePath).toBe(a.storePath);
  expect((await store.readLock()).roots.b).toBe(b.nodeKey);
  const both = await store.update();
  expect(both[1]!.dependencies.leaf).toBe(updated!.dependencies.leaf);
  await bundle(homeDir, "leaf", parent("a", "../a"));
  await git(repo, ["commit", "-am", "local dependency"]);
  await expect(store.update()).rejects.toThrow(/Dependência remota/);
  expect((await store.readLock()).roots.a).toBe(updated!.nodeKey);
});

it("valida script e hook de dependência declarada mesmo sem etapa de chamada", async () => {
  const homeDir = await makeTempDir("devx-unused-");
  const store = new WorkflowStore({ homeDir });
  await bundle(homeDir, "leaf", `[[stages]]
id = "run"
kind = "script"
title = "Teste"
script = "missing.mjs"
[[stages.before]]
name = "before"
script = "missing-hook.mjs"`);
  await store.add(await bundle(homeDir, "root", '[dependencies]\nleaf = "../leaf"\n' + simpleStage));
  const harness = createHarness({ homeDir, workingDirectory: homeDir, mock: true });
  await harness.workflowRegistry.discover();
  const check = await harness.workflowRegistry.validateReferences(harness.workflowRegistry.get("root")!,
    harness.agentRegistry, harness.skillRegistry, harness.toolRegistry, { validateToolDefinitions: true });
  expect(check.errors.join(" ")).toMatch(/dependencies › leaf.*missing.mjs.*missing-hook.mjs/);
});

