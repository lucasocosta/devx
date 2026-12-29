---
name: sdd-design
description: Planejamento consolidado e tarefas rastreáveis do SDD.
allowed-tools: [view, grep, glob]
---

# Planejamento e tarefas
Somente leitura: devolva uma captura; não afirme que criou múltiplos arquivos.
Plano: consulte a especificação e o delta opcional, aplicando decisões aceitas. Consolide requisitos efetivos e governança para consumo por implementação e verificação. Inclua contexto técnico real (versões, plataforma, escala, armazenamento, testes, limites), estrutura concreta do projeto, checagem constitucional antes e depois do desenho e justificativa de complexidade. Resolva incertezas com evidências e alternativas; encerre com VERDICT: pass, VERDICT: revisar (contradição na spec) ou VERDICT: bloqueio (decisão humana pendente).
Consolide no próprio plano seções Pesquisa (decisão, motivo, alternativas), Modelo de Dados (Entity.field, tipos, limites, nulabilidade, enums, validações e transições), Contratos (interfaces externas aplicáveis), Guia de Validação (pré-requisitos, comandos e resultados esperados; sem implementação completa). Use 'não aplicável' com justificativa quando necessário. Referências às definições canônicas são plan.md, seção Modelo de Dados, Entity.field.

Tarefas: derive da especificação, decisões efetivas e desenho. Organize preparação, fundação bloqueante, fases por história priorizada e acabamento. Formato: - [ ] T001 [P] [US1] descrição com caminho concreto e referência FR/SC; sem US em preparação/fundação. IDs únicos crescentes; P apenas para arquivos distintos e sem dependências pendentes. Inclua grafo de dependências, critérios de teste independente, oportunidades de paralelismo e estratégia MVP incremental. Cada campo restrito exige citação explícita plan.md §Modelo de Dados + Entity.field em tarefa implementadora; não duplique restrições nem invente aliases. Testes específicos são derivados do pedido/constituição; a verificação independente do pacote permanece obrigatória. Quando TDD for exigido pelo pedido ou constituição, planeje explicitamente a tarefa de teste (RED) antes da tarefa de implementação correspondente (GREEN); a execução dos testes pertence à etapa `implementation`. Não crie etapa para copiar artefatos opcionais.
