import type {
  AgentId,
  AgentMessage,
  AgentStatus,
  CopilotResponse,
  HazardSeverity,
  HazardType,
  MapNode,
  OrderPriority,
  ReliefOrder,
  RoadEdge,
  ScenarioId,
  SimulationState,
  SupplyType,
  SwarmMetrics,
  TelemetryPoint,
  Vehicle,
  WeatherHazard,
} from '../shared/types.ts';
import { SUPPLY_LABELS } from '../shared/constants.ts';
import {
  flagVehiclesWithBlockedRoutes,
  runFleetMonitorAgent,
  runInventoryScoutAgent,
  runLogisticsCoordinatorAgent,
  runWeatherSentinelAgent,
  type AgentContext,
} from './agents.ts';
import { buildGraphIndex, type GraphIndex } from './pathfinder.ts';
import { buildScenario } from './scenarios.ts';
import { getGeminiApiKey, queryGeminiTacticalBriefing } from './googleServices.ts';

const INITIAL_AGENTS: Array<Pick<AgentStatus, 'id' | 'name' | 'role'>> = [
  {
    id: 'weather-sentinel',
    name: 'Weather & Hazard Sentinel',
    role: 'Monitors storms, floods & road risk',
  },
  {
    id: 'fleet-monitor',
    name: 'Fleet Telemetry Monitor',
    role: 'Tracks GPS, speed, fuel & anomalies',
  },
  {
    id: 'inventory-scout',
    name: 'Supplier & Inventory Scout',
    role: 'Audits regional depots & reserves',
  },
  {
    id: 'route-pathfinder',
    name: 'Safe Route Pathfinder',
    role: 'Computes risk-weighted A* detours',
  },
  {
    id: 'logistics-coordinator',
    name: 'Swarm Logistics Coordinator',
    role: 'Runs triage, consensus & dispatch',
  },
];

export class SwarmSimulation {
  private tick = 0;
  private scenarioId: ScenarioId = 'coastal_monsoon';
  private scenarioName = 'Coastal Monsoon Flood';
  private running = true;
  private speedMultiplier: 1 | 2 | 5 = 1;
  private nodes: MapNode[] = [];
  private edges: RoadEdge[] = [];
  private hazards: WeatherHazard[] = [];
  private vehicles: Vehicle[] = [];
  private orders: ReliefOrder[] = [];
  private nodeMap = new Map<string, MapNode>();
  private edgeMap = new Map<string, RoadEdge>();
  private vehicleMap = new Map<string, Vehicle>();
  private graphIndex: GraphIndex = { nodeMap: new Map(), adj: new Map() };
  private agents = new Map<AgentId, AgentStatus>();
  private messages: AgentMessage[] = [];
  private history: TelemetryPoint[] = [];
  private autonomousReroutes = 0;
  private orderSeq = 500;
  private msgSeq = 1;
  private hazardSeq = 10;
  private baseTimeMs = Date.UTC(2026, 11, 8, 6, 0, 0);

  constructor(initialScenario: ScenarioId = 'coastal_monsoon') {
    this.loadScenario(initialScenario);
  }

  public loadScenario(scenarioId: ScenarioId): SimulationState {
    const template = buildScenario(scenarioId);
    this.tick = 0;
    this.scenarioId = template.id;
    this.scenarioName = template.name;
    this.nodes = template.nodes;
    this.edges = template.edges;
    this.hazards = template.hazards;
    this.vehicles = template.vehicles;
    this.orders = template.initialOrders;
    this.graphIndex = buildGraphIndex(this.nodes, this.edges);
    this.nodeMap = this.graphIndex.nodeMap;
    this.edgeMap = new Map(this.edges.map((e) => [e.id, e]));
    this.vehicleMap = new Map(this.vehicles.map((v) => [v.id, v]));
    this.messages = [];
    this.history = [];
    this.autonomousReroutes = 0;
    this.orderSeq = 500;
    this.msgSeq = 1;
    this.hazardSeq = 10;

    this.agents.clear();
    for (const def of INITIAL_AGENTS) {
      this.agents.set(def.id, {
        ...def,
        state: 'MONITORING',
        lastActionTick: 0,
        messagesSent: 0,
        decisionsMade: 0,
        currentTask: 'Initialized and scanning operational theater.',
      });
    }

    this.emitMessage({
      from: 'logistics-coordinator',
      to: 'BROADCAST',
      intent: 'SITREP_ACTION',
      priority: 'INFO',
      summary: `Swarm initialized on scenario "${template.name}". All 5 specialized agents online.`,
      details: { scenarioId: template.id },
    });

    this.advanceTick();
    return this.getState();
  }

