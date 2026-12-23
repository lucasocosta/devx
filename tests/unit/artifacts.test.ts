import { link, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import {
  findMissingRequiredSections, readArtifactFileIfExists, resolveWorkspaceArtifactPath,
  slugifyTask, writeWorkspaceArtifact,
} from "../../src/core/artifacts.js";
import { parseCliArgs } from "../../src/cli.js";
import { StageArtifactOutputSchema } from "../../src/core/schemas.js";

it("matches complete numbered headings, ignoring fenced and indented code", () => {
  const body = [
    "## Objetivos", "    ## Objetivo", "~~~md", "## Objetivo", "~~~",
    "````", "```", "## Requisitos", "````", "## 3) CRITERIOS  de Aceite ###",
  ].join("\r\n");
  expect(findMissingRequiredSections(body, ["## Objetivo", "## Requisitos", "## Critérios de Aceite"]))
    .toEqual(["## Objetivo", "## Requisitos"]);
  expect(StageArtifactOutputSchema.safeParse({ key: "k", required_sections: ["  "] }).success).toBe(false);
});

it("normalizes slugs and rejects unsafe paths on either platform", async () => {
  expect(slugifyTask(".. / Ação! 🧪", "x")).toBe("acao");
  expect(slugifyTask("CON", "x")).toBe("run-con");
  expect(slugifyTask("🔥", "../foo")).not.toMatch(/[./]/);
  const context = { workingDirectory: process.cwd(), runId: "run", workflowId: "test", runSlug: "../bad" };
  for (const tpl of ["a/../../b", "..\\b", "C:\\temp\\file", "\\\\host\\share", "{{run_slug}}", "nul.md", "a:ads"]) {
    await expect(resolveWorkspaceArtifactPath(tpl, context, "artifacts.dir")).rejects.toThrow(/inválido/);
  }
});

it.skipIf(process.platform === "win32")("rejects dangling, intermediate, replaced and hard links at I/O time", async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "devx-links-"));
  try {
    const root = path.join(tmp, "root");
    await mkdir(root);
    const outside = path.join(tmp, "outside");
    const target = path.join(root, "result");
    const context = { workingDirectory: root, runId: "run", workflowId: "wf", runSlug: "slug" };
    await resolveWorkspaceArtifactPath("result", context);
    await symlink(outside, target);
    await expect(writeWorkspaceArtifact(target, root, "bad")).rejects.toThrow(/symlink/);
    await expect(readFile(outside)).rejects.toMatchObject({ code: "ENOENT" });
    await writeFile(outside, "original");
    await expect(readArtifactFileIfExists(target, root)).rejects.toThrow(/symlink/);
    await symlink(tmp, path.join(root, "dir"));
    await expect(resolveWorkspaceArtifactPath("dir/outside", context)).rejects.toThrow(/symlink/);
    const hard = path.join(root, "hard");
    await link(outside, hard);
    await expect(writeWorkspaceArtifact(hard, root, "bad")).rejects.toThrow(/inseguro/);
    expect(await readFile(outside, "utf8")).toBe("original");
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

it("preserves equals in CLI values and rejects duplicate or unsafe keys and invalid stage IDs", () => {
  const values = parseCliArgs(["-a", "a=C:\\a=b.md", "-a", "b=https://example.org/?x=y"]);
  expect(values.initialArtifacts).toEqual({ a: "C:\\a=b.md", b: "https://example.org/?x=y" });
  for (const args of [["-a", "a=x", "-a", "a=y"], ["-a", "__proto__=x"], ["-a", "a.b=x"], ["--from-stage", "bad id"]]) {
    expect(() => parseCliArgs(args)).toThrow();
  }
});

it("reconhece seções depois de código inline com três crases, mas não dentro de blocos", () => {
  const sections = ["## Objetivo", "## Requisitos"];
  expect(findMissingRequiredSections("## Objetivo\n\n```npm test```\n\n## Requisitos\n- a\n", sections)).toEqual([]);
  expect(findMissingRequiredSections("## Objetivo\n\n~~~ a`b```\n## Requisitos\n~~~\n", sections)).toEqual(["## Requisitos"]);
  // A cerca aberta em um item de lista termina com ele, mesmo sem marcador, e também quando o conteúdo está sem recuo.
  expect(findMissingRequiredSections("## Objetivo\n- a\n\n  ```\n  npm test\n\n## Requisitos\n", sections)).toEqual([]);
  expect(findMissingRequiredSections("## Objetivo\n1. a\n   ```\nnpm test\n   ```\n## Requisitos\n", sections)).toEqual([]);
  expect(findMissingRequiredSections("## Objetivo\n- a\n  ```\n  ## Requisitos\n", sections)).toEqual(["## Requisitos"]);
});
