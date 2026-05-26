import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  overbookingIncidentsApi,
  type OverbookingIncidentDto,
  type OverbookingResolutionType,
} from "../services/overbookingIncidentsApi";

interface OverbookingIncidentsPanelProps {
  propertyId: string;
  /**
   * Active scope guard. The panel always fetches with the propertyId it was
   * given, but the parent should pass the same `activePropertyId` it uses for
   * the rest of the screen so a property switch closes the panel.
   */
  activePropertyId?: string;
  isOpen: boolean;
  onClose: () => void;
  /** Called after the panel mutates an incident, so the parent can refresh map state. */
  onIncidentsChanged?: () => void;
  /** Optional jump-to-reservation helper. When provided the "Abrir reserva" action becomes live. */
  onOpenReservation?: (reservationId: string) => void;
  /**
   * Opens the Channel Manager Inbound mappings view from the panel header.
   * Surfaces the route to "Reserva externa não processada" pending events.
   */
  onOpenChannelManagerMappings?: () => void;
  initialIncidents?: OverbookingIncidentDto[];
}

const CHANNEL_LABEL: Record<string, string> = {
  booking: "Booking.com",
  airbnb: "Airbnb",
  expedia: "Expedia",
  channel_manager: "Channel Manager",
  roomix_direct: "Roomix Direct",
  direct: "Direta",
  manual: "Manual",
  other: "Outro",
};

const STATUS_LABEL: Record<string, string> = {
  open: "Aberto",
  resolved: "Resolvido",
  ignored: "Ignorado",
};

const RESOLUTION_OPTIONS: { value: OverbookingResolutionType; label: string }[] = [
  { value: "relocated", label: "Realocado para outra unidade" },
  { value: "cancelled_external", label: "Cancelado no canal externo" },
  { value: "cancelled_internal", label: "Cancelado internamente" },
  { value: "accepted_risk", label: "Aceito (overbooking voluntário)" },
  { value: "other", label: "Outro" },
];

const formatDateRange = (checkInDate: string, checkOutDate: string) => {
  const fmt = (iso: string) => {
    try {
      const d = new Date(`${iso.slice(0, 10)}T00:00:00`);
      return d.toLocaleDateString("pt-BR", { day: "2-digit", month: "short" });
    } catch {
      return iso.slice(0, 10);
    }
  };
  return `${fmt(checkInDate)} → ${fmt(checkOutDate)}`;
};

