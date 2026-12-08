import React, { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CloudRain,
  Crosshair,
  ExternalLink,
  Info,
  Map as MapIcon,
  PlusCircle,
  ShieldAlert,
} from 'lucide-react';
import type { MapNode, RoadEdge, SimulationState, Vehicle } from '../shared/types';
import { buildGoogleMapsNodeUrl } from '../engine/googleServices';

interface TacticalMapProps {
  state: SimulationState;
  dropHazardMode: boolean;
  onToggleDropHazardMode: () => void;
  onInjectHazardAt: (x: number, y: number) => void;
  onToggleEdge: (edgeId: string) => void;
  selectedNodeId: string | null;
  onSelectNode: (nodeId: string | null) => void;
  onQuickDispatchNode: (nodeId: string) => void;
}

function buildEdgeSvgPath(edge: RoadEdge, nodeMap: Map<string, MapNode>): string {
  const from = nodeMap.get(edge.from);
  const to = nodeMap.get(edge.to);
  if (!from || !to) return '';
  const pts = [
    `${from.coords.x},${from.coords.y}`,
    ...(edge.waypoints ?? []).map((w) => `${w.x},${w.y}`),
    `${to.coords.x},${to.coords.y}`,
  ];
  return `M ${pts.join(' L ')}`;
}

function buildActiveRoutePath(
  veh: Vehicle,
  nodeMap: Map<string, MapNode>,
  edgeMap: Map<string, RoadEdge>
): string {
  if (veh.routeNodeIds.length < 2) return '';
  if (veh.airCapable) {
    const start = nodeMap.get(veh.routeNodeIds[0]);
    const end = nodeMap.get(veh.routeNodeIds[veh.routeNodeIds.length - 1]);
    if (!start || !end) return '';
    return `M ${start.coords.x},${start.coords.y} L ${end.coords.x},${end.coords.y}`;
  }

  const parts: string[] = [];
  for (let i = veh.routeProgressIndex; i < veh.routeEdgeIds.length; i++) {
    const edgeId = veh.routeEdgeIds[i];
    const fromId = veh.routeNodeIds[i];
    const toId = veh.routeNodeIds[i + 1];
    const edge = edgeMap.get(edgeId);
    const fromNode = nodeMap.get(fromId);
    const toNode = nodeMap.get(toId);
    if (!fromNode || !toNode) continue;
    const waypoints = edge?.waypoints ? [...edge.waypoints] : [];
    if (edge && edge.from !== fromId) waypoints.reverse();
    const segPts = [
      i === veh.routeProgressIndex ? veh.position : fromNode.coords,
      ...waypoints,
      toNode.coords,
    ];
    parts.push(`M ${segPts.map((p) => `${p.x},${p.y}`).join(' L ')}`);
  }
  return parts.join(' ');
}

