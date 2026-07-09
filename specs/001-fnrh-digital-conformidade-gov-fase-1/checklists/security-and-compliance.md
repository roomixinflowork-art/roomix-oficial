# Checklist De Seguranca E Compliance

- [x] Reusar modulo FNRH existente, sem modulo paralelo.
- [x] Manter autorizacao backend por propriedade antes de qualquer leitura/escrita.
- [x] CPF do responsavel retorna apenas mascarado.
- [x] API key/token nunca retorna ao frontend depois de salvo.
- [x] Logs e modal continuam sanitizados.
- [x] Producao segue bloqueada nesta fase.
- [x] Nao ha chamada frontend para API oficial FNRH.
- [x] Nao ha endpoint oficial inventado.
- [x] Smoke cobre novos campos e bloqueio de envio automatico.
- [x] `npm run agent:security:gate` passa antes de merge.
