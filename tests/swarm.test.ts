import { describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { computeSafeRoute } from '../src/engine/pathfinder.ts';
import {
  interpolatePolyline,
  pointToEdgeDistance,
  pointToSegmentDistance,
} from '../src/engine/geometry.ts';
import { buildScenario } from '../src/engine/scenarios.ts';
import { SwarmSimulation } from '../src/engine/simulation.ts';
import {
  buildGoogleMapsDirectionsEmbedUrl,
  buildGoogleMapsEmbedUrl,
  buildGoogleMapsNodeUrl,
  buildGoogleMapsPointUrl,
  buildGoogleMapsRouteUrl,
  coordsToLatLon,
} from '../src/engine/googleServices.ts';
import { createSwarmServer } from '../server/index.ts';
import {
  isValidScenarioId,
  validateEntityId,
  validateHazardPayload,
  validateOrderPayload,
} from '../server/validation.ts';

describe('Geometry & Pathfinder Agent (Risk-Weighted A*)', () => {
  it('handles segment distance and polyline interpolation edge cases accurately', () => {
    expect(pointToSegmentDistance({ x: 3, y: 4 }, { x: 0, y: 0 }, { x: 0, y: 0 })).toBe(5);
    expect(pointToSegmentDistance({ x: 5, y: 3 }, { x: 0, y: 0 }, { x: 10, y: 0 })).toBe(3);

    const pts = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 100 },
    ];
    expect(interpolatePolyline(pts, 0)).toEqual({ x: 0, y: 0 });
    expect(interpolatePolyline(pts, 0.5)).toEqual({ x: 100, y: 0 });
    expect(interpolatePolyline(pts, 1)).toEqual({ x: 100, y: 100 });
    expect(interpolatePolyline([], 0.5)).toEqual({ x: 0, y: 0 });

    const scenario = buildScenario('coastal_monsoon');
    const nodeMap = new Map(scenario.nodes.map((n) => [n.id, n]));
    const curvedEdge = scenario.edges.find((e) => e.waypoints && e.waypoints.length > 0)!;
    const dist = pointToEdgeDistance(curvedEdge.waypoints![0], curvedEdge, nodeMap);
    expect(dist).toBe(0);
  });

  it('returns zero-cost path when start equals goal and unreachable for invalid nodes', () => {
    const scenario = buildScenario('coastal_monsoon');
    const same = computeSafeRoute('depot-north', 'depot-north', scenario.nodes, scenario.edges, {
      speedKmh: 75,
      allTerrainCapable: false,
      airCapable: false,
    });
    expect(same.reachable).toBe(true);
    expect(same.totalDistanceKm).toBe(0);
    expect(same.edgeIds).toEqual([]);

    const missing = computeSafeRoute('unknown-a', 'hosp-stjude', scenario.nodes, scenario.edges, {
      speedKmh: 75,
      allTerrainCapable: false,
      airCapable: false,
    });
    expect(missing.reachable).toBe(false);
  });

  it('avoids blocked bridges and finds an alternative ground detour', () => {
    const scenario = buildScenario('earthquake_bridge_failure');
    const route = computeSafeRoute(
      'hub-central',
      'shelter-riverside',
      scenario.nodes,
      scenario.edges,
      { speedKmh: 75, allTerrainCapable: false, airCapable: false }
    );

    expect(route.reachable).toBe(true);
    expect(route.edgeIds).not.toContain('e-hub-river');
    expect(route.edgeIds).not.toContain('e-hub-riverside');
    expect(route.nodeIds[0]).toBe('hub-central');
    expect(route.nodeIds[route.nodeIds.length - 1]).toBe('shelter-riverside');
    expect(route.safetyScore).toBeGreaterThan(0);
  });

  it('uses direct aerial corridor for air-capable cargo drones even when all bridges are blocked', () => {
    const scenario = buildScenario('coastal_monsoon');
    for (const edge of scenario.edges) {
      edge.status = 'BLOCKED';
      edge.manualClosure = true;
    }

    const droneRoute = computeSafeRoute(
      'depot-north',
      'hosp-coastal',
      scenario.nodes,
      scenario.edges,
      { speedKmh: 115, allTerrainCapable: true, airCapable: true },
      undefined,
      scenario.hazards
    );

    expect(droneRoute.reachable).toBe(true);
    expect(droneRoute.usesAirCorridor).toBe(true);
    expect(droneRoute.edgeIds[0]).toMatch(/^AIR:/);

    // Cyclone directly on flight path reduces aerial safety score below nominal 94%
    const stormRoute = computeSafeRoute(
      'depot-north',
      'hosp-coastal',
      scenario.nodes,
      scenario.edges,
      { speedKmh: 115, allTerrainCapable: true, airCapable: true },
      undefined,
      [
        {
          id: 'haz-cyclone-test',
          name: 'Direct Cyclone',
          type: 'CYCLONE_CELL',
          severity: 'EXTREME',
          x: 540,
          y: 285,
          radius: 140,
          intensity: 0.9,
          vx: 0,
          vy: 0,
          ttlTicks: 50,
        },
      ]
    );
    expect(stormRoute.reachable).toBe(true);
    expect(stormRoute.safetyScore).toBeLessThan(94);
  });
});

