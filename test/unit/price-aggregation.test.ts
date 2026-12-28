/**
 * Unit tests for the PTB shape `aggregateBasicPrices` builds.
 *
 * Pyth's price-object lookup is mocked, so these assert command
 * order and coverage without touching the network. The invariant under test is the
 * LST one: `<lst>_rule::feed` takes the aggregated `PriceResult<SUI>`, so
 * `aggregate<SUI>` has to be an earlier command in the same PTB — including when
 * the caller asks for an LST on its own and never mentions SUI.
 */
import type { SuiGrpcClient } from '@mysten/sui/grpc';
import { Transaction } from '@mysten/sui/transactions';
import { normalizeStructTag } from '@mysten/sui/utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BucketClient } from '../../src/client.js';
import type { AggregatorObjectInfo, ConfigType, SharedObjectRef } from '../../src/types/index.js';
import * as pyth from '../../src/utils/pyth.js';
import type { PythLazerOptions } from '../../src/utils/pythLazer.js';

const SUI = normalizeStructTag('0x2::sui::SUI');
const HASUI = normalizeStructTag('0xbde4ba4c2e274a60ce15c1cfff9e5c42e41654ac8b6d906a57efa4bd3c29f47d::hasui::HASUI');
const VSUI = normalizeStructTag('0x549e8b69270defbfafd4f94e17ec44cdbdd99820b33bda2278dea3b9a32d3f55::cert::CERT');
const USDC = normalizeStructTag('0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC');
/**
 * An sCoin over an LST. No such aggregator is listed on mainnet today — every
 * derivative there sits on a plain Pyth coin type — so this fixture stands in for
 * the one listing that would stack the two rules: the sCoin rule needs the
 * aggregated haSUI price, which in turn needs the aggregated SUI price.
 */
const SCALLOP_HASUI = normalizeStructTag(`${'0x' + 'a'.repeat(64)}::scallop_hasui::SCALLOP_HASUI`);

const address = (n: number) => `0x${n.toString(16).padStart(64, '0')}`;
const sharedRef = (n: number, mutable = false): SharedObjectRef => ({
  objectId: address(n),
  initialSharedVersion: '1',
  mutable,
});
const pythAggregator = (n: number): AggregatorObjectInfo => ({
  Pyth: { priceAggregator: sharedRef(n), pythPriceId: address(n) },
});

const asSuiClient = (m: unknown) => m as unknown as SuiGrpcClient;

function priceConfig(): ConfigType {
  const emptyRef = sharedRef(0);
  return {
    PYTH_STATE_ID: address(0x11),
    WORMHOLE_STATE_ID: address(0x12),
    PYTH_RULE_PACKAGE_ID: address(0x13),
    PYTH_RULE_CONFIG_OBJ: sharedRef(0x14),
    ORIGINAL_FRAMEWORK_PACKAGE_ID: address(0x20),
    ORIGINAL_USDB_PACKAGE_ID: address(0x21),
    ORIGINAL_ORACLE_PACKAGE_ID: address(0x22),
    ORIGINAL_CDP_PACKAGE_ID: address(0x23),
    ORIGINAL_PSM_PACKAGE_ID: address(0x24),
    ORIGINAL_FLASH_PACKAGE_ID: address(0x25),
    ORIGINAL_SAVING_PACKAGE_ID: address(0x26),
    ORIGINAL_SAVING_INCENTIVE_PACKAGE_ID: address(0x27),
    ORIGINAL_BORROW_INCENTIVE_PACKAGE_ID: address(0x28),
    ORIGINAL_BLACKLIST_PACKAGE_ID: address(0x29),
    FRAMEWORK_PACKAGE_ID: address(0x30),
    USDB_PACKAGE_ID: address(0x31),
    ORACLE_PACKAGE_ID: address(0x32),
    CDP_PACKAGE_ID: address(0x33),
    PSM_PACKAGE_ID: address(0x34),
    FLASH_PACKAGE_ID: address(0x35),
    SAVING_PACKAGE_ID: address(0x36),
    SAVING_INCENTIVE_PACKAGE_ID: address(0x37),
    BORROW_INCENTIVE_PACKAGE_ID: address(0x38),
    BLACKLIST_PACKAGE_ID: address(0x39),
    TREASURY_OBJ: sharedRef(0x40, true),
    VAULT_REWARDER_REGISTRY: emptyRef,
    SAVING_POOL_INCENTIVE_GLOBAL_CONFIG_OBJ: emptyRef,
    FLASH_GLOBAL_CONFIG_OBJ: sharedRef(0x41, true),
    BLACKLIST_OBJ: emptyRef,
    AGGREGATOR_OBJS: {
      [SUI]: pythAggregator(0x50),
      [HASUI]: pythAggregator(0x51),
      [VSUI]: pythAggregator(0x52),
      [USDC]: pythAggregator(0x53),
      [SCALLOP_HASUI]: {
        DerivativeInfo: {
          priceAggregator: sharedRef(0x54),
          underlying_coin_type: HASUI,
          derivative_kind: 'sCoin',
        },
      },
    },
    VAULT_OBJS: {},
    SAVING_POOL_OBJS: {},
    PSM_POOL_OBJS: {},
    PRICE_OBJS: {
      scoin: {
        SCOIN: {
          package: address(0x60),
          scoin_rule_config: sharedRef(0x61),
          scallop_version: sharedRef(0x62),
          scallop_market: sharedRef(0x63, true),
        },
      },
    },
  };
}