  private advanceTick(): SwarmMetrics {
    this.tick += 1;

    let activeOrdersCount = 0;
    for (const o of this.orders) {
      if (o.status !== 'DELIVERED') activeOrdersCount += 1;
    }

    if (this.tick > 1 && this.tick % 18 === 0 && activeOrdersCount < 8) {
      this.generateAutonomousEmergencyDemand(false);
    }

    if (this.tick > 5 && this.hazards.length === 0) {
      this.appendHazard({
        type: this.scenarioId === 'cyclone_supply_shock' ? 'CYCLONE_CELL' : 'FLASH_FLOOD',
        severity: 'SEVERE',
        x: 360 + ((this.tick * 73) % 340),
        y: 260 + ((this.tick * 41) % 190),
      });
    }

    const ctx = this.createAgentContext();
    runWeatherSentinelAgent(ctx);
    runInventoryScoutAgent(ctx);
    runFleetMonitorAgent(ctx);
    runLogisticsCoordinatorAgent(ctx);

    const metrics = this.computeMetrics();
    this.recordTelemetry(metrics);
    return metrics;
  }

  public step(): SimulationState {
    const metrics = this.advanceTick();
    return this.getState(metrics);
  }

  public setRunning(running: boolean): SimulationState {
    this.running = running;
    return this.getState();
  }

  public setSpeed(speed: 1 | 2 | 5): SimulationState {
    this.speedMultiplier = speed;
    return this.getState();
  }

  public isRunning(): boolean {
    return this.running;
  }

  public getSpeedMultiplier(): 1 | 2 | 5 {
    return this.speedMultiplier;
  }

  public getTick(): number {
    return this.tick;
  }

  public toggleEdgeClosure(edgeId: string): SimulationState {
    const edge = this.edgeMap.get(edgeId);
    if (!edge) return this.getState();

    edge.manualClosure = !edge.manualClosure;
    if (edge.manualClosure) {
      edge.status = 'BLOCKED';
      edge.hazardRisk = 1;
      this.emitMessage({
        from: 'weather-sentinel',
        to: 'route-pathfinder',
        intent: 'HAZARD_ALERT',
        priority: 'CRITICAL',
        summary: `Operator closed ${edge.name}; triggering immediate corridor check across active fleet.`,
        details: { edgeId: edge.id, manualClosure: true },
      });
    } else {
      edge.hazardRisk = 0;
      edge.status = 'OPEN';
      this.emitMessage({
        from: 'weather-sentinel',
        to: 'BROADCAST',
        intent: 'HAZARD_ALERT',
        priority: 'INFO',
        summary: `Operator reopened ${edge.name} for emergency traffic.`,
        details: { edgeId: edge.id, manualClosure: false },
      });
    }

    const metrics = this.runImmediateEvaluation();
    return this.getState(metrics);
  }

