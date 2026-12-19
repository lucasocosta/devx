import { readFileSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";

function readArtifact(payload, key) {
  const inline = payload.artifacts?.[key];
  if (typeof inline === "string" && inline.trim()) return inline;
  const name = payload.artifactPaths?.[key];
  if (typeof name !== "string" || !name || isAbsolute(name) || name.includes("\\") || name.includes(":"))
    throw new Error(`Artefato ${key}: caminho relativo obrigatório.`);
  if (name.split("/").some(part => part === ".." || part === "." || !part))
    throw new Error(`Artefato ${key}: caminho inválido.`);
  const root = realpathSync(process.cwd());
  const target = realpathSync(resolve(root, name));
  const rel = relative(root, target);
  if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel))
    throw new Error(`Artefato ${key}: caminho fora do projeto.`);
  return readFileSync(target, "utf8");
}
try {
  const payload = JSON.parse(readFileSync(0, "utf8"));
  const mode = process.argv[2];
  if (mode === "design") {
    const spec = readArtifact(payload, "spec");
    if (!/^DECISOES: FECHADAS\s*$/m.test(spec) || /^DECISOES: ABERTAS\s*$/m.test(spec))
      throw new Error("Desenho tem decisões abertas: rejeite o desenho com respostas e gere nova versão.");
  } else if (mode === "delivery") {
    for (const key of ["test_report", "review"]) {
      const text = readArtifact(payload, key).trim();
      if (!/^STATUS: PASS\s*$/m.test(text) || /^STATUS: FAIL\s*$/m.test(text))
        throw new Error(`${key} não comprova PASS: corrija/verifique antes da entrega.`);
    }
  } else throw new Error("Modo desconhecido.");
  console.log("Contrato conferido.");
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
