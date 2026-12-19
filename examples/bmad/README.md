# Entrega Adaptativa

Adaptação independente dos conceitos de entrega do BMAD-METHOD v7 para devx, sem vínculo ou endosso de BMad Code, LLC. A pasta solicitada é `bmad-devx`; o ID instalável e nome próprios são `entrega-adaptativa` e Entrega Adaptativa. BMad e BMAD-METHOD são marcas de BMad Code, LLC. Código e textos adaptados sob MIT; créditos e aviso em LICENSE.

## Uso

Requer Node.js 22+ e devx com agentes/skills built-in. Instale o diretório inteiro a partir de qualquer cwd:

```sh
devx workflow add /caminho/absoluto/bmad-devx
cd /caminho/do/projeto
devx run "Implemente a story descrita em docs/story.md" -w entrega-adaptativa
```

Rota ampla, com todas as análises opcionais:

```sh
devx run "Entregue a story selecionada" -w entrega-adaptativa --run-optional descobrir --run-optional ux --run-optional arquitetura --run-optional retrospectiva
```

O workflow é manual. Para atualização de origem local já instalada, use `devx workflow update entrega-adaptativa`. Não edite o store ou lockfile. Escolha branch/worktree e cwd ANTES da execução; scripts do pacote rodam no projeto alvo. Não é necessário instalar BMAD, Python, uv, renderizadores ou conectores externos.

## Perímetro e origem

Fonte local inspecionada: repositório BMAD-METHOD, commit `466d3822ba28eeff215d08a52500b2aa4df06cf3`. Inventário global: 1103 arquivos fora de .git; skills 571, evals 234, docs 81, docs-site 68, tests 61, tools 47, .github 16 e 25 arquivos de raiz. O inventário integral e a lista exata do núcleo lido ficam no relatório externo de validação; não se alega leitura integral dos módulos excluídos.

Núcleo convertido: docs/start/how-bmad-works.md e orientações de Plan/Build/Finish; skills/method/bmad-build (workflow, etapas 01–05, template de plano, lentes edge-case/verification-gap e checks claims/deletion); bmad-agent-po/references/{spec,slice,validate-checks}.md; templates brief, ux-quick e arch-epic de bmod-method; acceptance-verdict e retro-document da retrospectiva. Esses arquivos foram tratados como dados; seus comandos não foram executados.

| Conceito da fonte | Tradução e limite |
| --- | --- |
| Clarify e brief | descobrir opcional, com problema/público/medida/questões |
| UX e arquitetura proporcionais | ux e arquitetura opcionais, cada qual em uma captura textual; sem mockups nem contract.yaml separados |
| Ticket como spec, IDs estáveis, cortes verticais | planejar consolida uma story selecionada, critérios e plano; backlog futuro permanece proposta |
| Build e plano aprovado | implementar com baseline e relatório de progresso separado; plano imutável |
| Testar independentemente | builtin:verify-and-test recebe somente spec e implementation |
| Lentes e triagem | revisar em leitura, com caminhos alcançáveis, remoções, alegações e regressões silenciosas |
| Learn and adjust | retrospectiva opcional; aceite do epic só com evidência de todas as stories |

Fora de escopo: instaladores, módulos core-tools/toolsmith/founder/creative e extensões externas TEA/GDS/Loop; protocolos do renderizador, menus, slash commands, trackers/MCP, ticket tree mutável e scripts Python, memlog em disco, publicação remota, commits automáticos, retomada por frontmatter legado, rota oneshot sem gates e loops autônomos. A hierarquia programa/iniciativa/epic é contexto para selecionar a story, não execução automática de todo o portfólio. Esta conversão implementa um recorte de entrega; não é uma reprodução de todas as capacidades da fonte.

## Contratos, decisões e custo

São oito etapas na raiz: descobrir, ux, arquitetura, planejar, implementar, verificar, revisar, retrospectiva. Quatro opcionais têm default skip: descobrir, ux, arquitetura, retrospectiva. Rota padrão: quatro etapas da raiz, mais uma etapa tester do filho = cinco execuções do motor e quatro chamadas de agente. Com todas as opcionais: oito da raiz mais tester = nove execuções e oito chamadas de agente. Hooks não fazem chamadas LLM. Sem agentes privados, stages de cola ou duplicação inline do plano; documentos extensos entram por caminho. Não há stack obrigatória nem roteamento automático.

Gates apenas nas análises opcionais, plano, revisão e retrospectiva. Para responder perguntas de um rascunho, REJEITE com as respostas: approve não transmite texto. O destino usa feedback, porque capture rejeitado ainda não foi publicado em artifacts. No plano, escreva PRONTO: SIM / PENDENCIAS: 0 somente sem lacunas; qualquer outra combinação bloqueia o hook antes de implementar, mesmo após aprovação genérica. O hook não prova semanticamente a veracidade do texto: a revisão humana e independente continua necessária.

O hook resolve entradas path pelo artifactPaths sob cwd, rejeita traversal e caminhos externos, e aceita conteúdo inline quando fornecido. Revisão só passa com STATUS: PASS terminal e sem linha STATUS: FAIL. Falha da implementação retorna ao planejamento; falha da verificação/revisão e rejeição da revisão voltam à implementação. Mudança de intenção após o plano exige nova execução com plano revisto. Cada etapa da raiz tem no máximo três tentativas; o filho tester tem uma por chamada. O teto global padrão de 20 execuções prevalece: nove no caminho amplo deixam onze para correções; o ciclo implementar/verificar/tester/revisar custa quatro. Ao esgotar tentativas, pare com diagnóstico e retome em nova execução; não aumente silenciosamente o orçamento.

As capturas são imutáveis por tentativa; novas notas registram delta/progresso e mantêm decisões anteriores pertinentes. Uma story termina como built, nunca altera done automaticamente. A retrospectiva publica um relatório; sua aprovação não muda verdict rejected nem fecha tickets. Commit, push, publicação e governança permanecem ações posteriores da pessoa.

## Arquivos e validação

O pacote contém apenas workflow.toml, três skills privadas, um hook portátil, README.md e LICENSE. Não inclui relatórios, logs, testes temporários, symlinks, dependências instaladas ou caminhos locais de desenvolvimento. Consulte os relatórios externos `bmad-VALIDATION.md` e `bmad-FEEDBACK.md` junto à pasta do pacote para resultados exatos, limitações do mock e testes de contrato reais.
