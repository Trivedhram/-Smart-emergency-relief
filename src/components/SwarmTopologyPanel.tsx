import React, { useState } from 'react';
import {
  Activity,
  Bot,
  CloudLightning,
  Navigation,
  PackageSearch,
  Radio,
  Truck,
} from 'lucide-react';
import type { AgentId, AgentStatus, MessageIntent, SimulationState } from '../shared/types';

interface SwarmTopologyPanelProps {
  state: SimulationState;
}

const AGENT_META: Record<
  AgentId,
  { short: string; color: string; plainRole: string; icon: React.ReactNode }
> = {
  'weather-sentinel': {
    short: 'Weather Agent',
    color: '#38bdf8',
    plainRole: 'Watches storms & floods and blocks unsafe roads',
    icon: <CloudLightning size={15} />,
  },
  'fleet-monitor': {
    short: 'Fleet Agent',
    color: '#22d3ee',
    plainRole: 'Tracks trucks & drones and spots roadblocks ahead',
    icon: <Truck size={15} />,
  },
  'inventory-scout': {
    short: 'Supply Agent',
    color: '#10b981',
    plainRole: 'Finds warehouses with available emergency stock',
    icon: <PackageSearch size={15} />,
  },
  'route-pathfinder': {
    short: 'Routing Agent',
    color: '#a855f7',
    plainRole: 'Finds the safest path around flooded bridges',
    icon: <Navigation size={15} />,
  },
  'logistics-coordinator': {
    short: 'Lead Coordinator',
    color: '#f59e0b',
    plainRole: 'Prioritizes urgent SOS requests & assigns vehicles',
    icon: <Bot size={15} />,
  },
};

const INTENT_LABELS: Record<MessageIntent, string> = {
  HAZARD_ALERT: 'Weather Alert',
  TELEMETRY_ANOMALY: 'Vehicle Alert',
  SUPPLY_PROPOSAL: 'Supply Matched',
  ROUTE_COMPUTED: 'Safe Route Found',
  REROUTE_ORDER: 'Detour Needed',
  DISPATCH_CONSENSUS: 'Dispatched',
  STOCK_WARNING: 'Low Stock',
  SITREP_ACTION: 'Status Update',
};

function getAgentBadge(state: AgentStatus['state']) {
  switch (state) {
    case 'ALERTING':
      return { label: 'Alert Raised', bg: 'rgba(244,63,94,0.18)', fg: '#fda4af' };
    case 'COORDINATING':
      return { label: 'Dispatching', bg: 'rgba(245,158,11,0.18)', fg: '#fde68a' };
    case 'ANALYZING':
      return { label: 'Routing', bg: 'rgba(168,85,247,0.18)', fg: '#e9d5ff' };
    default:
      return { label: 'Active', bg: 'rgba(16,185,129,0.14)', fg: '#6ee7b7' };
  }
}