  private appendHazard(params: {
    x?: number;
    y?: number;
    type?: HazardType;
    severity?: HazardSeverity;
    name?: string;
  }): void {
    const type: HazardType = params.type ?? 'FLASH_FLOOD';
    const severity: HazardSeverity = params.severity ?? 'EXTREME';
    const x = Math.max(80, Math.min(920, params.x ?? 490));
    const y = Math.max(80, Math.min(560, params.y ?? 340));
    const id = `haz-inj-${++this.hazardSeq}`;

    const intensity = severity === 'EXTREME' ? 0.92 : severity === 'SEVERE' ? 0.74 : 0.52;
    const radius = severity === 'EXTREME' ? 112 : severity === 'SEVERE' ? 92 : 75;
    const name =
      params.name ??
      (type === 'FLASH_FLOOD'
        ? `Flash Flood Cell #${this.hazardSeq}`
        : type === 'CYCLONE_CELL'
          ? `Storm Vortex #${this.hazardSeq}`
          : type === 'LANDSLIDE'
            ? `Landslide Zone #${this.hazardSeq}`
            : `Smoke Plume #${this.hazardSeq}`);

    this.hazards.push({
      id,
      name,
      type,
      severity,
      x,
      y,
      radius,
      intensity,
      vx: type === 'LANDSLIDE' ? 0 : (Math.random() - 0.5) * 1.1,
      vy: type === 'LANDSLIDE' ? 0 : (Math.random() - 0.5) * 0.9,
      ttlTicks: 140,
    });

    this.emitMessage({
      from: 'weather-sentinel',
      to: 'BROADCAST',
      intent: 'HAZARD_ALERT',
      priority: severity === 'EXTREME' ? 'CRITICAL' : 'WARN',
      summary: `New ${severity} ${type.replace('_', ' ')} detected (${name}) near sector (${Math.round(x)}, ${Math.round(y)}).`,
      details: { hazardId: id, type, severity, x, y },
    });
  }

  public injectHazard(params: {
    x?: number;
    y?: number;
    type?: HazardType;
    severity?: HazardSeverity;
    name?: string;
  }): SimulationState {
    this.appendHazard(params);
    const metrics = this.runImmediateEvaluation();
    return this.getState(metrics);
  }

  public createReliefOrder(params: {
    targetNodeId: string;
    supplyType: SupplyType;
    quantity: number;
    priority: OrderPriority;
    rationale?: string;
  }): SimulationState {
    const target = this.nodeMap.get(params.targetNodeId);
    if (!target) return this.getState();

    this.pushOrder(target, params);
    const metrics = this.runImmediateEvaluation();
    return this.getState(metrics);
  }

  private pushOrder(
    target: MapNode,
    params: {
      supplyType: SupplyType;
      quantity: number;
      priority: OrderPriority;
      rationale?: string;
    }
  ): void {
    const id = `ORD-${++this.orderSeq}`;
    const qty = Math.max(5, Math.min(400, Math.round(params.quantity)));
    this.orders.unshift({
      id,
      targetNodeId: target.id,
      targetNodeName: target.name,
      supplyType: params.supplyType,
      quantity: qty,
      priority: params.priority,
      status: 'PENDING',
      createdTick: this.tick,
      updatedTick: this.tick,
      assignedSupplierId: null,
      assignedSupplierName: null,
      assignedVehicleId: null,
      assignedVehicleCallsign: null,
      routeSafetyScore: 0,
      estimatedDistanceKm: 0,
      etaTicks: 0,
      rerouteCount: 0,
      rationale:
        params.rationale ??
        `Operator SOS request: ${qty} units of ${SUPPLY_LABELS[params.supplyType]}.`,
    });

    this.emitMessage({
      from: 'logistics-coordinator',
      to: 'inventory-scout',
      intent: 'SITREP_ACTION',
      priority: params.priority === 'CRITICAL' ? 'CRITICAL' : 'WARN',
      summary: `New ${params.priority} SOS order ${id} logged for ${target.name} (${qty} ${SUPPLY_LABELS[params.supplyType]}).`,
      details: { orderId: id, targetNodeId: target.id, supplyType: params.supplyType, qty },
    });
  }

