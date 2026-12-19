---
name: security-audit
description: Revisão de segurança focada em validação de entradas, prevenção de injeção/path traversal, higiene de segredos e menor privilégio.
tags: [security, audit]
allowed-tools: [view, grep, glob]
---

# Skill de Auditoria de Segurança

Inspecione as alterações avaliando:
- Validação e sanitização de entradas externas (argumentos de CLI, parâmetros HTTP, payloads de API, variáveis de ambiente e arquivos).
- Riscos de path traversal, SSRF ou construção insegura de URLs, queries SQL e comandos de shell (inclusive entre Windows e POSIX).
- Exposição de segredos, tokens ou credenciais em logs, mensagens de erro, arquivos temporários ou saídas de telemetria.
- Princípio do menor privilégio em permissões de arquivos, ferramentas, rede e ações destrutivas, além de timeouts e limites contra abuso de recursos.
- Relate achados e recomendações sempre em português do Brasil (PT-BR), com caminhos de arquivo e mitigação sugerida.
