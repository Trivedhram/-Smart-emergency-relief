import type {
  AgentId,
  AgentMessage,
  AgentStatus,
  MapNode,
  MessageIntent,
  OrderPriority,
  ReliefOrder,
  RoadEdge,
  RoadStatus,
  SupplyType,
  Vehicle,
  WeatherHazard,
} from '../shared/types.ts';
import { SUPPLY_LABELS } from '../shared/constants.ts';
import {
  euclideanDistance,
  getEdgePolyline,
  interpolatePolyline,
  pointToEdgeDistance,
} from './geometry.ts';
import {
  computeEffectiveEdgeSpeedKmh,
  computeSafeRoute,
  type GraphIndex,
  type PathResult,
} from './pathfinder.ts';

export interface AgentContext {
  tick: number;
  simTimeIso: string;
  nodes: MapNode[];
  edges: RoadEdge[];
  hazards: WeatherHazard[];
  vehicles: Vehicle[];
  orders: ReliefOrder[];
  agents: Map<AgentId, AgentStatus>;
  nodeMap: Map<string, MapNode>;
  edgeMap: Map<string, RoadEdge>;
  orderMap: Map<string, ReliefOrder>;
  graphIndex: GraphIndex;
  emitMessage: (msg: Omit<AgentMessage, 'id' | 'tick' | 'timestamp'>) => void;
  incrementReroutes: () => void;
}

const PRIORITY_WEIGHT: Record<OrderPriority, number> = {
  CRITICAL: 3,
  HIGH: 2,
  MEDIUM: 1,
};

function setAgentActivity(
  ctx: AgentContext,
  id: AgentId,
  state: AgentStatus['state'],
  currentTask: string,
  decisionsDelta = 0
): void {
  const ag = ctx.agents.get(id);
  if (!ag) return;
  ag.state = state;
  ag.currentTask = currentTask;
  ag.lastActionTick = ctx.tick;
  ag.decisionsMade += decisionsDelta;
}

function broadcastAgentMessage(
  ctx: AgentContext,
  from: AgentId,
  to: AgentId | 'BROADCAST',
  intent: MessageIntent,
  priority: AgentMessage['priority'],
  summary: string,
  details: Record<string, unknown>
): void {
  const ag = ctx.agents.get(from);
  if (ag) ag.messagesSent += 1;
  ctx.emitMessage({ from, to, intent, priority, summary, details });
}

/**
 * 1. Weather & Hazard Sentinel Agent
 * Advects dynamic weather hazards, recomputes edge flood/storm risk,
 * transitions road status (OPEN / DEGRADED / BLOCKED), and alerts the swarm.
 */
