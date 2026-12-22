import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WorkflowStore } from "../../src/index.js";

let project: string;
let home: string;
beforeEach(async () => {
  project = await mkdtemp(path.join(os.tmpdir(), "devx-cli-saida-"));
  home = await mkdtemp(path.join(os.tmpdir(), "devx-cli-saida-home-"));
});
afterEach(async () => {
  await rm(project, { recursive: true, force: true });
  await rm(home, { recursive: true, force: true });
});

const env = () => ({ ...process.env, HOME: home, USERPROFILE: home, DEVX_HOME: "", CI: "" });
const cli = (...args: string[]) => ["--import", "tsx", "src/cli.ts", ...args, "--cwd", project];

async function workflow(id: string, toml: string) {
  const dir = path.join(home, `pacote-${id}`);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "workflow.toml"), toml);
  await new WorkflowStore({ homeDir: home }).add(dir);
}

describe("saída headless sem controles de terminal", () => {
  const escaped = "\\u001b]52;c;QUJD\\u0007\\u001b[2J\\u009b\\u202e";
  const controls = /[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/;

  it("filtra eventos e erros vindos do workflow e dos scripts", async () => {
    await workflow("hostil", `
id = "hostil"
name = "${escaped}Fluxo ação 🚀"
description = "teste"

[[stages]]
id = "falha"
title = "${escaped}Etapa"
kind = "script"
command = ["node", "-e", "process.stderr.write('\\\\x1b]52;c;QUJD\\\\x07\\\\x1b[2Jerro do script'); process.exit(3)"]
gate = "none"
`);
    const child = spawnSync(process.execPath, cli("run", "teste", "-w", "hostil", "--headless", "-y"), {
      encoding: "utf8", env: env(), timeout: 20_000,
    });
    expect(child.stdout).toContain("[workflow] Fluxo ação 🚀 (hostil)");
    expect(child.stderr).toContain("erro do script");
    expect(child.stdout).not.toMatch(controls);
    expect(child.stderr).not.toMatch(controls);
    expect(child.status).toBe(1);
  }, 30_000);

  it("filtra os pedidos e devolve ao agente a opção original", () => {
    const script = `
import { createApprovalPrompt } from ${JSON.stringify(pathToFileURL(path.resolve("src/cli.ts")).href)};
const evil = (text) => "\\x1b]52;c;QUJD\\x07\\x1b[2J\\x9b" + text;
const scope = { workflowId: "w", stageId: "s", stageTitle: evil("Etapa"), agentId: evil("dev"), attempt: 1 };
const approval = createApprovalPrompt();
const answer = await approval.askUser({ ...scope, id: "u", question: evil("Qual?"), choices: [evil("um")], allowFreeform: false });
await approval.askPermission({ ...scope, id: "p", category: "shell", source: "sdk", target: "x", summary: evil("npm test"), details: [evil("detalhe")], sessionRuleLabel: evil("regra") });
await approval.askElicitation({ ...scope, id: "f", message: evil("Preencha"), requestedSchema: { type: "object", properties: { c: { type: "string", title: evil("Campo"), description: evil("Descrição"), enum: ["a"] } } } });
await approval.askWorktreeFinalize({ runId: "r", branch: evil("b"), diffSummary: { filesChanged: 1, insertions: 1, deletions: 0, statText: evil("a.ts") }, lastApplyError: { reason: evil("conflito"), conflicts: [evil("a.ts")] } });
await approval.ask({ ...scope, kind: "stage_output", summary: evil("resumo"), output: evil("texto\\tcom tab"), loadedSkills: [], diffSummary: { filesChanged: 1, insertions: 1, deletions: 0, statText: evil("b.ts") } });
await approval.ask({ ...scope, kind: "optional_stage", summary: evil("resumo opcional"), output: "", loadedSkills: [] });
approval.close();
console.log("RESPOSTA:" + JSON.stringify(answer));
`;
    const child = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], {
      encoding: "utf8", env: env(), input: "1\nn\n1\nk\na\ns\n", timeout: 20_000,
    });
    expect(child.status, child.stderr).toBe(0);
    for (const text of ["Qual?", "1. um", "npm test", "detalhe", "(regra)", "Preencha", "Descrição", "a.ts", "b.ts", "texto\tcom tab", "resumo opcional"]) {
      expect(child.stdout).toContain(text);
    }
    const [prompts, answer] = child.stdout.split("RESPOSTA:");
    expect(prompts).not.toMatch(controls);
    expect(child.stderr).not.toMatch(controls);
    expect((JSON.parse(answer!) as { answer: string }).answer).toBe("\x1b]52;c;QUJD\x07\x1b[2J\x9bum");
  }, 30_000);
});
