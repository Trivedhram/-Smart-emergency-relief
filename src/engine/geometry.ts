import type { MapNode, RoadEdge } from '../shared/types.ts';

export interface Point2D {
  x: number;
  y: number;
}

export function euclideanDistance(a: Point2D, b: Point2D): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return Math.hypot(dx, dy);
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
  const proj = { x: a.x + t * abx, y: a.y + t * aby };
  return euclideanDistance(p, proj);
}

/**
 * Builds the full ordered polyline for a road edge between `fromNode` and `toNode`.
 */
export function getEdgePolyline(
  edge: RoadEdge,
  nodeMap: Map<string, MapNode>,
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
 * Minimum distance from a hazard center to any segment of a road edge's polyline.
 */
export function pointToEdgeDistance(
  p: Point2D,
  edge: RoadEdge,
  nodeMap: Map<string, MapNode>
): number {
  const pts = getEdgePolyline(edge, nodeMap, false);
  if (pts.length < 2) return Infinity;
  let minDist = Infinity;
  for (let i = 0; i < pts.length - 1; i++) {
    const d = pointToSegmentDistance(p, pts[i], pts[i + 1]);
    if (d < minDist) minDist = d;
  }
  return minDist;
}

/**
 * Interpolates a 2D position along a polyline for normalized progress t in [0, 1].
 */
export function interpolatePolyline(pts: Point2D[], t: number): Point2D {
  if (pts.length === 0) return { x: 0, y: 0 };
  if (pts.length === 1 || t <= 0) return pts[0];
  if (t >= 1) return pts[pts.length - 1];

  const segLengths: number[] = [];
  let totalLen = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const len = euclideanDistance(pts[i], pts[i + 1]);
    segLengths.push(len);
    totalLen += len;
  }
  if (totalLen === 0) return pts[0];

  const targetDist = t * totalLen;
  let accum = 0;
  for (let i = 0; i < segLengths.length; i++) {
    const segLen = segLengths[i];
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
