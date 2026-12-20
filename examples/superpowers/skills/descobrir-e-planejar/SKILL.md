---
name: descobrir-e-planejar
description: Desenha e planeja mudanças com decisões explícitas e tarefas verificáveis.
---

# Descobrir e planejar
Leia primeiro o pedido e o código relacionado. Não reabra decisões já tomadas.
Registre intenção, público, motivo, objetivos, não objetivos e antiobjetivos.
Defina critérios de aceite observáveis, incluindo erros e casos extremos relevantes.
Compare abordagens reais, custos e restrições. Distinga fatos, decisões humanas e
propostas do agente; não invente concordância. Proporcione o documento ao tamanho
real da mudança. Questões só quando a resposta muda o resultado.

Use ask_user no desenho, uma pergunta por vez. Com pendências, rejeite no gate para gerar
uma nova versão. Uma aprovação genérica não responde perguntas. Finalize o desenho
com DECISOES: FECHADAS somente quando não houver decisão bloqueante pendente;
caso contrário, DECISOES: ABERTAS. Rejeição recebe as respostas e correções fornecidas pelo humano em
feedback; saídas capture rejeitadas ainda não foram publicadas. Não dependa de
artifacts.spec para recuperar a versão rejeitada; reconstrua a partir do pedido,
projeto e feedback. O motor não copia automaticamente o rascunho para feedback.

O plano referencia o desenho aprovado e copia suas restrições globais com valores
exatos. Descreva arquitetura, stack observada e mapa de arquivos com responsabilidades.
Cada tarefa tem entrega testável, caminhos exatos, interfaces consumidas/produzidas,
passos pequenos com teste e asserções, comando e resultado esperado, implementação
mínima e verificação. Evite escrever o programa inteiro no plano. Liste riscos e
classes de entrada relevantes, com testes atribuídos à tarefa responsável.
Faça autorrevisão de cobertura do desenho, coerência das interfaces e proporção.
A revisão opcional informa lacunas; não altera silenciosamente o rascunho antes da aprovação.
Se mudar o escopo, volte à decisão humana antes de implementar.
