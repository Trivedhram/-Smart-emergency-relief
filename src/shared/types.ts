export type SupplyType =
  | 'medical_kits'
  | 'potable_water'
  | 'food_rations'
  | 'generators'
  | 'shelter_kits';

export type NodeKind =
  | 'depot'
  | 'hospital'
  | 'shelter'
  | 'hub'
  | 'junction';

export type RoadType = 'highway' | 'arterial' | 'bridge' | 'mountain_pass';

export type RoadStatus = 'OPEN' | 'DEGRADED' | 'BLOCKED';

export type VehicleType = 'heavy_truck' | 'medevac_van' | 'all_terrain_4x4' | 'cargo_drone';

export type VehicleStatus =
  | 'IDLE'
  | 'LOADING'
  | 'EN_ROUTE'
  | 'REROUTING'
  | 'DELIVERING'
  | 'RETURNING'
  | 'DISABLED';

export type OrderPriority = 'CRITICAL' | 'HIGH' | 'MEDIUM';

export type OrderStatus =
  | 'PENDING'
  | 'NEGOTIATING'
  | 'DISPATCHED'
  | 'IN_TRANSIT'
  | 'REROUTING'
  | 'DELIVERED'
  | 'BLOCKED_WAIT';

export type HazardSeverity = 'ADVISORY' | 'SEVERE' | 'EXTREME';

export type HazardType = 'FLASH_FLOOD' | 'CYCLONE_CELL' | 'LANDSLIDE' | 'WILDFIRE_SMOKE';

export type AgentId =
  | 'weather-sentinel'
  | 'fleet-monitor'
  | 'inventory-scout'
  | 'route-pathfinder'
  | 'logistics-coordinator';

export type MessageIntent =
  | 'HAZARD_ALERT'
  | 'TELEMETRY_ANOMALY'
  | 'SUPPLY_PROPOSAL'
  | 'ROUTE_COMPUTED'
  | 'REROUTE_ORDER'
  | 'DISPATCH_CONSENSUS'
  | 'STOCK_WARNING'
  | 'SITREP_ACTION';

export type ScenarioId =
  | 'coastal_monsoon'
  | 'earthquake_bridge_failure'
  | 'cyclone_supply_shock';

export interface Coordinates {
  x: number; // 0 - 1000 logical map coordinate
  y: number; // 0 - 640 logical map coordinate
  lat: number;
  lon: number;
}

export type SupplyInventory = Record<SupplyType, number>;

export interface MapNode {
  id: string;
  name: string;
  kind: NodeKind;
  coords: Coordinates;
  elevationM: number;
  populationAffected?: number;
  inventory?: SupplyInventory;
  maxCapacity?: SupplyInventory;
  demandProfile?: Partial<SupplyInventory>;
  operational: boolean;
}

export interface RoadEdge {
  id: string;
  from: string;
  to: string;
  name: string;
  roadType: RoadType;
  distanceKm: number;
  baseSpeedKmh: number;
  floodVulnerability: number; // 0.0 (safe high ground) - 1.0 (low bridge/riverbed)
  status: RoadStatus;
  hazardRisk: number; // 0.0 - 1.0 dynamically computed by Weather Sentinel
  manualClosure: boolean;
  waypoints?: Array<{ x: number; y: number }>;
}

export interface WeatherHazard {
  id: string;
  name: string;
  type: HazardType;
  severity: HazardSeverity;
  x: number;
  y: number;
  radius: number;
  intensity: number; // 0.2 - 1.0
  vx: number;
  vy: number;
  ttlTicks: number;
}

export interface Vehicle {
  id: string;
  callsign: string;
  type: VehicleType;
  status: VehicleStatus;
  homeDepotId: string;
  currentNodeId: string | null;
  position: { x: number; y: number };
  speedKmh: number;
  maxPayloadUnits: number;
  fuelPct: number;
  allTerrainCapable: boolean;
  airCapable: boolean;
  assignedOrderId: string | null;
  routeNodeIds: string[];
  routeEdgeIds: string[];
  routeProgressIndex: number;
  segmentProgress: number; // 0..1 along current edge
  cargo: Partial<SupplyInventory>;
  totalDeliveries: number;
  distanceTraveledKm: number;
  lastUpdatedTick: number;
}

export interface ReliefOrder {
  id: string;
  targetNodeId: string;
  targetNodeName: string;
  supplyType: SupplyType;
  quantity: number;
  priority: OrderPriority;
  status: OrderStatus;
  createdTick: number;
  updatedTick: number;
  assignedSupplierId: string | null;
  assignedSupplierName: string | null;
  assignedVehicleId: string | null;
  assignedVehicleCallsign: string | null;
  routeSafetyScore: number; // 0 - 100
  estimatedDistanceKm: number;
  etaTicks: number;
  rerouteCount: number;
  rationale: string;
}

export interface AgentMessage {
  id: string;
  tick: number;
  timestamp: string;
  from: AgentId;
  to: AgentId | 'BROADCAST';
  intent: MessageIntent;
  priority: 'INFO' | 'WARN' | 'CRITICAL';
  summary: string;
  details: Record<string, unknown>;
}

export interface AgentStatus {
  id: AgentId;
  name: string;
  role: string;
  state: 'MONITORING' | 'ANALYZING' | 'COORDINATING' | 'ALERTING';
  lastActionTick: number;
  messagesSent: number;
  decisionsMade: number;
  currentTask: string;
}

export interface TelemetryPoint {
  tick: number;
  fulfillmentPct: number;
  avgSafetyScore: number;
  activeHazards: number;
  inTransitVehicles: number;
  blockedRoadsPct: number;
}

export interface SwarmMetrics {
  totalOrders: number;
  deliveredOrders: number;
  activeOrders: number;
  blockedWaitOrders: number;
  fulfillmentRatePct: number;
  avgRouteSafetyScore: number;
  autonomousReroutes: number;
  totalUnitsDelivered: number;
  activeFleetCount: number;
  blockedRoadsCount: number;
  degradedRoadsCount: number;
}

export interface SimulationState {
  tick: number;
  simTimeIso: string;
  scenarioId: ScenarioId;
  scenarioName: string;
  running: boolean;
  speedMultiplier: 1 | 2 | 5;
  nodes: MapNode[];
  edges: RoadEdge[];
  hazards: WeatherHazard[];
  vehicles: Vehicle[];
  orders: ReliefOrder[];
  agents: AgentStatus[];
  messages: AgentMessage[];
  metrics: SwarmMetrics;
  history: TelemetryPoint[];
  aiReasoningEnabled: boolean;
}

export interface CopilotResponse {
  answer: string;
  actionsTaken: string[];
  referencedEntities: string[];
  mode: 'deterministic-swarm' | 'gemini-hybrid';
}
