---
name: entrega-planejamento
description: Planejamento proporcional com IDs estáveis, cortes verticais e decisões humanas explícitas.
tags: [planejamento, requisitos]
---

# Planejamento proporcional

Investigue antes de perguntar; cite arquivos/símbolos e reaproveite convenções reais. Comece no nível mínimo: story é um comportamento completo verificável, epic é uma capacidade, iniciativa reúne capacidades, programa reúne iniciativas. O escopo desta execução é uma story; mantenha as demais como propostas futuras.

Preserve IDs REQ/CAP/INV/OKR/legados literalmente e a origem de cada decisão. Cada requisito deve ter critério observável e método de prova; prefira cláusulas atômicas EARS em PT-BR e respeite Given/When/Then existente. Meça o resultado, não só a presença de código. Não invente metas ou decisões de produto. Contradições de fontes exigem decisão explícita.

Corte stories por jornadas completas, nunca por camadas técnicas; setup, erros, instrumentação e testes pertencem à jornada que os necessita. Registre dependências reais e serialize trabalho que toca o mesmo código. UX antecede contratos técnicos quando ambos forem necessários; no brownfield registre contratos existentes antes do corte.

Consolide numa resposta as seções exigidas pelo manifesto. O plano contém intenção, limites/invariantes, mapa de código com caminhos, tarefas ordenadas e comandos de verificação com resultados esperados e matriz entrada/estado/saída/erro vinculada aos IDs quando aplicável. Alvo de 900–1600 tokens é orientação, não gate. Contexto extenso já citado permanece por caminho; não copie documentos inteiros.

As decisões aprovadas são imutáveis. Durante a geração deixe questões bloqueantes explícitas, PRONTO: NAO e PENDENCIAS com número positivo. Somente sem lacunas use PRONTO: SIM e PENDENCIAS: 0 em linhas isoladas fora de comentários/código. Antes de concluir, use ask_user para resolver lacunas. Se persistirem, a pessoa deve rejeitar com respostas para regenerar antes de aprovar; aprovação sem texto não responde questões. Saídas rejeitadas não são entradas publicadas: use o feedback, sem depender do artefato da própria etapa em nova tentativa.