export function runWeatherSentinelAgent(ctx: AgentContext): void {
  // Advect dynamic hazards and retire expired ones
  for (let i = ctx.hazards.length - 1; i >= 0; i--) {
    const h = ctx.hazards[i];
    h.x += h.vx;
    h.y += h.vy;
    h.ttlTicks -= 1;

    if (h.x < 70 || h.x > 930) h.vx *= -1;
    if (h.y < 70 || h.y > 580) h.vy *= -1;
    h.x = Math.max(60, Math.min(940, h.x));
    h.y = Math.max(60, Math.min(590, h.y));

    if (h.ttlTicks <= 0) {
      ctx.hazards.splice(i, 1);
    }
  }

  let newlyBlocked = 0;
  let newlyDegraded = 0;
  let clearedCount = 0;
  let activeAlerts = 0;

  for (const edge of ctx.edges) {
    const prevStatus: RoadStatus = edge.status;
    if (edge.manualClosure) {
      edge.hazardRisk = 1;
      edge.status = 'BLOCKED';
      activeAlerts += 1;
      continue;
    }

    let maxRisk = 0;
    let driverHazardName = '';

    for (const h of ctx.hazards) {
      const dist = pointToEdgeDistance({ x: h.x, y: h.y }, edge, ctx.nodeMap);
      const effectiveReach = h.radius * 1.35;
      if (dist < effectiveReach) {
        const proximityFactor = 1 - dist / effectiveReach;
        const vulnBoost = 0.55 + edge.floodVulnerability * 0.75;
        const risk = Math.min(1, proximityFactor * h.intensity * vulnBoost);
        if (risk > maxRisk) {
          maxRisk = risk;
          driverHazardName = h.name;
        }
      }
    }

    edge.hazardRisk = Math.round(maxRisk * 100) / 100;

    if (edge.hazardRisk >= 0.72) {
      edge.status = 'BLOCKED';
    } else if (edge.hazardRisk >= 0.34) {
      edge.status = 'DEGRADED';
    } else {
      edge.status = 'OPEN';
    }

    if (edge.status !== 'OPEN') {
      activeAlerts += 1;
    }

    if (prevStatus !== edge.status) {
      if (edge.status === 'BLOCKED') {
        newlyBlocked += 1;
        broadcastAgentMessage(
          ctx,
          'weather-sentinel',
          'route-pathfinder',
          'HAZARD_ALERT',
          'CRITICAL',
          `Corridor ${edge.name} BLOCKED (risk ${(edge.hazardRisk * 100).toFixed(0)}%) by ${driverHazardName || 'severe weather'}.`,
          { edgeId: edge.id, status: edge.status, risk: edge.hazardRisk }
        );
      } else if (edge.status === 'DEGRADED' && prevStatus === 'OPEN') {
        newlyDegraded += 1;
        broadcastAgentMessage(
          ctx,
          'weather-sentinel',
          'fleet-monitor',
          'HAZARD_ALERT',
          'WARN',
          `${edge.name} degraded to caution state (risk ${(edge.hazardRisk * 100).toFixed(0)}%).`,
          { edgeId: edge.id, status: edge.status, risk: edge.hazardRisk }
        );
      } else if (edge.status === 'OPEN' && prevStatus !== 'OPEN') {
        clearedCount += 1;
        broadcastAgentMessage(
          ctx,
          'weather-sentinel',
          'BROADCAST',
          'HAZARD_ALERT',
          'INFO',
          `${edge.name} cleared and reopened for normal logistics transit.`,
          { edgeId: edge.id, status: 'OPEN' }
        );
      }
    }
  }

  setAgentActivity(
    ctx,
    'weather-sentinel',
    newlyBlocked > 0 ? 'ALERTING' : 'MONITORING',
    `Tracking ${ctx.hazards.length} weather cells; ${activeAlerts} road corridors impacted.`,
    newlyBlocked + newlyDegraded + clearedCount
  );
}

/**
 * 2. Supplier & Inventory Scout Agent
 * Identifies available regional supplies, replenishes depots slowly over time,
 * and emits low-stock alerts when critical reserves drop.
 */
export interface SupplierCandidate {
  node: MapNode;
  availableQty: number;
  adequacyScore: number; // 0..1
}

export function findBestSuppliersForOrder(
  order: ReliefOrder,
  nodes: MapNode[]
): SupplierCandidate[] {
  const candidates: SupplierCandidate[] = [];
  for (const node of nodes) {
    if (!node.operational || !node.inventory) continue;
    if (node.kind !== 'depot' && node.kind !== 'hub') continue;
    const avail = node.inventory[order.supplyType] ?? 0;
    if (avail <= 0) continue;

    const ratio = Math.min(1, avail / Math.max(1, order.quantity));
    const reserveBonus = avail >= order.quantity * 1.4 ? 0.2 : 0;
    candidates.push({
      node,
      availableQty: avail,
      adequacyScore: Math.min(1, ratio + reserveBonus),
    });
  }
  return candidates.sort((a, b) => b.adequacyScore - a.adequacyScore);
}

