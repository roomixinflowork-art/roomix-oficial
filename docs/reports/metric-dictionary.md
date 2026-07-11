# Dicionário de Métricas — Relatórios V2

Este documento descreve detalhadamente as fórmulas, regras de cálculo e fontes de dados de todas as métricas contidas no módulo de Relatórios V2 do Roomix SaaS.

---

## 1. Métricas de Volume de Reservas

### 1.1 Total de Reservas
- **Nome Técnico**: `totalReservations`
- **Fórmula**: `COUNT(reservations.id)`
- **Origem dos Dados**: Tabela `reservations`
- **Filtros e Status**: Inclui todos os status no período selecionado, exceto reservas excluídas (`deleted_at IS NOT NULL`).
- **Data Base**: Filtrado por `stay`, `created`, `checkin` ou `checkout` conforme seleção do usuário.
- **Nível de Permissão**: `reports:view`
- **Série Temporal**: O agrupamento visual usa a mesma data-base selecionada para o total (`stay`, `created`, `checkin` ou `checkout`).

### 1.2 Reservas Confirmadas
- **Nome Técnico**: `confirmedReservations`
- **Fórmula**: `COUNT(reservations.id) WHERE status IN ('confirmed', 'pre_checkin', 'checked_in', 'in_stay', 'checked_out')`
- **Origem dos Dados**: Tabela `reservations`
- **Filtros e Status**: Apenas status elegíveis de reservas garantidas/ativas.
- **Nível de Permissão**: `reports:view`

### 1.3 Reservas Pendentes
- **Nome Técnico**: `pendingReservations`
- **Fórmula**: `COUNT(reservations.id) WHERE status = 'pending'`
- **Origem dos Dados**: Tabela `reservations`
- **Filtros e Status**: Apenas status `pending`.
- **Nível de Permissão**: `reports:view`

### 1.4 Reservas Canceladas
- **Nome Técnico**: `cancelledReservations`
- **Fórmula**: `COUNT(reservations.id) WHERE status = 'cancelled'`
- **Origem dos Dados**: Tabela `reservations`
- **Filtros e Status**: Apenas status `cancelled`.
- **Nível de Permissão**: `reports:view`

### 1.5 No-Show
- **Nome Técnico**: `noShowReservations`
- **Fórmula**: `COUNT(reservations.id) WHERE status = 'no_show'`
- **Origem dos Dados**: Tabela `reservations`
- **Filtros e Status**: Apenas status `no_show`.
- **Nível de Permissão**: `reports:view`

---

## 2. Métricas de Ocupação e Diárias

### 2.1 Diárias Reservadas (Room-Nights Sold)
- **Nome Técnico**: `roomNightsSold`
- **Fórmula**: Somatória dos dias em que cada quarto esteve vendido dentro do período. Para cada reserva, calcula-se o número de diárias que coincidem com a janela de datas selecionada.
- **Filtros e Status**: Apenas reservas confirmadas/ativas (exclui `cancelled` e `no_show`).
- **Nível de Permissão**: `reports:view`
- **Distribuição por Categoria**: Usa as mesmas reservas filtradas e a mesma sobreposição de diárias do total. Período, categoria e demais filtros ativos são preservados.

### 2.2 Unidades Disponíveis (Room-Nights Available)
- **Nome Técnico**: `roomNightsAvailable`
- **Fórmula**: `activeRoomCount * daysInPeriod`
- **Origem dos Dados**: Tabelas `rooms` e `room_types`
- **Regra de Inventário (Unidades Vendáveis)**: Apenas quartos pertencentes à propriedade onde `status = 'active' AND is_active = 1`.
- **Filtros de Inventário**: Quando categoria ou unidade está selecionada, o denominador considera apenas os quartos correspondentes ao filtro.
- **Limitação Histórica**: Caso não haja histórico diário de status de quartos, assume-se a configuração ativa atual da propriedade. A documentação do relatório indica essa aproximação.
- **Nível de Permissão**: `reports:view`

### 2.3 Taxa de Ocupação (Occupancy Rate)
- **Nome Técnico**: `occupancyRate`
- **Fórmula**: `(roomNightsSold / roomNightsAvailable) * 100`
- **Nível de Permissão**: `reports:view`

