import { useEffect, useState } from 'react';
import { SwarmSimulation } from '../engine/simulation';
import type {
  CopilotResponse,
  HazardSeverity,
  HazardType,
  OrderPriority,
  ScenarioId,
  SimulationState,
  SupplyType,
} from '../shared/types';

type StateListener = (state: SimulationState) => void;

let localSim: SwarmSimulation | null = null;
let localTicker: ReturnType<typeof setInterval> | null = null;
let localAccMs = 0;
const localListeners = new Set<StateListener>();

function notifyLocalListeners(state: SimulationState) {
  for (const listener of localListeners) {
    listener(state);
  }
}

function ensureLocalSimulation(): SwarmSimulation {
  if (!localSim) {
    localSim = new SwarmSimulation('coastal_monsoon');
  }
  if (!localTicker && typeof window !== 'undefined') {
    localTicker = setInterval(() => {
      if (!localSim || !localSim.isRunning()) return;
      const stepMs = 1100 / localSim.getSpeedMultiplier();
      localAccMs += 150;
      if (localAccMs >= stepMs) {
        localAccMs = 0;
        notifyLocalListeners(localSim.step());
      }
    }, 150);
  }
  return localSim;
}

function isLocalMode(): boolean {
  return localSim !== null;
}

async function postJson<T = SimulationState>(url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const contentType = res.headers.get('content-type') ?? '';
  if (!res.ok || !contentType.includes('application/json')) {
    throw new Error(`API error ${res.status}`);
  }
  return (await res.json()) as T;
}

export const swarmApi = {
  getState: async (): Promise<SimulationState> => {
    if (isLocalMode()) return ensureLocalSimulation().getState();
    const res = await fetch('/api/state');
    const contentType = res.headers.get('content-type') ?? '';
    if (!res.ok || !contentType.includes('application/json')) {
      throw new Error('Backend API unavailable');
    }
    return (await res.json()) as SimulationState;
  },
  toggleRunning: async (running?: boolean): Promise<SimulationState> => {
    if (isLocalMode()) {
      const sim = ensureLocalSimulation();
      const next = sim.setRunning(typeof running === 'boolean' ? running : !sim.isRunning());
      notifyLocalListeners(next);
      return next;
    }
    return postJson('/api/sim/toggle', { running });
  },
  setSpeed: async (speed: 1 | 2 | 5): Promise<SimulationState> => {
    if (isLocalMode()) {
      const next = ensureLocalSimulation().setSpeed(speed);
      notifyLocalListeners(next);
      return next;
    }
    return postJson('/api/sim/speed', { speed });
  },
  stepOnce: async (): Promise<SimulationState> => {
    if (isLocalMode()) {
      const next = ensureLocalSimulation().step();
      notifyLocalListeners(next);
      return next;
    }
    return postJson('/api/sim/step');
  },
  loadScenario: async (scenarioId: ScenarioId): Promise<SimulationState> => {
    if (isLocalMode()) {
      const next = ensureLocalSimulation().loadScenario(scenarioId);
      notifyLocalListeners(next);
      return next;
    }
    return postJson('/api/scenario', { scenarioId });
  },
  toggleEdgeClosure: async (edgeId: string): Promise<SimulationState> => {
    if (isLocalMode()) {
      const next = ensureLocalSimulation().toggleEdgeClosure(edgeId);
      notifyLocalListeners(next);
      return next;
    }
    return postJson(`/api/edge/${edgeId}/toggle`);
  },
  injectHazard: async (params: {
    x?: number;
    y?: number;
    type?: HazardType;
    severity?: HazardSeverity;
  }): Promise<SimulationState> => {
    if (isLocalMode()) {
      const next = ensureLocalSimulation().injectHazard(params);
      notifyLocalListeners(next);
      return next;
    }
    return postJson('/api/hazard', params);
  },
  createOrder: async (params: {
    targetNodeId: string;
    supplyType: SupplyType;
    quantity: number;
    priority: OrderPriority;
  }): Promise<SimulationState> => {
    if (isLocalMode()) {
      const next = ensureLocalSimulation().createReliefOrder(params);
      notifyLocalListeners(next);
      return next;
    }
    return postJson('/api/order', params);
  },
  toggleVehicleFault: async (vehicleId: string): Promise<SimulationState> => {
    if (isLocalMode()) {
      const next = ensureLocalSimulation().toggleVehicleFault(vehicleId);
      notifyLocalListeners(next);
      return next;
    }
    return postJson(`/api/vehicle/${vehicleId}/fault`);
  },
  restockDepot: async (depotId: string): Promise<SimulationState> => {
    if (isLocalMode()) {
      const next = ensureLocalSimulation().restockDepot(depotId);
      notifyLocalListeners(next);
      return next;
    }
    return postJson(`/api/depot/${depotId}/restock`);
  },
  forceReoptimize: async (): Promise<SimulationState> => {
    if (isLocalMode()) {
      const next = ensureLocalSimulation().forceReoptimize();
      notifyLocalListeners(next);
      return next;
    }
    return postJson('/api/reoptimize');
  },
  queryCopilot: async (
    prompt: string
  ): Promise<{ reply: CopilotResponse; state: SimulationState }> => {
    if (isLocalMode()) {
      const res = await ensureLocalSimulation().queryCopilot(prompt);
      notifyLocalListeners(res.state);
      return res;
    }
    return postJson<{ reply: CopilotResponse; state: SimulationState }>('/api/copilot', {
      prompt,
    });
  },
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

    const activateBrowserSwarm = () => {
      if (!active) return;
      const sim = ensureLocalSimulation();
      localListeners.add((next) => {
        if (active) setState(next);
      });
      setState(sim.getState());
      setConnected(true);
      setError(null);
    };

    const connectWs = () => {
      if (!active || isLocalMode()) return;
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
        if (!active || isLocalMode()) return;
        wsConnected = false;
        setConnected(false);
        reconnectTimer = setTimeout(connectWs, 1500);
      };

      ws.onerror = () => {
        if (!active || isLocalMode()) return;
        wsConnected = false;
        setConnected(false);
      };
    };

    // Detect backend server first; if static hosting (e.g. Vercel), run autonomous in-browser swarm
    swarmApi
      .getState()
      .then((initial) => {
        if (!active) return;
        setState(initial);
        setError(null);
        connectWs();
        fallbackPoll = setInterval(() => {
          if (!active || wsConnected || isLocalMode()) return;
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
      })
      .catch(() => {
        activateBrowserSwarm();
      });

    return () => {
      active = false;
      localListeners.clear();
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (fallbackPoll) clearInterval(fallbackPoll);
      if (ws) ws.close();
    };
  }, []);

  return { state, setState, connected, error };
}