export function runInventoryScoutAgent(ctx: AgentContext): void {
  let warnings = 0;
  let totalDepots = 0;
  const doReplenish = ctx.tick > 0 && ctx.tick % 12 === 0;
  const doStockAudit = ctx.tick % 15 === 0;

  for (const node of ctx.nodes) {
    if (node.kind !== 'depot' || !node.operational) continue;
    totalDepots += 1;
    if (!node.inventory || !node.maxCapacity) continue;

    for (const supply of Object.keys(node.inventory) as SupplyType[]) {
      const cap = node.maxCapacity[supply];
      if (doReplenish && node.inventory[supply] < cap) {
        const restock = supply === 'generators' ? 2 : 12;
        node.inventory[supply] = Math.min(cap, node.inventory[supply] + restock);
      }

      const cur = node.inventory[supply];
      if (doStockAudit && cap > 0 && cur / cap < 0.18) {
        warnings += 1;
        broadcastAgentMessage(
          ctx,
          'inventory-scout',
          'logistics-coordinator',
          'STOCK_WARNING',
          'WARN',
          `${node.name} low on ${SUPPLY_LABELS[supply]} (${cur}/${cap} units remaining).`,
          { depotId: node.id, supplyType: supply, remaining: cur, capacity: cap }
        );
      }
    }
  }

  setAgentActivity(
    ctx,
    'inventory-scout',
    warnings > 0 ? 'ALERTING' : 'MONITORING',
    `Auditing ${totalDepots} regional depots across 5 essential supply categories.`,
    warnings
  );
}

/**
 * Checks whether any active ground vehicle has a blocked corridor ahead and
 * flags it for immediate rerouting. Shared between periodic telemetry and
 * synchronous operator actions (road closures / hazard injections).
 */
export function flagVehiclesWithBlockedRoutes(ctx: AgentContext): number {
  let rerouteSignals = 0;
  for (const veh of ctx.vehicles) {
    if (veh.status !== 'EN_ROUTE' || veh.airCapable || veh.routeEdgeIds.length <= veh.routeProgressIndex) {
      continue;
    }
    let blockedAhead = false;
    for (let i = veh.routeProgressIndex; i < veh.routeEdgeIds.length; i++) {
      const e = ctx.edgeMap.get(veh.routeEdgeIds[i]);
      if (!e || e.status === 'BLOCKED' || e.manualClosure) {
        blockedAhead = true;
        break;
      }
    }
    if (blockedAhead) {
      veh.status = 'REROUTING';
      const order = veh.assignedOrderId ? ctx.orderMap.get(veh.assignedOrderId) : undefined;
      if (order && order.status !== 'DELIVERED') {
        order.status = 'REROUTING';
        order.updatedTick = ctx.tick;
      }
      rerouteSignals += 1;
      broadcastAgentMessage(
        ctx,
        'fleet-monitor',
        'route-pathfinder',
        'REROUTE_ORDER',
        'CRITICAL',
        `${veh.callsign} encountered blocked corridor ahead; requesting immediate safe detour.`,
        { vehicleId: veh.id, orderId: veh.assignedOrderId }
      );
    }
  }
  return rerouteSignals;
}

/**
 * 3. Fleet Telemetry & GPS Monitor Agent
 * Moves active vehicles along road/air polylines, detects route hazards ahead,
 * flags reroutes, and completes deliveries on arrival.
 */
