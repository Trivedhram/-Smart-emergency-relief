import type {
  MapNode,
  OrderPriority,
  ReliefOrder,
  RoadEdge,
  RoadType,
  ScenarioId,
  SupplyInventory,
  SupplyType,
  Vehicle,
  VehicleType,
  WeatherHazard,
} from '../shared/types.ts';

export interface ScenarioTemplate {
  id: ScenarioId;
  name: string;
  nodes: MapNode[];
  edges: RoadEdge[];
  hazards: WeatherHazard[];
  vehicles: Vehicle[];
  initialOrders: ReliefOrder[];
}

function emptyInventory(): SupplyInventory {
  return {
    medical_kits: 0,
    potable_water: 0,
    food_rations: 0,
    generators: 0,
    shelter_kits: 0,
  };
}

function makeEdge(
  id: string,
  from: string,
  to: string,
  name: string,
  roadType: RoadType,
  distanceKm: number,
  baseSpeedKmh: number,
  floodVulnerability: number,
  waypoints?: Array<{ x: number; y: number }>
): RoadEdge {
  return {
    id,
    from,
    to,
    name,
    roadType,
    distanceKm,
    baseSpeedKmh,
    floodVulnerability,
    status: 'OPEN',
    hazardRisk: 0,
    manualClosure: false,
    ...(waypoints ? { waypoints } : {}),
  };
}

function makeVehicle(
  id: string,
  callsign: string,
  type: VehicleType,
  homeDepotId: string,
  nodeMap: ReadonlyMap<string, MapNode>,
  opts: {
    speedKmh: number;
    maxPayloadUnits: number;
    fuelPct: number;
    allTerrainCapable?: boolean;
    airCapable?: boolean;
  }
): Vehicle {
  const home = nodeMap.get(homeDepotId)!;
  return {
    id,
    callsign,
    type,
    status: 'IDLE',
    homeDepotId,
    currentNodeId: homeDepotId,
    position: { x: home.coords.x, y: home.coords.y },
    speedKmh: opts.speedKmh,
    maxPayloadUnits: opts.maxPayloadUnits,
    fuelPct: opts.fuelPct,
    allTerrainCapable: opts.allTerrainCapable ?? false,
    airCapable: opts.airCapable ?? false,
    assignedOrderId: null,
    routeNodeIds: [],
    routeEdgeIds: [],
    routeProgressIndex: 0,
    segmentProgress: 0,
    cargo: {},
    totalDeliveries: 0,
    distanceTraveledKm: 0,
    lastUpdatedTick: 0,
  };
}

function makeOrder(
  id: string,
  targetNodeId: string,
  targetNodeName: string,
  supplyType: SupplyType,
  quantity: number,
  priority: OrderPriority,
  rationale: string
): ReliefOrder {
  return {
    id,
    targetNodeId,
    targetNodeName,
    supplyType,
    quantity,
    priority,
    status: 'PENDING',
    createdTick: 0,
    updatedTick: 0,
    assignedSupplierId: null,
    assignedSupplierName: null,
    assignedVehicleId: null,
    assignedVehicleCallsign: null,
    routeSafetyScore: 0,
    estimatedDistanceKm: 0,
    etaTicks: 0,
    rerouteCount: 0,
    rationale,
  };
}

