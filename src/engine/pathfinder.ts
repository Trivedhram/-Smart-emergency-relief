import type { MapNode, RoadEdge, Vehicle, WeatherHazard } from '../shared/types.ts';
import { euclideanDistance, pointToSegmentDistance } from './geometry.ts';

export interface PathResult {
  reachable: boolean;
  nodeIds: string[];
  edgeIds: string[];
  totalDistanceKm: number;
  estimatedTicks: number;
  safetyScore: number; // 0-100
  avgRisk: number; // 0-1
  usesAirCorridor: boolean;
}

export interface AdjacencyEntry {
  neighborId: string;
  edge: RoadEdge;
}

export interface GraphIndex {
  nodeMap: Map<string, MapNode>;
  adj: Map<string, AdjacencyEntry[]>;
}

const KM_PER_TICK_AT_60KMH = 2.4; // 1 tick ~ 2.4 minutes simulated time

const UNREACHABLE_RESULT: PathResult = {
  reachable: false,
  nodeIds: [],
  edgeIds: [],
  totalDistanceKm: Infinity,
  estimatedTicks: Infinity,
  safetyScore: 0,
  avgRisk: 1,
  usesAirCorridor: false,
};

/**
 * Computes weather-adjusted ground speed along an edge for a given vehicle.
 * Shared between A* ETA estimation and live Fleet Telemetry advancement.
 */
export function computeEffectiveEdgeSpeedKmh(
  edge: Pick<RoadEdge, 'status' | 'hazardRisk' | 'baseSpeedKmh'>,
  vehicle: Pick<Vehicle, 'speedKmh' | 'allTerrainCapable'>
): number {
  const weatherMultiplier =
    edge.status === 'DEGRADED'
      ? vehicle.allTerrainCapable
        ? 0.85
        : 0.58
      : 1.0 - edge.hazardRisk * 0.22;
  return Math.max(20, Math.min(vehicle.speedKmh, edge.baseSpeedKmh) * weatherMultiplier);
}

/**
 * Builds an undirected adjacency index across all road edges once per evaluation cycle.
 */
export function buildGraphIndex(nodes: MapNode[], edges: RoadEdge[]): GraphIndex {
  const nodeMap = new Map<string, MapNode>();
  const adj = new Map<string, AdjacencyEntry[]>();
  for (const n of nodes) {
    nodeMap.set(n.id, n);
    adj.set(n.id, []);
  }
  for (const e of edges) {
    adj.get(e.from)?.push({ neighborId: e.to, edge: e });
    adj.get(e.to)?.push({ neighborId: e.from, edge: e });
  }
  return { nodeMap, adj };
}

class MinHeap {
  private items: Array<{ id: string; f: number }> = [];

  get size(): number {
    return this.items.length;
  }

  push(id: string, f: number): void {
    this.items.push({ id, f });
    this.bubbleUp(this.items.length - 1);
  }

  pop(): { id: string; f: number } | undefined {
    if (this.items.length === 0) return undefined;
    const top = this.items[0];
    const last = this.items.pop()!;
    if (this.items.length > 0) {
      this.items[0] = last;
      this.sinkDown(0);
    }
    return top;
  }

  private bubbleUp(idx: number): void {
    const item = this.items[idx];
    while (idx > 0) {
      const parentIdx = (idx - 1) >> 1;
      const parent = this.items[parentIdx];
      if (item.f >= parent.f) break;
      this.items[idx] = parent;
      idx = parentIdx;
    }
    this.items[idx] = item;
  }

  private sinkDown(idx: number): void {
    const len = this.items.length;
    const item = this.items[idx];
    while (true) {
      const left = idx * 2 + 1;
      const right = left + 1;
      let smallest = idx;
      if (left < len && this.items[left].f < this.items[smallest].f) smallest = left;
      if (right < len && this.items[right].f < this.items[smallest].f) smallest = right;
      if (smallest === idx) break;
      this.items[idx] = this.items[smallest];
      idx = smallest;
    }
    this.items[idx] = item;
  }
}