export function runFleetMonitorAgent(ctx: AgentContext): void {
  const { orderMap } = ctx;

  const rerouteSignals = flagVehiclesWithBlockedRoutes(ctx);
  let activeVehicles = 0;

  for (const veh of ctx.vehicles) {
    if (veh.status === 'DISABLED') continue;

    if (veh.status === 'IDLE') {
      if (veh.fuelPct < 100) {
        const currentNode = veh.currentNodeId ? ctx.nodeMap.get(veh.currentNodeId) : undefined;
        const refuelRate =
          currentNode && (currentNode.kind === 'depot' || currentNode.kind === 'hub') ? 8 : 3;
        veh.fuelPct = Math.min(100, Math.round((veh.fuelPct + refuelRate) * 10) / 10);
      }
      continue;
    }

    activeVehicles += 1;
    veh.lastUpdatedTick = ctx.tick;

    if (veh.status === 'REROUTING') {
      continue;
    }

    if (veh.routeProgressIndex >= veh.routeEdgeIds.length) {
      finalizeVehicleArrival(ctx, veh, orderMap);
      continue;
    }

    const currEdgeId = veh.routeEdgeIds[veh.routeProgressIndex];
    const fromNodeId = veh.routeNodeIds[veh.routeProgressIndex];
    const toNodeId = veh.routeNodeIds[veh.routeProgressIndex + 1];
    const fromNode = ctx.nodeMap.get(fromNodeId);
    const toNode = ctx.nodeMap.get(toNodeId);

    if (!fromNode || !toNode) {
      veh.status = 'IDLE';
      continue;
    }

    let edgeDistKm = Math.max(8, Math.round(euclideanDistance(fromNode.coords, toNode.coords) * 0.11));
    let effectiveSpeedKmh = veh.speedKmh;

    if (!currEdgeId.startsWith('AIR:')) {
      const edge = ctx.edgeMap.get(currEdgeId);
      if (edge) {
        edgeDistKm = edge.distanceKm;
        effectiveSpeedKmh = computeEffectiveEdgeSpeedKmh(edge, veh);
      }
    }

    const kmThisTick = 2.4 * (effectiveSpeedKmh / 60);
    const deltaProgress = kmThisTick / Math.max(1, edgeDistKm);
    veh.segmentProgress += deltaProgress;
    veh.distanceTraveledKm = Math.round((veh.distanceTraveledKm + kmThisTick) * 10) / 10;

    const prevFuel = veh.fuelPct;
    veh.fuelPct = Math.max(5, Math.round((veh.fuelPct - 0.35) * 10) / 10);
    if (prevFuel >= 20 && veh.fuelPct < 20) {
      broadcastAgentMessage(
        ctx,
        'fleet-monitor',
        'logistics-coordinator',
        'TELEMETRY_ANOMALY',
        'WARN',
        `${veh.callsign} fuel reserve dropped below 20% (${veh.fuelPct}%).`,
        { vehicleId: veh.id, fuelPct: veh.fuelPct }
      );
    }

    while (veh.segmentProgress >= 1 && veh.routeProgressIndex < veh.routeEdgeIds.length) {
      veh.segmentProgress -= 1;
      veh.routeProgressIndex += 1;
      veh.currentNodeId = veh.routeNodeIds[veh.routeProgressIndex] ?? null;

      if (veh.routeProgressIndex >= veh.routeEdgeIds.length) {
        finalizeVehicleArrival(ctx, veh, orderMap);
        break;
      }
    }

    if (veh.status === 'EN_ROUTE') {
      const nextEdgeId = veh.routeEdgeIds[veh.routeProgressIndex];
      const fId = veh.routeNodeIds[veh.routeProgressIndex];
      const tId = veh.routeNodeIds[veh.routeProgressIndex + 1];
      const fNode = ctx.nodeMap.get(fId);
      const tNode = ctx.nodeMap.get(tId);
      if (fNode && tNode) {
        let nextPts = [
          { x: fNode.coords.x, y: fNode.coords.y },
          { x: tNode.coords.x, y: tNode.coords.y },
        ];
        if (nextEdgeId && !nextEdgeId.startsWith('AIR:')) {
          const e = ctx.edgeMap.get(nextEdgeId);
          if (e) nextPts = getEdgePolyline(e, ctx.nodeMap, e.from !== fId);
        }
        veh.position = interpolatePolyline(nextPts, Math.max(0, Math.min(1, veh.segmentProgress)));
      }
      if (veh.assignedOrderId) {
        const ord = orderMap.get(veh.assignedOrderId);
        if (ord) {
          const remainingLegs = Math.max(0, veh.routeEdgeIds.length - veh.routeProgressIndex);
          ord.etaTicks = Math.max(1, remainingLegs * 2);
          ord.updatedTick = ctx.tick;
        }
      }
    }
  }

  setAgentActivity(
    ctx,
    'fleet-monitor',
    rerouteSignals > 0 ? 'ALERTING' : 'MONITORING',
    `Tracking ${ctx.vehicles.length} vehicles (${activeVehicles} active in transit).`,
    rerouteSignals
  );
}

