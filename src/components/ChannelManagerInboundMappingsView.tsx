/**
 * Channel Manager INBOUND room mappings + pending events.
 *
 * Operator panel to:
 *   - List existing (channel, externalListingId) → internalRoomId mappings.
 *   - Add a new mapping (channel + externalListingId + room picker).
 *   - Deactivate an existing mapping (soft-delete).
 *   - See "mapping_missing" pending events (external reservations the
 *     webhook refused to process because there was no room mapping).
 *   - Resolve a pending event after creating the missing mapping.
 *
 * Property-scoped: every fetch uses `propertyId` from props. Cross-property
 * data never reaches this component because the backend filters by tenant
 * + property.
 */
import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  channelManagerInboundApi,
  type CmInboundChannel,
  type CmInboundEventDto,
  type CmInboundMappingDto,
} from "../services/channelManagerInboundApi";

const CHANNEL_LABELS: Record<CmInboundChannel, string> = {
  booking: "Booking.com",
  airbnb: "Airbnb",
  expedia: "Expedia",
  channel_manager: "Channel Manager",
  direct: "Direta",
  other: "Outro",
};

const CHANNEL_OPTIONS: CmInboundChannel[] = [
  "booking",
  "airbnb",
  "expedia",
  "channel_manager",
  "direct",
  "other",
];

const formatDateTime = (iso: string | null) => {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
  } catch {
    return iso;
  }
};

const shortId = (id: string | null | undefined) => (id ? `${id.slice(0, 8)}…` : "—");

interface ChannelManagerInboundMappingsViewProps {
  propertyId: string;
  /**
   * Lookup `roomId → friendly room label` so the table shows "Quarto 102"
   * instead of UUIDs. Falls back to short id.
   */
  roomLabel?: (roomId: string) => string;
  /** Available rooms for the picker. */
  rooms: Array<{ id: string; name?: string | null; code?: string | null }>;
  onClose: () => void;
}

