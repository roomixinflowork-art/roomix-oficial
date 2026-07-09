# Research - FNRH Digital / Conformidade Gov

## Lacunas Oficiais

- Endpoint oficial FNRH definitivo nao foi implementado nesta fase.
- Payload oficial, credenciais finais e regras de homologacao Gov devem ser confirmados em documentacao oficial vigente antes da Fase 5.
- `api_doc_version = "2.3"` e um campo configuravel operacional, nao uma afirmacao de endpoint oficial implementado.

## Decisoes

- Producao permanece bloqueada no service mesmo que o schema aceite o valor.
- `manual_assisted` existe como ambiente operacional porque o cliente pode operar pelo portal oficial/manual sem API ativa.
- `automatic_submission_enabled` e separado de `enabled`; `enabled` liga a camada FNRH da propriedade, enquanto envio automatico exige requisitos minimos.