function createBaseNodes(): MapNode[] {
  return [
    {
      id: 'depot-north',
      name: 'Highland Rail Logistics Hub',
      kind: 'depot',
      coords: { x: 250, y: 95, lat: 29.882, lon: -95.461 },
      elevationM: 64,
      operational: true,
      inventory: {
        medical_kits: 320,
        potable_water: 750,
        food_rations: 680,
        generators: 48,
        shelter_kits: 260,
      },
      maxCapacity: {
        medical_kits: 500,
        potable_water: 1000,
        food_rations: 1000,
        generators: 80,
        shelter_kits: 400,
      },
    },
    {
      id: 'depot-west',
      name: 'Westgate Pharma & Relief Depot',
      kind: 'depot',
      coords: { x: 95, y: 310, lat: 29.764, lon: -95.622 },
      elevationM: 52,
      operational: true,
      inventory: {
        medical_kits: 540,
        potable_water: 420,
        food_rations: 380,
        generators: 32,
        shelter_kits: 190,
      },
      maxCapacity: {
        medical_kits: 700,
        potable_water: 800,
        food_rations: 800,
        generators: 60,
        shelter_kits: 350,
      },
    },
    {
      id: 'depot-east',
      name: 'Eastbay Port Reserve',
      kind: 'depot',
      coords: { x: 890, y: 175, lat: 29.832, lon: -94.985 },
      elevationM: 28,
      operational: true,
      inventory: {
        medical_kits: 210,
        potable_water: 890,
        food_rations: 820,
        generators: 65,
        shelter_kits: 410,
      },
      maxCapacity: {
        medical_kits: 400,
        potable_water: 1200,
        food_rations: 1200,
        generators: 100,
        shelter_kits: 600,
      },
    },
    {
      id: 'hub-central',
      name: 'Metro Crossroad Staging Hub',
      kind: 'hub',
      coords: { x: 470, y: 245, lat: 29.798, lon: -95.301 },
      elevationM: 34,
      operational: true,
      inventory: {
        medical_kits: 90,
        potable_water: 180,
        food_rations: 160,
        generators: 14,
        shelter_kits: 75,
      },
      maxCapacity: {
        medical_kits: 250,
        potable_water: 500,
        food_rations: 500,
        generators: 40,
        shelter_kits: 200,
      },
    },
    {
      id: 'junc-ridge',
      name: 'North Ridge Interchange',
      kind: 'junction',
      coords: { x: 615, y: 120, lat: 29.865, lon: -95.182 },
      elevationM: 58,
      operational: true,
    },
    {
      id: 'junc-river',
      name: 'Cedar River Crossing',
      kind: 'junction',
      coords: { x: 355, y: 390, lat: 29.718, lon: -95.394 },
      elevationM: 12,
      operational: true,
    },
    {
      id: 'junc-south',
      name: 'Southway Causeway Junction',
      kind: 'junction',
      coords: { x: 650, y: 375, lat: 29.726, lon: -95.154 },
      elevationM: 15,
      operational: true,
    },
    {
      id: 'hosp-stjude',
      name: 'St. Jude Trauma Center',
      kind: 'hospital',
      coords: { x: 265, y: 505, lat: 29.654, lon: -95.448 },
      elevationM: 22,
      populationAffected: 1450,
      operational: true,
      inventory: emptyInventory(),
    },
    {
      id: 'hosp-coastal',
      name: 'Coastal General Hospital',
      kind: 'hospital',
      coords: { x: 830, y: 475, lat: 29.671, lon: -95.032 },
      elevationM: 14,
      populationAffected: 2200,
      operational: true,
      inventory: emptyInventory(),
    },
    {
      id: 'shelter-riverside',
      name: 'Riverside Community Shelter',
      kind: 'shelter',
      coords: { x: 515, y: 465, lat: 29.679, lon: -95.265 },
      elevationM: 11,
      populationAffected: 3800,
      operational: true,
      inventory: emptyInventory(),
    },
    {
      id: 'shelter-harbor',
      name: 'Harbor Stadium Relief Camp',
      kind: 'shelter',
      coords: { x: 750, y: 555, lat: 29.622, lon: -95.095 },
      elevationM: 9,
      populationAffected: 5100,
      operational: true,
      inventory: emptyInventory(),
    },
    {
      id: 'shelter-oak',
      name: 'Oakwood Evacuation Center',
      kind: 'shelter',
      coords: { x: 145, y: 175, lat: 29.834, lon: -95.581 },
      elevationM: 49,
      populationAffected: 1900,
      operational: true,
      inventory: emptyInventory(),
    },
  ];
}