function finalizeVehicleArrival(
  ctx: AgentContext,
  veh: Vehicle,
  orderMap: Map<string, ReliefOrder>
): void {
  const destId = veh.routeNodeIds[veh.routeNodeIds.length - 1] ?? veh.currentNodeId;
  const destNode = destId ? ctx.nodeMap.get(destId) : undefined;
  if (destNode) {
    veh.currentNodeId = destNode.id;
    veh.position = { x: destNode.coords.x, y: destNode.coords.y };
  }

  if (veh.assignedOrderId) {
    const order = orderMap.get(veh.assignedOrderId);
    if (order && order.status !== 'DELIVERED') {
      order.status = 'DELIVERED';
      order.etaTicks = 0;
      order.updatedTick = ctx.tick;

      if (destNode?.inventory) {
        destNode.inventory[order.supplyType] =
          (destNode.inventory[order.supplyType] ?? 0) + order.quantity;
      }

      veh.totalDeliveries += 1;
      broadcastAgentMessage(
        ctx,
        'fleet-monitor',
        'logistics-coordinator',
        'DISPATCH_CONSENSUS',
        'INFO',
        `${veh.callsign} completed delivery of ${order.quantity} ${SUPPLY_LABELS[order.supplyType]} to ${order.targetNodeName}.`,
        { orderId: order.id, vehicleId: veh.id, targetNodeId: order.targetNodeId }
      );
    }
  }

  veh.assignedOrderId = null;
  veh.cargo = {};
  veh.routeNodeIds = [];
  veh.routeEdgeIds = [];
  veh.routeProgressIndex = 0;
  veh.segmentProgress = 0;
  veh.status = 'IDLE';
}

function allocateUniqueSplitId(baseOrderId: string, existingOrders: ReliefOrder[]): string {
  const rootId = baseOrderId.replace(/-P\d+$/, '');
  let part = 2;
  while (existingOrders.some((o) => o.id === `${rootId}-P${part}`)) {
    part += 1;
  }
  return `${rootId}-P${part}`;
}

