import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  BarChart3,
  CheckCircle2,
  ClipboardList,
  ExternalLink,
  Package,
  PlusCircle,
  RefreshCw,
  Send,
  Sparkles,
  Truck,
  Wrench,
} from 'lucide-react';
import { buildGoogleMapsRouteUrl } from '../engine/googleServices';
import { SUPPLY_LABELS, SUPPLY_OPTIONS } from '../shared/constants';
import type {
  CopilotResponse,
  OrderPriority,
  OrderStatus,
  SimulationState,
  SupplyType,
  TelemetryPoint,
} from '../shared/types';

interface OperationsDeckProps {
  state: SimulationState;
  quickOrderTarget: { nodeId: string; nonce: number } | null;
  onCreateOrder: (params: {
    targetNodeId: string;
    supplyType: SupplyType;
    quantity: number;
    priority: OrderPriority;
  }) => void;
  onToggleVehicleFault: (vehicleId: string) => void;
  onRestockDepot: (depotId: string) => void;
  onQueryCopilot: (prompt: string) => Promise<CopilotResponse>;
}

type DeckTab = 'orders' | 'depots' | 'fleet' | 'analytics';

const TAB_ORDER: DeckTab[] = ['orders', 'depots', 'fleet', 'analytics'];

const PRIORITY_BADGE_MAP: Record<OrderPriority, { bg: string; fg: string; label: string }> = {
  CRITICAL: { bg: 'rgba(244,63,94,0.18)', fg: '#fda4af', label: 'URGENT' },
  HIGH: { bg: 'rgba(245,158,11,0.18)', fg: '#fde68a', label: 'HIGH' },
  MEDIUM: { bg: 'rgba(59,130,246,0.18)', fg: '#93c5fd', label: 'NORMAL' },
};

const ORDER_STATUS_COLOR: Record<OrderStatus, string> = {
  DELIVERED: '#10b981',
  BLOCKED_WAIT: '#f43f5e',
  REROUTING: '#f59e0b',
  IN_TRANSIT: '#22d3ee',
  PENDING: '#22d3ee',
};

function formatOrderStatus(status: OrderStatus, etaTicks: number): string {
  const mins = Math.max(2, etaTicks * 3);
  switch (status) {
    case 'DELIVERED':
      return 'Delivered';
    case 'IN_TRANSIT':
      return `On the Way (~${mins} min)`;
    case 'REROUTING':
      return 'Finding Detour';
    case 'BLOCKED_WAIT':
      return 'Waiting for Safe Road';
    default:
      return 'Assigning Vehicle';
  }
}