/** `module::function` per Move call, in PTB order, with its type arguments. */
function moveCalls(tx: Transaction): { target: string; typeArguments: readonly string[] }[] {
  return tx.getData().commands.flatMap((command) =>
    command.$kind === 'MoveCall'
      ? [
          {
            target: `${command.MoveCall.module}::${command.MoveCall.function}`,
            typeArguments: command.MoveCall.typeArguments,
          },
        ]
      : [],
  );
}

/** Index of the `aggregate<coinType>` call, or -1. */
function aggregateIndex(tx: Transaction, coinType: string): number {
  return moveCalls(tx).findIndex(
    (call) => call.target === 'aggregator::aggregate' && normalizeStructTag(call.typeArguments[0] ?? '') === coinType,
  );
}

/**
 * Object id of the `PriceInfoObject` handed to `pyth_rule::feed<coinType>`.
 *
 * The mocked `resolvePythPriceInfoObjectIds` returns each feed id as its own object
 * id, so this traces a coin type back to the Pyth feed it was actually priced
 * from — the alignment between the feed-id list and the collector loop.
 */
function pythFeedObjectId(tx: Transaction, coinType: string): string | undefined {
  const data = tx.getData();
  const call = data.commands.find(
    (command) =>
      command.$kind === 'MoveCall' &&
      command.MoveCall.module === 'pyth_rule' &&
      command.MoveCall.function === 'feed' &&
      normalizeStructTag(command.MoveCall.typeArguments[0] ?? '') === coinType,
  );
  if (call?.$kind !== 'MoveCall') return undefined;
  const priceInfoArg = call.MoveCall.arguments.at(-1);
  if (priceInfoArg?.$kind !== 'Input') return undefined;
  const input = data.inputs[priceInfoArg.Input];
  return input?.$kind === 'UnresolvedObject' ? input.UnresolvedObject.objectId : undefined;
}

/** Index among all commands (not just Move calls) of `pyth_lazer_rule::feed<coinType>`. */
function feedIndexInCommands(tx: Transaction, coinType: string): number {
  return tx
    .getData()
    .commands.findIndex(
      (command) =>
        command.$kind === 'MoveCall' &&
        command.MoveCall.module === 'pyth_lazer_rule' &&
        normalizeStructTag(command.MoveCall.typeArguments[0] ?? '') === coinType,
    );
}

function makeClient(pythLazer?: PythLazerOptions) {
  return new BucketClient({
    suiClient: asSuiClient({}),
    network: 'mainnet',
    config: priceConfig(),
    pythLazer,
  });
}