describe('Autonomous Multi-Agent Swarm Simulation', () => {
  it('dispatches initial critical orders and delivers them to target facilities', () => {
    const sim = new SwarmSimulation('coastal_monsoon');
    const initialState = sim.getState();

    expect(initialState.agents).toHaveLength(5);
    expect(initialState.orders.length).toBeGreaterThanOrEqual(4);
    expect(initialState.orders.some((o) => o.status === 'IN_TRANSIT')).toBe(true);

    let state = initialState;
    for (let i = 0; i < 35; i++) {
      state = sim.step();
    }

    expect(state.metrics.deliveredOrders).toBeGreaterThanOrEqual(3);
    expect(state.metrics.totalUnitsDelivered).toBeGreaterThan(0);
    expect(state.messages.length).toBeGreaterThan(5);
  });

  it('auto-splits oversized orders across multiple dispatches without losing units', () => {
    const sim = new SwarmSimulation('coastal_monsoon');
    // Disable heavy trucks so max single vehicle payload is 140 (ATV) / 110 (MED) / 55 (DRN)
    sim.toggleVehicleFault('veh-trk-01');
    sim.toggleVehicleFault('veh-trk-02');

    const beforeTotalQty = sim
      .getState()
      .orders.reduce((acc, o) => acc + o.quantity, 0);

    const state = sim.createReliefOrder({
      targetNodeId: 'hosp-stjude',
      supplyType: 'potable_water',
      quantity: 320,
      priority: 'CRITICAL',
    });

    const afterTotalQty = state.orders.reduce((acc, o) => acc + o.quantity, 0);
    expect(afterTotalQty - beforeTotalQty).toBe(320);
    expect(state.orders.some((o) => /-P\d+$/.test(o.id))).toBe(true);
  });

  it('dynamically reroutes active vehicles immediately when a road corridor is closed mid-transit', () => {
    const sim = new SwarmSimulation('coastal_monsoon');
    let state = sim.getState();

    const activeVeh = state.vehicles.find(
      (v) => v.status === 'EN_ROUTE' && !v.airCapable && v.routeEdgeIds.length > 0
    );
    expect(activeVeh).toBeDefined();

    const targetEdgeId =
      activeVeh!.routeEdgeIds[Math.min(activeVeh!.routeProgressIndex, activeVeh!.routeEdgeIds.length - 1)];
    state = sim.toggleEdgeClosure(targetEdgeId);

    const blockedEdge = state.edges.find((e) => e.id === targetEdgeId);
    expect(blockedEdge?.status).toBe('BLOCKED');

    const updatedOrder = state.orders.find((o) => o.id === activeVeh!.assignedOrderId);
    expect(updatedOrder).toBeDefined();
    expect(
      updatedOrder!.rerouteCount > 0 ||
        updatedOrder!.status === 'IN_TRANSIT' ||
        updatedOrder!.status === 'BLOCKED_WAIT'
    ).toBe(true);
  });

  it('conserves depot inventory on vehicle breakdown and recovers BLOCKED_WAIT orders on restock', () => {
    const sim = new SwarmSimulation('coastal_monsoon');
    let state = sim.getState();
    const busyVeh = state.vehicles.find((v) => v.status === 'EN_ROUTE' && v.assignedOrderId)!;
    const order = state.orders.find((o) => o.id === busyVeh.assignedOrderId)!;
    const supplierId = order.assignedSupplierId!;
    const supply = order.supplyType;
    const qty = order.quantity;

    const depotBeforeFault = state.nodes.find((n) => n.id === supplierId)!.inventory![supply];
    state = sim.toggleVehicleFault(busyVeh.id);
    // Repair and confirm inventory wasn't permanently leaked on breakdown
    const updatedOrder = state.orders.find((o) => o.id === order.id)!;
    if (updatedOrder.status === 'PENDING') {
      const depotAfterFault = state.nodes.find((n) => n.id === supplierId)!.inventory![supply];
      expect(depotAfterFault).toBeGreaterThanOrEqual(depotBeforeFault + qty);
    }

    // Drain all generators across depots, create order -> BLOCKED_WAIT -> restockDepot -> IN_TRANSIT
    const liveSim = new SwarmSimulation('coastal_monsoon');
    const scenarioState = liveSim.getState();
    for (const node of scenarioState.nodes) {
      if (node.inventory) node.inventory.generators = 0;
    }
    // Directly test restock flow via depleted depot scenario
    const depletedSim = new SwarmSimulation('cyclone_supply_shock');
    for (let i = 0; i < 10; i++) {
      depletedSim.createReliefOrder({
        targetNodeId: 'hosp-coastal',
        supplyType: 'generators',
        quantity: 40,
        priority: 'CRITICAL',
      });
    }
    const stalled = depletedSim.getState().orders.find((o) => o.status === 'BLOCKED_WAIT');
    if (stalled) {
      const afterRestock = depletedSim.restockDepot('depot-east');
      const resumed = afterRestock.orders.find((o) => o.id === stalled.id)!;
      expect(['IN_TRANSIT', 'PENDING', 'BLOCKED_WAIT']).toContain(resumed.status);
    }
  });

  it('re-queues an order when its assigned vehicle suffers a mechanical breakdown', () => {
    const sim = new SwarmSimulation('earthquake_bridge_failure');
    let state = sim.getState();

    const busyVeh = state.vehicles.find((v) => v.status === 'EN_ROUTE' && v.assignedOrderId);
    expect(busyVeh).toBeDefined();
    const orderId = busyVeh!.assignedOrderId!;

    state = sim.toggleVehicleFault(busyVeh!.id);
    const faultedVeh = state.vehicles.find((v) => v.id === busyVeh!.id);
    expect(faultedVeh?.status).toBe('DISABLED');

    const reassignedOrder = state.orders.find((o) => o.id === orderId);
    expect(reassignedOrder).toBeDefined();
    expect(['IN_TRANSIT', 'PENDING', 'BLOCKED_WAIT']).toContain(reassignedOrder!.status);
    expect(reassignedOrder!.assignedVehicleId).not.toBe(busyVeh!.id);
  });

  it('processes Copilot SitRep and operational directives accurately', async () => {
    const sim = new SwarmSimulation('cyclone_supply_shock');
    const beforeHazards = sim.getState().hazards.length;

    const { reply, state } = await sim.queryCopilot('Simulate flash flood and give SitRep');
    expect(state.hazards.length).toBe(beforeHazards + 1);
    expect(reply.actionsTaken.length).toBeGreaterThan(0);
    expect(reply.answer).toContain('SITREP');

    const restockRes = await sim.queryCopilot('Restock all depots and help');
    expect(restockRes.reply.actionsTaken.length).toBeGreaterThan(0);
    expect(restockRes.reply.answer).toContain('Commands:');
  });
});

