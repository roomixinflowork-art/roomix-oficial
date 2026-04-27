# Guia de QA - Roomix Staging

Este guia e para a Maryna testar o Roomix pelo navegador, sem clonar projeto, sem terminal e sem zip.

## URL do ambiente

- `https://staging.roomix.com.br`

Nao use dados reais neste ambiente.

## Login

O staging agora exige login antes de abrir o sistema.

Usuarios de teste esperados:

| Usuario | Perfil | E-mail sugerido |
| --- | --- | --- |
| Superadmin Interno | SUPER_ADMIN | `superadmin@roomix.test` |
| QA Maryna | QA | `maryna.qa@roomix.test` |
| Proprietario Teste | OWNER | `owner@roomix.test` |
| Recepcao Teste | RECEPTION | `reception@roomix.test` |
| Governanca Teste | HOUSEKEEPING | `housekeeping@roomix.test` |

As senhas temporarias nao ficam neste repositorio. Elas devem ser configuradas no `.env` de staging como hashes e compartilhadas com a Maryna por canal seguro.

## Perfis

- SUPER_ADMIN: acessa tudo, incluindo Platform Admin.
- QA: acessa tudo para teste e ve o aviso visual de staging/QA.
- OWNER: acessa a visao da propriedade vinculada.
- RECEPTION: acessa reservas, mapa e check-in.
- HOUSEKEEPING: acessa governanca/limpeza.

Algumas permissoes ainda sao uma base de QA em mock/localStorage. Qualquer regra mais granular deve virar tarefa separada.

## Dados falsos recomendados

Use apenas dados ficticios:

- Propriedade: Roomix Waterfront ou Hotel Teste Roomix
- Quarto: Quarto 101
- Quarto: Quarto 102
- Reserva: Reserva Teste
- Hospede: Hospede Teste
- Canal: Booking Teste
- Canal: Airbnb Teste

Nao use dados reais de hospedes, documentos, cartoes, pagamentos, notas fiscais ou propriedades.

## Como registrar bug

Registre bugs pelo template:

- GitHub Issues -> New issue -> Bug report

Inclua sempre:

- titulo claro
- ambiente: staging
- usuario/perfil usado
- pagina/tela
- passos para reproduzir
- resultado esperado
- resultado obtido
- evidencia: print, video curto ou GIF
- navegador/dispositivo
- horario aproximado do teste

## Severidade

- Critica: bloqueia login/acesso, tela em branco, perda de dados, vazamento entre propriedades/contas, erro que impede fluxo principal.
- Alta: fluxo importante quebrado, modal que nao abre, salvar nao funciona, valor financeiro incorreto, i18n visivelmente errado em tela principal.
- Media: comportamento inconsistente com contorno possivel, texto errado em area secundaria, problema visual que nao bloqueia.
- Baixa: ajuste cosmetico leve, copy pequena, alinhamento sem impacto operacional.

## Checklist inicial

1. Abrir `https://staging.roomix.com.br`.
2. Fazer login com cada perfil de teste.
3. Confirmar que o aviso visual de staging aparece.
4. Confirmar que SUPER_ADMIN e QA conseguem acessar Platform Admin.
5. Confirmar que OWNER nao ve Platform Admin.
6. Confirmar que RECEPTION acessa reservas/mapa/check-in.
7. Confirmar que HOUSEKEEPING acessa governanca/limpeza.
8. Abrir Painel Executivo.
9. Abrir Mapa de Reservas.
10. Criar ou abrir uma reserva de teste.
11. Abrir Tarifas e Disponibilidade.
12. Criar bloco de preco ficticio.
13. Abrir Configuracao da Propriedade.
14. Criar quarto/unidade ficticia.
15. Abrir Inventario & POS.
16. Validar que moeda e idioma seguem a propriedade.
17. Criar propriedade teste.
18. Abrir Preview como proprietario.
19. Confirmar que dados de outra propriedade nao aparecem.
20. Alternar tema claro/escuro.
21. Registrar bugs com evidencias.

## Evidencias recomendadas

- Screenshot da tela inteira.
- Video curto para bugs de clique, dropdown, modal ou fluxo.
- URL visivel.
- Data/hora aproximada.
- Navegador e versao.
- Perfil usado no teste.

## Fora do escopo deste staging

Nao validar ainda:

- pagamento real
- OTA sync real
- envio de email real
- checkout publico
- dados fiscais reais
- dados reais de cliente