export const OperationsDeck: React.FC<OperationsDeckProps> = ({
  state,
  quickOrderTarget,
  onCreateOrder,
  onToggleVehicleFault,
  onRestockDepot,
  onQueryCopilot,
}) => {
  const [tab, setTab] = useState<DeckTab>('orders');
  const [orderFilter, setOrderFilter] = useState<'active' | 'all'>('all');
  const [showOrderForm, setShowOrderForm] = useState(false);
  const [targetNodeId, setTargetNodeId] = useState('hosp-stjude');
  const [supplyType, setSupplyType] = useState<SupplyType>('medical_kits');
  const [quantity, setQuantity] = useState(90);
  const [priority, setPriority] = useState<OrderPriority>('CRITICAL');

  const [copilotPrompt, setCopilotPrompt] = useState('');
  const [copilotBusy, setCopilotBusy] = useState(false);
  const [copilotLog, setCopilotLog] = useState<
    Array<{ prompt: string; reply: CopilotResponse }>
  >([]);

  const tabRefs = useRef<Record<DeckTab, HTMLButtonElement | null>>({
    orders: null,
    depots: null,
    fleet: null,
    analytics: null,
  });

  useEffect(() => {
    if (quickOrderTarget) {
      setTab('orders');
      setTargetNodeId(quickOrderTarget.nodeId);
      setShowOrderForm(true);
    }
  }, [quickOrderTarget]);

  const nodeMap = useMemo(() => new Map(state.nodes.map((n) => [n.id, n])), [state.nodes]);
  const recipientNodes = useMemo(
    () => state.nodes.filter((n) => n.kind === 'hospital' || n.kind === 'shelter'),
    [state.nodes]
  );
  const depotNodes = useMemo(
    () => state.nodes.filter((n) => n.kind === 'depot' || n.kind === 'hub'),
    [state.nodes]
  );

  const visibleOrders =
    orderFilter === 'active'
      ? state.orders.filter((o) => o.status !== 'DELIVERED')
      : state.orders;

  const handleTabKeyDown = (e: React.KeyboardEvent, current: DeckTab) => {
    const idx = TAB_ORDER.indexOf(current);
    let nextIdx = -1;
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % TAB_ORDER.length;
    else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + TAB_ORDER.length) % TAB_ORDER.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = TAB_ORDER.length - 1;
    if (nextIdx >= 0) {
      e.preventDefault();
      const nextTab = TAB_ORDER[nextIdx];
      setTab(nextTab);
      tabRefs.current[nextTab]?.focus();
    }
  };

  const handleOrderSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const clampedQty = Math.max(5, Math.min(400, Number.isFinite(quantity) ? quantity : 90));
    onCreateOrder({ targetNodeId, supplyType, quantity: clampedQty, priority });
    setShowOrderForm(false);
  };

  const executeCopilot = async (text: string) => {
    if (!text.trim() || copilotBusy) return;
    setCopilotBusy(true);
    try {
      const reply = await onQueryCopilot(text.trim());
      setCopilotLog((prev) => [{ prompt: text.trim(), reply }, ...prev.slice(0, 7)]);
    } finally {
      setCopilotBusy(false);
    }
  };

  const handleCopilotSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!copilotPrompt.trim() || copilotBusy) return;
    const text = copilotPrompt.trim();
    setCopilotPrompt('');
    await executeCopilot(text);
  };

  return (
    <aside
      aria-label="Operations Deck"
      className="panel"
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        minHeight: 720,
        overflow: 'hidden',
      }}
    >
      {/* WAI-ARIA Tab Bar */}
      <div
        role="tablist"
        aria-label="Operations Deck sections"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(4, 1fr)',
          borderBottom: '1px solid var(--border-subtle)',
          background: 'rgba(13, 22, 38, 0.95)',
        }}
      >
        {(
          [
            { id: 'orders', label: `Orders (${state.metrics.activeOrders})`, icon: <ClipboardList size={14} aria-hidden="true" /> },
            { id: 'depots', label: 'Warehouses', icon: <Package size={14} aria-hidden="true" /> },
            { id: 'fleet', label: `Vehicles (${state.vehicles.length})`, icon: <Truck size={14} aria-hidden="true" /> },
            { id: 'analytics', label: 'AI Copilot', icon: <BarChart3 size={14} aria-hidden="true" /> },
          ] as Array<{ id: DeckTab; label: string; icon: React.ReactNode }>
        ).map((item) => {
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              ref={(el) => {
                tabRefs.current[item.id] = el;
              }}
              id={`tab-${item.id}`}
              role="tab"
              aria-selected={active}
              aria-controls={`panel-${item.id}`}
              tabIndex={active ? 0 : -1}
              type="button"
              onClick={() => setTab(item.id)}
              onKeyDown={(e) => handleTabKeyDown(e, item.id)}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 6,
                padding: '12px 6px',
                border: 'none',
                borderBottom: active ? '2px solid #22d3ee' : '2px solid transparent',
                background: active ? 'rgba(34, 211, 238, 0.09)' : 'transparent',
                color: active ? '#f8fafc' : 'var(--text-secondary)',
                fontSize: 12,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {item.icon}
              {item.label}
            </button>
          );
        })}
      </div>

      {/* Tab Body */}
      <div
        id={`panel-${tab}`}
        role="tabpanel"
        aria-labelledby={`tab-${tab}`}
        tabIndex={0}
        style={{ flex: 1, overflowY: 'auto', padding: 13, display: 'flex', flexDirection: 'column', gap: 11 }}
      >
        {tab === 'orders' && (
          <>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <button
                  type="button"
                  className={`btn ${orderFilter === 'all' ? 'btn-primary' : ''}`}
                  style={{ padding: '4px 9px', fontSize: 11.5 }}
                  aria-pressed={orderFilter === 'all'}
                  onClick={() => setOrderFilter('all')}
                >
                  All ({state.orders.length})
                </button>
                <button
                  type="button"
                  className={`btn ${orderFilter === 'active' ? 'btn-primary' : ''}`}
                  style={{ padding: '4px 9px', fontSize: 11.5 }}
                  aria-pressed={orderFilter === 'active'}
                  onClick={() => setOrderFilter('active')}
                >
                  Active ({state.metrics.activeOrders})
                </button>
              </div>
              <button
                type="button"
                className="btn btn-primary"
                aria-expanded={showOrderForm}
                onClick={() => setShowOrderForm((v) => !v)}
              >
                <PlusCircle size={14} aria-hidden="true" />
                {showOrderForm ? 'Cancel' : 'Send Emergency Aid'}
              </button>
            </div>

            {showOrderForm && (
              <form
                onSubmit={handleOrderSubmit}
                style={{
                  background: 'var(--bg-panel-elevated)',
                  border: '1px solid #22d3ee',
                  borderRadius: 10,
                  padding: 12,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 9,
                }}
              >
                <div style={{ fontSize: 13, fontWeight: 700, color: '#f8fafc' }}>
                  Create New Emergency Relief Order
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                  <label style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                    Send Supplies To
                    <select
                      value={targetNodeId}
                      onChange={(e) => setTargetNodeId(e.target.value)}
                      style={selectStyle}
                    >
                      {recipientNodes.map((n) => (
                        <option key={n.id} value={n.id}>
                          {n.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                    What Is Needed
                    <select
                      value={supplyType}
                      onChange={(e) => setSupplyType(e.target.value as SupplyType)}
                      style={selectStyle}
                    >
                      {SUPPLY_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                    Amount (5–400 Units)
                    <input
                      type="number"
                      min={5}
                      max={400}
                      required
                      value={quantity}
                      onChange={(e) => setQuantity(Number(e.target.value))}
                      style={selectStyle}
                    />
                  </label>
                  <label style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                    Urgency Level
                    <select
                      value={priority}
                      onChange={(e) => setPriority(e.target.value as OrderPriority)}
                      style={selectStyle}
                    >
                      <option value="CRITICAL">CRITICAL (Immediate)</option>
                      <option value="HIGH">HIGH (Priority)</option>
                      <option value="MEDIUM">MEDIUM (Standard)</option>
                    </select>
                  </label>
                </div>
                <button type="submit" className="btn btn-primary" style={{ justifyContent: 'center' }}>
                  Dispatch AI Swarm Now
                </button>
              </form>
            )}

            <div style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
              {visibleOrders.length === 0 ? (
                <div style={{ padding: 18, textAlign: 'center', color: 'var(--text-muted)', fontSize: 12.5 }}>
                  All active orders have been delivered! Click &ldquo;Send Emergency Aid&rdquo; to create a new request.
                </div>
              ) : (
                visibleOrders.map((order) => {
                  const prioColors = PRIORITY_BADGE_MAP[order.priority];
                  const statusColor = ORDER_STATUS_COLOR[order.status];
                  const supNode = order.assignedSupplierId
                    ? nodeMap.get(order.assignedSupplierId)
                    : undefined;
                  const dstNode = nodeMap.get(order.targetNodeId);

                  return (
                    <div
                      key={order.id}
                      style={{
                        background: 'var(--bg-panel-elevated)',
                        border: '1px solid var(--border-subtle)',
                        borderLeft: `3.5px solid ${statusColor}`,
                        borderRadius: 9,
                        padding: '10px 12px',
                        fontSize: 12,
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: 6,
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <span className="mono" style={{ fontWeight: 700, color: '#f8fafc' }}>
                            {order.id}
                          </span>
                          <span
                            className="badge"
                            style={{ background: prioColors.bg, color: prioColors.fg }}
                          >
                            {prioColors.label}
                          </span>
                          {order.rerouteCount > 0 && (
                            <span
                              className="badge"
                              style={{ background: 'rgba(168,85,247,0.2)', color: '#e9d5ff' }}
                            >
                              {order.rerouteCount}x Detoured
                            </span>
                          )}
                        </div>
                        <span
                          style={{
                            fontSize: 11.5,
                            fontWeight: 700,
                            color: statusColor,
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                          }}
                        >
                          {order.status === 'DELIVERED' && <CheckCircle2 size={13} aria-hidden="true" />}
                          {formatOrderStatus(order.status, order.etaTicks)}
                        </span>
                      </div>

                      <div style={{ marginTop: 6, fontSize: 13, fontWeight: 700, color: '#f8fafc' }}>
                        {order.quantity} {SUPPLY_LABELS[order.supplyType]}
                      </div>

                      <div
                        style={{
                          marginTop: 4,
                          fontSize: 11.5,
                          color: 'var(--text-secondary)',
                          display: 'flex',
                          alignItems: 'center',
                          gap: 6,
                          flexWrap: 'wrap',
                        }}
                      >
                        <span>From: <strong>{order.assignedSupplierName ?? 'Searching depots...'}</strong></span>
                        <ArrowRight size={12} color="#22d3ee" aria-hidden="true" />
                        <span>To: <strong>{order.targetNodeName}</strong></span>
                      </div>

                      <div
                        style={{
                          marginTop: 5,
                          fontSize: 11.5,
                          color: 'var(--text-secondary)',
                          display: 'flex',
                          flexWrap: 'wrap',
                          gap: '4px 12px',
                        }}
                      >
                        <span>
                          Vehicle: <strong>{order.assignedVehicleCallsign ?? 'Waiting...'}</strong>
                        </span>
                        {order.routeSafetyScore > 0 && (
                          <span>
                            Route Safety: <strong>{order.routeSafetyScore}%</strong>
                          </span>
                        )}
                        {order.estimatedDistanceKm > 0 && (
                          <span>
                            Distance: <strong>{order.estimatedDistanceKm} km</strong>
                          </span>
                        )}
                      </div>

                      <div style={{ marginTop: 5, fontSize: 11, color: 'var(--text-muted)' }}>
                        {order.rationale}
                      </div>

                      {supNode && dstNode && (
                        <a
                          href={buildGoogleMapsRouteUrl(supNode, dstNode)}
                          target="_blank"
                          rel="noopener noreferrer"
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            marginTop: 6,
                            fontSize: 11,
                            color: '#22d3ee',
                            textDecoration: 'none',
                            fontWeight: 500,
                          }}
                        >
                          <ExternalLink size={11} aria-hidden="true" />
                          Open Route in Google Maps
                        </a>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </>
        )}

        {tab === 'depots' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
              Regional warehouses automatically supply relief deliveries. Click <strong>Refill 100%</strong> if stock runs low.
            </div>
            {depotNodes.map((depot) => (
              <div
                key={depot.id}
                style={{
                  background: 'var(--bg-panel-elevated)',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: 9,
                  padding: '10px 12px',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    marginBottom: 8,
                  }}
                >
                  <div>
                    <div style={{ fontSize: 13, fontWeight: 700 }}>{depot.name}</div>
                    <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                      {depot.kind === 'depot' ? 'Main Supply Warehouse' : 'Staging Crossroad Hub'} • Elev. {depot.elevationM}m
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn"
                    style={{ fontSize: 11, padding: '5px 9px' }}
                    onClick={() => onRestockDepot(depot.id)}
                  >
                    <RefreshCw size={12} aria-hidden="true" />
                    Refill 100%
                  </button>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {SUPPLY_OPTIONS.map(({ value, label }) => {
                    const current = depot.inventory?.[value] ?? 0;
                    const max = depot.maxCapacity?.[value] ?? 1;
                    const pct = Math.min(100, Math.round((current / Math.max(1, max)) * 100));
                    const barColor =
                      pct < 20 ? '#f43f5e' : pct < 45 ? '#f59e0b' : '#10b981';

                    return (
                      <div key={value}>
                        <div
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            fontSize: 11.5,
                            color: 'var(--text-secondary)',
                            marginBottom: 2,
                          }}
                        >
                          <span>{label}</span>
                          <span className="mono">
                            {current}/{max} ({pct}%)
                          </span>
                        </div>
                        <div
                          role="progressbar"
                          aria-label={`${depot.name} ${label}`}
                          aria-valuenow={pct}
                          aria-valuemin={0}
                          aria-valuemax={100}
                          style={{
                            height: 6,
                            borderRadius: 3,
                            background: 'var(--bg-input)',
                            overflow: 'hidden',
                          }}
                        >
                          <div
                            style={{
                              width: `${pct}%`,
                              height: '100%',
                              background: barColor,
                              transition: 'width 0.3s ease',
                            }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}

        {tab === 'fleet' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
              Test fault tolerance by clicking <strong>Break Down</strong> on any truck—the AI automatically reassigns its cargo.
            </div>
            {state.vehicles.map((veh) => {
              const cargoEntries = Object.entries(veh.cargo).filter(
                ([, q]) => typeof q === 'number' && q > 0
              );
              const friendlyStatus =
                veh.status === 'DISABLED'
                  ? 'Breakdown (Offline)'
                  : veh.status === 'EN_ROUTE'
                    ? 'Delivering Aid'
                    : veh.status === 'REROUTING'
                      ? 'Detouring'
                      : 'Ready at Base';

              const statusColor =
                veh.status === 'DISABLED'
                  ? '#f43f5e'
                  : veh.status === 'EN_ROUTE'
                    ? '#22d3ee'
                    : veh.status === 'REROUTING'
                      ? '#f59e0b'
                      : '#10b981';

              return (
                <div
                  key={veh.id}
                  style={{
                    background: 'var(--bg-panel-elevated)',
                    border: '1px solid var(--border-subtle)',
                    borderRadius: 9,
                    padding: '10px 12px',
                    fontSize: 12,
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 8,
                    }}
                  >
                    <div>
                      <strong className="mono" style={{ fontSize: 13 }}>
                        {veh.callsign}
                      </strong>
                      <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                        Capacity: {veh.maxPayloadUnits} units
                        {veh.airCapable
                          ? ' • Flies over blocked roads'
                          : veh.allTerrainCapable
                            ? ' • Handles flooded roads'
                            : ' • Standard highway vehicle'}
                      </div>
                    </div>
                    <button
                      type="button"
                      className={`btn ${veh.status === 'DISABLED' ? 'btn-primary' : 'btn-danger'}`}
                      aria-pressed={veh.status === 'DISABLED'}
                      style={{ fontSize: 11, padding: '5px 9px' }}
                      onClick={() => onToggleVehicleFault(veh.id)}
                    >
                      <Wrench size={12} aria-hidden="true" />
                      {veh.status === 'DISABLED' ? 'Repair Vehicle' : 'Break Down'}
                    </button>
                  </div>

                  <div
                    style={{
                      display: 'flex',
                      gap: 12,
                      marginTop: 7,
                      fontSize: 11.5,
                      color: 'var(--text-secondary)',
                      flexWrap: 'wrap',
                    }}
                  >
                    <span style={{ color: statusColor, fontWeight: 700 }}>{friendlyStatus}</span>
                    <span>Fuel: {veh.fuelPct}%</span>
                    <span>Speed: {veh.speedKmh} km/h</span>
                    <span>Delivered: {veh.totalDeliveries}x</span>
                  </div>

                  {veh.assignedOrderId && (
                    <div style={{ marginTop: 4, fontSize: 11.5, color: '#22d3ee' }}>
                      Carrying {veh.assignedOrderId}
                      {cargoEntries.length > 0 &&
                        ` (${cargoEntries.map(([k, v]) => `${v} ${SUPPLY_LABELS[k as SupplyType] ?? k}`).join(', ')})`}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {tab === 'analytics' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <SparklineCard
              title="Deliveries Completed (%)"
              data={state.history}
              accessor={(p) => p.fulfillmentPct}
              color="#10b981"
              latest={`${state.metrics.fulfillmentRatePct}%`}
            />
            <SparklineCard
              title="Average Route Safety (%)"
              data={state.history}
              accessor={(p) => p.avgSafetyScore}
              color="#22d3ee"
              latest={`${state.metrics.avgRouteSafetyScore}%`}
            />
            <SparklineCard
              title="Blocked Roads (%)"
              data={state.history}
              accessor={(p) => p.blockedRoadsPct}
              color="#f43f5e"
              latest={`${Math.round((state.metrics.blockedRoadsCount / Math.max(1, state.edges.length)) * 100)}%`}
            />

            {/* Swarm Command Copilot */}
            <div
              aria-busy={copilotBusy}
              style={{
                background: 'var(--bg-panel-elevated)',
                border: '1px solid var(--border-strong)',
                borderRadius: 10,
                padding: 11,
                display: 'flex',
                flexDirection: 'column',
                gap: 9,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <Sparkles size={15} color="#22d3ee" aria-hidden="true" />
                  <span style={{ fontSize: 13, fontWeight: 700 }}>AI Command Assistant</span>
                </div>
                <span className="badge" style={{ background: 'rgba(34,211,238,0.12)', color: '#22d3ee' }}>
                  {state.aiReasoningEnabled ? 'Gemini Hybrid' : 'Swarm AI'}
                </span>
              </div>

              <form onSubmit={handleCopilotSubmit} style={{ display: 'flex', gap: 6 }}>
                <input
                  type="text"
                  aria-label="Ask AI Command Assistant"
                  value={copilotPrompt}
                  onChange={(e) => setCopilotPrompt(e.target.value)}
                  placeholder="Ask for a status report or run a command..."
                  style={{
                    flex: 1,
                    background: 'var(--bg-input)',
                    border: '1px solid var(--border-subtle)',
                    borderRadius: 6,
                    color: 'var(--text-primary)',
                    padding: '7px 10px',
                    fontSize: 12,
                  }}
                />
                <button
                  type="submit"
                  className="btn btn-primary"
                  aria-label="Send command to AI Assistant"
                  disabled={copilotBusy}
                >
                  <Send size={13} aria-hidden="true" />
                </button>
              </form>

              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {[
                  { label: 'Give Status Report', cmd: 'Give SitRep summary' },
                  { label: 'Simulate Flood', cmd: 'Simulate flash flood' },
                  { label: 'Refill All Warehouses', cmd: 'Restock all depots' },
                ].map((quick) => (
                  <button
                    key={quick.label}
                    type="button"
                    className="btn"
                    style={{ fontSize: 11, padding: '4px 8px' }}
                    disabled={copilotBusy}
                    onClick={() => executeCopilot(quick.cmd)}
                  >
                    {quick.label}
                  </button>
                ))}
              </div>

              {copilotLog.length > 0 && (
                <div
                  role="log"
                  aria-live="polite"
                  aria-label="AI Assistant responses"
                  style={{ display: 'flex', flexDirection: 'column', gap: 7, maxHeight: 220, overflowY: 'auto' }}
                >
                  {copilotLog.map((entry, idx) => (
                    <div
                      key={idx}
                      style={{
                        background: 'var(--bg-input)',
                        borderRadius: 7,
                        padding: 9,
                        fontSize: 11.5,
                      }}
                    >
                      <div style={{ color: '#22d3ee', fontWeight: 600, marginBottom: 4 }}>
                        &gt; {entry.prompt}
                      </div>
                      <pre
                        style={{
                          margin: 0,
                          whiteSpace: 'pre-wrap',
                          fontFamily: 'inherit',
                          color: 'var(--text-secondary)',
                          lineHeight: 1.45,
                        }}
                      >
                        {entry.reply.answer}
                      </pre>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </aside>
  );
};

const SparklineCard = React.memo<{
  title: string;
  data: TelemetryPoint[];
  accessor: (p: TelemetryPoint) => number;
  color: string;
  latest: string;
}>(({ title, data, accessor, color, latest }) => {
  const width = 300;
  const height = 52;
  const values = data.map(accessor);
  const points =
    values.length > 1
      ? values
          .map((v, i) => {
            const x = (i / (values.length - 1)) * width;
            const y = height - (Math.max(0, Math.min(100, v)) / 100) * (height - 8) - 4;
            return `${x},${y}`;
          })
          .join(' ')
      : `0,${height / 2} ${width},${height / 2}`;

  return (
    <div
      style={{
        background: 'var(--bg-panel-elevated)',
        border: '1px solid var(--border-subtle)',
        borderRadius: 9,
        padding: '9px 11px',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
        <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{title}</span>
        <strong className="mono" style={{ fontSize: 12.5, color }}>
          {latest}
        </strong>
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={`${title} trend chart: current value ${latest}`}
        style={{ width: '100%', height: 48 }}
      >
        <polyline fill="none" stroke={color} strokeWidth="2.4" points={points} />
      </svg>
    </div>
  );
});

const selectStyle: React.CSSProperties = {
  display: 'block',
  width: '100%',
  marginTop: 4,
  background: 'var(--bg-input)',
  border: '1px solid var(--border-subtle)',
  borderRadius: 6,
  color: 'var(--text-primary)',
  padding: '6px 8px',
  fontSize: 12,
};
