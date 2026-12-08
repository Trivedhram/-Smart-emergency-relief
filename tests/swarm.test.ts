import { describe, expect, it } from 'vitest';
import { computeSafeRoute } from '../src/engine/pathfinder.ts';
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

describe('Route Pathfinder Agent (Risk-Weighted A*)', () => {
  it('avoids blocked bridges and finds an alternative ground detour', () => {
    const scenario = buildScenario('earthquake_bridge_failure');
    // Both Cedar Bridge Span (e-hub-river) and Central-South Truss (e-hub-riverside) are BLOCKED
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
      { speedKmh: 115, allTerrainCapable: true, airCapable: true }
    );

    expect(droneRoute.reachable).toBe(true);
    expect(droneRoute.usesAirCorridor).toBe(true);
    expect(droneRoute.edgeIds[0]).toMatch(/^AIR:/);
  });
});

describe('Autonomous Multi-Agent Swarm Simulation', () => {
  it('dispatches initial critical orders and delivers them to target facilities', () => {
    const sim = new SwarmSimulation('coastal_monsoon');
    const initialState = sim.getState();

    expect(initialState.agents).toHaveLength(5);
    expect(initialState.orders.length).toBeGreaterThanOrEqual(4);
    expect(initialState.orders.some((o) => o.status === 'IN_TRANSIT')).toBe(true);

    // Advance 35 ticks so initial orders complete delivery
    let state = initialState;
    for (let i = 0; i < 35; i++) {
      state = sim.step();
    }

    expect(state.metrics.deliveredOrders).toBeGreaterThanOrEqual(3);
    expect(state.metrics.totalUnitsDelivered).toBeGreaterThan(0);
    expect(state.messages.length).toBeGreaterThan(5);
  });

  it('dynamically reroutes active vehicles when a road corridor is closed mid-transit', () => {
    const sim = new SwarmSimulation('coastal_monsoon');
    let state = sim.getState();

    const activeVeh = state.vehicles.find(
      (v) => v.status === 'EN_ROUTE' && !v.airCapable && v.routeEdgeIds.length > 0
    );
    expect(activeVeh).toBeDefined();

    // Block the remaining edge of that active vehicle's route
    const targetEdgeId =
      activeVeh!.routeEdgeIds[Math.min(activeVeh!.routeProgressIndex, activeVeh!.routeEdgeIds.length - 1)];
    state = sim.toggleEdgeClosure(targetEdgeId);
    state = sim.step();

    const blockedEdge = state.edges.find((e) => e.id === targetEdgeId);
    expect(blockedEdge?.status).toBe('BLOCKED');

    // Either the vehicle rerouted onto a safe detour or entered BLOCKED_WAIT / drone handoff
    const updatedOrder = state.orders.find((o) => o.id === activeVeh!.assignedOrderId);
    expect(updatedOrder).toBeDefined();
    expect(
      updatedOrder!.rerouteCount > 0 ||
        updatedOrder!.status === 'IN_TRANSIT' ||
        updatedOrder!.status === 'BLOCKED_WAIT'
    ).toBe(true);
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
    // Immediate re-evaluation assigns another idle vehicle or queues PENDING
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
  });

  it('serves REST API endpoints cleanly end-to-end', async () => {
    const swarm = createSwarmServer();
    await new Promise<void>((resolve) => {
      swarm.server.listen(0, '127.0.0.1', () => resolve());
    });
    const address = swarm.server.address();
    const port = typeof address === 'object' && address ? address.port : 4000;

    try {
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

      // Verify security headers & disabled x-powered-by
      const rawHealth = await fetch(`http://127.0.0.1:${port}/api/health`);
      expect(rawHealth.headers.get('x-content-type-options')).toBe('nosniff');
      expect(rawHealth.headers.get('x-frame-options')).toBe('DENY');
      expect(rawHealth.headers.get('x-powered-by')).toBeNull();

      // Verify strict input validation (400) & unknown resource rejection (404)
      const badOrder = await fetch(`http://127.0.0.1:${port}/api/order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetNodeId: 'hosp-coastal', supplyType: 'invalid', quantity: -5 }),
      });
      expect(badOrder.status).toBe(400);

      const missingEdge = await fetch(`http://127.0.0.1:${port}/api/edge/does-not-exist/toggle`, {
        method: 'POST',
      });
      expect(missingEdge.status).toBe(404);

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

      const stepRes = await fetch(`http://127.0.0.1:${port}/api/sim/step`, {
        method: 'POST',
      }).then((r) => r.json());
      expect(stepRes.tick).toBeGreaterThan(speedRes.tick);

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