export const ChannelManagerInboundMappingsView: React.FC<ChannelManagerInboundMappingsViewProps> = ({
  propertyId,
  roomLabel,
  rooms,
  onClose,
}) => {
  const [mappings, setMappings] = useState<CmInboundMappingDto[]>([]);
  const [events, setEvents] = useState<CmInboundEventDto[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [filterChannel, setFilterChannel] = useState<CmInboundChannel | "all">("all");
  const [draftOpen, setDraftOpen] = useState(false);
  const [draft, setDraft] = useState<{
    channel: CmInboundChannel;
    externalListingId: string;
    externalListingName: string;
    internalRoomId: string;
  }>({
    channel: "booking",
    externalListingId: "",
    externalListingName: "",
    internalRoomId: rooms[0]?.id || "",
  });

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [mappingsData, eventsData] = await Promise.all([
        channelManagerInboundApi.listMappings(
          propertyId,
          filterChannel === "all" ? {} : { channel: filterChannel },
        ),
        channelManagerInboundApi.listEvents(propertyId, { pendingMappingOnly: true, limit: 50 }),
      ]);
      setMappings(mappingsData.mappings);
      setEvents(eventsData.events);
    } catch (e) {
      const err = e as { code?: string; message?: string };
      setError(err.code || err.message || "CM_INBOUND_API_ERROR");
    } finally {
      setLoading(false);
    }
  }, [propertyId, filterChannel]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const submitDraft = useCallback(async () => {
    if (!draft.channel || !draft.externalListingId.trim() || !draft.internalRoomId) return;
    setBusy("create");
    setError(null);
    try {
      await channelManagerInboundApi.registerMapping(propertyId, {
        channel: draft.channel,
        externalListingId: draft.externalListingId.trim(),
        externalListingName: draft.externalListingName.trim() || null,
        internalRoomId: draft.internalRoomId,
      });
      setDraftOpen(false);
      setDraft({
        channel: "booking",
        externalListingId: "",
        externalListingName: "",
        internalRoomId: rooms[0]?.id || "",
      });
      await refresh();
    } catch (e) {
      const err = e as { code?: string; message?: string };
      setError(err.code || err.message || "CM_INBOUND_API_ERROR");
    } finally {
      setBusy(null);
    }
  }, [draft, propertyId, refresh, rooms]);

  const deactivate = useCallback(
    async (mapping: CmInboundMappingDto) => {
      if (!window.confirm(`Desativar mapping ${CHANNEL_LABELS[mapping.channel]} → ${mapping.externalListingId}?`)) {
        return;
      }
      setBusy(`deact-${mapping.id}`);
      try {
        await channelManagerInboundApi.deactivateMapping(propertyId, mapping.id);
        await refresh();
      } catch (e) {
        const err = e as { code?: string; message?: string };
        setError(err.code || err.message || "CM_INBOUND_API_ERROR");
      } finally {
        setBusy(null);
      }
    },
    [propertyId, refresh],
  );

  const resolveEvent = useCallback(
    async (event: CmInboundEventDto) => {
      const notes = window.prompt(
        "Notas opcionais para resolver este evento pendente (deixe vazio para dispensar):",
        "",
      );
      if (notes === null) return;
      setBusy(`evt-${event.id}`);
      try {
        await channelManagerInboundApi.resolveEvent(propertyId, event.id, { notes });
        await refresh();
      } catch (e) {
        const err = e as { code?: string; message?: string };
        setError(err.code || err.message || "CM_INBOUND_API_ERROR");
      } finally {
        setBusy(null);
      }
    },
    [propertyId, refresh],
  );

  const roomName = useCallback(
    (roomId: string) => {
      if (roomLabel) return roomLabel(roomId);
      const r = rooms.find((x) => x.id === roomId);
      if (r) return r.name || r.code || shortId(roomId);
      return shortId(roomId);
    },
    [rooms, roomLabel],
  );

  const pendingCount = useMemo(() => events.length, [events]);

  return (
    <div className="rmv2-cmim-panel-backdrop" role="dialog" aria-label="Mapeamento Channel Manager" onClick={onClose}>
      <div className="rmv2-cmim-panel" onClick={(e) => e.stopPropagation()}>
        <div className="rmv2-cmim-panel__header">
          <div>
            <h2 className="rmv2-cmim-panel__title">Channel Manager · Mapeamento de quartos</h2>
            <p className="rmv2-cmim-panel__sub">
              {mappings.filter((m) => m.active).length} ativos ·{" "}
              {mappings.filter((m) => !m.active).length} inativos ·{" "}
              {pendingCount} reserva{pendingCount === 1 ? "" : "s"} externa{pendingCount === 1 ? "" : "s"} pendente{pendingCount === 1 ? "" : "s"}
            </p>
          </div>
          <button type="button" className="rmv2-cmim-panel__close" onClick={onClose} aria-label="Fechar">
            ×
          </button>
        </div>

        {error ? <div className="rmv2-cmim-panel__error">Erro: {error}</div> : null}

        <div className="rmv2-cmim-panel__filters">
          <select
            value={filterChannel}
            onChange={(e) => setFilterChannel(e.target.value as CmInboundChannel | "all")}
          >
            <option value="all">Todos os canais</option>
            {CHANNEL_OPTIONS.map((ch) => (
              <option key={ch} value={ch}>
                {CHANNEL_LABELS[ch]}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="rmv2-cmim-panel__btn rmv2-cmim-panel__btn--primary"
            onClick={() => setDraftOpen(true)}
            disabled={rooms.length === 0}
          >
            + Novo mapeamento
          </button>
        </div>

        {pendingCount > 0 ? (
          <div className="rmv2-cmim-panel__pending">
            <h3>Reservas externas não processadas (quarto não mapeado)</h3>
            <ul className="rmv2-cmim-panel__pending-list">
              {events.map((event) => (
                <li key={event.id}>
                  <div className="rmv2-cmim-panel__pending-head">
                    <span className="rmv2-cmim-panel__pending-channel">{CHANNEL_LABELS[event.channel] || event.channel}</span>
                    <span className="rmv2-cmim-panel__pending-listing">listing {event.externalListingId || "?"}</span>
                    <span className="rmv2-cmim-panel__pending-when">{formatDateTime(event.receivedAt)}</span>
                  </div>
                  <div className="rmv2-cmim-panel__pending-meta">
                    Reserva externa: <code>{event.externalReservationId}</code>
                  </div>
                  <div className="rmv2-cmim-panel__pending-actions">
                    <button
                      type="button"
                      className="rmv2-cmim-panel__btn"
                      disabled={busy === `evt-${event.id}`}
                      onClick={() => {
                        setDraft({
                          channel: event.channel,
                          externalListingId: event.externalListingId || "",
                          externalListingName: "",
                          internalRoomId: rooms[0]?.id || "",
                        });
                        setDraftOpen(true);
                      }}
                    >
                      Criar mapeamento
                    </button>
                    <button
                      type="button"
                      className="rmv2-cmim-panel__btn"
                      disabled={busy === `evt-${event.id}`}
                      onClick={() => resolveEvent(event)}
                    >
                      Dispensar
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {draftOpen ? (
          <div className="rmv2-cmim-panel__draft">
            <h3>Novo mapeamento</h3>
            <div className="rmv2-cmim-panel__draft-grid">
              <label>
                <span>Canal</span>
                <select
                  value={draft.channel}
                  onChange={(e) => setDraft({ ...draft, channel: e.target.value as CmInboundChannel })}
                >
                  {CHANNEL_OPTIONS.map((ch) => (
                    <option key={ch} value={ch}>
                      {CHANNEL_LABELS[ch]}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>External listing ID</span>
                <input
                  type="text"
                  value={draft.externalListingId}
                  onChange={(e) => setDraft({ ...draft, externalListingId: e.target.value })}
                  placeholder="ex: 12345678"
                />
              </label>
              <label>
                <span>Nome amigável (opcional)</span>
                <input
                  type="text"
                  value={draft.externalListingName}
                  onChange={(e) => setDraft({ ...draft, externalListingName: e.target.value })}
                  placeholder="ex: Suíte Premium"
                />
              </label>
              <label>
                <span>Quarto interno</span>
                <select
                  value={draft.internalRoomId}
                  onChange={(e) => setDraft({ ...draft, internalRoomId: e.target.value })}
                >
                  {rooms.map((r) => (
                    <option key={r.id} value={r.id}>
                      {roomName(r.id)}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="rmv2-cmim-panel__actions">
              <button
                type="button"
                className="rmv2-cmim-panel__btn rmv2-cmim-panel__btn--primary"
                disabled={
                  busy === "create" ||
                  !draft.externalListingId.trim() ||
                  !draft.internalRoomId
                }
                onClick={() => void submitDraft()}
              >
                Salvar mapeamento
              </button>
              <button
                type="button"
                className="rmv2-cmim-panel__btn"
                onClick={() => setDraftOpen(false)}
              >
                Cancelar
              </button>
            </div>
          </div>
        ) : null}

        {loading ? <div className="rmv2-cmim-panel__loading">Carregando…</div> : null}
        {!loading && mappings.length === 0 ? (
          <div className="rmv2-cmim-panel__empty">
            Nenhum mapeamento cadastrado nesta propriedade.
          </div>
        ) : null}

        <table className="rmv2-cmim-panel__table">
          <thead>
            <tr>
              <th>Canal</th>
              <th>External listing</th>
              <th>Quarto interno</th>
              <th>Status</th>
              <th>Atualizado</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {mappings.map((m) => (
              <tr key={m.id} className={m.active ? "" : "is-inactive"}>
                <td>
                  <span className={`rmv2-cmim-badge rmv2-cmim-badge--${m.channel}`}>
                    {CHANNEL_LABELS[m.channel] || m.channel}
                  </span>
                </td>
                <td>
                  <code>{m.externalListingId}</code>
                  {m.externalListingName ? (
                    <div className="rmv2-cmim-panel__sub">{m.externalListingName}</div>
                  ) : null}
                </td>
                <td>{roomName(m.internalRoomId)}</td>
                <td>
                  {m.active ? (
                    <span className="rmv2-cmim-status rmv2-cmim-status--active">Ativo</span>
                  ) : (
                    <span className="rmv2-cmim-status">Inativo</span>
                  )}
                </td>
                <td>{formatDateTime(m.updatedAt)}</td>
                <td>
                  {m.active ? (
                    <button
                      type="button"
                      className="rmv2-cmim-panel__btn"
                      disabled={busy === `deact-${m.id}`}
                      onClick={() => deactivate(m)}
                    >
                      Desativar
                    </button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};

export default ChannelManagerInboundMappingsView;
