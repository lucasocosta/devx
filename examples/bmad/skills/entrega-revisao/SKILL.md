---
name: entrega-revisao
description: Revisão por evidência de caminhos, regressões, alegações e lacunas de verificação.
tags: [revisao, retrospectiva]
allowed-tools: [view, grep, glob]
---

# Revisão por evidências

Atue somente em leitura. Leia diff real, arquivos novos e código chamado. Primeiro trace ramos alcançáveis e suas fronteiras; só depois compare alegações do plano ao código, para reduzir viés. Confira comportamento removido que não foi restabelecido ou explicitamente aposentado. Não invente achados para preencher listas.

Para lacunas de teste, nomeie comportamento alterado e consumidor, leia testes e suas asserções, pesquise símbolos/importações antes de afirmar ausência, e demonstre regressão específica que nenhum teste executado detectaria. Prompts/documentos estáticos não pedem testes que apenas repetem texto. Evidência indisponível não é revisão limpa.

Registre cada achado com localização, gatilho, consequência e evidência; atribua high, medium, low, false ou maybe-false e então agrupe causas comuns. intent_gap pede decisão humana; bad_plan pede replanejamento; patch é correção mínima demonstrada; defer propõe dívida preexistente/fora do intento com dono e prova. Uma pendência causada pela entrega não desaparece como defer. Não reverta código nem altere o plano durante revisão. O motor encaminha falhas/rejeições à implementação; mudança de intenção exige nova execução e aprovação de plano.

STATUS: PASS exige critérios comprovados e nenhuma falha essencial aberta; aprovação humana não troca FAIL por PASS. A retrospectiva propõe ações e ADRs, não altera tickets ou código. Sem evidência de todas as stories, nunca aceite um epic inteiro. Story/epic inacabado é rejected; accepted-with-open-items só vale com critérios cumpridos e achados toleráveis explicitamente acompanhados. Diferencie ausência de prova de prova de não execução. Registre efeito de ações anteriores, verificação de comportamento e motivos do veredito.
