# API GT — GamesTec

API REST dos orçamentos: o cliente aperta Sim/Não na página dele,
a API guarda a resposta e o controle (APP GT) lê daqui.

## Rodar
    node server.js

## Testar (curl)
Saúde da API:
    curl -i http://localhost:3000/health

Criar orçamento:
    curl -i -X POST http://localhost:3000/api/orcamentos \
      -H "Content-Type: application/json" \
      -d '{"cliente":"Teste","aparelho":"PS5","servicos":["Limpeza"],"valor":450,"prazo":"2 dias"}'

Cliente aprovou (troca o 1 pelo id):
    curl -i -X POST http://localhost:3000/api/orcamentos/1/resposta \
      -H "Content-Type: application/json" -d '{"resposta":"sim"}'

Marcar pronto:
    curl -i -X PATCH http://localhost:3000/api/orcamentos/1/status \
      -H "Content-Type: application/json" -d '{"status":"pronto"}'

Listar tudo:
    curl -i http://localhost:3000/api/orcamentos

## Erros
- 400 dados faltando ou inválidos (ex.: sem cliente, resposta diferente de sim/nao)
- 404 orçamento ou rota não encontrada
- 500 erro interno do servidor