function rerouteCompromisedVehicles(
  ctx: AgentContext,
  orderMap: Map<string, ReliefOrder>,
  routeMemo: Map<string, PathResult>
): { decisions: number; queries: number } {
  let decisions = 0;
  let queries = 0;

  for (const veh of ctx.vehicles) {
    if (veh.status !== 'REROUTING' || !veh.assignedOrderId) continue;
    const order = orderMap.get(veh.assignedOrderId);
    if (!order) {
      veh.status = 'IDLE';
      continue;
    }

    const resumeNodeId =
      veh.routeNodeIds[veh.routeProgressIndex] ?? veh.currentNodeId ?? veh.homeDepotId;

    const memoKey = `${resumeNodeId}|${order.targetNodeId}|${veh.allTerrainCapable}|${veh.airCapable}|${veh.speedKmh}`;
    let newRoute = routeMemo.get(memoKey);
    if (!newRoute) {
      newRoute = computeSafeRoute(
        resumeNodeId,
        order.targetNodeId,
        ctx.nodes,
        ctx.edges,
        veh,
        ctx.graphIndex,
        ctx.hazards
      );
      routeMemo.set(memoKey, newRoute);
      queries += 1;
    }

    if (newRoute.reachable) {
      veh.routeNodeIds = newRoute.nodeIds;
      veh.routeEdgeIds = newRoute.edgeIds;
      veh.routeProgressIndex = 0;
      veh.segmentProgress = 0;
      veh.currentNodeId = resumeNodeId;
      const resumeNode = ctx.nodeMap.get(resumeNodeId);
      if (resumeNode) {
        veh.position = { x: resumeNode.coords.x, y: resumeNode.coords.y };
      }
      veh.status = 'EN_ROUTE';

      order.status = 'IN_TRANSIT';
      order.routeSafetyScore = newRoute.safetyScore;
      order.estimatedDistanceKm = newRoute.totalDistanceKm;
      order.etaTicks = newRoute.estimatedTicks;
      order.rerouteCount += 1;
      order.updatedTick = ctx.tick;
      order.rationale = `Autonomous reroute #${order.rerouteCount} via ${newRoute.nodeIds.length}-node detour (safety ${newRoute.safetyScore}%).`;

      ctx.incrementReroutes();
      decisions += 1;

      broadcastAgentMessage(
        ctx,
        'route-pathfinder',
        'logistics-coordinator',
        'ROUTE_COMPUTED',
        'WARN',
        `Computed safe detour for ${veh.callsign} -> ${order.targetNodeName} (${newRoute.totalDistanceKm} km, safety ${newRoute.safetyScore}%).`,
        {
          orderId: order.id,
          vehicleId: veh.id,
          path: newRoute.nodeIds,
          safetyScore: newRoute.safetyScore,
        }
      );
    } else {
      const idleDrone = ctx.vehicles.find(
        (v) => v.airCapable && v.status === 'IDLE' && v.id !== veh.id
      );
      if (idleDrone && order.quantity <= idleDrone.maxPayloadUnits * 2) {
        // Return unshipped cargo back to assigned supplier before reassigning
        if (order.assignedSupplierId) {
          const sup = ctx.nodeMap.get(order.assignedSupplierId);
          const cargoQty = veh.cargo[order.supplyType] ?? 0;
          if (sup?.inventory && cargoQty > 0) {
            const cap = sup.maxCapacity?.[order.supplyType] ?? Infinity;
            sup.inventory[order.supplyType] = Math.min(
              cap,
              (sup.inventory[order.supplyType] ?? 0) + cargoQty
            );
          }
        }
        veh.status = 'IDLE';
        veh.cargo = {};
        veh.assignedOrderId = null;
        veh.routeNodeIds = [];
        veh.routeEdgeIds = [];
        order.status = 'PENDING';
        order.assignedSupplierId = null;
        order.assignedSupplierName = null;
        order.assignedVehicleId = null;
        order.assignedVehicleCallsign = null;
        order.rationale = 'Ground corridors severed; escalating to air-cargo drone dispatch.';
      } else {
        order.status = 'BLOCKED_WAIT';
        order.rationale = 'All ground corridors temporarily flooded/blocked; holding safe position.';
      }
    }
  }

  return { decisions, queries };
}

