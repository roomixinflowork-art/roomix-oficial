import { InventoryPosApiError } from "../../services/inventoryPosApiService";

const messages: Record<string, string> = {
  INVENTORY_API_NON_JSON_RESPONSE: "O servidor não retornou uma resposta válida.",
  INVENTORY_POS_NOT_INCLUDED: "O Inventário & POS está disponível a partir do plano Growth.",
  INVENTORY_ITEM_LIMIT_REACHED: "O limite de itens do plano atual foi atingido.",
  INVENTORY_SKU_CONFLICT: "Este SKU já está em uso nesta propriedade.",
  INVENTORY_STOCK_INSUFFICIENT: "O estoque disponível não é suficiente para concluir a operação.",
  INVENTORY_SALE_IDEMPOTENCY_CONFLICT: "A venda mudou durante uma tentativa anterior. Revise o carrinho e tente novamente.",
  INVENTORY_STAY_INELIGIBLE: "A hospedagem selecionada não está mais elegível.",
  INVENTORY_SALE_ALREADY_CANCELLED: "Esta venda já foi cancelada.",
  INVENTORY_ITEM_NOT_AVAILABLE_AT_POS: "Um dos itens não está disponível no ponto de venda.",
  INVENTORY_ITEM_DISCOUNT_NOT_ALLOWED: "Um dos itens do carrinho não permite desconto.",
  INVENTORY_DISCOUNT_FORBIDDEN: "Seu perfil não permite aplicar desconto.",
  INVENTORY_LOCATION_REQUIRED: "Defina um local de estoque para concluir a operação.",
  INVENTORY_LOCATION_CHANGE_REQUIRES_TRANSFER: "O local padrão não pode ser alterado sem uma transferência de estoque.",
  INVENTORY_ITEM_TYPE_LOCKED: "O tipo de um item já movimentado não pode ser alterado.",
  INVENTORY_STOCK_CONTROL_LOCKED: "O controle de estoque de um item já movimentado não pode ser desativado.",
  INVENTORY_ITEM_INACTIVE: "Um dos itens do carrinho está inativo.",
  FORBIDDEN: "Seu perfil não possui permissão para esta ação.",
  PROPERTY_FORBIDDEN: "Esta propriedade não está disponível para o usuário atual.",
};

export const inventoryPosErrorMessage = (cause: unknown, fallback = "Não foi possível concluir a operação.") => {
  if (cause instanceof InventoryPosApiError) return messages[cause.code] || fallback;
  if (cause instanceof Error && messages[cause.message]) return messages[cause.message];
  if (cause instanceof Error && cause.message && !/^INVENTORY_|^HTTP_/.test(cause.message)) return cause.message;
  return fallback;
};