function createBaseEdges(): RoadEdge[] {
  return [
    makeEdge('e-n-oak', 'depot-north', 'shelter-oak', 'Highland Spur Rd', 'arterial', 16, 65, 0.15),
    makeEdge('e-oak-w', 'shelter-oak', 'depot-west', 'Westgate Bypass Hwy', 'highway', 19, 80, 0.2),
    makeEdge('e-n-hub', 'depot-north', 'hub-central', 'Interstate 45 North', 'highway', 28, 85, 0.25, [{ x: 375, y: 160 }]),
    makeEdge('e-n-ridge', 'depot-north', 'junc-ridge', 'North Crest Parkway', 'highway', 39, 85, 0.12, [{ x: 430, y: 80 }]),
    makeEdge('e-ridge-e', 'junc-ridge', 'depot-east', 'East Ridge Corridor', 'highway', 31, 85, 0.22),
    makeEdge('e-ridge-hub', 'junc-ridge', 'hub-central', 'Midtown Beltway', 'arterial', 21, 68, 0.3),
    makeEdge('e-w-hub', 'depot-west', 'hub-central', 'West-Central Expressway', 'highway', 41, 85, 0.28, [{ x: 270, y: 265 }]),
    makeEdge('e-w-river', 'depot-west', 'junc-river', 'Valley Arterial 9', 'arterial', 29, 65, 0.52),
    makeEdge('e-w-stjude', 'depot-west', 'hosp-stjude', 'Southwest Highland Loop', 'mountain_pass', 36, 58, 0.18, [{ x: 115, y: 455 }]),
    makeEdge('e-hub-river', 'hub-central', 'junc-river', 'Cedar Bridge Span', 'bridge', 20, 70, 0.85),
    makeEdge('e-hub-south', 'hub-central', 'junc-south', 'Eastway Viaduct', 'bridge', 24, 72, 0.72),
    makeEdge('e-e-south', 'depot-east', 'junc-south', 'Port Access Arterial', 'arterial', 33, 68, 0.48, [{ x: 795, y: 290 }]),
    makeEdge('e-e-coastal', 'depot-east', 'hosp-coastal', 'Coastal Perimeter Causeway', 'bridge', 34, 70, 0.78, [{ x: 910, y: 345 }]),
    makeEdge('e-river-stjude', 'junc-river', 'hosp-stjude', 'St. Jude Medical Ave', 'arterial', 17, 64, 0.45),
    makeEdge('e-river-riverside', 'junc-river', 'shelter-riverside', 'Riverbank Lowland Rd', 'arterial', 20, 60, 0.88),
    makeEdge('e-hub-riverside', 'hub-central', 'shelter-riverside', 'Central-South Truss Bridge', 'bridge', 25, 68, 0.82),
    makeEdge('e-south-riverside', 'junc-south', 'shelter-riverside', 'Delta Overpass Rd', 'arterial', 19, 65, 0.55),
    makeEdge('e-south-coastal', 'junc-south', 'hosp-coastal', 'Bayfront Hwy 12', 'highway', 23, 78, 0.58),
    makeEdge('e-stjude-riverside', 'hosp-stjude', 'shelter-riverside', 'Southern Levee Blvd', 'arterial', 27, 62, 0.42),
    makeEdge('e-riverside-harbor', 'shelter-riverside', 'shelter-harbor', 'Harbor Floodway Link', 'arterial', 28, 60, 0.74),
    makeEdge('e-coastal-harbor', 'hosp-coastal', 'shelter-harbor', 'Marina Relief Rd', 'arterial', 14, 62, 0.49),
    makeEdge('e-stjude-harbor', 'hosp-stjude', 'shelter-harbor', 'South Perimeter Hwy', 'highway', 54, 82, 0.24, [{ x: 495, y: 585 }]),
  ];
}

function createBaseVehicles(nodes: MapNode[]): Vehicle[] {
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  return [
    makeVehicle('veh-trk-01', 'TRK-01 TITAN', 'heavy_truck', 'depot-north', nodeMap, {
      speedKmh: 76,
      maxPayloadUnits: 240,
      fuelPct: 96,
    }),
    makeVehicle('veh-trk-02', 'TRK-02 ATLAS', 'heavy_truck', 'depot-east', nodeMap, {
      speedKmh: 76,
      maxPayloadUnits: 240,
      fuelPct: 92,
    }),
    makeVehicle('veh-med-03', 'MED-03 NIGHTINGALE', 'medevac_van', 'depot-west', nodeMap, {
      speedKmh: 92,
      maxPayloadUnits: 110,
      fuelPct: 98,
    }),
    makeVehicle('veh-atv-04', 'ATV-04 BADGER', 'all_terrain_4x4', 'hub-central', nodeMap, {
      speedKmh: 66,
      maxPayloadUnits: 140,
      fuelPct: 94,
      allTerrainCapable: true,
    }),
    makeVehicle('veh-atv-05', 'ATV-05 SUMMIT', 'all_terrain_4x4', 'depot-west', nodeMap, {
      speedKmh: 66,
      maxPayloadUnits: 140,
      fuelPct: 90,
      allTerrainCapable: true,
    }),
    makeVehicle('veh-drn-06', 'DRN-06 VALKYRIE', 'cargo_drone', 'depot-north', nodeMap, {
      speedKmh: 115,
      maxPayloadUnits: 55,
      fuelPct: 99,
      allTerrainCapable: true,
      airCapable: true,
    }),
  ];
}