function dispatchPendingOrders(
  ctx: AgentContext,
  routeMemo: Map<string, PathResult>
): { decisions: number; queries: number } {
  let decisions = 0;
  let queries = 0;

  const pendingOrders = ctx.orders
    .filter((o) => o.status === 'PENDING' || o.status === 'BLOCKED_WAIT')
    .sort((a, b) => {
      const pDiff = PRIORITY_WEIGHT[b.priority] - PRIORITY_WEIGHT[a.priority];
      return pDiff !== 0 ? pDiff : a.createdTick - b.createdTick;
    });

  const getCachedRoute = (fromId: string, toId: string, veh: Vehicle): PathResult => {
    const key = `${fromId}|${toId}|${veh.allTerrainCapable}|${veh.airCapable}|${veh.speedKmh}`;
    let res = routeMemo.get(key);
    if (!res) {
      res = computeSafeRoute(
        fromId,
        toId,
        ctx.nodes,
        ctx.edges,
        veh,
        ctx.graphIndex,
        ctx.hazards
      );
      routeMemo.set(key, res);
      queries += 1;
    }
    return res;
  };

  for (const order of pendingOrders) {
    const idleVehicles = ctx.vehicles.filter((v) => v.status === 'IDLE');
    if (idleVehicles.length === 0) break;

    const suppliers = findBestSuppliersForOrder(order, ctx.nodes);
    if (suppliers.length === 0) {
      if (order.status !== 'BLOCKED_WAIT') {
        order.status = 'BLOCKED_WAIT';
        order.rationale = `No regional depot currently holds ${SUPPLY_LABELS[order.supplyType]}; awaiting replenishment.`;
        broadcastAgentMessage(
          ctx,
          'inventory-scout',
          'logistics-coordinator',
          'STOCK_WARNING',
          'CRITICAL',
          `Order ${order.id} (${order.targetNodeName}) stalled: regional stock exhausted for ${SUPPLY_LABELS[order.supplyType]}.`,
          { orderId: order.id, supplyType: order.supplyType }
        );
      }
      continue;
    }

    let best: {
      supplier: SupplierCandidate;
      vehicle: Vehicle;
      leg1: PathResult;
      leg2: PathResult;
      dispatchQty: number;
      score: number;
    } | null = null;

    for (const sup of suppliers.slice(0, 3)) {
      for (const veh of idleVehicles) {
        const startNodeId = veh.currentNodeId ?? veh.homeDepotId;
        const leg1 = getCachedRoute(startNodeId, sup.node.id, veh);
        if (!leg1.reachable) continue;

        const leg2 = getCachedRoute(sup.node.id, order.targetNodeId, veh);
        if (!leg2.reachable) continue;

        const totalTicks = leg1.estimatedTicks + leg2.estimatedTicks;
        const totalDistKm = Math.max(1, leg1.totalDistanceKm) + Math.max(1, leg2.totalDistanceKm);
        const avgSafety =
          leg1.totalDistanceKm + leg2.totalDistanceKm > 0
            ? (leg1.safetyScore * Math.max(1, leg1.totalDistanceKm) +
                leg2.safetyScore * Math.max(1, leg2.totalDistanceKm)) /
              totalDistKm
            : leg2.safetyScore;

        const dispatchQty = Math.min(order.quantity, sup.availableQty, veh.maxPayloadUnits);
        const coverageRatio = dispatchQty / Math.max(1, order.quantity);
        const droneBonus =
          veh.airCapable && leg2.usesAirCorridor && order.quantity <= veh.maxPayloadUnits ? 8 : 0;
        const fuelPenalty = veh.fuelPct < 25 ? -12 : 0;

        const score =
          coverageRatio * 65 +
          (avgSafety / 100) * 35 +
          sup.adequacyScore * 15 -
          totalTicks * 1.1 +
          droneBonus +
          fuelPenalty;

        if (!best || score > best.score) {
          best = { supplier: sup, vehicle: veh, leg1, leg2, dispatchQty, score };
        }
      }
    }

    if (!best) {
      if (order.status !== 'BLOCKED_WAIT') {
        order.status = 'BLOCKED_WAIT';
        order.rationale =
          'No safe ground or air vehicle corridor available around active hazards.';
      }
      continue;
    }

    const supInv = best.supplier.node.inventory!;
    const shippedQty = best.dispatchQty;
    supInv[order.supplyType] = Math.max(0, supInv[order.supplyType] - shippedQty);

    if (shippedQty < order.quantity) {
      const remainderQty = order.quantity - shippedQty;
      const splitId = allocateUniqueSplitId(order.id, ctx.orders);
      ctx.orders.push({
        ...order,
        id: splitId,
        quantity: remainderQty,
        status: 'PENDING',
        createdTick: ctx.tick,
        updatedTick: ctx.tick,
        assignedSupplierId: null,
        assignedSupplierName: null,
        assignedVehicleId: null,
        assignedVehicleCallsign: null,
        rationale: `Auto-split remainder (${remainderQty} units) queued for parallel swarm dispatch.`,
      });
      order.quantity = shippedQty;
    }

    const combinedNodes =
      best.leg1.nodeIds.length > 1
        ? [...best.leg1.nodeIds, ...best.leg2.nodeIds.slice(1)]
        : [...best.leg2.nodeIds];
    const combinedEdges = [...best.leg1.edgeIds, ...best.leg2.edgeIds];
    const totalDist =
      Math.round((best.leg1.totalDistanceKm + best.leg2.totalDistanceKm) * 10) / 10;
    const totalTicks = best.leg1.estimatedTicks + best.leg2.estimatedTicks;
    const combinedSafety = Math.round(
      best.leg1.edgeIds.length > 0
        ? (best.leg1.safetyScore + best.leg2.safetyScore) / 2
        : best.leg2.safetyScore
    );

    best.vehicle.status = 'EN_ROUTE';
    best.vehicle.assignedOrderId = order.id;
    best.vehicle.routeNodeIds = combinedNodes;
    best.vehicle.routeEdgeIds = combinedEdges;
    best.vehicle.routeProgressIndex = 0;
    best.vehicle.segmentProgress = 0;
    best.vehicle.cargo = { [order.supplyType]: shippedQty };

    order.status = 'IN_TRANSIT';
    order.assignedSupplierId = best.supplier.node.id;
    order.assignedSupplierName = best.supplier.node.name;
    order.assignedVehicleId = best.vehicle.id;
    order.assignedVehicleCallsign = best.vehicle.callsign;
    order.routeSafetyScore = combinedSafety;
    order.estimatedDistanceKm = totalDist;
    order.etaTicks = totalTicks;
    order.updatedTick = ctx.tick;
    order.rationale = `Swarm consensus: ${best.supplier.node.name} -> ${best.vehicle.callsign} (${totalDist} km, safety ${combinedSafety}%${best.leg2.usesAirCorridor ? ', aerial corridor' : ''}).`;

    decisions += 1;

    broadcastAgentMessage(
      ctx,
      'inventory-scout',
      'logistics-coordinator',
      'SUPPLY_PROPOSAL',
      'INFO',
      `Allocated ${shippedQty} ${SUPPLY_LABELS[order.supplyType]} from ${best.supplier.node.name} for ${order.targetNodeName}.`,
      { orderId: order.id, supplierId: best.supplier.node.id, quantity: shippedQty }
    );

    broadcastAgentMessage(
      ctx,
      'logistics-coordinator',
      'BROADCAST',
      'DISPATCH_CONSENSUS',
      order.priority === 'CRITICAL' ? 'WARN' : 'INFO',
      `Dispatched ${best.vehicle.callsign} on ${order.id} -> ${order.targetNodeName} (ETA ${totalTicks} ticks, safety ${combinedSafety}%).`,
      {
        orderId: order.id,
        vehicleId: best.vehicle.id,
        supplierId: best.supplier.node.id,
        safetyScore: combinedSafety,
      }
    );
  }

  return { decisions, queries };
}