  public toggleVehicleFault(vehicleId: string): SimulationState {
    const veh = this.vehicleMap.get(vehicleId);
    if (!veh) return this.getState();

    if (veh.status === 'DISABLED') {
      veh.status = 'IDLE';
      veh.fuelPct = 95;
      this.emitMessage({
        from: 'fleet-monitor',
        to: 'logistics-coordinator',
        intent: 'TELEMETRY_ANOMALY',
        priority: 'INFO',
        summary: `${veh.callsign} repaired and returned to active swarm pool.`,
        details: { vehicleId: veh.id, status: 'IDLE' },
      });
    } else {
      const affectedOrderId = veh.assignedOrderId;
      veh.status = 'DISABLED';
      if (affectedOrderId) {
        const order = this.orders.find((o) => o.id === affectedOrderId);
        if (order && order.status !== 'DELIVERED') {
          if (order.assignedSupplierId) {
            const sup = this.nodeMap.get(order.assignedSupplierId);
            const cargoQty = veh.cargo[order.supplyType] ?? 0;
            if (sup?.inventory && cargoQty > 0) {
              const cap = sup.maxCapacity?.[order.supplyType] ?? Infinity;
              sup.inventory[order.supplyType] = Math.min(
                cap,
                (sup.inventory[order.supplyType] ?? 0) + cargoQty
              );
            }
          }
          order.status = 'PENDING';
          order.assignedSupplierId = null;
          order.assignedSupplierName = null;
          order.assignedVehicleId = null;
          order.assignedVehicleCallsign = null;
          order.rationale = `Re-queued after ${veh.callsign} mechanical breakdown.`;
        }
      }
      veh.cargo = {};
      veh.assignedOrderId = null;
      veh.routeNodeIds = [];
      veh.routeEdgeIds = [];
      veh.routeProgressIndex = 0;
      veh.segmentProgress = 0;

      this.emitMessage({
        from: 'fleet-monitor',
        to: 'logistics-coordinator',
        intent: 'TELEMETRY_ANOMALY',
        priority: 'CRITICAL',
        summary: `${veh.callsign} reported mechanical breakdown! Affected order returned to swarm triage.`,
        details: { vehicleId: veh.id, affectedOrderId },
      });
    }

    const metrics = this.runImmediateEvaluation();
    return this.getState(metrics);
  }

  public restockDepot(depotId: string): SimulationState {
    const depot = this.nodeMap.get(depotId);
    if (!depot || !depot.inventory || !depot.maxCapacity) return this.getState();

    for (const key of Object.keys(depot.maxCapacity) as SupplyType[]) {
      depot.inventory[key] = depot.maxCapacity[key];
    }

    this.emitMessage({
      from: 'inventory-scout',
      to: 'logistics-coordinator',
      intent: 'SUPPLY_PROPOSAL',
      priority: 'INFO',
      summary: `${depot.name} replenished to 100% emergency capacity across all supply lines.`,
      details: { depotId: depot.id },
    });

    const metrics = this.runImmediateEvaluation();
    return this.getState(metrics);
  }

  public hasNode(nodeId: string): boolean {
    return this.nodeMap.has(nodeId);
  }

  public hasEdge(edgeId: string): boolean {
    return this.edgeMap.has(edgeId);
  }

  public hasVehicle(vehicleId: string): boolean {
    return this.vehicleMap.has(vehicleId);
  }

  public hasDepot(depotId: string): boolean {
    const node = this.nodeMap.get(depotId);
    return Boolean(node?.inventory && node?.maxCapacity);
  }

  public forceReoptimize(): SimulationState {
    for (const veh of this.vehicles) {
      if (veh.status !== 'EN_ROUTE' || veh.airCapable || !veh.assignedOrderId) continue;
      for (let i = veh.routeProgressIndex; i < veh.routeEdgeIds.length; i++) {
        const edge = this.edgeMap.get(veh.routeEdgeIds[i]);
        if (edge && (edge.status !== 'OPEN' || edge.hazardRisk >= 0.35)) {
          veh.status = 'REROUTING';
          break;
        }
      }
    }

    this.emitMessage({
      from: 'logistics-coordinator',
      to: 'BROADCAST',
      intent: 'SITREP_ACTION',
      priority: 'INFO',
      summary: 'Operator triggered full swarm re-optimization sweep.',
      details: { tick: this.tick },
    });
    const metrics = this.runImmediateEvaluation();
    return this.getState(metrics);
  }

