---
name: pedir-decisao-humana
description: Política objetiva de escalonamento humano no meio da execução — quando decidir sozinho vs. consultar o humano via ask_user (com contexto, opções e recomendação) ou bloquear em modo sem interação.
tags: [hitl, escalonamento, decisao]
---

# Política de Escalonamento Humano (`ask_user`)

Use esta regra para equilibrar autonomia e segurança: **não interrompa o humano por detalhes triviais**, mas **nunca adivinhe decisões de negócio ou irreversíveis**.

## 1. Quando decidir sozinho (NÃO perguntar)
- Detalhes locais de implementação, nomes internos, organização de helpers ou escolha de testes quando a convenção já existe no repositório.
- Dúvidas respondíveis lendo código, testes, documentação ou histórico Git do próprio repositório.
- Correções objetivas de erro de sintaxe, tipagem ou teste com causa clara.

## 2. Quando chamar o humano via `ask_user` (apenas em modo interativo)
Pare e pergunte objetivamente quando encontrar:
1. **Ambiguidade de regra de negócio ou contrato externo** com mais de uma interpretação razoável que altera comportamento observável.
2. **Decisão arquitetural difícil de reverter** (ex.: quebra de compatibilidade, mudança de esquema persistido ou troca de dependência/protocolo).
3. **Bloqueio por falta de acesso/ambiente externo** onde há escolha sobre como prosseguir (ex.: mockar vs. aguardar liberação vs. fatiar).
4. **Loop de erro após 2 tentativas distintas** sem avanço claro na causa raiz.

## 3. Formato obrigatório da pergunta
Seja breve e acionável (quem responde pode estar na Torre de Controle acompanhando vários repositórios em paralelo):
- **Contexto (1–2 frases):** o que você encontrou e exatamente o que impede decidir sozinho.
- **Opções (2–3 itens curtos):** alternativas claras, com impacto/trade-off em uma linha.
- **Recomendação marcada:** indique qual opção você recomenda como padrão (ex.: `(Recomendado)`).

## 4. Guardrails inegociáveis
- **NUNCA peça segredos via `ask_user`:** jamais solicite senhas, tokens, chaves de API, cookies ou credenciais em perguntas humanas.
- **NUNCA use `ask_user` para contornar bloqueios absolutos do workflow:** se a etapa exigir bloqueio explícito (ex.: alteração fora do escopo aprovado, arquivos protegidos, risco não autorizado em dinheiro/login/exclusão de dados), emita diretamente `MOTIVO: ...`, `ACAO: ...` e `VERDICT: bloquear`.
- **Modo sem interação (`-y` / CI / sem `ask_user`):** nunca chute diante de ambiguidade crítica; encerre com `MOTIVO: <causa>`, `ACAO: <decisão necessária>` e `VERDICT: bloquear`.