export const TacticalMap: React.FC<TacticalMapProps> = ({
  state,
  dropHazardMode,
  onToggleDropHazardMode,
  onInjectHazardAt,
  onToggleEdge,
  selectedNodeId,
  onSelectNode,
  onQuickDispatchNode,
}) => {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [hoveredEdge, setHoveredEdge] = useState<RoadEdge | null>(null);
  const [showRoutes, setShowRoutes] = useState(true);

  const nodeMap = useMemo(() => new Map(state.nodes.map((n) => [n.id, n])), [state.nodes]);
  const edgeMap = useMemo(() => new Map(state.edges.map((e) => [e.id, e])), [state.edges]);

  const handleSvgClick = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!dropHazardMode || !svgRef.current) return;
    const rect = svgRef.current.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * 1000;
    const y = ((e.clientY - rect.top) / rect.height) * 640;
    onInjectHazardAt(Math.round(x), Math.round(y));
  };

  return (
    <div className="panel" style={{ display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
      {/* Clean Header Bar */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '11px 14px',
          borderBottom: '1px solid var(--border-subtle)',
          background: 'rgba(13, 22, 38, 0.95)',
          gap: 10,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
          <MapIcon size={17} color="#22d3ee" />
          <div>
            <div style={{ fontSize: 14, fontWeight: 700, color: '#f8fafc' }}>
              Live Disaster &amp; Delivery Map
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: 5 }}>
              <Info size={12} color="#22d3ee" />
              Click any road to block/open it • Click any Depot, Hospital, or Shelter to inspect
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button
            type="button"
            className={`btn ${showRoutes ? 'btn-primary' : ''}`}
            aria-pressed={showRoutes}
            onClick={() => setShowRoutes((v) => !v)}
          >
            {showRoutes ? 'Routes: Visible' : 'Routes: Hidden'}
          </button>
          <button
            type="button"
            className={`btn ${dropHazardMode ? 'btn-danger' : 'btn-amber'}`}
            onClick={onToggleDropHazardMode}
          >
            <Crosshair size={14} />
            {dropHazardMode ? 'Click Map to Drop Flood (Cancel)' : 'Drop Flood on Map'}
          </button>
        </div>
      </div>

      {/* Main SVG Geospatial Theater */}
      <div style={{ position: 'relative', width: '100%', aspectRatio: '1000 / 640', background: '#050a14' }}>
        <svg
          ref={svgRef}
          viewBox="0 0 1000 640"
          role="img"
          aria-label={`Interactive regional emergency map for ${state.scenarioName} with ${state.hazards.length} active hazards and ${state.vehicles.length} vehicles`}
          onClick={handleSvgClick}
          style={{
            width: '100%',
            height: '100%',
            display: 'block',
            cursor: dropHazardMode ? 'crosshair' : 'default',
          }}
        >
          <defs>
            <pattern id="tacticalGrid" width="50" height="50" patternUnits="userSpaceOnUse">
              <path d="M 50 0 L 0 0 0 50" fill="none" stroke="#111f36" strokeWidth="0.8" />
            </pattern>
            <radialGradient id="floodGrad" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#0ea5e9" stopOpacity="0.48" />
              <stop offset="65%" stopColor="#0284c7" stopOpacity="0.22" />
              <stop offset="100%" stopColor="#0369a1" stopOpacity="0" />
            </radialGradient>
            <radialGradient id="cycloneGrad" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#f43f5e" stopOpacity="0.48" />
              <stop offset="60%" stopColor="#e11d48" stopOpacity="0.22" />
              <stop offset="100%" stopColor="#9f1239" stopOpacity="0" />
            </radialGradient>
            <radialGradient id="landslideGrad" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#f59e0b" stopOpacity="0.46" />
              <stop offset="65%" stopColor="#d97706" stopOpacity="0.2" />
              <stop offset="100%" stopColor="#92400e" stopOpacity="0" />
            </radialGradient>
          </defs>

          <rect width="1000" height="640" fill="url(#tacticalGrid)" />

          {/* Topographic River & Eastbay Coastline */}
          <path
            d="M 940,0 C 905,110 950,240 935,380 C 920,495 860,575 790,640 L 1000,640 L 1000,0 Z"
            fill="rgba(14, 65, 110, 0.24)"
            stroke="rgba(56, 189, 248, 0.24)"
            strokeWidth="1.5"
          />
          <path
            d="M 0,435 C 160,415 260,340 385,355 C 510,370 595,315 735,345 C 830,365 890,345 942,350"
            fill="none"
            stroke="rgba(14, 165, 233, 0.24)"
            strokeWidth="22"
            strokeLinecap="round"
          />
          <path
            d="M 0,435 C 160,415 260,340 385,355 C 510,370 595,315 735,345 C 830,365 890,345 942,350"
            fill="none"
            stroke="rgba(56, 189, 248, 0.35)"
            strokeWidth="2"
            strokeDasharray="6 6"
          />
          <text x="410" y="340" fill="rgba(125, 211, 252, 0.55)" fontSize="10" fontWeight="600" letterSpacing="2">
            CEDAR RIVER
          </text>
          <text x="900" y="612" fill="rgba(125, 211, 252, 0.55)" fontSize="10" fontWeight="600" letterSpacing="2">
            COAST
          </text>

          {/* Weather Hazard Polygons */}
          {state.hazards.map((haz) => {
            const fillUrl =
              haz.type === 'CYCLONE_CELL'
                ? 'url(#cycloneGrad)'
                : haz.type === 'LANDSLIDE'
                  ? 'url(#landslideGrad)'
                  : 'url(#floodGrad)';
            const ringColor =
              haz.type === 'CYCLONE_CELL'
                ? '#fb7185'
                : haz.type === 'LANDSLIDE'
                  ? '#fbbf24'
                  : '#38bdf8';

            return (
              <g key={haz.id} style={{ pointerEvents: 'none' }}>
                <circle
                  cx={haz.x}
                  cy={haz.y}
                  r={haz.radius * 1.2}
                  fill={fillUrl}
                  className="hazard-pulse"
                />
                <circle
                  cx={haz.x}
                  cy={haz.y}
                  r={haz.radius}
                  fill="none"
                  stroke={ringColor}
                  strokeWidth="1.4"
                  strokeDasharray="5 4"
                  strokeOpacity="0.7"
                />
                <text
                  x={haz.x}
                  y={haz.y - haz.radius + 14}
                  textAnchor="middle"
                  fill={ringColor}
                  fontSize="10"
                  fontWeight="700"
                >
                  {haz.name} ({haz.severity})
                </text>
              </g>
            );
          })}

          {/* Road Network Corridors */}
          {state.edges.map((edge) => {
            const pathD = buildEdgeSvgPath(edge, nodeMap);
            const isHovered = hoveredEdge?.id === edge.id;
            const strokeColor =
              edge.status === 'BLOCKED'
                ? '#f43f5e'
                : edge.status === 'DEGRADED'
                  ? '#f59e0b'
                  : '#3b5882';

            return (
              <g
                key={edge.id}
                role="button"
                tabIndex={0}
                aria-label={`${edge.name} (${edge.status}, risk ${Math.round(edge.hazardRisk * 100)}%). Press Enter to ${edge.manualClosure ? 'reopen' : 'close'} corridor.`}
                onMouseEnter={() => setHoveredEdge(edge)}
                onMouseLeave={() => setHoveredEdge(null)}
                onClick={(ev) => {
                  if (dropHazardMode) return;
                  ev.stopPropagation();
                  onToggleEdge(edge.id);
                }}
                onKeyDown={(ev) => {
                  if (ev.key === 'Enter' || ev.key === ' ') {
                    ev.preventDefault();
                    onToggleEdge(edge.id);
                  }
                }}
                style={{ cursor: dropHazardMode ? 'crosshair' : 'pointer' }}
              >
                <path d={pathD} fill="none" stroke="transparent" strokeWidth="18" />
                <path
                  d={pathD}
                  fill="none"
                  stroke={isHovered ? '#f8fafc' : strokeColor}
                  strokeWidth={
                    edge.roadType === 'highway'
                      ? isHovered
                        ? 5
                        : 3.6
                      : edge.roadType === 'bridge'
                        ? isHovered
                          ? 4.6
                          : 3.3
                        : isHovered
                          ? 4
                          : 2.5
                  }
                  strokeDasharray={
                    edge.status === 'BLOCKED'
                      ? '6 5'
                      : edge.status === 'DEGRADED'
                        ? '8 4'
                        : undefined
                  }
                  strokeOpacity={edge.status === 'OPEN' ? 0.88 : 0.98}
                />
              </g>
            );
          })}

          {/* Active Vehicle Routes Overlay */}
          {showRoutes &&
            state.vehicles
              .filter((v) => v.status === 'EN_ROUTE' || v.status === 'REROUTING')
              .map((veh) => {
                const routeD = buildActiveRoutePath(veh, nodeMap, edgeMap);
                if (!routeD) return null;
                return (
                  <path
                    key={`route-${veh.id}`}
                    d={routeD}
                    fill="none"
                    stroke={veh.airCapable ? '#c084fc' : '#22d3ee'}
                    strokeWidth={veh.airCapable ? 2.6 : 3.2}
                    strokeDasharray={veh.airCapable ? '4 5' : '9 5'}
                    strokeOpacity="0.95"
                    style={{ pointerEvents: 'none' }}
                  />
                );
              })}

          {/* Map Nodes (Depots, Hospitals, Shelters, Junctions) */}
          {state.nodes.map((node) => {
            const isSelected = selectedNodeId === node.id;
            const color =
              node.kind === 'depot'
                ? '#10b981'
                : node.kind === 'hospital'
                  ? '#f43f5e'
                  : node.kind === 'shelter'
                    ? '#f59e0b'
                    : node.kind === 'hub'
                      ? '#22d3ee'
                      : '#64748b';

            const activeOrdersToNode = state.orders.filter(
              (o) => o.targetNodeId === node.id && o.status !== 'DELIVERED'
            ).length;

            const labelWidth = Math.max(84, node.name.length * 6.1 + 14);

            return (
              <g
                key={node.id}
                role="button"
                tabIndex={0}
                aria-label={`${node.name} (${node.kind})`}
                aria-pressed={isSelected}
                onClick={(ev) => {
                  if (dropHazardMode) return;
                  ev.stopPropagation();
                  onSelectNode(isSelected ? null : node.id);
                }}
                onKeyDown={(ev) => {
                  if (ev.key === 'Enter' || ev.key === ' ') {
                    ev.preventDefault();
                    onSelectNode(isSelected ? null : node.id);
                  }
                }}
                style={{ cursor: dropHazardMode ? 'crosshair' : 'pointer' }}
              >
                {isSelected && (
                  <circle
                    cx={node.coords.x}
                    cy={node.coords.y}
                    r={node.kind === 'junction' ? 14 : 21}
                    fill="none"
                    stroke="#ffffff"
                    strokeWidth="2"
                    strokeDasharray="3 3"
                  />
                )}

                {node.kind === 'depot' || node.kind === 'hub' ? (
                  <rect
                    x={node.coords.x - 11}
                    y={node.coords.y - 11}
                    width="22"
                    height="22"
                    rx="5"
                    fill="#081321"
                    stroke={color}
                    strokeWidth="2.5"
                  />
                ) : node.kind === 'junction' ? (
                  <circle
                    cx={node.coords.x}
                    cy={node.coords.y}
                    r="5.5"
                    fill="#0f172a"
                    stroke={color}
                    strokeWidth="2"
                  />
                ) : (
                  <circle
                    cx={node.coords.x}
                    cy={node.coords.y}
                    r="12"
                    fill="#081321"
                    stroke={color}
                    strokeWidth="2.5"
                  />
                )}

                {node.kind === 'hospital' && (
                  <path
                    d={`M ${node.coords.x - 4.5},${node.coords.y} H ${node.coords.x + 4.5} M ${node.coords.x},${node.coords.y - 4.5} V ${node.coords.y + 4.5}`}
                    stroke="#fda4af"
                    strokeWidth="2.4"
                  />
                )}
                {node.kind === 'depot' && (
                  <circle cx={node.coords.x} cy={node.coords.y} r="4" fill="#10b981" />
                )}
                {node.kind === 'hub' && (
                  <circle cx={node.coords.x} cy={node.coords.y} r="4" fill="#22d3ee" />
                )}
                {node.kind === 'shelter' && (
                  <path
                    d={`M ${node.coords.x - 5},${node.coords.y + 4} L ${node.coords.x},${node.coords.y - 4.5} L ${node.coords.x + 5},${node.coords.y + 4} Z`}
                    fill="#fbbf24"
                  />
                )}

                {activeOrdersToNode > 0 && (
                  <g>
                    <circle cx={node.coords.x + 12} cy={node.coords.y - 12} r="8" fill="#f43f5e" />
                    <text
                      x={node.coords.x + 12}
                      y={node.coords.y - 8.5}
                      textAnchor="middle"
                      fill="#ffffff"
                      fontSize="9.5"
                      fontWeight="700"
                    >
                      {activeOrdersToNode}
                    </text>
                  </g>
                )}

                {node.kind !== 'junction' && (
                  <g style={{ pointerEvents: 'none' }}>
                    <rect
                      x={node.coords.x - labelWidth / 2}
                      y={node.coords.y + 15}
                      width={labelWidth}
                      height="17"
                      rx="4"
                      fill="rgba(6, 11, 20, 0.84)"
                      stroke="rgba(30, 47, 77, 0.9)"
                      strokeWidth="0.8"
                    />
                    <text
                      x={node.coords.x}
                      y={node.coords.y + 26.5}
                      textAnchor="middle"
                      fill="#e2ecff"
                      fontSize="10"
                      fontWeight="600"
                    >
                      {node.name}
                    </text>
                  </g>
                )}
              </g>
            );
          })}

          {/* Live Moving Fleet Vehicles */}
          {state.vehicles.map((veh) => {
            const vColor =
              veh.status === 'DISABLED'
                ? '#64748b'
                : veh.status === 'REROUTING'
                  ? '#f59e0b'
                  : veh.airCapable
                    ? '#c084fc'
                    : veh.status === 'EN_ROUTE'
                      ? '#22d3ee'
                      : '#10b981';

            return (
              <g
                key={veh.id}
                transform={`translate(${veh.position.x}, ${veh.position.y})`}
                style={{ pointerEvents: 'none', transition: 'transform 0.35s linear' }}
              >
                {veh.status === 'EN_ROUTE' && <circle r="14" fill={vColor} fillOpacity="0.2" />}
                {veh.airCapable ? (
                  <polygon
                    points="0,-10 9,6 0,3 -9,6"
                    fill={vColor}
                    stroke="#020617"
                    strokeWidth="1.6"
                  />
                ) : (
                  <rect
                    x="-7.5"
                    y="-7.5"
                    width="15"
                    height="15"
                    rx="4"
                    fill={vColor}
                    stroke="#020617"
                    strokeWidth="1.6"
                  />
                )}
                <rect
                  x="-24"
                  y="-24"
                  width="48"
                  height="13"
                  rx="3"
                  fill="rgba(5, 10, 20, 0.86)"
                />
                <text
                  y="-14.5"
                  textAnchor="middle"
                  fill="#f8fafc"
                  fontSize="9"
                  fontWeight="700"
                  className="mono"
                >
                  {veh.callsign.split(' ')[0]}
                </text>
              </g>
            );
          })}
        </svg>

        {/* Simple, Crystal-Clear Map Legend */}
        <div
          style={{
            position: 'absolute',
            top: 10,
            left: 10,
            background: 'rgba(8, 15, 29, 0.9)',
            border: '1px solid var(--border-subtle)',
            borderRadius: 8,
            padding: '7px 11px',
            display: 'flex',
            gap: 12,
            flexWrap: 'wrap',
            fontSize: 11.5,
            color: 'var(--text-secondary)',
            backdropFilter: 'blur(6px)',
          }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <span style={{ width: 9, height: 9, borderRadius: 2, background: '#10b981' }} /> Supply Depot
          </span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <span style={{ width: 9, height: 9, borderRadius: 9, background: '#f43f5e' }} /> Hospital
          </span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <span style={{ width: 9, height: 9, borderRadius: 9, background: '#f59e0b' }} /> Relief Shelter
          </span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <span style={{ width: 14, height: 2.5, background: '#22d3ee' }} /> Truck Route
          </span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <span style={{ width: 14, height: 2.5, background: '#c084fc' }} /> Air Drone
          </span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <span style={{ width: 14, height: 2.5, background: '#f43f5e' }} /> Blocked Road
          </span>
        </div>

        {/* Road Hover Inspection HUD */}
        {hoveredEdge && (
          <div
            style={{
              position: 'absolute',
              bottom: 12,
              left: 12,
              background: 'rgba(7, 13, 25, 0.95)',
              border: '1px solid var(--border-strong)',
              borderRadius: 9,
              padding: '10px 13px',
              fontSize: 12,
              maxWidth: 330,
              boxShadow: '0 8px 24px rgba(0,0,0,0.5)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 7, marginBottom: 4 }}>
              {hoveredEdge.status === 'BLOCKED' ? (
                <ShieldAlert size={15} color="#f43f5e" />
              ) : hoveredEdge.status === 'DEGRADED' ? (
                <AlertTriangle size={15} color="#f59e0b" />
              ) : (
                <CloudRain size={15} color="#22d3ee" />
              )}
              <strong style={{ color: '#f8fafc' }}>{hoveredEdge.name}</strong>
              <span
                className="badge"
                style={{
                  background:
                    hoveredEdge.status === 'BLOCKED'
                      ? 'rgba(244,63,94,0.2)'
                      : hoveredEdge.status === 'DEGRADED'
                        ? 'rgba(245,158,11,0.2)'
                        : 'rgba(16,185,129,0.2)',
                  color:
                    hoveredEdge.status === 'BLOCKED'
                      ? '#fda4af'
                      : hoveredEdge.status === 'DEGRADED'
                        ? '#fde68a'
                        : '#6ee7b7',
                }}
              >
                {hoveredEdge.status}
              </span>
            </div>
            <div style={{ color: 'var(--text-secondary)', fontSize: 11.5 }}>
              Length: {hoveredEdge.distanceKm} km • Weather Risk:{' '}
              <strong>{Math.round(hoveredEdge.hazardRisk * 100)}%</strong> • Flood Risk:{' '}
              {Math.round(hoveredEdge.floodVulnerability * 100)}%
            </div>
            <div style={{ color: '#22d3ee', fontSize: 11, marginTop: 4, fontWeight: 500 }}>
              Click this road to {hoveredEdge.manualClosure ? 'reopen it' : 'block it and test AI rerouting'}
            </div>
          </div>
        )}

        {/* Selected Facility Inspector */}
        {selectedNodeId && nodeMap.get(selectedNodeId) && (
          <NodeQuickInspector
            node={nodeMap.get(selectedNodeId)!}
            onClose={() => onSelectNode(null)}
            onQuickDispatchNode={onQuickDispatchNode}
          />
        )}
      </div>
    </div>
  );
};

const NodeQuickInspector: React.FC<{
  node: MapNode;
  onClose: () => void;
  onQuickDispatchNode: (nodeId: string) => void;
}> = ({ node, onClose, onQuickDispatchNode }) => {
  const isRecipient = node.kind === 'hospital' || node.kind === 'shelter';

  return (
    <div
      style={{
        position: 'absolute',
        bottom: 12,
        right: 12,
        background: 'rgba(7, 13, 25, 0.96)',
        border: '1px solid var(--border-strong)',
        borderRadius: 10,
        padding: '11px 13px',
        width: 280,
        fontSize: 12,
        boxShadow: '0 8px 24px rgba(0,0,0,0.55)',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <strong style={{ color: '#f8fafc', fontSize: 13 }}>{node.name}</strong>
        <button
          type="button"
          onClick={onClose}
          aria-label={`Close ${node.name} inspector`}
          style={{
            background: 'none',
            border: 'none',
            color: 'var(--text-muted)',
            cursor: 'pointer',
            fontSize: 16,
            padding: '2px 6px',
          }}
        >
          ×
        </button>
      </div>
      <div style={{ color: 'var(--text-muted)', fontSize: 11, marginTop: 2 }}>
        {node.kind.toUpperCase()} • Elevation {node.elevationM}m
        {node.populationAffected ? ` • ${node.populationAffected.toLocaleString()} people` : ''}
      </div>

      {node.inventory && (
        <div
          style={{
            marginTop: 8,
            display: 'grid',
            gridTemplateColumns: '1fr auto',
            gap: '3px 10px',
            fontSize: 11.5,
            color: 'var(--text-secondary)',
          }}
        >
          <span>Medical Kits:</span>
          <span className="mono">{node.inventory.medical_kits}</span>
          <span>Potable Water:</span>
          <span className="mono">{node.inventory.potable_water}</span>
          <span>Food Rations:</span>
          <span className="mono">{node.inventory.food_rations}</span>
          <span>Generators:</span>
          <span className="mono">{node.inventory.generators}</span>
          <span>Shelter Kits:</span>
          <span className="mono">{node.inventory.shelter_kits}</span>
        </div>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 9 }}>
        {isRecipient && (
          <button
            type="button"
            className="btn btn-primary"
            style={{ justifyContent: 'center', fontSize: 11.5 }}
            onClick={() => onQuickDispatchNode(node.id)}
          >
            <PlusCircle size={13} />
            Send Emergency Supplies Here
          </button>
        )}
        <a
          href={buildGoogleMapsNodeUrl(node)}
          target="_blank"
          rel="noopener noreferrer"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 5,
            fontSize: 11,
            color: '#22d3ee',
            textDecoration: 'none',
          }}
        >
          <ExternalLink size={12} />
          View Location in Google Maps
        </a>
      </div>
    </div>
  );
};
