import type { MapNode } from '../shared/types.ts';

/**
 * Generates a Google Maps location deep-link for a facility node.
 */
export function buildGoogleMapsNodeUrl(node: Pick<MapNode, 'coords'>): string {
  const lat = node.coords.lat.toFixed(5);
  const lon = node.coords.lon.toFixed(5);
  return `https://www.google.com/maps/search/?api=1&query=${lat},${lon}`;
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
 * Invokes Google Gemini 2.5 Flash for grounded emergency logistics SitRep reasoning.
 * Reads GEMINI_API_KEY strictly from environment variables and times out safely.
 */
export async function queryGeminiTacticalBriefing(
  userPrompt: string,
  groundedSitrep: string
): Promise<string | null> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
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