export function computeSafeRoute(
  startNodeId: string,
  goalNodeId: string,
  nodes: MapNode[],
  edges: RoadEdge[],
  vehicle: Pick<Vehicle, 'speedKmh' | 'allTerrainCapable' | 'airCapable'>,
  graphIndex?: GraphIndex,
  hazards?: WeatherHazard[]
): PathResult {
  if (startNodeId === goalNodeId) {
    return {
      reachable: true,
      nodeIds: [startNodeId],
      edgeIds: [],
      totalDistanceKm: 0,
      estimatedTicks: 0,
      safetyScore: 100,
      avgRisk: 0,
      usesAirCorridor: false,
    };
  }

  const index = graphIndex ?? buildGraphIndex(nodes, edges);
  const { nodeMap, adj } = index;
  const startNode = nodeMap.get(startNodeId);
  const goalNode = nodeMap.get(goalNodeId);

  if (!startNode || !goalNode) {
    return UNREACHABLE_RESULT;
  }

  // Air-capable drones fly direct corridors over flooded/blocked roads;
  // only severe cyclone cells degrade aerial safety score.
  if (vehicle.airCapable) {
    const pixelDist = euclideanDistance(startNode.coords, goalNode.coords);
    const airKm = Math.max(8, Math.round(pixelDist * 0.11));
    let stormRisk = 0.06;
    if (hazards && hazards.length > 0) {
      for (const h of hazards) {
        if (h.type !== 'CYCLONE_CELL') continue;
        const d = pointToSegmentDistance({ x: h.x, y: h.y }, startNode.coords, goalNode.coords);
        if (d < h.radius) {
          const proximity = 1 - d / h.radius;
          stormRisk = Math.max(stormRisk, Math.min(0.55, proximity * h.intensity * 0.6));
        }
      }
    }
    const speedFactor = (vehicle.speedKmh * (1 - stormRisk * 0.25)) / 60;
    const ticks = Math.max(2, Math.ceil(airKm / (KM_PER_TICK_AT_60KMH * speedFactor)));
    return {
      reachable: true,
      nodeIds: [startNodeId, goalNodeId],
      edgeIds: [`AIR:${startNodeId}->${goalNodeId}`],
      totalDistanceKm: airKm,
      estimatedTicks: ticks,
      safetyScore: Math.max(40, Math.round((1 - stormRisk) * 100)),
      avgRisk: Math.round(stormRisk * 100) / 100,
      usesAirCorridor: true,
    };
  }

  // Risk-weighted A* search backed by binary min-heap
  const gScore = new Map<string, number>([[startNodeId, 0]]);
  const cameFromNode = new Map<string, string>();
  const cameFromEdge = new Map<string, RoadEdge>();
  const closedSet = new Set<string>();
  const openHeap = new MinHeap();
  openHeap.push(startNodeId, euclideanDistance(startNode.coords, goalNode.coords) * 0.09);

  while (openHeap.size > 0) {
    const popped = openHeap.pop()!;
    const current = popped.id;
    if (closedSet.has(current)) continue;

    if (current === goalNodeId) {
      const nodeIds: string[] = [current];
      const edgeIds: string[] = [];
      let totalDistanceKm = 0;
      let weightedRiskSum = 0;
      let totalTimeTicks = 0;

      let cursor = current;
      while (cameFromNode.has(cursor)) {
        const prev = cameFromNode.get(cursor)!;
        const edge = cameFromEdge.get(cursor)!;
        nodeIds.unshift(prev);
        edgeIds.unshift(edge.id);
        totalDistanceKm += edge.distanceKm;
        weightedRiskSum += edge.hazardRisk * edge.distanceKm;

        const effectiveSpeed = computeEffectiveEdgeSpeedKmh(edge, vehicle);
        totalTimeTicks += edge.distanceKm / (KM_PER_TICK_AT_60KMH * (effectiveSpeed / 60));
        cursor = prev;
      }

      const avgRisk = totalDistanceKm > 0 ? weightedRiskSum / totalDistanceKm : 0;
      const safetyScore = Math.max(5, Math.min(100, Math.round((1 - avgRisk) * 100)));

      return {
        reachable: true,
        nodeIds,
        edgeIds,
        totalDistanceKm: Math.round(totalDistanceKm * 10) / 10,
        estimatedTicks: Math.max(2, Math.ceil(totalTimeTicks)),
        safetyScore,
        avgRisk,
        usesAirCorridor: false,
      };
    }

    closedSet.add(current);
    const currentG = gScore.get(current) ?? Infinity;

    for (const { neighborId, edge } of adj.get(current) ?? []) {
      if (closedSet.has(neighborId)) continue;
      if (edge.status === 'BLOCKED' || edge.manualClosure) continue;

      const riskMultiplier = vehicle.allTerrainCapable
        ? 1 + edge.hazardRisk * 1.4
        : 1 + edge.hazardRisk * 3.8;
      const statusPenalty =
        edge.status === 'DEGRADED' ? (vehicle.allTerrainCapable ? 1.2 : 1.85) : 1.0;

      const edgeCost = edge.distanceKm * riskMultiplier * statusPenalty;
      const tentativeG = currentG + edgeCost;

      if (tentativeG < (gScore.get(neighborId) ?? Infinity)) {
        cameFromNode.set(neighborId, current);
        cameFromEdge.set(neighborId, edge);
        gScore.set(neighborId, tentativeG);

        const nCoords = nodeMap.get(neighborId)!.coords;
        const heuristic = euclideanDistance(nCoords, goalNode.coords) * 0.09;
        openHeap.push(neighborId, tentativeG + heuristic);
      }
    }
  }

  return UNREACHABLE_RESULT;
}
