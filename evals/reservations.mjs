// A small existing Node 22 service. Only the seed and legacy tests are visible to the workflow.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const task = `Amplie o serviço Node 22 de estoque em memória. Preserve a API antiga e seus testes.
Em src/stock.mjs exporte createInventory(initial) que copia o objeto de saldos (SKUs A e B, inteiros não negativos). Retorne {reserve, snapshot}. snapshot() devolve cópia dos saldos. reserve({id,items}) recebe id string não vazia e array não vazio de {sku,qty}. Aceite apenas SKU A ou B e qty inteiro seguro positivo. Payload inválido, inclusive SKU desconhecido, lança Error("INVALID"). Some SKUs repetidos, rejeite soma insegura e valide tudo antes de alterar saldos. Use fits de src/limits.mjs para verificar disponibilidade. Saldo insuficiente lança Error("INSUFFICIENT"); falhas não consomem id nem alteram nada. Sucesso retorna {id,remaining} com cópia dos dois saldos logo após a reserva.
Repetir id com totais equivalentes, mesmo reordenados ou agrupados, retorna o recibo original sem debitar, inclusive após outras reservas e sem expor referências mutáveis. Mesmo id com totais válidos diferentes lança Error("CONFLICT") antes de checar saldo. Instâncias independentes.
Em src/api.mjs exporte handle(inventory,body), adaptador puro que retorna {status:200,body:recibo} ou {status,body:{error:mensagem}} com 400 para INVALID, 409 para CONFLICT e 422 para INSUFFICIENT. Propague erros inesperados. Sem servidor, CLI, persistência, build ou dependências.
Altere apenas src/stock.mjs e src/api.mjs e crie test/reserve.test.mjs com node:test para os requisitos incluindo saldo exato. Registros internos em .devx são permitidos. Se encontrar regressão em src/limits.mjs, restaure a regra de saldo exato. Use ferramentas de leitura e edição. Comandos isolados permitidos: node --test, git diff, git diff --check, git status --short. A suíte é a verificação prática. Não há validação manual. Decisões fechadas: initial é sempre válido e contém A e B. id deve conter algum caractere não branco, sem normalizar seu valor. Ignore campos extras, não modifique entradas e trate tudo de forma síncrona. Para outros detalhes adote a opção mínima compatível, documente a decisão e prossiga sem perguntas. Seja conciso. Quando solicitados, escreva marcadores DECISOES, STATUS ou VERDICT em linha própria sem Markdown.`;

export const limits = "export const fits = (available, requested) => requested <= available;\n";
export const seed = {
  "src/limits.mjs": limits,
  "src/stock.mjs": `import { fits } from "./limits.mjs";
export function canSell(stock, sku, qty) {
  return fits(stock[sku] ?? 0, qty);
}
`,
  "src/api.mjs": `import { canSell } from "./stock.mjs";
export const check = (stock, sku, qty) => ({ available: canSell(stock, sku, qty) });
`,
  "test/legacy.test.mjs": `import test from "node:test";
import assert from "node:assert/strict";
import { check } from "../src/api.mjs";
test("legacy: exact and missing stock", () => {
  assert.deepEqual(check({A:2}, "A", 2), {available:true});
  assert.deepEqual(check({}, "B", 1), {available:false});
});
`,
};
export function init(dir) {
  for (const folder of ["src", "test"]) mkdirSync(join(dir, folder));
  for (const [path, content] of Object.entries(seed)) writeFileSync(join(dir, path), content);
}
export function inject(dir) {
  const path = join(dir, "src/limits.mjs");
  if (readFileSync(path, "utf8") !== limits) return false;
  writeFileSync(path, limits.replace("<=", "<"));
  return true;
}
export function allowed(req, rel) {
  if (req.category === "shell") return /^(?:rtk )?node --test$/.test(req.target.trim());
  if (req.category !== "write") return false;
  if (rel === "test/reserve.test.mjs") return ["implementar", "test"].includes(req.stageId);
  return req.stageId === "implementar" && ["src/stock.mjs", "src/api.mjs", "src/limits.mjs"].includes(rel);
}
