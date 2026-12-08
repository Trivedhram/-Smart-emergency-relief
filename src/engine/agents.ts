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
import {
  euclideanDistance,
  getEdgePolyline,
  interpolatePolyline,
  pointToEdgeDistance,
} from './geometry.ts';
import { computeSafeRoute } from './pathfinder.ts';

export interface AgentContext {
  tick: number;
  simTimeIso: string;
  nodes: MapNode[];
  edges: RoadEdge[];
  hazards: WeatherHazard[];
  vehicles: Vehicle[];
  orders: ReliefOrder[];
  agents: Map<AgentId, AgentStatus>;
  emitMessage: (msg: Omit<AgentMessage, 'id' | 'tick' | 'timestamp'>) => void;
  incrementReroutes: () => void;
}

const PRIORITY_WEIGHT: Record<OrderPriority, number> = {
  CRITICAL: 3,
  HIGH: 2,
  MEDIUM: 1,
};

const SUPPLY_LABELS: Record<SupplyType, string> = {
  medical_kits: 'Medical Kits',
  potable_water: 'Potable Water',
  food_rations: 'Food Rations',
  generators: 'Generators',
  shelter_kits: 'Shelter Kits',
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
export function runWeatherSentinelAgent(ctx: AgentContext): Set<string> {
  const compromisedEdgeIds = new Set<string>();
  const nodeMap = new Map(ctx.nodes.map((n) => [n.id, n]));

  // Advect dynamic hazards and retire expired ones
  for (let i = ctx.hazards.length - 1; i >= 0; i--) {
    const h = ctx.hazards[i];
    h.x += h.vx;
    h.y += h.vy;
    h.ttlTicks -= 1;

    // Keep hazards inside map bounds with soft bounce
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

  for (const edge of ctx.edges) {
    const prevStatus: RoadStatus = edge.status;
    if (edge.manualClosure) {
      edge.hazardRisk = 1;
      edge.status = 'BLOCKED';
      compromisedEdgeIds.add(edge.id);
      continue;
    }

    let maxRisk = 0;
    let driverHazardName = '';

    for (const h of ctx.hazards) {
      const dist = pointToEdgeDistance({ x: h.x, y: h.y }, edge, nodeMap);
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
      compromisedEdgeIds.add(edge.id);
    } else if (edge.hazardRisk >= 0.34) {
      edge.status = 'DEGRADED';
    } else {
      edge.status = 'OPEN';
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

  const activeAlerts = ctx.edges.filter((e) => e.status !== 'OPEN').length;
  setAgentActivity(
    ctx,
    'weather-sentinel',
    newlyBlocked > 0 ? 'ALERTING' : 'MONITORING',
    `Tracking ${ctx.hazards.length} weather cells; ${activeAlerts} road corridors impacted.`,
    newlyBlocked + newlyDegraded + clearedCount
  );

  return compromisedEdgeIds;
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

    // Prefer depots that can fulfill the entire order with safety margin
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

  // Periodic trickle replenishment at major regional depots (every 12 ticks)
  if (ctx.tick > 0 && ctx.tick % 12 === 0) {
    for (const node of ctx.nodes) {
      if (node.kind !== 'depot' || !node.inventory || !node.maxCapacity) continue;
      for (const supply of Object.keys(node.inventory) as SupplyType[]) {
        const maxCap = node.maxCapacity[supply];
        const current = node.inventory[supply];
        if (current < maxCap) {
          const restock = supply === 'generators' ? 2 : 12;
          node.inventory[supply] = Math.min(maxCap, current + restock);
        }
      }
    }
  }

  // Emit periodic stock warning if any depot drops under 18% of capacity
  if (ctx.tick % 15 === 0) {
    for (const node of ctx.nodes) {
      if (node.kind !== 'depot' || !node.inventory || !node.maxCapacity) continue;
      for (const supply of Object.keys(node.inventory) as SupplyType[]) {
        const cap = node.maxCapacity[supply];
        const cur = node.inventory[supply];
        if (cap > 0 && cur / cap < 0.18) {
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
  }

  const totalDepots = ctx.nodes.filter((n) => n.kind === 'depot' && n.operational).length;
  setAgentActivity(
    ctx,
    'inventory-scout',
    warnings > 0 ? 'ALERTING' : 'MONITORING',
    `Auditing ${totalDepots} regional depots across 5 essential supply categories.`,
    warnings
  );
}

/**
 * 3. Fleet Telemetry & GPS Monitor Agent
 * Moves active vehicles along road/air polylines, detects route hazards ahead,
 * flags reroutes, and completes deliveries on arrival.
 */
export function runFleetMonitorAgent(ctx: AgentContext): void {
  const nodeMap = new Map(ctx.nodes.map((n) => [n.id, n]));
  const edgeMap = new Map(ctx.edges.map((e) => [e.id, e]));
  const orderMap = new Map(ctx.orders.map((o) => [o.id, o]));

  let activeVehicles = 0;
  let rerouteSignals = 0;

  for (const veh of ctx.vehicles) {
    if (veh.status === 'DISABLED') continue;

    // Gentle refuel when idle at a depot or hub
    if (veh.status === 'IDLE') {
      if (veh.fuelPct < 100) {
        veh.fuelPct = Math.min(100, veh.fuelPct + 4);
      }
      continue;
    }

    activeVehicles += 1;
    veh.lastUpdatedTick = ctx.tick;

    // Verify remaining edges for ground vehicles before advancing
    if (!veh.airCapable && veh.routeEdgeIds.length > veh.routeProgressIndex) {
      const remainingEdges = veh.routeEdgeIds.slice(veh.routeProgressIndex);
      const blockedAhead = remainingEdges.some((eid) => {
        const e = edgeMap.get(eid);
        return !e || e.status === 'BLOCKED' || e.manualClosure;
      });

      if (blockedAhead) {
        veh.status = 'REROUTING';
        const order = veh.assignedOrderId ? orderMap.get(veh.assignedOrderId) : undefined;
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
        continue;
      }
    }

    // Advance along current edge segment
    if (veh.routeProgressIndex >= veh.routeEdgeIds.length) {
      // Arrived at destination!
      finalizeVehicleArrival(ctx, veh, nodeMap, orderMap);
      continue;
    }

    const currEdgeId = veh.routeEdgeIds[veh.routeProgressIndex];
    const fromNodeId = veh.routeNodeIds[veh.routeProgressIndex];
    const toNodeId = veh.routeNodeIds[veh.routeProgressIndex + 1];
    const fromNode = nodeMap.get(fromNodeId);
    const toNode = nodeMap.get(toNodeId);

    if (!fromNode || !toNode) {
      veh.status = 'IDLE';
      continue;
    }

    let edgeDistKm = Math.max(8, Math.round(euclideanDistance(fromNode.coords, toNode.coords) * 0.11));
    let effectiveSpeedKmh = veh.speedKmh;

    if (!currEdgeId.startsWith('AIR:')) {
      const edge = edgeMap.get(currEdgeId);
      if (edge) {
        edgeDistKm = edge.distanceKm;

        const weatherMultiplier =
          edge.status === 'DEGRADED'
            ? veh.allTerrainCapable
              ? 0.85
              : 0.58
            : 1.0 - edge.hazardRisk * 0.22;
        effectiveSpeedKmh = Math.max(
          20,
          Math.min(veh.speedKmh, edge.baseSpeedKmh) * weatherMultiplier
        );
      }
    }

    const kmThisTick = 2.4 * (effectiveSpeedKmh / 60);
    const deltaProgress = kmThisTick / Math.max(1, edgeDistKm);
    veh.segmentProgress += deltaProgress;
    veh.distanceTraveledKm = Math.round((veh.distanceTraveledKm + kmThisTick) * 10) / 10;
    veh.fuelPct = Math.max(5, Math.round((veh.fuelPct - 0.35) * 10) / 10);

    while (veh.segmentProgress >= 1 && veh.routeProgressIndex < veh.routeEdgeIds.length) {
      veh.segmentProgress -= 1;
      veh.routeProgressIndex += 1;
      veh.currentNodeId = veh.routeNodeIds[veh.routeProgressIndex] ?? null;

      if (veh.routeProgressIndex >= veh.routeEdgeIds.length) {
        finalizeVehicleArrival(ctx, veh, nodeMap, orderMap);
        break;
      }
    }

    if (veh.status === 'EN_ROUTE' || veh.status === 'RETURNING') {
      const nextEdgeId = veh.routeEdgeIds[veh.routeProgressIndex];
      const fId = veh.routeNodeIds[veh.routeProgressIndex];
      const tId = veh.routeNodeIds[veh.routeProgressIndex + 1];
      const fNode = nodeMap.get(fId);
      const tNode = nodeMap.get(tId);
      if (fNode && tNode) {
        let nextPts = [
          { x: fNode.coords.x, y: fNode.coords.y },
          { x: tNode.coords.x, y: tNode.coords.y },
        ];
        if (nextEdgeId && !nextEdgeId.startsWith('AIR:')) {
          const e = edgeMap.get(nextEdgeId);
          if (e) nextPts = getEdgePolyline(e, nodeMap, e.from !== fId);
        }
        veh.position = interpolatePolyline(nextPts, Math.max(0, Math.min(1, veh.segmentProgress)));
      }
      // Update order ETA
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
  nodeMap: Map<string, MapNode>,
  orderMap: Map<string, ReliefOrder>
): void {
  const destId = veh.routeNodeIds[veh.routeNodeIds.length - 1] ?? veh.currentNodeId;
  const destNode = destId ? nodeMap.get(destId) : undefined;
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

      // Credit delivered inventory to shelter/hospital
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

/**
 * 4 & 5. Route Pathfinder + Swarm Logistics Coordinator Agents
 * Handles:
 *  a) Rerouting any vehicle whose corridor became blocked mid-transit.
 *  b) Triaging PENDING / BLOCKED_WAIT orders by priority & matching optimal
 *     (Supplier, Vehicle, SafeRoute) tuple via multi-agent consensus.
 */
export function runLogisticsCoordinatorAgent(ctx: AgentContext): void {
  const nodeMap = new Map(ctx.nodes.map((n) => [n.id, n]));
  const orderMap = new Map(ctx.orders.map((o) => [o.id, o]));

  let decisionsThisTick = 0;

  // Step A: Handle mid-transit reroutes flagged by Fleet Monitor
  for (const veh of ctx.vehicles) {
    if (veh.status !== 'REROUTING' || !veh.assignedOrderId) continue;
    const order = orderMap.get(veh.assignedOrderId);
    if (!order) {
      veh.status = 'IDLE';
      continue;
    }

    // Recompute from the node the vehicle just passed (or next reachable node)
    const resumeNodeId =
      veh.routeNodeIds[veh.routeProgressIndex] ?? veh.currentNodeId ?? veh.homeDepotId;

    const newRoute = computeSafeRoute(
      resumeNodeId,
      order.targetNodeId,
      ctx.nodes,
      ctx.edges,
      veh
    );

    if (newRoute.reachable) {
      veh.routeNodeIds = newRoute.nodeIds;
      veh.routeEdgeIds = newRoute.edgeIds;
      veh.routeProgressIndex = 0;
      veh.segmentProgress = 0;
      veh.currentNodeId = resumeNodeId;
      const resumeNode = nodeMap.get(resumeNodeId);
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
      decisionsThisTick += 1;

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
      // Check if an idle air-capable drone can take over or wait for corridor clearance
      const idleDrone = ctx.vehicles.find(
        (v) => v.airCapable && v.status === 'IDLE' && v.id !== veh.id
      );
      if (idleDrone && order.quantity <= idleDrone.maxPayloadUnits * 2) {
        // Release stalled ground vehicle and reassign to aerial drone
        veh.status = 'IDLE';
        veh.assignedOrderId = null;
        veh.routeNodeIds = [];
        veh.routeEdgeIds = [];
        order.status = 'PENDING';
        order.assignedVehicleId = null;
        order.assignedVehicleCallsign = null;
        order.rationale = 'Ground corridors severed; escalating to air-cargo drone dispatch.';
      } else {
        order.status = 'BLOCKED_WAIT';
        order.rationale = 'All ground corridors temporarily flooded/blocked; holding safe position.';
      }
    }
  }

  // Step B: Triage PENDING or BLOCKED_WAIT orders
  const pendingOrders = ctx.orders
    .filter((o) => o.status === 'PENDING' || o.status === 'BLOCKED_WAIT')
    .sort((a, b) => {
      const pDiff = PRIORITY_WEIGHT[b.priority] - PRIORITY_WEIGHT[a.priority];
      if (pDiff !== 0) return pDiff;
      return a.createdTick - b.createdTick;
    });

  let pathfinderComputations = 0;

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

    interface DispatchCandidate {
      supplier: SupplierCandidate;
      vehicle: Vehicle;
      leg1: ReturnType<typeof computeSafeRoute>;
      leg2: ReturnType<typeof computeSafeRoute>;
      dispatchQty: number;
      score: number;
    }

    let best: DispatchCandidate | null = null;

    for (const sup of suppliers.slice(0, 3)) {
      for (const veh of idleVehicles) {
        const startNodeId = veh.currentNodeId ?? veh.homeDepotId;
        const leg1 = computeSafeRoute(startNodeId, sup.node.id, ctx.nodes, ctx.edges, veh);
        pathfinderComputations += 1;
        if (!leg1.reachable) continue;

        const leg2 = computeSafeRoute(sup.node.id, order.targetNodeId, ctx.nodes, ctx.edges, veh);
        pathfinderComputations += 1;
        if (!leg2.reachable) continue;

        const totalTicks = leg1.estimatedTicks + leg2.estimatedTicks;
        const avgSafety =
          leg1.totalDistanceKm + leg2.totalDistanceKm > 0
            ? (leg1.safetyScore * Math.max(1, leg1.totalDistanceKm) +
                leg2.safetyScore * Math.max(1, leg2.totalDistanceKm)) /
              (Math.max(1, leg1.totalDistanceKm) + Math.max(1, leg2.totalDistanceKm))
            : leg2.safetyScore;

        const dispatchQty = Math.min(order.quantity, sup.availableQty, veh.maxPayloadUnits);
        const coverageRatio = dispatchQty / Math.max(1, order.quantity);

        // Multi-criteria consensus utility score: prioritize single-trip payload coverage & safety
        const droneBonus =
          veh.airCapable && leg2.usesAirCorridor && order.quantity <= veh.maxPayloadUnits ? 8 : 0;
        const score =
          coverageRatio * 65 +
          (avgSafety / 100) * 35 +
          sup.adequacyScore * 15 -
          totalTicks * 1.1 +
          droneBonus;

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

    // Reserve inventory & handle partial split if order quantity exceeds vehicle capacity
    const supInv = best.supplier.node.inventory!;
    const shippedQty = best.dispatchQty;
    supInv[order.supplyType] = Math.max(0, supInv[order.supplyType] - shippedQty);

    if (shippedQty < order.quantity) {
      // Spawn a follow-up remainder order automatically!
      const remainderQty = order.quantity - shippedQty;
      const splitId = `${order.id}-B`;
      const alreadyExists = ctx.orders.some((o) => o.id === splitId);
      if (!alreadyExists && remainderQty > 0) {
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
      }
      order.quantity = shippedQty;
    }

    // Concatenate leg1 + leg2 cleanly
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

    decisionsThisTick += 1;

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

  setAgentActivity(
    ctx,
    'route-pathfinder',
    pathfinderComputations > 0 ? 'ANALYZING' : 'MONITORING',
    `Evaluated ${pathfinderComputations} risk-weighted A* corridor queries this cycle.`,
    pathfinderComputations > 0 ? 1 : 0
  );

  setAgentActivity(
    ctx,
    'logistics-coordinator',
    decisionsThisTick > 0 ? 'COORDINATING' : 'MONITORING',
    decisionsThisTick > 0
      ? `Executed ${decisionsThisTick} autonomous dispatch/reroute consensus actions.`
      : `Supervising ${ctx.orders.filter((o) => o.status === 'IN_TRANSIT').length} active relief deliveries.`,
    decisionsThisTick
  );
}