export const OverbookingIncidentsPanel: React.FC<OverbookingIncidentsPanelProps> = ({
  propertyId,
  activePropertyId,
  isOpen,
  onClose,
  onIncidentsChanged,
  onOpenReservation,
  onOpenChannelManagerMappings,
  initialIncidents,
}) => {
  const [incidents, setIncidents] = useState<OverbookingIncidentDto[]>(initialIncidents || []);
  const [statusFilter, setStatusFilter] = useState<"open" | "resolved" | "ignored" | "all">("open");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [resolveDraft, setResolveDraft] = useState<{ id: string; type: OverbookingResolutionType; notes: string } | null>(
    null,
  );
  // Relocation state — one incident at a time, with the list of rooms loaded
  // from the backend (the picker source of truth; we don't trust client-side
  // booking caches for this list).
  const [relocateDraft, setRelocateDraft] = useState<{
    incidentId: string;
    loading: boolean;
    error: string | null;
    currentRoomId: string | null;
    selectedRoomId: string;
    notes: string;
    availableRooms: Array<{ id: string; code: string | null; name: string | null; isCurrent: boolean }>;
  } | null>(null);

  // Defensive: close the panel automatically if the active property changes
  // from under us. We never render incidents from a property the user is not
  // currently viewing.
  useEffect(() => {
    if (!isOpen) return;
    if (activePropertyId && activePropertyId !== propertyId) {
      onClose();
    }
  }, [activePropertyId, propertyId, isOpen, onClose]);

  const fetchIncidents = useCallback(async () => {
    if (!propertyId) return;
    setLoading(true);
    setError(null);
    try {
      const data = await overbookingIncidentsApi.list(
        propertyId,
        statusFilter === "all" ? {} : { status: statusFilter },
      );
      setIncidents(data.incidents);
    } catch (e) {
      const err = e as { code?: string; message?: string };
      setError(err.code || err.message || "OVERBOOKING_API_ERROR");
    } finally {
      setLoading(false);
    }
  }, [propertyId, statusFilter]);

  useEffect(() => {
    if (!isOpen) return;
    void fetchIncidents();
  }, [isOpen, fetchIncidents]);

  const resolve = useCallback(
    async (incident: OverbookingIncidentDto, resolutionType: OverbookingResolutionType, notes: string) => {
      setBusyId(incident.id);
      try {
        await overbookingIncidentsApi.resolve(propertyId, incident.id, { resolutionType, notes: notes || null });
        await fetchIncidents();
        onIncidentsChanged?.();
        setResolveDraft(null);
      } catch (e) {
        const err = e as { code?: string; message?: string };
        setError(err.code || err.message || "OVERBOOKING_RESOLVE_ERROR");
      } finally {
        setBusyId(null);
      }
    },
    [propertyId, fetchIncidents, onIncidentsChanged],
  );

  const ignore = useCallback(
    async (incident: OverbookingIncidentDto, notes: string) => {
      setBusyId(incident.id);
      try {
        await overbookingIncidentsApi.ignore(propertyId, incident.id, { notes: notes || null });
        await fetchIncidents();
        onIncidentsChanged?.();
      } catch (e) {
        const err = e as { code?: string; message?: string };
        setError(err.code || err.message || "OVERBOOKING_IGNORE_ERROR");
      } finally {
        setBusyId(null);
      }
    },
    [propertyId, fetchIncidents, onIncidentsChanged],
  );

  const startRelocation = useCallback(
    async (incident: OverbookingIncidentDto) => {
      // Loads the backend-validated availability list. We always re-load even
      // if the operator reopens the picker — the picker is only as fresh as
      // the moment it was opened, and the actual relocation re-validates
      // server-side anyway.
      setRelocateDraft({
        incidentId: incident.id,
        loading: true,
        error: null,
        currentRoomId: null,
        selectedRoomId: "",
        notes: incident.notes || "",
        availableRooms: [],
      });
      try {
        const data = await overbookingIncidentsApi.listAvailableRooms(propertyId, incident.id);
        const rooms = data.availableRooms.filter((r) => !r.isCurrent);
        setRelocateDraft({
          incidentId: incident.id,
          loading: false,
          error: rooms.length === 0 ? "OVERBOOKING_NO_AVAILABLE_ROOMS" : null,
          currentRoomId: data.currentRoomId,
          selectedRoomId: rooms[0]?.id || "",
          notes: incident.notes || "",
          availableRooms: rooms,
        });
      } catch (e) {
        const err = e as { code?: string; message?: string };
        setRelocateDraft({
          incidentId: incident.id,
          loading: false,
          error: err.code || err.message || "OVERBOOKING_AVAILABLE_ROOMS_ERROR",
          currentRoomId: null,
          selectedRoomId: "",
          notes: incident.notes || "",
          availableRooms: [],
        });
      }
    },
    [propertyId],
  );

  const confirmRelocation = useCallback(async () => {
    if (!relocateDraft) return;
    const { incidentId, selectedRoomId, notes } = relocateDraft;
    if (!selectedRoomId) return;
    setBusyId(incidentId);
    try {
      await overbookingIncidentsApi.relocate(propertyId, incidentId, {
        newRoomId: selectedRoomId,
        notes: notes || undefined,
      });
      await fetchIncidents();
      onIncidentsChanged?.();
      setRelocateDraft(null);
    } catch (e) {
      const err = e as { code?: string; message?: string };
      setRelocateDraft((prev) =>
        prev
          ? {
              ...prev,
              error: err.code || err.message || "OVERBOOKING_RELOCATE_ERROR",
            }
          : prev,
      );
    } finally {
      setBusyId(null);
    }
  }, [relocateDraft, propertyId, fetchIncidents, onIncidentsChanged]);

  const counts = useMemo(() => {
    const out = { open: 0, resolved: 0, ignored: 0 };
    for (const i of incidents) {
      if (i.status === "open") out.open += 1;
      else if (i.status === "resolved") out.resolved += 1;
      else if (i.status === "ignored") out.ignored += 1;
    }
    return out;
  }, [incidents]);

  if (!isOpen) return null;

  return (
    <div
      className="rmv2-ovb-panel-backdrop"
      role="dialog"
      aria-label="Lista de overbookings"
      onClick={onClose}
    >
      <div className="rmv2-ovb-panel" onClick={(e) => e.stopPropagation()}>
        <div className="rmv2-ovb-panel__header">
          <div>
            <h2 className="rmv2-ovb-panel__title">Overbookings</h2>
            <p className="rmv2-ovb-panel__sub">
              {counts.open} aberto{counts.open !== 1 ? "s" : ""} · {counts.resolved} resolvido
              {counts.resolved !== 1 ? "s" : ""} · {counts.ignored} ignorado
              {counts.ignored !== 1 ? "s" : ""}
            </p>
          </div>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            {onOpenChannelManagerMappings ? (
              <button
                type="button"
                className="rmv2-ovb-panel__btn"
                onClick={onOpenChannelManagerMappings}
                title="Gerenciar mapeamento de quartos do Channel Manager"
              >
                Mapeamento CM
              </button>
            ) : null}
            <button type="button" className="rmv2-ovb-panel__close" onClick={onClose} aria-label="Fechar">
              ×
            </button>
          </div>
        </div>

        <div className="rmv2-ovb-panel__filters">
          {(["open", "resolved", "ignored", "all"] as const).map((s) => (
            <button
              key={s}
              type="button"
              className={`rmv2-ovb-panel__filter ${statusFilter === s ? "is-active" : ""}`}
              onClick={() => setStatusFilter(s)}
            >
              {s === "all" ? "Todos" : STATUS_LABEL[s]}
            </button>
          ))}
        </div>

        {error ? (
          <div className="rmv2-ovb-panel__error">Erro ao carregar: {error}</div>
        ) : null}
        {loading ? <div className="rmv2-ovb-panel__loading">Carregando…</div> : null}
        {!loading && incidents.length === 0 && !error ? (
          <div className="rmv2-ovb-panel__empty">
            Nenhum incidente {statusFilter === "open" ? "aberto" : ""} nesta propriedade.
          </div>
        ) : null}

        <ul className="rmv2-ovb-panel__list">
          {incidents.map((incident) => (
            <li key={incident.id} className={`rmv2-ovb-panel__item rmv2-ovb-panel__item--${incident.status}`}>
              <div className="rmv2-ovb-panel__item-head">
                <span className="rmv2-ovb-panel__badge">{STATUS_LABEL[incident.status]}</span>
                <span className="rmv2-ovb-panel__channel">
                  {CHANNEL_LABEL[incident.sourceChannel] || incident.sourceChannel}
                </span>
                <span className="rmv2-ovb-panel__period">
                  {formatDateRange(incident.checkInDate, incident.checkOutDate)} · {incident.nights} noite
                  {incident.nights > 1 ? "s" : ""}
                </span>
              </div>
              <div className="rmv2-ovb-panel__item-body">
                <div>
                  <strong>Conflito de disponibilidade</strong>
                  {incident.externalReservationId ? (
                    <>
                      {" "}
                      · ID externo: <code>{incident.externalReservationId}</code>
                    </>
                  ) : null}
                </div>
                <div className="rmv2-ovb-panel__meta">
                  Unidade: <code>{incident.roomId.slice(0, 8)}…</code>
                  {incident.existingReservationId ? (
                    <>
                      {" "}
                      · Reserva existente: <code>{incident.existingReservationId.slice(0, 8)}…</code>
                    </>
                  ) : null}
                </div>
                {incident.notes ? <div className="rmv2-ovb-panel__notes">{incident.notes}</div> : null}
                {incident.status !== "open" && incident.resolutionType ? (
                  <div className="rmv2-ovb-panel__meta">
                    Resolução: {incident.resolutionType}
                    {incident.resolvedAt ? ` · ${new Date(incident.resolvedAt).toLocaleString("pt-BR")}` : null}
                  </div>
                ) : null}
              </div>
              {incident.status === "open" ? (
                relocateDraft && relocateDraft.incidentId === incident.id ? (
                  <div className="rmv2-ovb-panel__resolve rmv2-ovb-panel__relocate">
                    <div className="rmv2-ovb-panel__meta">
                      Realocar reserva para outro quarto do período{" "}
                      {formatDateRange(incident.checkInDate, incident.checkOutDate)}.
                      Backend revalida o conflito antes de salvar.
                    </div>
                    {relocateDraft.loading ? (
                      <div className="rmv2-ovb-panel__loading">Carregando disponibilidade…</div>
                    ) : relocateDraft.availableRooms.length === 0 ? (
                      <div className="rmv2-ovb-panel__error">
                        {relocateDraft.error || "Nenhum quarto livre no período."}
                      </div>
                    ) : (
                      <>
                        <div className="rmv2-ovb-panel__rooms">
                          {relocateDraft.availableRooms.map((room) => (
                            <label key={room.id} className="rmv2-ovb-panel__room">
                              <input
                                type="radio"
                                name={`relocate-${incident.id}`}
                                value={room.id}
                                checked={relocateDraft.selectedRoomId === room.id}
                                onChange={() =>
                                  setRelocateDraft({ ...relocateDraft, selectedRoomId: room.id })
                                }
                              />
                              <span className="rmv2-ovb-panel__room-id">
                                {room.code || room.name || `${room.id.slice(0, 8)}…`}
                              </span>
                              {room.name && room.code ? (
                                <span className="rmv2-ovb-panel__room-name">{room.name}</span>
                              ) : null}
                            </label>
                          ))}
                        </div>
                        <textarea
                          value={relocateDraft.notes}
                          placeholder="Notas (opcional)"
                          onChange={(e) =>
                            setRelocateDraft({ ...relocateDraft, notes: e.target.value })
                          }
                        />
                        {relocateDraft.error ? (
                          <div className="rmv2-ovb-panel__error">{relocateDraft.error}</div>
                        ) : null}
                      </>
                    )}
                    <div className="rmv2-ovb-panel__actions">
                      <button
                        type="button"
                        className="rmv2-ovb-panel__btn rmv2-ovb-panel__btn--primary"
                        disabled={
                          busyId === incident.id ||
                          relocateDraft.loading ||
                          !relocateDraft.selectedRoomId ||
                          relocateDraft.availableRooms.length === 0
                        }
                        onClick={() => void confirmRelocation()}
                      >
                        Confirmar realocação
                      </button>
                      <button
                        type="button"
                        className="rmv2-ovb-panel__btn"
                        onClick={() => setRelocateDraft(null)}
                      >
                        Cancelar
                      </button>
                    </div>
                  </div>
                ) : resolveDraft && resolveDraft.id === incident.id ? (
                  <div className="rmv2-ovb-panel__resolve">
                    <select
                      value={resolveDraft.type}
                      onChange={(e) =>
                        setResolveDraft({ ...resolveDraft, type: e.target.value as OverbookingResolutionType })
                      }
                    >
                      {RESOLUTION_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                    <textarea
                      value={resolveDraft.notes}
                      placeholder="Notas (opcional)"
                      onChange={(e) => setResolveDraft({ ...resolveDraft, notes: e.target.value })}
                    />
                    <div className="rmv2-ovb-panel__actions">
                      <button
                        type="button"
                        className="rmv2-ovb-panel__btn rmv2-ovb-panel__btn--primary"
                        disabled={busyId === incident.id}
                        onClick={() => resolve(incident, resolveDraft.type, resolveDraft.notes)}
                      >
                        Confirmar resolução
                      </button>
                      <button
                        type="button"
                        className="rmv2-ovb-panel__btn"
                        onClick={() => setResolveDraft(null)}
                      >
                        Cancelar
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="rmv2-ovb-panel__actions">
                    {incident.existingReservationId ? (
                      <button
                        type="button"
                        className="rmv2-ovb-panel__btn rmv2-ovb-panel__btn--primary"
                        disabled={busyId === incident.id}
                        onClick={() => void startRelocation(incident)}
                      >
                        Realocar
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="rmv2-ovb-panel__btn"
                      disabled={busyId === incident.id}
                      onClick={() =>
                        setResolveDraft({ id: incident.id, type: "relocated", notes: incident.notes || "" })
                      }
                    >
                      Resolver
                    </button>
                    <button
                      type="button"
                      className="rmv2-ovb-panel__btn"
                      disabled={busyId === incident.id}
                      onClick={() => {
                        const reason = window.prompt(
                          "Motivo para ignorar este incidente?",
                          incident.notes || "",
                        );
                        if (reason === null) return;
                        void ignore(incident, reason);
                      }}
                    >
                      Ignorar
                    </button>
                    {onOpenReservation && incident.existingReservationId ? (
                      <button
                        type="button"
                        className="rmv2-ovb-panel__btn"
                        onClick={() => onOpenReservation(incident.existingReservationId!)}
                      >
                        Abrir reserva
                      </button>
                    ) : null}
                  </div>
                )
              ) : null}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
};

export default OverbookingIncidentsPanel;
