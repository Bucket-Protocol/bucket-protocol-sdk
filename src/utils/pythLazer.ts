import { fromHex } from '@mysten/sui/utils';

/**
 * Pyth's Lazer hosts, tried in order. Each serves the same signed data. Override
 * with `pythLazer.endpoint` to go through your own proxy.
 */
export const DEFAULT_LAZER_ENDPOINTS: readonly string[] = Object.freeze([
  'https://pyth-lazer-0.dourolabs.app',
  'https://pyth-lazer-1.dourolabs.app',
  'https://pyth-lazer-2.dourolabs.app',
]);

/** How long one endpoint gets before the next is tried. */
export const LAZER_FETCH_TIMEOUT_MS = 5_000;

/**
 * What `pyth_lazer_rule::feed` reads from a feed. `price` and `exponent` are
 * always required; `confidence` and `feedUpdateTimestamp` are required by the
 * rule's defaults, and a feed missing either one abstains on-chain. A proxy
 * should import this list, not copy it.
 */
export const LAZER_PROPERTIES: readonly string[] = Object.freeze([
  'price',
  'exponent',
  'confidence',
  'feedUpdateTimestamp',
]);

/**
 * How the client reaches Pyth Lazer. Passing this object at all is what turns
 * the Lazer feed on.
 */
export type PythLazerOptions = {
  /** Pyth Pro access token, sent as `Authorization: Bearer …`. Keep it server-side. */
  apiKey?: string;
  /**
   * Base URL, or several tried in order, serving `POST /v1/latest_price`.
   * Defaults to Pyth's own hosts. In a browser, point it at your backend, which
   * adds the token: no `Authorization` header is sent when `apiKey` is unset.
   */
  endpoint?: string | readonly string[];
};

const HEX = /^(?:[0-9a-f]{2})+$/i;

/**
 * The signed `leEcdsa` bytes in a `/v1/latest_price` response body, or `null`
 * when it carries none.
 */
export function lazerUpdateFromResponse(body: unknown): Uint8Array | null {
  const data = (body as { leEcdsa?: { data?: unknown } } | null)?.leEcdsa?.data;
  if (typeof data !== 'string') return null;
  const hex = data.startsWith('0x') ? data.slice(2) : data;
  return HEX.test(hex) ? fromHex(hex) : null;
}

/**
 * Fetch one signed `leEcdsa` update for `feedId`: the bytes
 * `pyth_lazer::parse_and_verify_le_ecdsa_update_v2` takes.
 *
 * One feed per request, because Lazer rejects a whole request when any feed in
 * it cannot be served, and one coin type's outage should not blank the others.
 *
 * Never throws. Every endpoint failing (no token, a timeout, an outage) returns
 * `null`, and the caller leaves Lazer out of the transaction; whether the other
 * sources still make a price is decided on chain.
 */
export async function fetchPythLazerUpdate({
  feedId,
  channel,
  apiKey,
  endpoint = DEFAULT_LAZER_ENDPOINTS,
}: {
  feedId: number;
  channel: string;
  apiKey?: string;
  endpoint?: string | readonly string[];
}): Promise<Uint8Array | null> {
  const endpoints = (typeof endpoint === 'string' ? [endpoint] : endpoint).map((e) => e.replace(/\/+$/, ''));
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const body = JSON.stringify({
    priceFeedIds: [feedId],
    properties: LAZER_PROPERTIES,
    formats: ['leEcdsa'],
    jsonBinaryEncoding: 'hex',
    channel,
  });

  for (const base of endpoints) {
    try {
      const res = await fetch(`${base}/v1/latest_price`, {
        method: 'POST',
        headers,
        body,
        signal: AbortSignal.timeout(LAZER_FETCH_TIMEOUT_MS),
      });
      if (!res.ok) continue;
      const update = lazerUpdateFromResponse(await res.json());
      if (update) return update;
    } catch {
      // Next endpoint.
    }
  }
  return null;
}