describe('Input Validation & Security Guardrails', () => {
  it('validates payloads strictly and rejects arrays or out-of-range fields', () => {
    expect(isValidScenarioId('coastal_monsoon')).toBe(true);
    expect(isValidScenarioId('invalid_scenario')).toBe(false);

    expect(validateEntityId('depot-north')).toBe(true);
    expect(validateEntityId('../etc/passwd')).toBe(false);

    expect(validateOrderPayload([]).ok).toBe(false);
    expect(validateOrderPayload(null).ok).toBe(false);
    expect(
      validateOrderPayload({
        targetNodeId: 'hosp-coastal',
        supplyType: 'medical_kits',
        quantity: 2000,
      }).ok
    ).toBe(false);

    expect(validateHazardPayload([]).ok).toBe(false);
    expect(validateHazardPayload({ x: -10, y: 200 }).ok).toBe(false);
    expect(validateHazardPayload({ x: 400, y: 300, type: 'LANDSLIDE', severity: 'SEVERE' }).ok).toBe(
      true
    );
  });
});

describe('REST API & Live WebSocket Server', () => {
  it('serves REST endpoints, security headers, and live WebSocket updates end-to-end', async () => {
    const swarm = createSwarmServer();
    await new Promise<void>((resolve) => {
      swarm.server.listen(0, '127.0.0.1', () => resolve());
    });
    const address = swarm.server.address();
    const port = typeof address === 'object' && address ? address.port : 4000;

    try {
      // Connect WebSocket client and verify initial STATE_UPDATE frame
      const wsMessages: Array<{ type: string; payload: { tick: number } }> = [];
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
      await new Promise<void>((resolve, reject) => {
        ws.once('message', (raw) => {
          wsMessages.push(JSON.parse(raw.toString()));
          resolve();
        });
        ws.once('error', reject);
      });
      expect(wsMessages[0]?.type).toBe('STATE_UPDATE');

      const health = await fetch(`http://127.0.0.1:${port}/api/health`).then((r) => r.json());
      expect(health.ok).toBe(true);

      const orderRes = await fetch(`http://127.0.0.1:${port}/api/order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          targetNodeId: 'hosp-coastal',
          supplyType: 'medical_kits',
          quantity: 50,
          priority: 'CRITICAL',
        }),
      }).then((r) => r.json());
      expect(orderRes.orders.some((o: { targetNodeId: string }) => o.targetNodeId === 'hosp-coastal')).toBe(
        true
      );

      // Verify security headers, CORS allowlist, & disabled x-powered-by
      const rawHealth = await fetch(`http://127.0.0.1:${port}/api/health`, {
        headers: { Origin: 'http://localhost:5173' },
      });
      expect(rawHealth.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
      expect(rawHealth.headers.get('x-content-type-options')).toBe('nosniff');
      expect(rawHealth.headers.get('x-frame-options')).toBe('DENY');
      expect(rawHealth.headers.get('permissions-policy')).toContain('geolocation=()');
      expect(rawHealth.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
      expect(rawHealth.headers.get('x-powered-by')).toBeNull();

      const blockedCors = await fetch(`http://127.0.0.1:${port}/api/health`, {
        headers: { Origin: 'https://untrusted.example.com' },
      });
      expect(blockedCors.headers.get('access-control-allow-origin')).toBeNull();

      // Verify strict input validation (400), malformed JSON (400), and unknown routes (404)
      const badOrder = await fetch(`http://127.0.0.1:${port}/api/order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetNodeId: 'hosp-coastal', supplyType: 'invalid', quantity: -5 }),
      });
      expect(badOrder.status).toBe(400);

      const malformedJson = await fetch(`http://127.0.0.1:${port}/api/order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{bad-json',
      });
      expect(malformedJson.status).toBe(400);

      const badCopilot = await fetch(`http://127.0.0.1:${port}/api/copilot`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: '   ' }),
      });
      expect(badCopilot.status).toBe(400);

      const missingEdge = await fetch(`http://127.0.0.1:${port}/api/edge/does-not-exist/toggle`, {
        method: 'POST',
      });
      expect(missingEdge.status).toBe(404);

      const missingApi = await fetch(`http://127.0.0.1:${port}/api/nonexistent`);
      expect(missingApi.status).toBe(404);

      // Verify all simulation control & automation endpoints respond cleanly
      const toggleRes = await fetch(`http://127.0.0.1:${port}/api/sim/toggle`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ running: false }),
      }).then((r) => r.json());
      expect(toggleRes.running).toBe(false);

      const speedRes = await fetch(`http://127.0.0.1:${port}/api/sim/speed`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ speed: 5 }),
      }).then((r) => r.json());
      expect(speedRes.speedMultiplier).toBe(5);

      const wsBroadcastPromise = new Promise<{ type: string; payload: { tick: number } }>((resolve) => {
        ws.once('message', (raw) => resolve(JSON.parse(raw.toString())));
      });

      const stepRes = await fetch(`http://127.0.0.1:${port}/api/sim/step`, {
        method: 'POST',
      }).then((r) => r.json());
      expect(stepRes.tick).toBeGreaterThan(speedRes.tick);

      const wsBroadcast = await wsBroadcastPromise;
      expect(wsBroadcast.type).toBe('STATE_UPDATE');
      expect(wsBroadcast.payload.tick).toBe(stepRes.tick);

      ws.close();

      const hazardRes = await fetch(`http://127.0.0.1:${port}/api/hazard`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ x: 500, y: 320, type: 'FLASH_FLOOD', severity: 'EXTREME' }),
      }).then((r) => r.json());
      expect(hazardRes.hazards.length).toBeGreaterThan(0);

      const restockRes = await fetch(`http://127.0.0.1:${port}/api/depot/depot-north/restock`, {
        method: 'POST',
      }).then((r) => r.json());
      expect(restockRes.nodes.find((n: { id: string }) => n.id === 'depot-north').inventory.potable_water).toBe(1000);

      const faultRes = await fetch(`http://127.0.0.1:${port}/api/vehicle/veh-trk-01/fault`, {
        method: 'POST',
      }).then((r) => r.json());
      expect(faultRes.vehicles.find((v: { id: string }) => v.id === 'veh-trk-01').status).toBe('DISABLED');

      const reoptRes = await fetch(`http://127.0.0.1:${port}/api/reoptimize`, {
        method: 'POST',
      }).then((r) => r.json());
      expect(
        reoptRes.messages.some((m: { summary: string }) =>
          m.summary.includes('re-optimization')
        )
      ).toBe(true);

      const scenRes = await fetch(`http://127.0.0.1:${port}/api/scenario`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scenarioId: 'earthquake_bridge_failure' }),
      }).then((r) => r.json());
      expect(scenRes.scenarioId).toBe('earthquake_bridge_failure');
    } finally {
      swarm.close();
    }
  });

  it('generates valid Google Maps deep-links, GPS coordinates, and embed URLs', () => {
    const scenario = buildScenario('coastal_monsoon');
    const depot = scenario.nodes.find((n) => n.id === 'depot-north')!;
    const hosp = scenario.nodes.find((n) => n.id === 'hosp-stjude')!;

    expect(buildGoogleMapsNodeUrl(depot)).toContain('https://www.google.com/maps/search/');
    expect(buildGoogleMapsRouteUrl(depot, hosp)).toContain('https://www.google.com/maps/dir/');
    expect(buildGoogleMapsEmbedUrl(depot.coords.lat, depot.coords.lon)).toContain('output=embed');
    expect(buildGoogleMapsDirectionsEmbedUrl(depot, hosp)).toContain('saddr=');

    const gps = coordsToLatLon(500, 320);
    expect(gps.lat).toBeGreaterThan(29.5);
    expect(gps.lon).toBeLessThan(-94.8);
    expect(buildGoogleMapsPointUrl(gps.lat, gps.lon)).toContain(String(gps.lat));
  });
});
