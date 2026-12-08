import type { MapNode } from '../shared/types.ts';

/**
 * Converts logical theater map coordinates (x: 0..1000, y: 0..640)
 * into real-world WGS84 latitude/longitude coordinates.
 */
export function coordsToLatLon(x: number, y: number): { lat: number; lon: number } {
  const safeX = Number.isFinite(x) ? Math.max(0, Math.min(1000, x)) : 500;
  const safeY = Number.isFinite(y) ? Math.max(0, Math.min(640, y)) : 320;
  const lat = 29.92 - (safeY / 640) * 0.34;
  const lon = -95.70 + (safeX / 1000) * 0.80;
  return {
    lat: Math.round(lat * 100000) / 100000,
    lon: Math.round(lon * 100000) / 100000,
  };
}

/**
 * Generates a Google Maps location deep-link for a facility node.
 */
export function buildGoogleMapsNodeUrl(node: Pick<MapNode, 'coords'>): string {
  const lat = node.coords.lat.toFixed(5);
  const lon = node.coords.lon.toFixed(5);
  return `https://www.google.com/maps/search/?api=1&query=${lat},${lon}`;
}

/**
 * Generates a Google Maps location deep-link for arbitrary WGS84 coordinates.
 */
export function buildGoogleMapsPointUrl(lat: number, lon: number): string {
  const safeLat = Number.isFinite(lat) ? lat : 29.75;
  const safeLon = Number.isFinite(lon) ? lon : -95.3;
  return `https://www.google.com/maps/search/?api=1&query=${safeLat.toFixed(5)},${safeLon.toFixed(5)}`;
}

/**
 * Generates a Google Maps directions deep-link between supplier depot and relief target.
 */
export function buildGoogleMapsRouteUrl(
  origin: Pick<MapNode, 'coords'>,
  destination: Pick<MapNode, 'coords'>
): string {
  const oLat = origin.coords.lat.toFixed(5);
  const oLon = origin.coords.lon.toFixed(5);
  const dLat = destination.coords.lat.toFixed(5);
  const dLon = destination.coords.lon.toFixed(5);
  return `https://www.google.com/maps/dir/?api=1&origin=${oLat},${oLon}&destination=${dLat},${dLon}&travelmode=driving`;
}

/**
 * Generates an embedded Google Maps URL centered on a coordinate (no API key required).
 */
export function buildGoogleMapsEmbedUrl(lat: number, lon: number, zoom = 11): string {
  const safeLat = Number.isFinite(lat) ? lat : 29.75;
  const safeLon = Number.isFinite(lon) ? lon : -95.3;
  const safeZoom = Number.isFinite(zoom) ? Math.max(1, Math.min(20, Math.round(zoom))) : 11;
  return `https://maps.google.com/maps?q=${safeLat.toFixed(5)},${safeLon.toFixed(5)}&z=${safeZoom}&output=embed`;
}

/**
 * Generates an embedded Google Maps driving-route URL between origin and destination.
 */
export function buildGoogleMapsDirectionsEmbedUrl(
  origin: Pick<MapNode, 'coords'>,
  destination: Pick<MapNode, 'coords'>
): string {
  const oLat = origin.coords.lat.toFixed(5);
  const oLon = origin.coords.lon.toFixed(5);
  const dLat = destination.coords.lat.toFixed(5);
  const dLon = destination.coords.lon.toFixed(5);
  return `https://maps.google.com/maps?saddr=${oLat},${oLon}&daddr=${dLat},${dLon}&output=embed`;
}

export function getGeminiApiKey(): string | undefined {
  if (typeof process === 'undefined') return undefined;
  const key = process.env?.GEMINI_API_KEY?.trim();
  return key ? key : undefined;
}

/**
 * Invokes Google Gemini 2.5 Flash for grounded emergency logistics SitRep reasoning.
 * Reads GEMINI_API_KEY strictly from environment variables and times out safely.
 */
export async function queryGeminiTacticalBriefing(
  userPrompt: string,
  groundedSitrep: string
): Promise<string | null> {
  const apiKey = getGeminiApiKey();
  if (!apiKey) return null;

  const endpoint =
    'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent';

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    signal: AbortSignal.timeout(8000),
    body: JSON.stringify({
      contents: [
        {
          role: 'user',
          parts: [
            {
              text: [
                'You are the Swarm Logistics Coordinator for an autonomous disaster relief platform.',
                'Respond concisely using ONLY the verified telemetry below. Do not invent facts.',
                '',
                'VERIFIED TELEMETRY:',
                groundedSitrep,
                '',
                'OPERATOR QUERY:',
                userPrompt.slice(0, 800),
              ].join('\n'),
            },
          ],
        },
      ],
      generationConfig: {
        temperature: 0.2,
        maxOutputTokens: 320,
      },
    }),
  });

  if (!response.ok) return null;
  const data = (await response.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  return data.candidates?.[0]?.content?.parts?.[0]?.text?.trim() ?? null;
}
