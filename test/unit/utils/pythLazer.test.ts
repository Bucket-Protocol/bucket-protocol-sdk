import { afterEach, describe, expect, it, vi } from 'vitest';

import { LAZER_CONFIG } from '../../../src/consts/lazer.js';
import { SUPRA_CONFIG } from '../../../src/consts/supra.js';
import {
  DEFAULT_LAZER_ENDPOINTS,
  fetchPythLazerUpdate,
  lazerUpdateFromResponse,
} from '../../../src/utils/pythLazer.js';

const channel = 'fixed_rate@1000ms';
const ok = (data: unknown) => new Response(JSON.stringify({ leEcdsa: { encoding: 'hex', data } }));

function stubFetch(...responses: (Response | Error)[]) {
  const spy = vi.fn<[string, RequestInit], Promise<Response>>(async () => {
    const next = responses.shift();
    if (!next) throw new Error('unexpected fetch');
    if (next instanceof Error) throw next;
    return next;
  });
  vi.stubGlobal('fetch', spy);
  return spy;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('unit/fetchPythLazerUpdate', () => {
  it('posts the request the on-chain rule needs and decodes the hex update', async () => {
    const spy = stubFetch(ok('00ff10'));

    const bytes = await fetchPythLazerUpdate({
      feedId: 11,
      channel,
      apiKey: 'token',
      endpoint: 'https://lazer.example',
    });

    expect([...bytes!]).toEqual([0x00, 0xff, 0x10]);
    const [url, init] = spy.mock.calls[0]!;
    expect(url).toBe('https://lazer.example/v1/latest_price');
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({ 'Content-Type': 'application/json', Authorization: 'Bearer token' });
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(init.body as string)).toEqual({
      priceFeedIds: [11],
      properties: ['price', 'exponent', 'confidence', 'feedUpdateTimestamp'],
      formats: ['leEcdsa'],
      jsonBinaryEncoding: 'hex',
      channel,
    });
  });

  it('sends no Authorization header without a token, for a proxy that adds its own', async () => {
    const spy = stubFetch(ok('ab'));

    await fetchPythLazerUpdate({ feedId: 7, channel, endpoint: 'https://proxy.example/lazer/' });

    expect(spy.mock.calls[0]![1].headers).toEqual({ 'Content-Type': 'application/json' });
    expect(spy.mock.calls[0]![0]).toBe('https://proxy.example/lazer/v1/latest_price');
  });

  it("defaults to Pyth's hosts and falls through them in order", async () => {
    const spy = stubFetch(new Response('down', { status: 503 }), new TypeError('network down'), ok('0x0a'));

    const bytes = await fetchPythLazerUpdate({ feedId: 1, channel, apiKey: 'token' });

    expect([...bytes!]).toEqual([0x0a]);
    expect(spy.mock.calls.map(([url]) => url)).toEqual(
      DEFAULT_LAZER_ENDPOINTS.map((endpoint) => `${endpoint}/v1/latest_price`),
    );
  });

  it('treats a 200 without a signed update as a failure and moves on', async () => {
    const spy = stubFetch(new Response(JSON.stringify({ parsed: {} })), ok('beef'));

    const bytes = await fetchPythLazerUpdate({
      feedId: 1,
      channel,
      endpoint: ['https://a.example', 'https://b.example'],
    });

    expect([...bytes!]).toEqual([0xbe, 0xef]);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('returns null, without throwing, when every endpoint fails', async () => {
    stubFetch(new Response('unauthorized', { status: 401 }), new Error('timeout'), new Response('not json'));

    await expect(fetchPythLazerUpdate({ feedId: 1, channel })).resolves.toBeNull();
  });
});

describe('unit/lazerUpdateFromResponse', () => {
  it('rejects anything that is not well-formed hex', () => {
    expect(lazerUpdateFromResponse(null)).toBeNull();
    expect(lazerUpdateFromResponse({ leEcdsa: {} })).toBeNull();
    expect(lazerUpdateFromResponse({ leEcdsa: { data: '' } })).toBeNull();
    expect(lazerUpdateFromResponse({ leEcdsa: { data: 'abc' } })).toBeNull();
    expect(lazerUpdateFromResponse({ leEcdsa: { data: 'zz' } })).toBeNull();
    expect(lazerUpdateFromResponse({ leEcdsa: { data: 42 } })).toBeNull();
  });
});

describe('unit/LAZER_CONFIG', () => {
  const lazer = LAZER_CONFIG.mainnet!;

  it('carries the 14 feed ids set on chain, as valid u32 ids on normalized coin types', () => {
    expect(lazer.feedIds.size).toBe(14);
    for (const [coinType, feedId] of lazer.feedIds) {
      expect(coinType).toMatch(/^0x[0-9a-f]{64}::\w+::\w+$/);
      expect(Number.isInteger(feedId) && feedId > 0 && feedId <= 0xffffffff).toBe(true);
    }
  });

  it('gives the BTC wrappers and the USDC proxy the same feed as on chain', () => {
    const idOf = (suffix: string) => [...lazer.feedIds].filter(([coinType]) => coinType.endsWith(suffix));
    expect(idOf('::btc::BTC').map(([, feedId]) => feedId)).toEqual([1, 1]);
    expect(idOf('::xbtc::XBTC')[0]![1]).toBe(1);
    expect(idOf('::wbtc::WBTC')[0]![1]).toBe(1);
    expect(idOf('::up_usd::UP_USD')[0]![1]).toBe(idOf('::usdc::USDC')[0]![1]);
  });

  it('leaves out SCA, which Supra prices but Lazer does not', () => {
    const sca = [...SUPRA_CONFIG.mainnet!.coinTypes].find((coinType) => coinType.endsWith('::sca::SCA'));
    expect(sca).toBeDefined();
    expect(lazer.feedIds.has(sca!)).toBe(false);
  });

  it('is not deployed on testnet', () => {
    expect(LAZER_CONFIG.testnet).toBeUndefined();
  });
});
