import type { MapNode, RoadEdge, Vehicle } from '../shared/types.ts';
import { euclideanDistance } from './geometry.ts';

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

interface AdjacencyEntry {
  neighborId: string;
  edge: RoadEdge;
}

const KM_PER_TICK_AT_60KMH = 2.4; // 1 tick ~ 2.4 minutes simulated time

export function computeSafeRoute(
  startNodeId: string,
  goalNodeId: string,
  nodes: MapNode[],
  edges: RoadEdge[],
  vehicle: Pick<Vehicle, 'speedKmh' | 'allTerrainCapable' | 'airCapable'>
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

  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const startNode = nodeMap.get(startNodeId);
  const goalNode = nodeMap.get(goalNodeId);

  if (!startNode || !goalNode) {
    return {
      reachable: false,
      nodeIds: [],
      edgeIds: [],
      totalDistanceKm: Infinity,
      estimatedTicks: Infinity,
      safetyScore: 0,
      avgRisk: 1,
      usesAirCorridor: false,
    };
  }

  // Air-capable drones can fly a direct corridor over flooded/blocked infrastructure
  if (vehicle.airCapable) {
    const pixelDist = euclideanDistance(startNode.coords, goalNode.coords);
    const airKm = Math.max(8, Math.round(pixelDist * 0.11));
    const speedFactor = vehicle.speedKmh / 60;
    const ticks = Math.max(2, Math.ceil(airKm / (KM_PER_TICK_AT_60KMH * speedFactor)));
    return {
      reachable: true,
      nodeIds: [startNodeId, goalNodeId],
      edgeIds: [`AIR:${startNodeId}->${goalNodeId}`],
      totalDistanceKm: airKm,
      estimatedTicks: ticks,
      safetyScore: 94,
      avgRisk: 0.06,
      usesAirCorridor: true,
    };
  }

  // Build undirected adjacency list
  const adj = new Map<string, AdjacencyEntry[]>();
  for (const n of nodes) adj.set(n.id, []);
  for (const e of edges) {
    if (e.status === 'BLOCKED' || e.manualClosure) continue;
    adj.get(e.from)?.push({ neighborId: e.to, edge: e });
    adj.get(e.to)?.push({ neighborId: e.from, edge: e });
  }

  // Risk-weighted A* search
  const gScore = new Map<string, number>([[startNodeId, 0]]);
  const fScore = new Map<string, number>([
    [startNodeId, euclideanDistance(startNode.coords, goalNode.coords) * 0.09],
  ]);
  const cameFromNode = new Map<string, string>();
  const cameFromEdge = new Map<string, RoadEdge>();
  const openSet = new Set<string>([startNodeId]);
  const closedSet = new Set<string>();

  while (openSet.size > 0) {
    let current = '';
    let bestF = Infinity;
    for (const id of openSet) {
      const f = fScore.get(id) ?? Infinity;
      if (f < bestF) {
        bestF = f;
        current = id;
      }
    }

    if (current === goalNodeId) {
      // Reconstruct path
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

        const weatherPenalty =
          edge.status === 'DEGRADED'
            ? vehicle.allTerrainCapable
              ? 0.85
              : 0.58
            : 1.0 - edge.hazardRisk * 0.25;
        const effectiveSpeed = Math.max(
          18,
          Math.min(vehicle.speedKmh, edge.baseSpeedKmh) * weatherPenalty
        );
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

    openSet.delete(current);
    closedSet.add(current);

    for (const { neighborId, edge } of adj.get(current) ?? []) {
      if (closedSet.has(neighborId)) continue;

      // Cost combines distance, hazard risk penalty, and road degradation penalty
      const riskMultiplier = vehicle.allTerrainCapable
        ? 1 + edge.hazardRisk * 1.4
        : 1 + edge.hazardRisk * 3.8;
      const statusPenalty =
        edge.status === 'DEGRADED' ? (vehicle.allTerrainCapable ? 1.2 : 1.85) : 1.0;

      const edgeCost = edge.distanceKm * riskMultiplier * statusPenalty;
      const tentativeG = (gScore.get(current) ?? Infinity) + edgeCost;

      if (tentativeG < (gScore.get(neighborId) ?? Infinity)) {
        cameFromNode.set(neighborId, current);
        cameFromEdge.set(neighborId, edge);
        gScore.set(neighborId, tentativeG);

        const nCoords = nodeMap.get(neighborId)!.coords;
        const heuristic = euclideanDistance(nCoords, goalNode.coords) * 0.09;
        fScore.set(neighborId, tentativeG + heuristic);
        openSet.add(neighborId);
      }
    }
  }

  return {
    reachable: false,
    nodeIds: [],
    edgeIds: [],
    totalDistanceKm: Infinity,
    estimatedTicks: Infinity,
    safetyScore: 0,
    avgRisk: 1,
    usesAirCorridor: false,
  };
}
