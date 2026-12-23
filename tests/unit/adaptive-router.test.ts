import { describe, expect, it } from "vitest";
import {
  WorkflowRegistry,
  classifyTaskComplexity,
  scoreRoute,
  resolveDefaultDirectories,
} from "../../src/index.js";

const REPO_ROOT = process.cwd();

describe("Adaptive complexity routing", () => {
  it("classifies simple, standard, and complex tasks accurately", () => {
    expect(classifyTaskComplexity("Fix typo in login button").complexity).toBe("simple");
    expect(
      classifyTaskComplexity("Add pagination endpoint for project activity history").complexity,
    ).toBe("standard");
    expect(
      classifyTaskComplexity("Refactor sandbox architecture for Kubernetes multi-tenant isolation")
        .complexity,
    ).toBe("complex");
  });

  it("adaptively selects the matching TOML workflow based on task complexity", async () => {
    const dirs = resolveDefaultDirectories(REPO_ROOT);
    const registry = new WorkflowRegistry(dirs.workflowDirs);
    await registry.discover();

    const simplePick = await registry.selectWorkflow("Quick fix typo in README");
    expect(simplePick.workflow.id).toBe("quick-fix");
    expect(simplePick.complexity).toBe("simple");

    const featurePick = await registry.selectWorkflow(
      "Add CSV export feature to the developer dashboard",
    );
    expect(featurePick.workflow.id).toBe("feature");
    expect(featurePick.complexity).toBe("standard");

    const complexPick = await registry.selectWorkflow(
      "Migrate authentication architecture to isolated Kubernetes sandbox",
    );
    expect(complexPick.workflow.id).toBe("architecture");
    expect(complexPick.complexity).toBe("complex");
  });

  it("respects explicit workflowId and complexityOverride", async () => {
    const dirs = resolveDefaultDirectories(REPO_ROOT);
    const registry = new WorkflowRegistry(dirs.workflowDirs);
    await registry.discover();

    const forced = await registry.selectWorkflow("Fix typo", {
      workflowId: "architecture",
      complexityOverride: "complex",
    });
    expect(forced.workflow.id).toBe("architecture");
    expect(forced.complexity).toBe("complex");
  });

  it.each([
    ["Mostrar o autor (author) no rodapé do post", "standard"],
    ["Show user information in the page footer", "standard"],
    ["Exportar o relatório no formato CSV", "standard"],
    ["Show authentic photos from coauthors", "standard"],
    ["Add splinter component to the page", "standard"],
    ["Revisar o auth do painel", "complex"],
    ["Add OAuth2 login", "complex"],
    ["Integrar com Auth0", "complex"],
    ["Handle unauthorized requests", "complex"],
    ["Adicionar authentication-guard na rota", "complex"],
    ["Refatoração do módulo de pagamentos", "complex"],
    ["Refactoring the payments module", "complex"],
    ["Escrever migrations do banco", "complex"],
    ["MIGRAÇÃO do banco".normalize("NFD"), "complex"],
    ["Revisar sandboxing", "complex"],
    ["Formatar os arquivos", "simple"],
    ["Run format on the project", "simple"],
    ["Apply quick  fixes to the page", "simple"],
    ["Resolver avisos do linter", "simple"],
  ])("classifica %j pela palavra inteira ou pelo radical previsto", (task, complexity) => {
    expect(classifyTaskComplexity(task).complexity).toBe(complexity);
  });

  it("casa palavras-chave de rotas por palavra, frase ou radical", () => {
    const matched = (task: string, ...keywords: string[]) =>
      scoreRoute(task, "standard", { complexities: ["standard"], keywords }).matchedKeywords;
    expect(matched("Rapid address change in the inspector", "api", "add", "spec")).toEqual([]);
    expect(matched("Specs das APIs: add_item", "api", "add", "spec")).toEqual(["api", "add", "spec"]);
    expect(matched("Implementing endpoints", "implement", "Endpoint")).toEqual(["implement", "Endpoint"]);
    expect(matched("Reimplementar", "implementar")).toEqual([]);
    expect(matched("ação reação", "ação")).toEqual(["ação"]);
    expect(matched("reação", "ação")).toEqual([]);
    expect(matched("Portar para C++ e .NET (v1.0)", "c++", ".net", "v1.0", "v1x0", "(v1")).toEqual(["c++", ".net", "v1.0", "(v1"]);
    expect(matched("Fluxo spec-driven", "spec-driven", " ")).toEqual(["spec-driven"]);
  });

  it("não envia uma tarefa simples ao fluxo de arquitetura por um pedaço de palavra", async () => {
    const registry = new WorkflowRegistry(resolveDefaultDirectories(REPO_ROOT).workflowDirs);
    const pick = async (task: string) => (await registry.selectWorkflow(task)).workflow.id;
    expect(await pick("Show the author name in the post footer")).toBe("feature");
    expect(await pick("Show user information in the page footer")).toBe("feature");
    expect(await pick("Write the specification for billing")).toBe(await pick("Write the spec for billing"));
  });
});
