import { fromHex } from '@mysten/sui/utils';

/**
 * What `pyth_lazer_rule::feed` reads from each feed. `price` and `exponent` are
 * always required; `confidence` and `feedUpdateTimestamp` are required by the
 * rule's defaults, and a feed missing either one abstains on-chain.
 */
export const PYTH_LAZER_PROPERTIES = ['price', 'exponent', 'confidence', 'feedUpdateTimestamp'] as const;

export type PythLazerUpdateRequest = {
  /** Lazer feed ids to include, deduplicated and ascending. */
  feedIds: number[];
  /** Lazer channel, e.g. `fixed_rate@1000ms`. */
  channel: string;
  /** Properties the on-chain rule reads; request all of them. */
  properties: readonly string[];
};

/**
 * How the client obtains Lazer updates. Passing this object at all is what turns
 * the Lazer feed on.
 */
export type PythLazerOptions = {
  /** Pyth Pro access token, sent as `Authorization: Bearer …`. Keep it server-side. */
  apiKey?: string;
  /**
   * Base URL serving `POST /v1/latest_price`. Defaults to Pyth's own; point it at
   * your backend to keep the token out of a browser.
   */
  endpoint?: string;
  /** Overrides the default channel. Every requested feed must publish on it. */
  channel?: string;
  /**
   * Full replacement for the HTTP call: return the raw `leEcdsa` update bytes for
   * the request. `apiKey` and `endpoint` are ignored when this is set.
   */
  fetchUpdate?: (request: PythLazerUpdateRequest) => Promise<Uint8Array>;
};

/**
 * Fetch one signed `leEcdsa` update covering `feedIds` from the Lazer HTTP API.
 * The bytes are what `pyth_lazer::parse_and_verify_le_ecdsa_update_v2` takes.
 */
export async function fetchPythLazerUpdate({
  endpoint,
  apiKey,
  request,
}: {
  endpoint: string;
  apiKey?: string;
  request: PythLazerUpdateRequest;
}): Promise<Uint8Array> {
  const url = `${endpoint.replace(/\/+$/, '')}/v1/latest_price`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
    },
    body: JSON.stringify({
      priceFeedIds: request.feedIds,
      properties: request.properties,
      formats: ['leEcdsa'],
      jsonBinaryEncoding: 'hex',
      channel: request.channel,
    }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Pyth Lazer update fetch failed: ${res.status}${body ? ` ${body.slice(0, 200)}` : ''}`);
  }
  const json = (await res.json()) as { leEcdsa?: { data?: unknown } };
  const hex = json.leEcdsa?.data;
  if (typeof hex !== 'string' || hex.length === 0) {
    throw new Error('Pyth Lazer returned no leEcdsa update data');
  }
  return fromHex(hex);
}
