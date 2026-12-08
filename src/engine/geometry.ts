import type { MapNode, RoadEdge } from '../shared/types.ts';

export interface Point2D {
  x: number;
  y: number;
}

export function euclideanDistance(a: Point2D, b: Point2D): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/**
 * Shortest distance from point P to line segment AB.
 */
export function pointToSegmentDistance(p: Point2D, a: Point2D, b: Point2D): number {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const lenSq = abx * abx + aby * aby;
  if (lenSq === 0) return euclideanDistance(p, a);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * abx + (p.y - a.y) * aby) / lenSq));
  return Math.hypot(p.x - (a.x + t * abx), p.y - (a.y + t * aby));
}

/**
 * Builds the full ordered polyline for a road edge between `fromNode` and `toNode`.
 */
export function getEdgePolyline(
  edge: RoadEdge,
  nodeMap: ReadonlyMap<string, MapNode>,
  reverse = false
): Point2D[] {
  const fromNode = nodeMap.get(edge.from);
  const toNode = nodeMap.get(edge.to);
  if (!fromNode || !toNode) return [];

  const points: Point2D[] = [
    { x: fromNode.coords.x, y: fromNode.coords.y },
    ...(edge.waypoints ?? []),
    { x: toNode.coords.x, y: toNode.coords.y },
  ];

  return reverse ? points.reverse() : points;
}

/**
 * Minimum distance from a hazard center to any segment of a road edge's polyline
 * without intermediate array allocations.
 */
export function pointToEdgeDistance(
  p: Point2D,
  edge: RoadEdge,
  nodeMap: ReadonlyMap<string, MapNode>
): number {
  const fromNode = nodeMap.get(edge.from);
  const toNode = nodeMap.get(edge.to);
  if (!fromNode || !toNode) return Infinity;

  const waypoints = edge.waypoints;
  if (!waypoints || waypoints.length === 0) {
    return pointToSegmentDistance(p, fromNode.coords, toNode.coords);
  }

  let prev: Point2D = fromNode.coords;
  let minDist = Infinity;
  for (let i = 0; i < waypoints.length; i++) {
    const d = pointToSegmentDistance(p, prev, waypoints[i]);
    if (d < minDist) minDist = d;
    prev = waypoints[i];
  }
  const lastDist = pointToSegmentDistance(p, prev, toNode.coords);
  return lastDist < minDist ? lastDist : minDist;
}

/**
 * Shortest distance from point P to a polyline (represented by segment endpoints),
 * or specifically to segment AB (used for aerial corridor cyclone intersection checks).
 */
export function interpolatePolyline(pts: Point2D[], t: number): Point2D {
  if (pts.length === 0) return { x: 0, y: 0 };
  if (pts.length === 1 || t <= 0) return pts[0];
  if (t >= 1) return pts[pts.length - 1];

  let totalLen = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    totalLen += euclideanDistance(pts[i], pts[i + 1]);
  }
  if (totalLen === 0) return pts[0];

  const targetDist = t * totalLen;
  let accum = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const segLen = euclideanDistance(pts[i], pts[i + 1]);
    if (accum + segLen >= targetDist && segLen > 0) {
      const localT = (targetDist - accum) / segLen;
      return {
        x: pts[i].x + (pts[i + 1].x - pts[i].x) * localT,
        y: pts[i].y + (pts[i + 1].y - pts[i].y) * localT,
      };
    }
    accum += segLen;
  }
  return pts[pts.length - 1];
}