  public async queryCopilot(prompt: string): Promise<{
    reply: CopilotResponse;
    state: SimulationState;
  }> {
    const clean = prompt.trim();
    const lower = clean.toLowerCase();
    const actionsTaken: string[] = [];
    const referencedEntities: string[] = [];

    const wantsTrigger =
      lower.includes('inject') || lower.includes('simulate') || lower.includes('trigger');
    if (wantsTrigger) {
      if (lower.includes('flood')) {
        this.injectHazard({ type: 'FLASH_FLOOD', severity: 'EXTREME', x: 510, y: 380 });
        actionsTaken.push('Injected EXTREME Flash Flood near central river basin');
      } else if (lower.includes('storm') || lower.includes('cyclone')) {
        this.injectHazard({ type: 'CYCLONE_CELL', severity: 'EXTREME', x: 690, y: 310 });
        actionsTaken.push('Injected EXTREME Cyclone Cell over eastern sector');
      } else if (lower.includes('landslide')) {
        this.injectHazard({ type: 'LANDSLIDE', severity: 'SEVERE', x: 350, y: 390 });
        actionsTaken.push('Injected SEVERE Landslide near Cedar River Crossing');
      } else if (lower.includes('smoke') || lower.includes('wildfire')) {
        this.injectHazard({ type: 'WILDFIRE_SMOKE', severity: 'SEVERE', x: 240, y: 240 });
        actionsTaken.push('Injected SEVERE Wildfire Smoke Plume over northwest corridor');
      }
    }

    if (lower.includes('reoptimize') || lower.includes('re-optimize') || lower.includes('reroute all')) {
      this.forceReoptimize();
      actionsTaken.push('Executed full swarm re-optimization cycle');
    }

    if (lower.includes('restock') || lower.includes('replenish') || lower.includes('refill')) {
      for (const n of this.nodes) {
        if (n.kind === 'depot' && n.inventory && n.maxCapacity) {
          for (const key of Object.keys(n.maxCapacity) as SupplyType[]) {
            n.inventory[key] = n.maxCapacity[key];
          }
        }
      }
      this.runImmediateEvaluation();
      actionsTaken.push('Replenished all regional supply depots to full capacity');
    }

    const metrics = this.computeMetrics();
    const blockedEdges = this.edges.filter((e) => e.status === 'BLOCKED');
    const degradedEdges = this.edges.filter((e) => e.status === 'DEGRADED');
    const activeOrders = this.orders.filter((o) => o.status !== 'DELIVERED');
    const criticalOrders = activeOrders.filter((o) => o.priority === 'CRITICAL');

    for (const e of blockedEdges) referencedEntities.push(e.name);
    for (const o of criticalOrders.slice(0, 3)) referencedEntities.push(o.id);

    const lines = [
      `SITREP (Tick ${this.tick} | ${this.scenarioName}):`,
      `• Fulfillment: ${metrics.deliveredOrders}/${metrics.totalOrders} orders delivered (${metrics.fulfillmentRatePct}%), ${metrics.activeOrders} active, ${metrics.blockedWaitOrders} awaiting corridor/stock.`,
      `• Network Safety: ${blockedEdges.length} blocked corridors (${blockedEdges.map((e) => e.name).join(', ') || 'none'}), ${degradedEdges.length} degraded, avg route safety ${metrics.avgRouteSafetyScore}%.`,
      `• Fleet & Reroutes: ${metrics.activeFleetCount}/${this.vehicles.length} vehicles actively dispatched; ${metrics.autonomousReroutes} autonomous mid-transit reroutes completed.`,
      criticalOrders.length > 0
        ? `• Top Critical Orders: ${criticalOrders
            .slice(0, 3)
            .map(
              (o) =>
                `${o.id} (${o.targetNodeName}: ${o.quantity} ${SUPPLY_LABELS[o.supplyType]} via ${o.assignedVehicleCallsign ?? 'PENDING'})`
            )
            .join('; ')}.`
        : '• All CRITICAL priority relief orders have been delivered.',
    ];

    if (lower.includes('help') || lower.includes('command')) {
      lines.push(
        '• Commands: "Simulate flash flood", "Simulate cyclone", "Re-optimize routes", "Restock all depots", or ask about fleet/depots/roads.'
      );
    }

    const deterministicSummary = lines.join('\n');

    if (getGeminiApiKey()) {
      try {
        const geminiAnswer = await queryGeminiTacticalBriefing(clean, deterministicSummary);
        if (geminiAnswer) {
          return {
            reply: {
              answer: geminiAnswer,
              actionsTaken,
              referencedEntities,
              mode: 'gemini-hybrid',
            },
            state: this.getState(metrics),
          };
        }
      } catch {
        // Fall back seamlessly to deterministic swarm reasoning
      }
    }

    const answer =
      actionsTaken.length > 0
        ? `Executed: ${actionsTaken.join('; ')}.\n\n${deterministicSummary}`
        : deterministicSummary;

    return {
      reply: {
        answer,
        actionsTaken,
        referencedEntities,
        mode: 'deterministic-swarm',
      },
      state: this.getState(metrics),
    };
  }