beforeEach(() => {
  // Return each feed id as its own price info object id, so a coin type can be
  // traced back to the feed it was priced from.
  vi.spyOn(pyth, 'resolvePythPriceInfoObjectIds').mockImplementation(async (_client, _state, feedIds) => [...feedIds]);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('unit/aggregateBasicPrices', () => {
  it('pulls SUI into the PTB for an LST-only request, and does not return it', async () => {
    const tx = new Transaction();
    const results = await makeClient().aggregateBasicPrices(tx, { coinTypes: [HASUI] });

    // The caller asked for one price and gets one back — SUI is an implementation
    // detail of the haSUI rule, not a result.
    expect(results).toHaveLength(1);

    const calls = moveCalls(tx);
    expect(calls.filter((call) => call.target === 'hasui_rule::feed')).toHaveLength(1);
    expect(aggregateIndex(tx, SUI)).toBeGreaterThanOrEqual(0);
    // The rule reads the aggregated SUI price, so that command has to come first.
    expect(aggregateIndex(tx, SUI)).toBeLessThan(calls.findIndex((call) => call.target === 'hasui_rule::feed'));
    expect(aggregateIndex(tx, SUI)).toBeLessThan(aggregateIndex(tx, HASUI));
  });

  it('does not aggregate SUI twice when the caller asks for it alongside an LST', async () => {
    const tx = new Transaction();
    const results = await makeClient().aggregateBasicPrices(tx, { coinTypes: [SUI, HASUI] });

    expect(results).toHaveLength(2);
    const calls = moveCalls(tx);
    expect(
      calls.filter(
        (call) => call.target === 'collector::new' && normalizeStructTag(call.typeArguments[0] ?? '') === SUI,
      ),
    ).toHaveLength(1);
    expect(aggregateIndex(tx, SUI)).toBeLessThan(aggregateIndex(tx, HASUI));
  });

  it('shares one SUI price across several LSTs', async () => {
    const tx = new Transaction();
    const results = await makeClient().aggregateBasicPrices(tx, { coinTypes: [HASUI, VSUI] });

    expect(results).toHaveLength(2);
    const calls = moveCalls(tx);
    expect(
      calls.filter((call) => call.target === 'aggregator::aggregate' && call.typeArguments[0] === SUI),
    ).toHaveLength(1);
    expect(aggregateIndex(tx, SUI)).toBeLessThan(calls.findIndex((call) => call.target === 'hasui_rule::feed'));
    expect(aggregateIndex(tx, SUI)).toBeLessThan(calls.findIndex((call) => call.target === 'vsui_rule::feed'));
  });

  it('returns results in the caller order, not the build order', async () => {
    const tx = new Transaction();
    // haSUI is built last (it needs SUI), so build order and caller order differ.
    const [hasuiResult, usdcResult] = await makeClient().aggregateBasicPrices(tx, { coinTypes: [HASUI, USDC] });

    expect(hasuiResult).toBeDefined();
    expect(usdcResult).toBeDefined();
    expect(hasuiResult?.$kind).toBe('Result');
    expect(hasuiResult?.Result).toBe(aggregateIndex(tx, HASUI));
    expect(usdcResult?.Result).toBe(aggregateIndex(tx, USDC));
    expect(aggregateIndex(tx, USDC)).toBeLessThan(aggregateIndex(tx, HASUI));
  });

  it('prices each coin type from its own Pyth feed once SUI is pulled in', async () => {
    const tx = new Transaction();
    // The pulled-in SUI is appended past the caller's list, so a feed id read by
    // position would hand haSUI the wrong price info object.
    await makeClient().aggregateBasicPrices(tx, { coinTypes: [HASUI, USDC] });

    expect(pythFeedObjectId(tx, HASUI)).toBe(address(0x51));
    expect(pythFeedObjectId(tx, USDC)).toBe(address(0x53));
    expect(pythFeedObjectId(tx, SUI)).toBe(address(0x50));
  });

  it('leaves a non-LST request untouched', async () => {
    const tx = new Transaction();
    const results = await makeClient().aggregateBasicPrices(tx, { coinTypes: [USDC] });

    expect(results).toHaveLength(1);
    const calls = moveCalls(tx);
    expect(calls.some((call) => call.target.endsWith('_rule::feed') && call.target.startsWith('hasui'))).toBe(false);
    expect(aggregateIndex(tx, SUI)).toBe(-1);
  });

  it('still rejects a derivative, which has no Pyth feed of its own', async () => {
    const tx = new Transaction();
    await expect(makeClient().aggregateBasicPrices(tx, { coinTypes: [SCALLOP_HASUI] })).rejects.toThrow(
      'has no basic price',
    );
  });
});

/**
 * The SDK pushes no Pyth update: the PTB reads Pyth's price objects as they stand.
 * The freshness decision is on-chain: `pyth_rule::feed` abstains on a stale
 * reading, and `aggregate` aborts `ERiskyPrice` if nothing left clears the weight
 * threshold.
 */
describe('unit/aggregateBasicPrices Pyth read', () => {
  it('feeds pyth_rule, because omitting it aborts EMissingPriceSource', async () => {
    const tx = new Transaction();

    const results = await makeClient().aggregateBasicPrices(tx, { coinTypes: [USDC] });

    expect(results).toHaveLength(1);
    const calls = moveCalls(tx);
    // Abstaining counts as collected; omitting the call does not.
    expect(calls.filter((call) => call.target === 'pyth_rule::feed')).toHaveLength(1);
    expect(aggregateIndex(tx, USDC)).toBeGreaterThanOrEqual(0);
    expect(pythFeedObjectId(tx, USDC)).toBe(address(0x53));
  });

  it('adds no VAA verify, no price update and no update fee', async () => {
    const tx = new Transaction();

    await makeClient().aggregateBasicPrices(tx, { coinTypes: [HASUI] });

    const targets = moveCalls(tx).map((call) => call.target);
    expect(targets).not.toContain('vaa::parse_and_verify');
    expect(targets).not.toContain('pyth::update_single_price_feed');
    expect(tx.getData().commands.some((command) => command.$kind === 'SplitCoins')).toBe(false);
  });

  it('does not call any off-chain endpoint', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const tx = new Transaction();

    try {
      await makeClient().aggregateBasicPrices(tx, { coinTypes: [HASUI, USDC] });
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('propagates a missing price object instead of building a malformed PTB', async () => {
    vi.spyOn(pyth, 'resolvePythPriceInfoObjectIds').mockRejectedValue(
      new Error('Price feed 0x… not found; create it first'),
    );
    const tx = new Transaction();

    await expect(makeClient().aggregateBasicPrices(tx, { coinTypes: [USDC] })).rejects.toThrow(
      'not found; create it first',
    );
    expect(tx.getData().commands).toHaveLength(0);
  });
});

/**
 * Lazer is the one source that needs off-chain data: a signed update per feed,
 * verified on chain, then read by `pyth_lazer_rule::feed<T>`. It is attempted
 * only when the client was given `pythLazer` options, and it is fail-soft: a
 * feed that cannot be fetched is left out and everything else is still fed.
 */
describe('unit/aggregateBasicPrices Pyth Lazer', () => {
  const feedIndex = (tx: Transaction, coinType: string) =>
    moveCalls(tx).findIndex(
      (call) => call.target === 'pyth_lazer_rule::feed' && normalizeStructTag(call.typeArguments[0] ?? '') === coinType,
    );
  const verifyIndexes = (tx: Transaction) =>
    moveCalls(tx).flatMap((call, index) =>
      call.target === 'pyth_lazer::parse_and_verify_le_ecdsa_update_v2' ? [index] : [],
    );
  /** Serves `0x<feedId as one byte>` for each feed, except those in `failing`. */
  function stubLazer(failing: number[] = []) {
    const spy = vi.fn<[string, RequestInit], Promise<Response>>(async (_url, init) => {
      const feedId = (JSON.parse(init.body as string) as { priceFeedIds: number[] }).priceFeedIds[0]!;
      if (failing.includes(feedId)) return new Response('unauthorized', { status: 401 });
      return new Response(JSON.stringify({ leEcdsa: { data: feedId.toString(16).padStart(2, '0') } }));
    });
    vi.stubGlobal('fetch', spy);
    return spy;
  }
  const requestedFeedIds = (spy: ReturnType<typeof stubLazer>) =>
    spy.mock.calls.map(([, init]) => (JSON.parse(init.body as string) as { priceFeedIds: number[] }).priceFeedIds);
  const lazer: PythLazerOptions = { endpoint: 'https://proxy.example/lazer' };

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('adds no Lazer call and fetches nothing without pythLazer options', async () => {
    const spy = stubLazer();
    const tx = new Transaction();
    await makeClient().aggregateBasicPrices(tx, { coinTypes: [SUI, USDC] });

    expect(spy).not.toHaveBeenCalled();
    const targets = moveCalls(tx).map((call) => call.target);
    expect(targets).not.toContain('pyth_lazer::parse_and_verify_le_ecdsa_update_v2');
    expect(targets).not.toContain('pyth_lazer_rule::feed');
    expect(targets.filter((target) => target === 'pyth_rule::feed')).toHaveLength(2);
  });

  it('fetches and verifies one update per feed, ahead of every collector', async () => {
    const spy = stubLazer();
    const tx = new Transaction();
    await makeClient(lazer).aggregateBasicPrices(tx, { coinTypes: [USDC, SUI] });

    // SUI is 11 and USDC 7 on chain: one request each, one feed per request.
    expect(requestedFeedIds(spy).sort()).toEqual([[11], [7]]);
    expect(verifyIndexes(tx)).toEqual([0, 1]);
    for (const coinType of [SUI, USDC]) {
      expect(feedIndex(tx, coinType)).toBeGreaterThan(1);
      expect(feedIndex(tx, coinType)).toBeLessThan(aggregateIndex(tx, coinType));
    }
  });

  it('hands each coin type the update fetched for its own feed', async () => {
    stubLazer();
    const tx = new Transaction();
    await makeClient(lazer).aggregateBasicPrices(tx, { coinTypes: [SUI, USDC] });

    const data = tx.getData();
    for (const [coinType, feedId] of [
      [SUI, 11],
      [USDC, 7],
    ] as const) {
      const feed = data.commands[feedIndexInCommands(tx, coinType)];
      if (feed?.$kind !== 'MoveCall') throw new Error('expected a pyth_lazer_rule::feed call');
      const updateArg = feed.MoveCall.arguments.at(-1);
      if (updateArg?.$kind !== 'Result') throw new Error('expected the verify result');
      const verify = data.commands[updateArg.Result];
      if (verify?.$kind !== 'MoveCall') throw new Error('expected the verify call');
      expect(verify.MoveCall.function).toBe('parse_and_verify_le_ecdsa_update_v2');
      const bytesArg = verify.MoveCall.arguments.at(-1);
      const input = bytesArg?.$kind === 'Input' ? data.inputs[bytesArg.Input] : undefined;
      // vector<u8> BCS: a ULEB length byte, then the bytes.
      expect(input?.$kind === 'Pure' ? input.Pure.bytes : undefined).toBe(Buffer.from([1, feedId]).toString('base64'));
    }
  });

  it('asks only for feeds that exist: haSUI has none, the SUI it pulls in does', async () => {
    const spy = stubLazer();
    const tx = new Transaction();
    await makeClient(lazer).aggregateBasicPrices(tx, { coinTypes: [HASUI] });

    expect(requestedFeedIds(spy)).toEqual([[11]]);
    expect(feedIndex(tx, HASUI)).toBe(-1);
    expect(feedIndex(tx, SUI)).toBeGreaterThan(0);
  });

  it('reuses a verified update for later calls on the same transaction', async () => {
    const spy = stubLazer();
    const client = makeClient(lazer);
    const tx = new Transaction();

    await client.aggregateBasicPrices(tx, { coinTypes: [USDC] });
    await client.aggregateBasicPrices(tx, { coinTypes: [USDC, SUI] });

    // USDC once, then only the SUI feed the second call added.
    expect(requestedFeedIds(spy)).toEqual([[7], [11]]);
    expect(verifyIndexes(tx)).toHaveLength(2);
    expect(moveCalls(tx).filter((call) => call.target === 'pyth_lazer_rule::feed')).toHaveLength(3);
  });

  it('fetches and verifies a feed once when calls on one transaction overlap', async () => {
    const spy = stubLazer();
    const client = makeClient(lazer);
    const tx = new Transaction();

    await Promise.all([
      client.aggregateBasicPrices(tx, { coinTypes: [SUI] }),
      client.aggregateBasicPrices(tx, { coinTypes: [SUI, USDC] }),
    ]);

    // Both calls see SUI unverified before either fetch returns.
    expect(requestedFeedIds(spy).sort()).toEqual([[11], [7]]);
    expect(verifyIndexes(tx)).toHaveLength(2);
    expect(moveCalls(tx).filter((call) => call.target === 'pyth_lazer_rule::feed')).toHaveLength(3);
  });

  it('asks again on a later call for a feed whose fetch failed', async () => {
    const client = makeClient(lazer);
    const tx = new Transaction();

    stubLazer([7]);
    await client.aggregateBasicPrices(tx, { coinTypes: [USDC] });
    expect(verifyIndexes(tx)).toHaveLength(0);

    const spy = stubLazer();
    await client.aggregateBasicPrices(tx, { coinTypes: [USDC] });
    expect(requestedFeedIds(spy)).toEqual([[7]]);
    expect(verifyIndexes(tx)).toHaveLength(1);
  });

  it('does not share an update across transactions', async () => {
    const spy = stubLazer();
    const client = makeClient(lazer);

    await client.aggregateBasicPrices(new Transaction(), { coinTypes: [USDC] });
    const tx = new Transaction();
    await client.aggregateBasicPrices(tx, { coinTypes: [USDC] });

    expect(spy).toHaveBeenCalledTimes(2);
    expect(verifyIndexes(tx)).toEqual([0]);
  });

  it('still feeds pyth_rule and Supra when every Lazer fetch fails', async () => {
    stubLazer([7, 11]);
    const tx = new Transaction();

    const results = await makeClient(lazer).aggregateBasicPrices(tx, { coinTypes: [SUI, USDC] });

    expect(results).toHaveLength(2);
    const targets = moveCalls(tx).map((call) => call.target);
    expect(targets).not.toContain('pyth_lazer::parse_and_verify_le_ecdsa_update_v2');
    expect(targets).not.toContain('pyth_lazer_rule::feed');
    expect(targets.filter((target) => target === 'pyth_rule::feed')).toHaveLength(2);
    expect(targets.filter((target) => target === 'supra_rule::feed')).toHaveLength(2);
    expect(pythFeedObjectId(tx, USDC)).toBe(address(0x53));
  });

  it('drops only the feed that failed', async () => {
    stubLazer([7]);
    const tx = new Transaction();

    await makeClient(lazer).aggregateBasicPrices(tx, { coinTypes: [SUI, USDC] });

    expect(verifyIndexes(tx)).toEqual([0]);
    expect(feedIndex(tx, SUI)).toBeGreaterThan(0);
    expect(feedIndex(tx, USDC)).toBe(-1);
    expect(aggregateIndex(tx, USDC)).toBeGreaterThan(0);
  });

  it('survives a fetch that rejects outright', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('network down');
      }),
    );
    const tx = new Transaction();

    await makeClient({ apiKey: 'token' }).aggregateBasicPrices(tx, { coinTypes: [USDC] });

    const targets = moveCalls(tx).map((call) => call.target);
    expect(targets).not.toContain('pyth_lazer_rule::feed');
    expect(targets).toContain('pyth_rule::feed');
    expect(aggregateIndex(tx, USDC)).toBeGreaterThan(0);
  });
});