export const SwarmTopologyPanel: React.FC<SwarmTopologyPanelProps> = ({ state }) => {
  const [agentFilter, setAgentFilter] = useState<AgentId | 'ALL'>('ALL');

  const filteredMessages =
    agentFilter === 'ALL'
      ? state.messages
      : state.messages.filter((m) => m.from === agentFilter || m.to === agentFilter);

  return (
    <div className="swarm-grid">
      {/* AI Agent Team Cards */}
      <section
        aria-label="AI Agent Team"
        className="panel"
        style={{ padding: 13, display: 'flex', flexDirection: 'column', gap: 9 }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Activity size={16} color="#22d3ee" />
            <span style={{ fontSize: 13.5, fontWeight: 700 }}>AI Agent Team (5 Specialists)</span>
          </div>
          <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
            Click to filter chat
          </span>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
          {state.agents.map((ag) => {
            const meta = AGENT_META[ag.id];
            const badge = getAgentBadge(ag.state);
            const isFiltered = agentFilter === ag.id;

            return (
              <button
                key={ag.id}
                type="button"
                aria-pressed={isFiltered}
                onClick={() => setAgentFilter(isFiltered ? 'ALL' : ag.id)}
                style={{
                  textAlign: 'left',
                  width: '100%',
                  color: 'inherit',
                  background: isFiltered ? 'rgba(34, 211, 238, 0.1)' : 'var(--bg-panel-elevated)',
                  border: `1px solid ${isFiltered ? '#22d3ee' : 'var(--border-subtle)'}`,
                  borderRadius: 9,
                  padding: '8px 11px',
                  cursor: 'pointer',
                  transition: 'border-color 0.15s ease',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                    <span style={{ color: meta.color, display: 'inline-flex' }}>{meta.icon}</span>
                    <span style={{ fontSize: 12.5, fontWeight: 700 }}>{meta.short}</span>
                    <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                      • {ag.decisionsMade} actions
                    </span>
                  </div>
                  <span className="badge" style={{ background: badge.bg, color: badge.fg }}>
                    {badge.label}
                  </span>
                </div>
                <div
                  style={{
                    fontSize: 11.5,
                    color: 'var(--text-secondary)',
                    marginTop: 4,
                    lineHeight: 1.35,
                  }}
                >
                  {ag.currentTask}
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Live AI Team Collaboration Log */}
      <section
        aria-label="Live AI Team Chat"
        className="panel"
        style={{
          padding: 13,
          display: 'flex',
          flexDirection: 'column',
          gap: 9,
          maxHeight: 385,
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 6,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Radio size={16} color="#10b981" />
            <span style={{ fontSize: 13.5, fontWeight: 700 }}>Live AI Team Decisions</span>
          </div>
          <div role="group" aria-label="Filter messages by agent" style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
            <button
              type="button"
              aria-pressed={agentFilter === 'ALL'}
              className={`btn ${agentFilter === 'ALL' ? 'btn-primary' : ''}`}
              style={{ padding: '3px 8px', fontSize: 11 }}
              onClick={() => setAgentFilter('ALL')}
            >
              All
            </button>
            {(Object.keys(AGENT_META) as AgentId[]).map((id) => (
              <button
                key={id}
                type="button"
                aria-pressed={agentFilter === id}
                className={`btn ${agentFilter === id ? 'btn-primary' : ''}`}
                style={{ padding: '3px 8px', fontSize: 11 }}
                onClick={() => setAgentFilter(agentFilter === id ? 'ALL' : id)}
              >
                {AGENT_META[id].short.split(' ')[0]}
              </button>
            ))}
          </div>
        </div>

        <div
          role="log"
          aria-live="polite"
          aria-label="Live inter-agent collaboration messages"
          style={{
            flex: 1,
            overflowY: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: 7,
            paddingRight: 4,
          }}
        >
          {filteredMessages.length === 0 ? (
            <div style={{ color: 'var(--text-muted)', fontSize: 12, padding: 12 }}>
              No messages for this agent yet.
            </div>
          ) : (
            filteredMessages.slice(0, 35).map((msg) => {
              const fromMeta = AGENT_META[msg.from];
              const toLabel =
                msg.to === 'BROADCAST' ? 'Everyone' : AGENT_META[msg.to]?.short ?? msg.to;
              const prioColor =
                msg.priority === 'CRITICAL'
                  ? '#f43f5e'
                  : msg.priority === 'WARN'
                    ? '#f59e0b'
                    : '#334d73';

              return (
                <div
                  key={msg.id}
                  style={{
                    background: 'var(--bg-input)',
                    borderLeft: `3px solid ${prioColor}`,
                    borderRadius: 7,
                    padding: '7px 10px',
                    fontSize: 12,
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 6,
                      marginBottom: 3,
                    }}
                  >
                    <span style={{ fontWeight: 700, color: fromMeta.color, fontSize: 11.5 }}>
                      {fromMeta.short} → {toLabel}
                    </span>
                    <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                      {INTENT_LABELS[msg.intent] ?? msg.intent} • Cycle {msg.tick}
                    </span>
                  </div>
                  <div style={{ color: 'var(--text-primary)', lineHeight: 1.4 }}>
                    {msg.summary}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </section>
    </div>
  );
};