  private createAgentContext(): AgentContext {
    return {
      tick: this.tick,
      simTimeIso: this.getSimTimeIso(),
      nodes: this.nodes,
      edges: this.edges,
      hazards: this.hazards,
      vehicles: this.vehicles,
      orders: this.orders,
      agents: this.agents,
      nodeMap: this.nodeMap,
      edgeMap: this.edgeMap,
      orderMap: new Map(this.orders.map((o) => [o.id, o])),
      graphIndex: this.graphIndex,
      emitMessage: (msg) => this.emitMessage(msg),
      incrementReroutes: () => {
        this.autonomousReroutes += 1;
      },
    };
  }

  private runImmediateEvaluation(): SwarmMetrics {
    const ctx = this.createAgentContext();
    runWeatherSentinelAgent(ctx);
    flagVehiclesWithBlockedRoutes(ctx);
    runLogisticsCoordinatorAgent(ctx);
    const metrics = this.computeMetrics();
    this.recordTelemetry(metrics);
    return metrics;
  }

  private generateAutonomousEmergencyDemand(evaluateImmediately = true): void {
    const targets = this.nodes.filter((n) => n.kind === 'hospital' || n.kind === 'shelter');
    if (targets.length === 0) return;

    const target = targets[(this.tick + this.orderSeq) % targets.length];
    const supplies: SupplyType[] = [
      'potable_water',
      'medical_kits',
      'food_rations',
      'shelter_kits',
      'generators',
    ];
    const supplyType = supplies[Math.floor(this.tick / 18 + this.orderSeq) % supplies.length];
    const qty = supplyType === 'generators' ? 10 : supplyType === 'medical_kits' ? 70 : 140;
    const priority: OrderPriority =
      target.kind === 'hospital' || supplyType === 'potable_water' ? 'CRITICAL' : 'HIGH';

    this.pushOrder(target, {
      supplyType,
      quantity: qty,
      priority,
      rationale: `Autonomous sensor telemetry detected rising ${SUPPLY_LABELS[supplyType].toLowerCase()} deficit at ${target.name}.`,
    });

    if (evaluateImmediately) {
      this.runImmediateEvaluation();
    }
  }

  private emitMessage(msg: Omit<AgentMessage, 'id' | 'tick' | 'timestamp'>): void {
    this.messages.unshift({
      id: `msg-${++this.msgSeq}`,
      tick: this.tick,
      timestamp: this.getSimTimeIso(),
      ...msg,
    });
    if (this.messages.length > 120) {
      this.messages.length = 120;
    }
  }

