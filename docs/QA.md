# Guia de QA - Roomix Staging

Este guia e para a Marina testar o Roomix pelo navegador, sem clonar projeto, sem terminal e sem zip.

## URL do ambiente

Ambiente alvo:

- `https://staging.roomix.com.br`

Alternativa, se definida pelo time:

- `https://qa.roomix.com.br`

## Usuarios de teste

Autenticacao real ainda nao esta implementada neste prototipo. Por isso, os perfis abaixo sao a matriz desejada para o seed de QA quando o login real existir:

- Superadmin Interno
- QA Marina
- Proprietario Teste
- Recepcao Teste
- Governanca Teste

Nao use dados reais de hospedes, documentos, pagamentos ou propriedades.

Quando o login real for implementado, as senhas temporarias devem vir de variavel de ambiente ou script de seed seguro. Nunca devem ficar hardcoded no codigo ou no README.

## Dados falsos recomendados

Use dados ficticios:

- Propriedade: Hotel Teste Roomix
- Quarto: Quarto 101
- Quarto: Quarto 102
- Reserva: Reserva Teste
- Hospede: Hospede Teste
- Canal: Booking Teste
- Canal: Airbnb Teste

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

1. Abrir ambiente de staging pelo navegador.
2. Confirmar que a tela carrega sem tela branca.
3. Abrir Painel Executivo.
4. Abrir Mapa de Reservas.
5. Criar ou abrir uma reserva de teste.
6. Abrir Tarifas e Disponibilidade.
7. Criar bloco de preco ficticio.
8. Abrir Configuracao da Propriedade.
9. Criar quarto/unidade ficticia.
10. Abrir Inventario & POS.
11. Validar que moeda e idioma seguem a propriedade.
12. Abrir Platform Admin com perfil interno.
13. Criar propriedade teste.
14. Abrir Preview como proprietario.
15. Confirmar que dados de outra propriedade nao aparecem.
16. Alternar tema claro/escuro.
17. Registrar bugs com evidencias.

## Evidencias recomendadas

- Screenshot da tela inteira.
- Video curto para bugs de clique, dropdown, modal ou fluxo.
- URL visivel.
- Data/hora aproximada.
- Navegador e versao.
- Perfil usado no teste.

## Escopo de QA atual

Este staging ainda usa dados mock/localStorage e backend de prototipo. O objetivo e validar:

- UX principal
- i18n pt-BR/en/es
- isolamento por propriedade
- fluxos de provisionamento
- tarifas e reservas mock
- modais, dropdowns, tema claro/escuro
- integracoes em modo mock

Nao validar ainda:

- pagamento real
- OTA sync real
- envio de email real
- autenticacao de producao
- checkout publico
- dados fiscais reais
