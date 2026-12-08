import { useEffect, useState } from 'react';
import type { SwarmSimulation } from '../engine/simulation';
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
let localTimer: ReturnType<typeof setTimeout> | null = null;
const localListeners = new Set<StateListener>();

function notifyLocalListeners(state: SimulationState) {
  for (const listener of localListeners) {
    listener(state);
  }
}

function scheduleLocalTick() {
  if (localTimer) {
    clearTimeout(localTimer);
    localTimer = null;
  }
  if (!localSim || !localSim.isRunning() || typeof window === 'undefined') return;
  const delayMs = Math.round(1100 / localSim.getSpeedMultiplier());
  localTimer = setTimeout(() => {
    localTimer = null;
    if (!localSim || !localSim.isRunning()) return;
    notifyLocalListeners(localSim.step());
    scheduleLocalTick();
  }, delayMs);
}

async function ensureLocalSimulation(): Promise<SwarmSimulation> {
  if (!localSim) {
    const { SwarmSimulation: SimClass } = await import('../engine/simulation');
    localSim = new SimClass('coastal_monsoon');
  }
  scheduleLocalTick();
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

async function runAction(
  localAction: (sim: SwarmSimulation) => SimulationState,
  remoteUrl: string,
  remoteBody?: unknown
): Promise<SimulationState> {
  if (isLocalMode()) {
    const sim = await ensureLocalSimulation();
    const next = localAction(sim);
    scheduleLocalTick();
    notifyLocalListeners(next);
    return next;
  }
  return postJson(remoteUrl, remoteBody);
}

export const swarmApi = {
  getState: async (): Promise<SimulationState> => {
    if (isLocalMode()) return (await ensureLocalSimulation()).getState();
    const res = await fetch('/api/state');
    const contentType = res.headers.get('content-type') ?? '';
    if (!res.ok || !contentType.includes('application/json')) {
      throw new Error('Backend API unavailable');
    }
    return (await res.json()) as SimulationState;
  },
  toggleRunning: (running?: boolean): Promise<SimulationState> =>
    runAction(
      (sim) => sim.setRunning(typeof running === 'boolean' ? running : !sim.isRunning()),
      '/api/sim/toggle',
      { running }
    ),
  setSpeed: (speed: 1 | 2 | 5): Promise<SimulationState> =>
    runAction((sim) => sim.setSpeed(speed), '/api/sim/speed', { speed }),
  stepOnce: (): Promise<SimulationState> =>
    runAction((sim) => sim.step(), '/api/sim/step'),
  loadScenario: (scenarioId: ScenarioId): Promise<SimulationState> =>
    runAction((sim) => sim.loadScenario(scenarioId), '/api/scenario', { scenarioId }),
  toggleEdgeClosure: (edgeId: string): Promise<SimulationState> =>
    runAction((sim) => sim.toggleEdgeClosure(edgeId), `/api/edge/${encodeURIComponent(edgeId)}/toggle`),
  injectHazard: (params: {
    x?: number;
    y?: number;
    type?: HazardType;
    severity?: HazardSeverity;
  }): Promise<SimulationState> =>
    runAction((sim) => sim.injectHazard(params), '/api/hazard', params),
  createOrder: (params: {
    targetNodeId: string;
    supplyType: SupplyType;
    quantity: number;
    priority: OrderPriority;
  }): Promise<SimulationState> =>
    runAction((sim) => sim.createReliefOrder(params), '/api/order', params),
  toggleVehicleFault: (vehicleId: string): Promise<SimulationState> =>
    runAction(
      (sim) => sim.toggleVehicleFault(vehicleId),
      `/api/vehicle/${encodeURIComponent(vehicleId)}/fault`
    ),
  restockDepot: (depotId: string): Promise<SimulationState> =>
    runAction(
      (sim) => sim.restockDepot(depotId),
      `/api/depot/${encodeURIComponent(depotId)}/restock`
    ),
  forceReoptimize: (): Promise<SimulationState> =>
    runAction((sim) => sim.forceReoptimize(), '/api/reoptimize'),
  queryCopilot: async (
    prompt: string
  ): Promise<{ reply: CopilotResponse; state: SimulationState }> => {
    if (isLocalMode()) {
      const sim = await ensureLocalSimulation();
      const res = await sim.queryCopilot(prompt);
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

    const activateBrowserSwarm = async () => {
      try {
        const sim = await ensureLocalSimulation();
        if (!active) return;
        localListeners.add((next) => {
          if (active) setState(next);
        });
        setState(sim.getState());
        setConnected(true);
        setError(null);
      } catch (err) {
        if (active) {
          setError(err instanceof Error ? err.message : 'Unable to start simulation');
        }
      }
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
        void activateBrowserSwarm();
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
