import express from 'express';
import cors from 'cors';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';
import { SwarmSimulation } from '../src/engine/simulation.ts';
import {
  isValidScenarioId,
  validateEntityId,
  validateHazardPayload,
  validateOrderPayload,
} from './validation.ts';
import type { SimulationState } from '../src/shared/types.ts';

const rawPort = Number(process.env.PORT ?? 4000);
const PORT = Number.isInteger(rawPort) && rawPort > 0 && rawPort <= 65535 ? rawPort : 4000;
const BASE_TICK_MS = 1100;

function isOriginAllowed(origin: string | undefined): boolean {
  if (!origin) return true;
  const configured = (process.env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (configured.includes(origin)) return true;
  return /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin);
}

export function createSwarmServer() {
  const app = express();
  app.disable('x-powered-by');

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' ws: wss:; frame-src https://maps.google.com https://www.google.com; object-src 'none'; base-uri 'self'; frame-ancestors 'none'"
    );
    next();
  });

  app.use(
    cors({
      origin: (origin, callback) => {
        if (isOriginAllowed(origin)) {
          callback(null, true);
        } else {
          callback(null, false);
        }
      },
    })
  );
  app.use(express.json({ limit: '32kb' }));

  const sim = new SwarmSimulation('coastal_monsoon');
  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 16 * 1024 });

  function broadcastState(state: SimulationState) {
    if (wss.clients.size === 0) return;
    const payload = JSON.stringify({ type: 'STATE_UPDATE', payload: state });
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(payload);
      }
    }
  }

  wss.on('connection', (ws) => {
    ws.on('error', () => {
      // Ignore client disconnect/abort socket errors cleanly
    });
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'STATE_UPDATE', payload: sim.getState() }));
    }
  });

  // Dynamic timer scheduling: wakes only when the next simulation tick is due
  let loopTimer: ReturnType<typeof setTimeout> | null = null;
  let closed = false;

  const scheduleNextTick = () => {
    if (loopTimer) {
      clearTimeout(loopTimer);
      loopTimer = null;
    }
    if (closed || !sim.isRunning()) return;
    const delayMs = Math.round(BASE_TICK_MS / sim.getSpeedMultiplier());
    loopTimer = setTimeout(() => {
      loopTimer = null;
      if (closed || !sim.isRunning()) return;
      const state = sim.step();
      broadcastState(state);
      scheduleNextTick();
    }, delayMs);
  };

  scheduleNextTick();

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      tick: sim.getTick(),
      platform: process.env.K_SERVICE ? 'cloud-run' : 'local',
      geminiConfigured: Boolean(process.env.GEMINI_API_KEY),
    });
  });

  app.get('/api/state', (_req, res) => {
    res.json(sim.getState());
  });

  app.post('/api/sim/toggle', (req, res) => {
    if (req.body?.running !== undefined && typeof req.body.running !== 'boolean') {
      res.status(400).json({ error: 'running must be a boolean' });
      return;
    }
    const requested = typeof req.body?.running === 'boolean' ? req.body.running : !sim.isRunning();
    const state = sim.setRunning(requested);
    scheduleNextTick();
    broadcastState(state);
    res.json(state);
  });

  app.post('/api/sim/speed', (req, res) => {
    const speed = Number(req.body?.speed);
    if (speed !== 1 && speed !== 2 && speed !== 5) {
      res.status(400).json({ error: 'Speed must be 1, 2, or 5' });
      return;
    }
    const state = sim.setSpeed(speed);
    scheduleNextTick();
    broadcastState(state);
    res.json(state);
  });

  app.post('/api/sim/step', (_req, res) => {
    const state = sim.step();
    broadcastState(state);
    res.json(state);
  });

  app.post('/api/scenario', (req, res) => {
    if (!isValidScenarioId(req.body?.scenarioId)) {
      res.status(400).json({ error: 'Invalid scenarioId' });
      return;
    }
    const state = sim.loadScenario(req.body.scenarioId);
    broadcastState(state);
    res.json(state);
  });

  app.post('/api/edge/:id/toggle', (req, res) => {
    if (!validateEntityId(req.params.id) || !sim.hasEdge(req.params.id)) {
      res.status(404).json({ error: 'Road corridor not found' });
      return;
    }
    const state = sim.toggleEdgeClosure(req.params.id);
    broadcastState(state);
    res.json(state);
  });

  app.post('/api/hazard', (req, res) => {
    const parsed = validateHazardPayload(req.body);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    const state = sim.injectHazard(parsed.data);
    broadcastState(state);
    res.json(state);
  });

  app.post('/api/order', (req, res) => {
    const parsed = validateOrderPayload(req.body);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    if (!sim.hasNode(parsed.data.targetNodeId)) {
      res.status(404).json({ error: 'Target relief node not found' });
      return;
    }
    const state = sim.createReliefOrder(parsed.data);
    broadcastState(state);
    res.json(state);
  });

  app.post('/api/vehicle/:id/fault', (req, res) => {
    if (!validateEntityId(req.params.id) || !sim.hasVehicle(req.params.id)) {
      res.status(404).json({ error: 'Vehicle not found' });
      return;
    }
    const state = sim.toggleVehicleFault(req.params.id);
    broadcastState(state);
    res.json(state);
  });

  app.post('/api/depot/:id/restock', (req, res) => {
    if (!validateEntityId(req.params.id) || !sim.hasDepot(req.params.id)) {
      res.status(404).json({ error: 'Depot not found' });
      return;
    }
    const state = sim.restockDepot(req.params.id);
    broadcastState(state);
    res.json(state);
  });

  app.post('/api/reoptimize', (_req, res) => {
    const state = sim.forceReoptimize();
    broadcastState(state);
    res.json(state);
  });

  app.post('/api/copilot', async (req, res) => {
    const rawPrompt = req.body?.prompt;
    if (typeof rawPrompt !== 'string' || rawPrompt.trim().length === 0 || rawPrompt.length > 800) {
      res.status(400).json({ error: 'prompt must be a non-empty string up to 800 characters' });
      return;
    }
    const result = await sim.queryCopilot(rawPrompt.trim());
    broadcastState(result.state);
    res.json(result);
  });

  // Explicit 404 JSON for unmatched API endpoints
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found' });
  });

  // Serve static frontend in production when dist/ exists
  const distDir = path.resolve(process.cwd(), 'dist');
  if (fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  // Safe JSON error handler (prevents stack trace leaks on malformed payloads)
  app.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction
    ) => {
      const status =
        typeof err === 'object' && err !== null && 'status' in err
          ? Number((err as { status: unknown }).status) || 400
          : 500;
      res.status(status).json({ error: status === 400 ? 'Malformed request payload' : 'Internal server error' });
    }
  );

  return {
    app,
    server,
    wss,
    sim,
    close: () => {
      closed = true;
      if (loopTimer) {
        clearTimeout(loopTimer);
        loopTimer = null;
      }
      wss.close();
      server.close();
    },
  };
}

// Start server when run directly
const isMain =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]).toLowerCase() ===
    path.resolve(fileURLToPath(import.meta.url)).toLowerCase();

if (isMain) {
  const { server } = createSwarmServer();
  server.listen(PORT, () => {
    console.log(`[AEGIS-SWARM] Backend & WebSocket server listening on http://localhost:${PORT}`);
  });
}