export function buildScenario(scenarioId: ScenarioId): ScenarioTemplate {
  const nodes = createBaseNodes();
  const edges = createBaseEdges();
  const vehicles = createBaseVehicles(nodes);

  if (scenarioId === 'earthquake_bridge_failure') {
    for (const edge of edges) {
      if (edge.id === 'e-hub-river' || edge.id === 'e-hub-riverside') {
        edge.manualClosure = true;
        edge.status = 'BLOCKED';
        edge.hazardRisk = 1;
      }
    }

    return {
      id: scenarioId,
      name: 'Earthquake & Bridge Collapse',
      nodes,
      edges,
      vehicles,
      hazards: [
        {
          id: 'haz-landslide-1',
          name: 'Aftershock Slope Instability',
          type: 'LANDSLIDE',
          severity: 'SEVERE',
          x: 420,
          y: 350,
          radius: 85,
          intensity: 0.72,
          vx: 0.2,
          vy: 0.1,
          ttlTicks: 200,
        },
      ],
      initialOrders: [
        makeOrder('ORD-101', 'hosp-stjude', 'St. Jude Trauma Center', 'medical_kits', 95, 'CRITICAL', 'Awaiting swarm triage and safe corridor computation.'),
        makeOrder('ORD-102', 'shelter-riverside', 'Riverside Community Shelter', 'generators', 12, 'CRITICAL', 'Grid outage at Riverside Shelter; emergency power needed.'),
        makeOrder('ORD-103', 'shelter-harbor', 'Harbor Stadium Relief Camp', 'potable_water', 180, 'HIGH', 'Water main rupture affecting 5,100 evacuees.'),
      ],
    };
  }

  if (scenarioId === 'cyclone_supply_shock') {
    const eastDepot = nodes.find((n) => n.id === 'depot-east');
    if (eastDepot?.inventory) {
      eastDepot.inventory.medical_kits = 25;
      eastDepot.inventory.potable_water = 90;
    }

    return {
      id: scenarioId,
      name: 'Cyclone & Supply Shock',
      nodes,
      edges,
      vehicles,
      hazards: [
        {
          id: 'haz-cyc-1',
          name: 'Cyclone Vortex Alpha',
          type: 'CYCLONE_CELL',
          severity: 'EXTREME',
          x: 780,
          y: 390,
          radius: 125,
          intensity: 0.92,
          vx: -1.1,
          vy: -0.35,
          ttlTicks: 240,
        },
        {
          id: 'haz-flood-2',
          name: 'Storm Surge Basin',
          type: 'FLASH_FLOOD',
          severity: 'SEVERE',
          x: 560,
          y: 440,
          radius: 95,
          intensity: 0.78,
          vx: -0.4,
          vy: -0.2,
          ttlTicks: 220,
        },
      ],
      initialOrders: [
        makeOrder('ORD-201', 'hosp-coastal', 'Coastal General Hospital', 'medical_kits', 80, 'CRITICAL', 'Trauma surge during cyclone landfall; Eastbay stock depleted.'),
        makeOrder('ORD-202', 'shelter-harbor', 'Harbor Stadium Relief Camp', 'shelter_kits', 140, 'CRITICAL', 'Roof damage in Harbor Stadium overflow tents.'),
        makeOrder('ORD-203', 'shelter-riverside', 'Riverside Community Shelter', 'food_rations', 180, 'HIGH', 'Evacuee intake rose to 3,800 residents.'),
        makeOrder('ORD-204', 'shelter-oak', 'Oakwood Evacuation Center', 'potable_water', 110, 'MEDIUM', 'Routine reserve top-up before outer storm band arrives.'),
      ],
    };
  }

  return {
    id: 'coastal_monsoon',
    name: 'Coastal Monsoon Flood',
    nodes,
    edges,
    vehicles,
    hazards: [
      {
        id: 'haz-flood-core',
        name: 'Cedar Basin Flash Flood',
        type: 'FLASH_FLOOD',
        severity: 'EXTREME',
        x: 435,
        y: 385,
        radius: 105,
        intensity: 0.88,
        vx: 0.45,
        vy: 0.15,
        ttlTicks: 240,
      },
      {
        id: 'haz-storm-east',
        name: 'Delta Squall Line',
        type: 'CYCLONE_CELL',
        severity: 'ADVISORY',
        x: 705,
        y: 280,
        radius: 85,
        intensity: 0.56,
        vx: -0.3,
        vy: 0.35,
        ttlTicks: 220,
      },
    ],
    initialOrders: [
      makeOrder('ORD-001', 'shelter-riverside', 'Riverside Community Shelter', 'potable_water', 190, 'CRITICAL', 'Floodwater contamination reported; 3,800 residents require water.'),
      makeOrder('ORD-002', 'hosp-stjude', 'St. Jude Trauma Center', 'medical_kits', 85, 'CRITICAL', 'Emergency triage stock below 6-hour reserve.'),
      makeOrder('ORD-003', 'hosp-coastal', 'Coastal General Hospital', 'generators', 14, 'HIGH', 'Substation instability along coastal feeder.'),
      makeOrder('ORD-004', 'shelter-harbor', 'Harbor Stadium Relief Camp', 'food_rations', 210, 'HIGH', '5,100 evacuees require 48-hour meal packs.'),
    ],
  };
}