  private getSimTimeIso(): string {
    return new Date(this.baseTimeMs + this.tick * 3 * 60_000).toISOString();
  }

  private computeMetrics(): SwarmMetrics {
    const totalOrders = this.orders.length;
    let deliveredOrders = 0;
    let activeOrders = 0;
    let blockedWaitOrders = 0;
    let routedCount = 0;
    let safetySum = 0;
    let totalUnitsDelivered = 0;

    for (const o of this.orders) {
      if (o.status === 'DELIVERED') {
        deliveredOrders += 1;
        totalUnitsDelivered += o.quantity;
      } else {
        activeOrders += 1;
        if (o.status === 'BLOCKED_WAIT') blockedWaitOrders += 1;
      }
      if (o.routeSafetyScore > 0) {
        routedCount += 1;
        safetySum += o.routeSafetyScore;
      }
    }

    let activeFleetCount = 0;
    for (const v of this.vehicles) {
      if (v.status !== 'IDLE' && v.status !== 'DISABLED') activeFleetCount += 1;
    }

    let blockedRoadsCount = 0;
    let degradedRoadsCount = 0;
    for (const e of this.edges) {
      if (e.status === 'BLOCKED') blockedRoadsCount += 1;
      else if (e.status === 'DEGRADED') degradedRoadsCount += 1;
    }

    return {
      totalOrders,
      deliveredOrders,
      activeOrders,
      blockedWaitOrders,
      fulfillmentRatePct:
        totalOrders > 0 ? Math.round((deliveredOrders / totalOrders) * 100) : 100,
      avgRouteSafetyScore: routedCount > 0 ? Math.round(safetySum / routedCount) : 100,
      autonomousReroutes: this.autonomousReroutes,
      totalUnitsDelivered,
      activeFleetCount,
      blockedRoadsCount,
      degradedRoadsCount,
    };
  }

  private recordTelemetry(metrics: SwarmMetrics): void {
    const blockedPct =
      this.edges.length > 0
        ? Math.round((metrics.blockedRoadsCount / this.edges.length) * 100)
        : 0;

    this.history.push({
      tick: this.tick,
      fulfillmentPct: metrics.fulfillmentRatePct,
      avgSafetyScore: metrics.avgRouteSafetyScore,
      blockedRoadsPct: blockedPct,
    });
    if (this.history.length > 50) {
      this.history.shift();
    }
  }

  public getState(precomputedMetrics?: SwarmMetrics): SimulationState {
    return {
      tick: this.tick,
      simTimeIso: this.getSimTimeIso(),
      scenarioId: this.scenarioId,
      scenarioName: this.scenarioName,
      running: this.running,
      speedMultiplier: this.speedMultiplier,
      nodes: this.nodes.map((n) => ({
        ...n,
        coords: { ...n.coords },
        ...(n.inventory ? { inventory: { ...n.inventory } } : {}),
        ...(n.maxCapacity ? { maxCapacity: { ...n.maxCapacity } } : {}),
      })),
      edges: this.edges.map((e) => ({
        ...e,
        ...(e.waypoints ? { waypoints: e.waypoints.map((w) => ({ ...w })) } : {}),
      })),
      hazards: this.hazards.map((h) => ({ ...h })),
      vehicles: this.vehicles.map((v) => ({
        ...v,
        position: { ...v.position },
        routeNodeIds: [...v.routeNodeIds],
        routeEdgeIds: [...v.routeEdgeIds],
        cargo: { ...v.cargo },
      })),
      orders: this.orders.map((o) => ({ ...o })),
      agents: Array.from(this.agents.values(), (a) => ({ ...a })),
      messages: [...this.messages],
      metrics: precomputedMetrics ?? this.computeMetrics(),
      history: [...this.history],
      aiReasoningEnabled: Boolean(getGeminiApiKey()),
    };
  }
}
