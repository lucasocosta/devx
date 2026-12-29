---
name: fabrica-construir
description: Regras da Estação 2 (Construir) da Fábrica de Software — escopo estrito, prateleira organizada, teste que falha na base e passa no HEAD e limites invioláveis.
tags: [fabrica, construcao, tdd]
---

# Regras da Estação 2: Construir

Siga estas regras na ordem, sem pular etapas mesmo quando a mudança parecer pequena:

## 1. Apenas o que o pedido manda
- Implemente estritamente o que está em `order.md` (`## Quero` e `## Prova`).
- Respeite `## Não faça` e evite refatorações oportunistas ("já que eu estava ali").
- Se o pedido exigir alterar arquivos não previstos, ultrapassar ~100 linhas sem autorização ou tocar dinheiro, autenticação/login ou exclusão de dados sem autorização explícita no pedido, **PARE** e emita:
  - `MOTIVO: <explicação objetiva>`
  - `ACAO: <decisão ou fatiamento necessário>`
  - `VERDICT: bloquear`

## 2. Prateleira organizada (onde cada código mora)
- **Apresentação / páginas / CLI**: mostram dados e coletam entrada; sem regras de negócio nem persistência direta.
- **Serviços / domínio**: decidem regras e cálculos; um arquivo focado por tópico, testável diretamente.
- **Dados / persistência**: salvam e carregam; sem regras de negócio.
- Antes de criar uma função auxiliar, busque se já existe equivalente no repositório.
- Remova código substituído para não deixar código morto.

## 3. Prova real antes de entregar
- Escreva ou fortaleça um teste automatizado que **falhe** no commit base (`BASE_HEAD`) pelo motivo certo (comportamento ausente ou bug reproduzido) e **passe** no código atual. Em projetos novos com árvore base vazia (`BASE_EMPTY: true` no artefato `baseline`), a etapa `provar` dispensa a fase na base vazia, mas continua exigindo cobertura funcional real com `pass >= 1` no `HEAD` e suíte completa verde.
- Mantenha toda a suíte de testes existente passando.
- **Nunca** apague, comente, desative (`.skip` / `.todo` / `xit` / `xtest`) ou afrouxe asserções de testes existentes para fazer o teste passar.
- **Nunca** edite arquivos sob `factory/`, `.factory-risk.json` ou `.factory-prove.json`.

## 4. Contrato do resumo de implementação (`implementation.md`)
Inclua obrigatoriamente:
- `## Alterações`: lista objetiva dos arquivos modificados/criados e por quê.
- `## Teste de Prova`: informe em linhas isoladas (sem Markdown nem crases ao redor do marcador):
  - `TEST_FILE: <caminho/relativo/do/teste>`
  - `RUNNER: <node-test|python-unittest|pytest|vitest|npm-test>` (opcional; comandos customizados só são aceitos quando aprovados pelo humano em `order.md` ou definidos em `factory/prove.json` / `.factory-prove.json` na `BASE_HEAD`)
- `## Desfazer`: como reverter com segurança (ex.: `git revert <commit>, sem migrações ou limpeza adicional`).
- Em retorno de guarda, prova ou revisão, corrija apenas as recusas/itens ainda abertos sem regressão nas demais verificações.
- Encerre com uma linha isolada `VERDICT: pronto` (depois de uma linha em branco) **somente** quando a implementação tiver sido concluída dentro do escopo. Se alguma condição de parada da Seção 1 ocorrer, `VERDICT: bloquear` tem precedência absoluta (nunca emita `VERDICT: pronto` junto com `VERDICT: bloquear`).
