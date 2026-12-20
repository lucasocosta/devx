---
name: sdd-spec
description: Regras para governança, especificação e esclarecimentos SDD.
allowed-tools: [view, grep, glob]
---

# Governança e especificação
Trabalhe em PT-BR e somente leitura; devolva um documento capturado pelo motor.
Leia AGENTS.md e a governança vigente do projeto. Não invente princípios universais: exemplos da fonte não são normas do projeto.

Constituição: proponha apenas governança, nunca implemente intenções de produto. Preserve princípios aplicáveis; registre versão semântica (major para remoção/redefinição incompatível, minor para adição, patch para redação), justificativa, datas ISO de ratificação e alteração, procedimento de emenda e revisão de conformidade. Identifique impacto e intenções adiadas. Constituição capturada vale nesta execução; adoção permanente é ação separada do mantenedor.

Especificação: descreva O QUÊ e POR QUÊ sem prescrever stack. Histórias US1 etc. priorizadas P1/P2/P3, valor, teste independente e cenários Dado/Quando/Então; casos extremos; requisitos testáveis FR-001 etc.; entidades se aplicável; critérios mensuráveis SC-001 etc.; limites, dependências e premissas. No máximo três dúvidas críticas, ordenadas por escopo, segurança e UX. Não invente respostas humanas. Inclua seção Qualidade avaliando clareza, completude, ausência de detalhes prematuros, mensuração, cenários, limites e premissas; registre pendências explicitamente.

Esclarecimento: varra escopo, domínio/dados, UX, qualidades não funcionais, integrações, falhas, restrições, terminologia e sinais de conclusão. Até cinco perguntas relevantes com opções, recomendação e consequência. Registre pergunta/resposta somente quando recebida via ask_user ou feedback e os ajustes normativos como delta com FR/SC afetados; inclua cobertura clara/parcial/ausente e pendências. Não copie a especificação inteira. Dúvidas bloqueantes exigem rejeitar o gate com respostas e regenerar; aprovação não transporta respostas para outra etapa.
