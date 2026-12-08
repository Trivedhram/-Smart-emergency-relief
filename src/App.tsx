import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertOctagon,
  CloudRainWind,
  Pause,
  Play,
  RefreshCw,
  Route,
  ShieldCheck,
  SkipForward,
  Truck,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { swarmApi, useSwarmStream } from './api/client';
import { OperationsDeck } from './components/OperationsDeck';
import { SwarmTopologyPanel } from './components/SwarmTopologyPanel';
import { TacticalMap } from './components/TacticalMap';
import type { ScenarioId } from './shared/types';

export const App: React.FC = () => {
  const { state, setState, connected, error } = useSwarmStream();
  const [dropHazardMode, setDropHazardMode] = useState(false);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [quickOrderTarget, setQuickOrderTarget] = useState<{
    nodeId: string;
    nonce: number;
  } | null>(null);
  const [actionBanner, setActionBanner] = useState<{ text: string; isError: boolean } | null>(null);
  const bannerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (bannerTimerRef.current) clearTimeout(bannerTimerRef.current);
    };
  }, []);

  if (!state) {
    return (
      <div
        role="status"
        aria-live="polite"
        style={{
          minHeight: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          flexDirection: 'column',
          gap: 12,
          color: 'var(--text-secondary)',
        }}
      >
        <Activity size={28} color="#22d3ee" aria-hidden="true" />
        <div style={{ fontSize: 15, fontWeight: 600 }}>
          Connecting to AEGIS-SWARM Command Backend...
        </div>
        {error && <div style={{ color: '#f43f5e', fontSize: 12 }}>{error}</div>}
      </div>
    );
  }

  const showBanner = (text: string, isError: boolean, durationMs: number) => {
    if (bannerTimerRef.current) clearTimeout(bannerTimerRef.current);
    setActionBanner({ text, isError });
    bannerTimerRef.current = setTimeout(() => {
      bannerTimerRef.current = null;
      setActionBanner(null);
    }, durationMs);
  };

  const runAction = async (fn: () => Promise<typeof state>, notice?: string) => {
    try {
      const next = await fn();
      setState(next);
      if (notice) showBanner(notice, false, 2600);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Action failed';
      showBanner(msg, true, 4000);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', minHeight: '100vh', padding: '12px 16px', gap: 13 }}>
      <a href="#main-workspace" className="skip-link">
        Skip to command workspace
      </a>

      {/* Top Command Header */}
      <header
        className="panel"
        style={{
          padding: '11px 16px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 12,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <div
            aria-hidden="true"
            style={{
              width: 38,
              height: 38,
              borderRadius: 10,
              background: 'linear-gradient(135deg, #0891b2, #1d4ed8)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              boxShadow: '0 0 18px rgba(34,211,238,0.28)',
            }}
          >
            <ShieldCheck size={21} color="#ffffff" />
          </div>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 9, flexWrap: 'wrap' }}>
              <h1 style={{ margin: 0, fontSize: 16.5, fontWeight: 700, letterSpacing: '0.02em' }}>
                AEGIS-SWARM
              </h1>
              <span
                className="badge"
                style={{
                  background: connected ? 'rgba(16,185,129,0.16)' : 'rgba(244,63,94,0.16)',
                  color: connected ? '#6ee7b7' : '#fda4af',
                }}
              >
                {connected ? <Wifi size={11} aria-hidden="true" /> : <WifiOff size={11} aria-hidden="true" />}
                {connected ? 'Live Sync' : 'Reconnecting'}
              </span>
              <span className="mono" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                Cycle #{state.tick} • {new Date(state.simTimeIso).toUTCString().slice(17, 22)} UTC
              </span>
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
              AI-Powered Emergency Supply Chain &amp; Safe-Route Coordination
            </div>
          </div>
        </div>

        {/* Scenario & Simulation Controls */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <select
            aria-label="Choose Disaster Scenario"
            value={state.scenarioId}
            onChange={(e) => runAction(() => swarmApi.loadScenario(e.target.value as ScenarioId))}
            style={{
              background: 'var(--bg-input)',
              border: '1px solid var(--border-strong)',
              borderRadius: 8,
              color: 'var(--text-primary)',
              padding: '7px 10px',
              fontSize: 12.5,
              fontWeight: 500,
            }}
          >
            <option value="coastal_monsoon">Scenario: Coastal Monsoon Flood</option>
            <option value="earthquake_bridge_failure">Scenario: Earthquake &amp; Bridge Collapse</option>
            <option value="cyclone_supply_shock">Scenario: Cyclone &amp; Supply Shock</option>
          </select>

          <button
            type="button"
            className={`btn ${state.running ? 'btn-amber' : 'btn-primary'}`}
            aria-pressed={state.running}
            onClick={() => runAction(() => swarmApi.toggleRunning(!state.running))}
          >
            {state.running ? <Pause size={14} aria-hidden="true" /> : <Play size={14} aria-hidden="true" />}
            {state.running ? 'Pause' : 'Play'}
          </button>

          <button
            type="button"
            className="btn"
            aria-label="Advance simulation by one step"
            onClick={() => runAction(() => swarmApi.stepOnce())}
          >
            <SkipForward size={14} aria-hidden="true" />
            Next Step
          </button>

          <div
            role="group"
            aria-label="Simulation speed multiplier"
            style={{ display: 'inline-flex', borderRadius: 8, overflow: 'hidden', border: '1px solid var(--border-strong)' }}
          >
            {([1, 2, 5] as const).map((spd) => (
              <button
                key={spd}
                type="button"
                aria-pressed={state.speedMultiplier === spd}
                aria-label={`Set simulation speed to ${spd}x`}
                onClick={() => runAction(() => swarmApi.setSpeed(spd))}
                style={{
                  border: 'none',
                  padding: '7px 10px',
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: 'pointer',
                  background:
                    state.speedMultiplier === spd ? '#0e7490' : 'var(--bg-panel-elevated)',
                  color: state.speedMultiplier === spd ? '#ffffff' : 'var(--text-secondary)',
                }}
              >
                {spd}x
              </button>
            ))}
          </div>

          <button
            type="button"
            className="btn btn-danger"
            onClick={() =>
              runAction(
                () =>
                  swarmApi.injectHazard({
                    type: 'FLASH_FLOOD',
                    severity: 'EXTREME',
                    x: 340 + Math.round(Math.random() * 340),
                    y: 250 + Math.round(Math.random() * 200),
                  }),
                'Flash flood injected — Weather Agent & Routing Agent updating corridors.'
              )
            }
          >
            <CloudRainWind size={14} aria-hidden="true" />
            Trigger Flood
          </button>

          <button
            type="button"
            className="btn"
            onClick={() =>
              runAction(
                () => swarmApi.forceReoptimize(),
                'Swarm re-planned all active vehicle corridors.'
              )
            }
          >
            <RefreshCw size={14} aria-hidden="true" />
            Re-plan Routes
          </button>
        </div>
      </header>

      {actionBanner && (
        <div
          role={actionBanner.isError ? 'alert' : 'status'}
          aria-live={actionBanner.isError ? 'assertive' : 'polite'}
          style={{
            padding: '8px 13px',
            borderRadius: 8,
            fontSize: 12.5,
            fontWeight: 500,
            background: actionBanner.isError
              ? 'rgba(244, 63, 94, 0.16)'
              : 'rgba(16, 185, 129, 0.14)',
            border: `1px solid ${actionBanner.isError ? '#f43f5e' : '#10b981'}`,
            color: actionBanner.isError ? '#fecdd3' : '#a7f3d0',
          }}
        >
          {actionBanner.text}
        </div>
      )}

      {/* Plain-English KPI Metrics Strip */}
      <section
        aria-label="Swarm Key Performance Indicators"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))',
          gap: 10,
        }}
      >
        <KpiCard
          label="Active Deliveries"
          value={`${state.metrics.activeOrders}`}
          sub={`${state.metrics.blockedWaitOrders} waiting for safe path`}
          color="#22d3ee"
          icon={<Activity size={16} color="#22d3ee" aria-hidden="true" />}
        />
        <KpiCard
          label="Orders Completed"
          value={`${state.metrics.deliveredOrders}/${state.metrics.totalOrders}`}
          sub={`${state.metrics.fulfillmentRatePct}% (${state.metrics.totalUnitsDelivered} units)`}
          color="#10b981"
          icon={<ShieldCheck size={16} color="#10b981" aria-hidden="true" />}
        />
        <KpiCard
          label="Route Safety Score"
          value={`${state.metrics.avgRouteSafetyScore}%`}
          sub="Average path safety around hazards"
          color="#38bdf8"
          icon={<Route size={16} color="#38bdf8" aria-hidden="true" />}
        />
        <KpiCard
          label="Auto-Detours"
          value={`${state.metrics.autonomousReroutes}`}
          sub="Mid-trip reroutes around closures"
          color="#a855f7"
          icon={<RefreshCw size={16} color="#a855f7" aria-hidden="true" />}
        />
        <KpiCard
          label="Blocked Roads"
          value={`${state.metrics.blockedRoadsCount} Blocked`}
          sub={`${state.metrics.degradedRoadsCount} slow / ${state.edges.length} total roads`}
          color={state.metrics.blockedRoadsCount > 0 ? '#f43f5e' : '#10b981'}
          icon={<AlertOctagon size={16} color="#f43f5e" aria-hidden="true" />}
        />
        <KpiCard
          label="Vehicles Moving"
          value={`${state.metrics.activeFleetCount}/${state.vehicles.length}`}
          sub="Trucks, MedEvac, 4x4 & Drone"
          color="#f59e0b"
          icon={<Truck size={16} color="#f59e0b" aria-hidden="true" />}
        />
      </section>

      {/* Main Command Workspace */}
      <main
        id="main-workspace"
        aria-label="Emergency Logistics Command Workspace"
        className="command-grid"
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 13 }}>
          <TacticalMap
            state={state}
            dropHazardMode={dropHazardMode}
            onToggleDropHazardMode={() => setDropHazardMode((v) => !v)}
            onInjectHazardAt={(x, y) => {
              setDropHazardMode(false);
              runAction(() =>
                swarmApi.injectHazard({
                  x,
                  y,
                  type: 'FLASH_FLOOD',
                  severity: 'EXTREME',
                })
              );
            }}
            onToggleEdge={(edgeId) => runAction(() => swarmApi.toggleEdgeClosure(edgeId))}
            selectedNodeId={selectedNodeId}
            onSelectNode={setSelectedNodeId}
            onQuickDispatchNode={(nodeId) => {
              setQuickOrderTarget({ nodeId, nonce: Date.now() });
            }}
          />

          <SwarmTopologyPanel state={state} />
        </div>

        <OperationsDeck
          state={state}
          quickOrderTarget={quickOrderTarget}
          onCreateOrder={(params) => runAction(() => swarmApi.createOrder(params))}
          onToggleVehicleFault={(id) => runAction(() => swarmApi.toggleVehicleFault(id))}
          onRestockDepot={(id) => runAction(() => swarmApi.restockDepot(id))}
          onQueryCopilot={async (prompt) => {
            const res = await swarmApi.queryCopilot(prompt);
            setState(res.state);
            return res.reply;
          }}
        />
      </main>
    </div>
  );
};

const KpiCard = React.memo<{
  label: string;
  value: string;
  sub: string;
  color: string;
  icon: React.ReactNode;
}>(({ label, value, sub, color, icon }) => (
  <div className="panel" style={{ padding: '11px 13px', display: 'flex', flexDirection: 'column', gap: 4 }}>
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
      <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--text-secondary)', textTransform: 'uppercase' }}>
        {label}
      </span>
      {icon}
    </div>
    <div className="mono" style={{ fontSize: 22, fontWeight: 700, color }}>
      {value}
    </div>
    <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>{sub}</div>
  </div>
));

export default App;
