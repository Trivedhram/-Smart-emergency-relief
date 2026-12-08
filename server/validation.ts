import type {
  HazardSeverity,
  HazardType,
  OrderPriority,
  ScenarioId,
  SupplyType,
} from '../src/shared/types.ts';

const VALID_SCENARIOS = new Set<ScenarioId>([
  'coastal_monsoon',
  'earthquake_bridge_failure',
  'cyclone_supply_shock',
]);

const VALID_SUPPLIES = new Set<SupplyType>([
  'medical_kits',
  'potable_water',
  'food_rations',
  'generators',
  'shelter_kits',
]);

const VALID_PRIORITIES = new Set<OrderPriority>(['CRITICAL', 'HIGH', 'MEDIUM']);

const VALID_HAZARD_TYPES = new Set<HazardType>([
  'FLASH_FLOOD',
  'CYCLONE_CELL',
  'LANDSLIDE',
  'WILDFIRE_SMOKE',
]);

const VALID_HAZARD_SEVERITIES = new Set<HazardSeverity>(['ADVISORY', 'SEVERE', 'EXTREME']);

export function isValidScenarioId(value: unknown): value is ScenarioId {
  return typeof value === 'string' && VALID_SCENARIOS.has(value as ScenarioId);
}

export function validateOrderPayload(body: unknown): {
  ok: true;
  data: {
    targetNodeId: string;
    supplyType: SupplyType;
    quantity: number;
    priority: OrderPriority;
    rationale?: string;
  };
} | { ok: false; error: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'Request body must be a JSON object.' };
  }
  const b = body as Record<string, unknown>;

  if (typeof b.targetNodeId !== 'string' || !/^[a-z0-9-]+$/i.test(b.targetNodeId)) {
    return { ok: false, error: 'Invalid targetNodeId.' };
  }
  if (typeof b.supplyType !== 'string' || !VALID_SUPPLIES.has(b.supplyType as SupplyType)) {
    return { ok: false, error: 'Invalid supplyType.' };
  }

  const quantity = Number(b.quantity);
  if (!Number.isFinite(quantity) || quantity < 1 || quantity > 1000) {
    return { ok: false, error: 'quantity must be a finite number between 1 and 1000.' };
  }

  const priority = (b.priority ?? 'HIGH') as OrderPriority;
  if (typeof priority !== 'string' || !VALID_PRIORITIES.has(priority)) {
    return { ok: false, error: 'Invalid priority. Expected CRITICAL, HIGH, or MEDIUM.' };
  }

  const rationale =
    typeof b.rationale === 'string' ? b.rationale.trim().slice(0, 240) : undefined;

  return {
    ok: true,
    data: {
      targetNodeId: b.targetNodeId,
      supplyType: b.supplyType as SupplyType,
      quantity: Math.round(quantity),
      priority,
      rationale,
    },
  };
}

export function validateHazardPayload(body: unknown): {
  ok: true;
  data: {
    x?: number;
    y?: number;
    type?: HazardType;
    severity?: HazardSeverity;
    name?: string;
  };
} | { ok: false; error: string } {
  if (body !== undefined && (typeof body !== 'object' || body === null || Array.isArray(body))) {
    return { ok: false, error: 'Request body must be a JSON object.' };
  }
  const b = (body ?? {}) as Record<string, unknown>;

  let x: number | undefined;
  if (b.x !== undefined) {
    const nx = Number(b.x);
    if (!Number.isFinite(nx) || nx < 0 || nx > 1000) {
      return { ok: false, error: 'x must be between 0 and 1000.' };
    }
    x = nx;
  }

  let y: number | undefined;
  if (b.y !== undefined) {
    const ny = Number(b.y);
    if (!Number.isFinite(ny) || ny < 0 || ny > 640) {
      return { ok: false, error: 'y must be between 0 and 640.' };
    }
    y = ny;
  }

  if (b.type !== undefined && (typeof b.type !== 'string' || !VALID_HAZARD_TYPES.has(b.type as HazardType))) {
    return { ok: false, error: 'Invalid hazard type.' };
  }

  if (
    b.severity !== undefined &&
    (typeof b.severity !== 'string' || !VALID_HAZARD_SEVERITIES.has(b.severity as HazardSeverity))
  ) {
    return { ok: false, error: 'Invalid hazard severity.' };
  }

  const name = typeof b.name === 'string' ? b.name.trim().slice(0, 80) : undefined;

  return {
    ok: true,
    data: {
      x,
      y,
      type: b.type as HazardType | undefined,
      severity: b.severity as HazardSeverity | undefined,
      name,
    },
  };
}

export function validateEntityId(id: unknown): id is string {
  return typeof id === 'string' && /^[a-z0-9-]{2,64}$/i.test(id);
}
