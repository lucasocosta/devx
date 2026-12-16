---
name: security-audit
description: Revisão de segurança focada em menor privilégio de ferramentas, fronteiras de permissão, higiene de segredos e isolamento de sandbox.
tags: [security, audit, sandbox]
allowed-tools: [view, grep, glob]
---

# Skill de Auditoria de Segurança

Inspecione as alterações avaliando:
- Menor privilégio no acesso a ferramentas por agente e gates explícitos de aprovação humana antes de ações arriscadas.
- Path traversal ou construção insegura de comandos de shell (especialmente entre Windows e POSIX).
- Vazamento de segredos em logs, cassettes ou eventos de telemetria.
- Prontidão para isolamento em container/Kubernetes sandbox sem depender de premissas do filesystem do host.
- Relate achados e recomendações sempre em português do Brasil (PT-BR).