---

## 3. Métricas Financeiras

### 3.1 Receita Prevista (Expected Revenue)
- **Nome Técnico**: `expectedRevenue`
- **Fórmula**: `SUM(reservations.total_amount)`
- **Filtros e Status**: Exclui reservas com status `cancelled` e `no_show`.
- **Nível de Permissão**: Exige `reports:view_financial` (redacionada no servidor se ausente).

### 3.2 Receita Recebida (Received Revenue)
- **Nome Técnico**: `receivedRevenue`
- **Fórmula**: `SUM(reservations.paid_amount)`
- **Filtros e Status**: Exclui reservas com status `cancelled` e `no_show`.
- **Nível de Permissão**: Exige `reports:view_financial`.

### 3.3 Saldo Pendente (Pending Revenue)
- **Nome Técnico**: `pendingRevenue`
- **Fórmula**: `expectedRevenue - receivedRevenue`
- **Nível de Permissão**: Exige `reports:view_financial`.

### 3.4 ADR (Average Daily Rate)
- **Nome Técnico**: `adr`
- **Fórmula**: `expectedRevenue / roomNightsSold`
- **Nível de Permissão**: Exige `reports:view_financial`.

### 3.5 RevPAR (Revenue Per Available Room)
- **Nome Técnico**: `revpar`
- **Fórmula**: `expectedRevenue / roomNightsAvailable`
- **Nível de Permissão**: Exige `reports:view_financial`.

---

## 4. Métricas de Comportamento e Desempenho

### 4.1 Permanência Média (Average Length of Stay - ALOS)
- **Nome Técnico**: `averageLengthOfStay`
- **Fórmula**: `roomNightsSold / confirmedReservations`
- **Filtros e Status**: Apenas reservas confirmadas/ativas. Reservas canceladas e no-shows são estritamente excluídos para evitar distorcer a média.
- **Nível de Permissão**: `reports:view`

### 4.2 Antecedência Média (Average Lead Time)
- **Nome Técnico**: `averageLeadTime`
- **Fórmula**: `AVG(JULIANDAY(check_in_date) - JULIANDAY(created_at))` (ou equivalente no dialeto Postgres)
- **Filtros e Status**: Apenas reservas confirmadas/ativas.
- **Nível de Permissão**: `reports:view`

### 4.3 Taxa de Cancelamento
- **Nome Técnico**: `cancellationRate`
- **Fórmula**: `(cancelledReservations / totalReservations) * 100`
- **Nível de Permissão**: `reports:view`
- **Nota**: Ao contrário do módulo legado, não misturamos cancelamentos com no-shows nesta taxa.

### 4.4 Taxa de No-Show
- **Nome Técnico**: `noShowRate`
- **Fórmula**: `(noShowReservations / totalReservations) * 100`
- **Nível de Permissão**: `reports:view`

---

## 5. Limitações Conhecidas (Fase 1)
1. **Dados de Endereço de Hóspedes**: O cadastro de hóspedes possui apenas o campo `country` (País), não contendo cidade ou estado. Portanto, agrupamentos regionais estão limitados ao nível de País.
2. **Histórico de Inventário**: A taxa de ocupação calcula as unidades disponíveis com base nos quartos ativos no momento da consulta. Bloqueios passados ou alterações de status passadas que não deixaram registros de inventário diário não serão reconstituídos de forma exata.
3. **Multi-propriedade**: Relatórios só mostram dados de múltiplas propriedades se o usuário logado tiver permissões em cada uma delas. A isolação de tenants impede qualquer vazamento de dados inter-tenant.
4. **Resgate Financeiro de Reservas**: Os valores financeiros são extraídos dos campos `total_amount` e `paid_amount` na tabela de reservas como origem temporária até a consolidação do módulo financeiro oficial do Roomix.

## 6. Permissões de Acesso e Exportação

1. A leitura dos endpoints de Relatórios exige `reports:view`. A permissão operacional `reservations:read` não substitui essa autorização.
2. A exportação de reservas no servidor exige `reports:export` e repete a validação de tenant, propriedade e plano.
3. Valores financeiros exigem `reports:view_financial`; sem ela, o servidor redige os campos e a interface não exibe os componentes financeiros.