/**
 * 4 & 5. Route Pathfinder + Swarm Logistics Coordinator Agents
 */
export function runLogisticsCoordinatorAgent(ctx: AgentContext): void {
  const { orderMap } = ctx;
  const routeMemo = new Map<string, PathResult>();

  const rerouteRes = rerouteCompromisedVehicles(ctx, orderMap, routeMemo);
  const dispatchRes = dispatchPendingOrders(ctx, routeMemo);

  const totalQueries = rerouteRes.queries + dispatchRes.queries;
  const totalDecisions = rerouteRes.decisions + dispatchRes.decisions;

  setAgentActivity(
    ctx,
    'route-pathfinder',
    totalQueries > 0 ? 'ANALYZING' : 'MONITORING',
    `Evaluated ${totalQueries} risk-weighted A* corridor queries this cycle.`,
    totalQueries > 0 ? 1 : 0
  );

  let inTransitCount = 0;
  for (const o of ctx.orders) {
    if (o.status === 'IN_TRANSIT') inTransitCount += 1;
  }

  setAgentActivity(
    ctx,
    'logistics-coordinator',
    totalDecisions > 0 ? 'COORDINATING' : 'MONITORING',
    totalDecisions > 0
      ? `Executed ${totalDecisions} autonomous dispatch/reroute consensus actions.`
      : `Supervising ${inTransitCount} active relief deliveries.`,
    totalDecisions
  );
}
