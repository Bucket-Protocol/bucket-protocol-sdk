import { afterEach, describe, expect, it, vi } from 'vitest';

import { LAZER_CONFIG } from '../../../src/consts/lazer.js';
import { SUPRA_CONFIG } from '../../../src/consts/supra.js';
import { fetchPythLazerUpdate, PYTH_LAZER_PROPERTIES } from '../../../src/utils/pythLazer.js';

const request = { feedIds: [1, 11], channel: 'fixed_rate@1000ms', properties: PYTH_LAZER_PROPERTIES };

function stubFetch(response: Response) {
  const spy = vi.fn<[string, RequestInit], Promise<Response>>(async () => response);
  vi.stubGlobal('fetch', spy);
  return spy;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('unit/fetchPythLazerUpdate', () => {
  it('posts the request the on-chain rule needs and decodes the hex update', async () => {
    const spy = stubFetch(new Response(JSON.stringify({ leEcdsa: { encoding: 'hex', data: '00ff10' } })));

    const bytes = await fetchPythLazerUpdate({ endpoint: 'https://lazer.example', apiKey: 'token', request });

    expect([...bytes]).toEqual([0x00, 0xff, 0x10]);
    const [url, init] = spy.mock.calls[0]!;
    expect(url).toBe('https://lazer.example/v1/latest_price');
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({ 'Content-Type': 'application/json', Authorization: 'Bearer token' });
    expect(JSON.parse(init.body as string)).toEqual({
      priceFeedIds: [1, 11],
      properties: ['price', 'exponent', 'confidence', 'feedUpdateTimestamp'],
      formats: ['leEcdsa'],
      jsonBinaryEncoding: 'hex',
      channel: 'fixed_rate@1000ms',
    });
  });

  it('sends no Authorization header without a token, for a proxy that adds its own', async () => {
    const spy = stubFetch(new Response(JSON.stringify({ leEcdsa: { data: 'ab' } })));

    await fetchPythLazerUpdate({ endpoint: 'https://proxy.example/', request });

    expect(spy.mock.calls[0]![1].headers).toEqual({ 'Content-Type': 'application/json' });
    expect(spy.mock.calls[0]![0]).toBe('https://proxy.example/v1/latest_price');
  });

  it('throws with the status and body on a rejected request', async () => {
    stubFetch(new Response('Feeds do not support channel', { status: 400 }));

    await expect(fetchPythLazerUpdate({ endpoint: 'https://lazer.example', request })).rejects.toThrow(
      'Pyth Lazer update fetch failed: 400 Feeds do not support channel',
    );
  });

  it('throws when the response carries no update', async () => {
    stubFetch(new Response(JSON.stringify({ parsed: {} })));

    await expect(fetchPythLazerUpdate({ endpoint: 'https://lazer.example', request })).rejects.toThrow(
      'no leEcdsa update data',
    );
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
