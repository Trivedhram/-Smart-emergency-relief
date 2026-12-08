# AEGIS-SWARM: Autonomous Emergency Response & Supply Chain Logistics Swarm

An AI-powered emergency response and supply chain coordination platform that continuously monitors dynamic weather hazards, audits regional depot inventories, computes risk-weighted safe delivery corridors, and autonomously coordinates relief deliveries through a collaborative 5-agent swarm.

## Specialized AI Agent Architecture

1. **Weather & Hazard Sentinel (`weather-sentinel`)**: Tracks moving flash floods, cyclone cells, and landslides; dynamically scores every road segment (`OPEN` / `DEGRADED` / `BLOCKED`) using hazard proximity and corridor flood vulnerability.
2. **Fleet Telemetry Monitor (`fleet-monitor`)**: Tracks real-time vehicle GPS positions along road/air polylines, fuel burn, weather-adjusted speeds, and triggers immediate reroute signals when corridors fail ahead.
3. **Supplier & Inventory Scout (`inventory-scout`)**: Audits regional depots across 5 essential supply categories (`medical_kits`, `potable_water`, `food_rations`, `generators`, `shelter_kits`), optimizes stock selection, and emits low-stock alerts.
4. **Safe Route Pathfinder (`route-pathfinder`)**: Executes risk-weighted A\* shortest-safe-path routing with all-terrain 4x4 penalties and aerial cargo drone corridor fallback when bridges collapse.
5. **Swarm Logistics Coordinator (`logistics-coordinator`)**: Triages emergency SOS demand (`CRITICAL` > `HIGH` > `MEDIUM`), executes multi-agent dispatch consensus, handles automatic split-load remainders, and orchestrates mid-transit reroutes.

## Google Services Integration

- **Google Gemini 2.5 Flash**: Optional `GEMINI_API_KEY` environment variable enables hybrid tactical SitRep reasoning in the **Swarm Command Copilot** (operates 100% autonomously offline without any key).
- **Google Maps Deep-Links**: Direct coordinate and corridor routing links from every inspected facility and dispatched relief order.
- **Google Cloud Run**: Production multi-stage `Dockerfile` listening on `PORT=8080` with `/api/health` readiness probes.

## Running Locally

```bash
npm install
npm run dev
```

- Frontend Command Center: `http://localhost:5173`
- Backend REST & WebSocket Server: `http://localhost:4000`

## Deploying to Google Cloud Run

```bash
gcloud run deploy aegis-swarm \
  --source . \
  --allow-unauthenticated \
  --port 8080 \
  --region us-central1
```

Optional: pass `--set-env-vars GEMINI_API_KEY=your_key` to enable Gemini 2.5 Flash hybrid Copilot responses.

## Verification

```bash
npm test
npm run build
```
