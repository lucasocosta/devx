# Spec Kit para devx

Conversão independente em PT-BR do núcleo SDD de GitHub Spec Kit (MIT), commit ef49c03881f773da55019f50bc41156a6334ec43. Créditos ao GitHub e contribuidores; licença original incluída.

Instale com `devx workflow add /caminho/spec-kit-devx` e execute no projeto alvo com `devx run "Descreva a funcionalidade" -w spec-kit-devx`. Após editar a origem instalada: `devx workflow update spec-kit-devx`. A única dependência é `builtin:verify-and-test`; não há acesso Git remoto na instalação dessa dependência.

## Perímetro e inventário

Fonte inventariada: 1100 arquivos fora de .git (410 tests, 308 src, 149 docs, 60 extensions, 49 .github, 27 presets, 18 scripts, 15 templates, 8 workflows e demais documentos/recursos). A listagem completa e evidências de validação ficam fora deste pacote.
Leitura integral do núcleo convertido: `workflows/speckit/workflow.yml`; nove comandos em `templates/commands/` (constitution, specify, clarify, plan, tasks, checklist, analyze, implement, converge); cinco templates de constituição, spec, plano, tarefas e checklist. README.md, AGENTS.md e spec-driven.md foram lidos para contexto. Os comandos concretos prevalecem sobre exemplos históricos da metodologia quando divergirem.
Excluídos: fluxos independentes bugfix e assess e suas extensões; extensões comunitárias, presets e sua composição/overlays, bundles, catálogos, instalador/engine Python, integrações com assistentes, scripts de infraestrutura Bash/PowerShell/Python, testes e documentação geral, CI, publicação Git/PR e criação de branches/worktrees. Inventariar esses módulos não significa leitura integral ou conversão deles. O template de configuração VS Code não participa do núcleo.

## Mapeamento e custo

| Fonte | Etapa devx / decisão |
|---|---|
| Constituição por projeto | constitution, opcional |
| Spec e revisão | spec com gate |
| Clarificação | clarify, delta opcional |
| Plano e pesquisa/modelo/contratos/quickstart | plan, uma captura com seções |
| Decomposição | tasks |
| Checklist adicional | checklist, opcional, decisão do revisor |
| Análise | analysis, opcional, somente leitura |
| Implementação | implementation, progresso separado de tasks |
| Testes | verify → builtin:verify-and-test |
| Convergência | convergence, delta e retorno à implementação |

10 etapas raiz definidas, quatro opcionais puladas por padrão: constitution, clarify, checklist, analysis. Sem retrabalho: padrão percorre 6 etapas raiz + 1 filha = 7 execuções, 6 chamadas de agente e 1 chamada de sub-workflow; com todas opcionais, 10 raiz + 1 filha = 11 execuções, 10 chamadas de agente e 1 chamada de sub-workflow. Hooks são determinísticos e não contam como chamadas LLM. Não há agentes privados ou etapas de cola.
Um ciclo implementation→verify→filha→convergence custa mais 4 execuções/3 agentes: dois ciclos adicionais custam no máximo 19 execuções com todas opcionais, sob limite padrão de 20, se não houver outras rejeições. Rejeições e novas tentativas também gastam orçamento; máximo de três tentativas por etapa, orçamento global prevalece. Falhas não resolvidas devem encerrar; não alegue convergência ao esgotar tentativas.

## Operação e decisões humanas

Todos os artefatos usam `.devx/specs/<execução>/`; documentos somente leitura são capturados pelo motor, sem saídas file fictícias. O plano reúne desenho e requisitos efetivos, evitando cópias inline de toda a especificação. Entradas opcionais são required=false. Sem routing automático, stack fixa, MCP ou credenciais.
Selecione projeto/worktree ANTES de iniciar: cwd permanece fixo durante toda a execução; script é resolvido no pacote e lê artefatos no projeto. Não há escrita no store ou no perfil pelo próprio pacote. A proposta de constituição é capturada por execução; adoção permanente exige ação do mantenedor.
Gates substituem a conversa proprietária: para responder perguntas, REJEITE com respostas; a etapa regenera usando feedback e só então aprove. Aprovação não repassa texto. Capturas só são publicadas após aprovação: em rejeição, o próximo destino usa feedback, não o artefato ainda não publicado.
Checklist personalizado pertence ao revisor: a primeira captura vem desmarcada. Rejeite incluindo a cópia do checklist revisado e avaliações individuais no feedback (o rascunho rejeitado ainda não foi publicado) para regenerar; pode fornecer `WAIVER: CHK001 | motivo específico` para dispensa consciente por item. Aprovação genérica nunca ignora pendências; o hook preflight bloqueia antes de alterar código. `-y` não concede dispensas. Análise com bloqueios exige correção documental e nova execução; análise não reescreve os documentos.
Convergência preserva tasks.md e emite tarefas novas em delta/progresso cumulativo (adaptação do append-only original). Falha do hook entrega o delta ao implementador pelo feedback e repete verificação. Nenhum agente de revisão edita código. O script lê artifacts e faz fallback artifactPaths com resolução sob cwd e rejeição de traversal/symlink externo. Hooks são idempotentes.

Mock valida resolução e percurso, mas simula agentes, scripts e hooks; não demonstra qualidade dos documentos, integração real ou decisões humanas. Consulte o relatório externo para os testes diretos do script e limites da validação.