describe('unit/aggregatePrices', () => {
  it('stacks the rules for a derivative that sits on an LST', async () => {
    const tx = new Transaction();
    const results = await makeClient().aggregatePrices(tx, { coinTypes: [SCALLOP_HASUI] });

    expect(results).toHaveLength(1);
    const calls = moveCalls(tx);
    const indexOf = (target: string) => calls.findIndex((call) => call.target === target);
    // Each rule reads the aggregated price of the layer below it, so the whole
    // chain has to be ordered: SUI → haSUI → the sCoin over it.
    expect(aggregateIndex(tx, SUI)).toBeGreaterThanOrEqual(0);
    expect(aggregateIndex(tx, SUI)).toBeLessThan(indexOf('hasui_rule::feed'));
    expect(indexOf('hasui_rule::feed')).toBeLessThan(aggregateIndex(tx, HASUI));
    expect(aggregateIndex(tx, HASUI)).toBeLessThan(indexOf('scoin_rule::feed'));
    expect(indexOf('scoin_rule::feed')).toBeLessThan(aggregateIndex(tx, SCALLOP_HASUI));
  });

  it('returns only what the caller asked for when a derivative pulls in two layers', async () => {
    const tx = new Transaction();
    const results = await makeClient().aggregatePrices(tx, { coinTypes: [SCALLOP_HASUI, USDC] });

    expect(results).toHaveLength(2);
    expect(results[0]?.Result).toBe(aggregateIndex(tx, SCALLOP_HASUI));
    expect(results[1]?.Result).toBe(aggregateIndex(tx, USDC));
  });
});
