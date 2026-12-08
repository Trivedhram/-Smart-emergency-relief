import { useEffect, useState } from 'react';
import type {
  CopilotResponse,
  HazardSeverity,
  HazardType,
  OrderPriority,
  ScenarioId,
  SimulationState,
  SupplyType,
} from '../shared/types';

async function postJson<T = SimulationState>(url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    throw new Error(`API error ${res.status}: ${await res.text()}`);
  }
  return (await res.json()) as T;
}

export const swarmApi = {
  getState: async (): Promise<SimulationState> => {
    const res = await fetch('/api/state');
    if (!res.ok) throw new Error('Failed to load simulation state');
    return (await res.json()) as SimulationState;
  },
  toggleRunning: (running?: boolean) => postJson('/api/sim/toggle', { running }),
  setSpeed: (speed: 1 | 2 | 5) => postJson('/api/sim/speed', { speed }),
  stepOnce: () => postJson('/api/sim/step'),
  loadScenario: (scenarioId: ScenarioId) => postJson('/api/scenario', { scenarioId }),
  toggleEdgeClosure: (edgeId: string) => postJson(`/api/edge/${edgeId}/toggle`),
  injectHazard: (params: {
    x?: number;
    y?: number;
    type?: HazardType;
    severity?: HazardSeverity;
  }) => postJson('/api/hazard', params),
  createOrder: (params: {
    targetNodeId: string;
    supplyType: SupplyType;
    quantity: number;
    priority: OrderPriority;
  }) => postJson('/api/order', params),
  toggleVehicleFault: (vehicleId: string) => postJson(`/api/vehicle/${vehicleId}/fault`),
  restockDepot: (depotId: string) => postJson(`/api/depot/${depotId}/restock`),
  forceReoptimize: () => postJson('/api/reoptimize'),
  queryCopilot: (prompt: string) =>
    postJson<{ reply: CopilotResponse; state: SimulationState }>('/api/copilot', { prompt }),
};

export function useSwarmStream() {
  const [state, setState] = useState<SimulationState | null>(null);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    let ws: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let fallbackPoll: ReturnType<typeof setInterval> | null = null;
    let wsConnected = false;

    // Initial HTTP fetch for instant hydration
    swarmApi
      .getState()
      .then((initial) => {
        if (active) {
          setState(initial);
          setError(null);
        }
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Connection failed');
      });

    // HTTP polling fallback when WebSocket is temporarily offline
    fallbackPoll = setInterval(() => {
      if (!active || wsConnected) return;
      swarmApi
        .getState()
        .then((next) => {
          if (active) {
            setState(next);
            setError(null);
          }
        })
        .catch(() => {
          // ignore transient poll errors while reconnecting
        });
    }, 1800);

    const connectWs = () => {
      if (!active) return;
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${protocol}//${window.location.host}/ws`;
      ws = new WebSocket(wsUrl);

      ws.onopen = () => {
        if (active) {
          wsConnected = true;
          setConnected(true);
          setError(null);
        }
      };

      ws.onmessage = (event) => {
        if (!active) return;
        try {
          const msg = JSON.parse(event.data as string) as {
            type: string;
            payload: SimulationState;
          };
          if (msg.type === 'STATE_UPDATE' && msg.payload) {
            setState(msg.payload);
          }
        } catch {
          // ignore malformed frame
        }
      };

      ws.onclose = () => {
        if (!active) return;
        wsConnected = false;
        setConnected(false);
        reconnectTimer = setTimeout(connectWs, 1500);
      };

      ws.onerror = () => {
        if (!active) return;
        wsConnected = false;
        setConnected(false);
      };
    };

    connectWs();

    return () => {
      active = false;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (fallbackPoll) clearInterval(fallbackPoll);
      if (ws) ws.close();
    };
  }, []);

  return { state, setState, connected, error };
}
