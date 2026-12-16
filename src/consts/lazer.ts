import { normalizeStructTag } from '@mysten/sui/utils';

import type { Network, SharedObjectRef } from '@/types/index.js';

/**
 * Pyth Lazer (`pyth_lazer_rule`) wiring.
 *
 * Like Supra, this is a second price source for coin types that already have an
 * aggregator, so it is carried here and not in the on-chain
 * `bucket_onchain_config` (see `supra.ts` for why).
 *
 * ## How it differs from every other source
 *
 * Lazer is the only source that needs **off-chain data**: one signed `leEcdsa`
 * update, fetched from Pyth's HTTP API with a Bearer token, verified once per PTB
 * by `pyth_lazer::parse_and_verify_le_ecdsa_update_v2`, and then read by one
 * `pyth_lazer_rule::feed<T>` per coin type. The SDK therefore feeds Lazer only
 * when the client was created with `pythLazer` options; without them it emits no
 * Lazer call at all.
 *
 * That is safe only while `PythLazerRule` carries no aggregator weight. Once it
 * does, `aggregate` aborts `EMissingPriceSource` for any PTB that did not call
 * `feed`, and there is no way to call `feed` without a verified update. So every
 * consumer has to be configured for Lazer *before* the weight transaction.
 *
 * ## The feed id table is a safety boundary
 *
 * `pyth_lazer_rule::feed<T>` aborts `EUnsupportedCoinType` when `T` has no feed id
 * in `pyth_lazer_rule::Config`; every other failure (feed missing from the
 * update, stale, no confidence, wide confidence) abstains. So the coin types
 * below must stay a subset of what is configured on chain. The ids themselves
 * also have to match the on-chain ones, because they are what the update is
 * requested for: a coin type whose id is not in the update abstains.
 *
 * Mirrors `v2-move-contracts/scripts/pyth_lazer_rule/config.ts`. The LSTs
 * (haSUI, vSUI, afSUI) and SCA have no live Lazer feed and are absent on purpose.
 *
 * Testnet is empty: the rule binds Lazer's `update_v2`, which Lazer's testnet
 * package does not have.
 */
export type LazerConfig = {
  /** `pyth_lazer_rule` package id. */
  packageId: string;
  /** Shared `pyth_lazer_rule::Config`, passed immutably. */
  configObj: SharedObjectRef;
  /** Pyth's `pyth_lazer` package carrying the verify entry. */
  verifierPackageId: string;
  /** Pyth's shared Lazer `State`, passed immutably. */
  stateObj: SharedObjectRef;
  /** Lazer HTTP API base; updates come from `POST {endpoint}/v1/latest_price`. */
  endpoint: string;
  /**
   * Slowest channel any Pyth Pro plan serves and every feed below publishes on.
   * A print is at most 1 s old against the rule's 30 s tolerance.
   */
  channel: string;
  /** Normalized coin type → Lazer feed id, as set in `pyth_lazer_rule::Config`. */
  feedIds: Map<string, number>;
};

const MAINNET_LAZER_FEED_IDS: [coinType: string, feedId: number][] = [
  ['0x0000000000000000000000000000000000000000000000000000000000000002::sui::SUI', 11], // SUI/USD
  ['0xaafb102dd0902f5055cadecd687fb5b71ca82ef0e0285d90afde828ec58ca96b::btc::BTC', 1], // BTC/USD
  ['0x876a4b7bce8aeaef60464c11f4026903e9afacab79b9b142686158aa86560b50::xbtc::XBTC', 1], // BTC/USD
  ['0x0041f9f9344cac094454cd574e333c4fdb132d7bcc9379bcd4aab485b2a63942::wbtc::WBTC', 1], // BTC/USD
  ['0xd30fb3f8914efdbeb7b8e85fae1d65dc584b44a1281f66737b92bb9f03a59d06::btc::BTC', 1], // hBTC, BTC/USD
  ['0xd0e89b2af5e4910726fbcd8b8dd37bb79b29e5f83f7491bca830e94f7f226d29::eth::ETH', 2], // ETH/USD
  ['0x356a26eb9e012a68958082340d4c4116e7f55615cf27affcff209cf0ae544f59::wal::WAL', 624], // WAL/USD
  ['0xdeeb7a4662eec9f2f3def03fb937a663dddaa2e215b8078a284d026b7946c270::deep::DEEP', 173], // DEEP/USD
  ['0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC', 7], // USDC/USD
  ['0x375f70cf2ae4c00bf37117d0c85a2c71545e6ee05c4a5c7d282cd66a4504b068::usdt::USDT', 8], // USDT/USD
  ['0x5de877a152233bdd59c7269e2b710376ca271671e9dd11076b1ff261b2fd113c::up_usd::UP_USD', 7], // USDC/USD
  ['0xce7ff77a83ea0cb6fd39bd8748e2ec89a3f41e8efdc3f4eb123e0ca37b184db2::buck::BUCK', 390], // BUCK/USD
  ['0x44f838219cf67b058f3b37907b655f226153c18e33dfcd0da559a844fea9b1c1::usdsui::USDSUI', 3049], // USDSUI/USD
  ['0x9d297676e7a4b771ab023291377b2adfaa4938fb9080b8d12430e4b108b836a9::xaum::XAUM', 3207], // Index.XAUM/USD
];

export const LAZER_CONFIG: Record<Network, LazerConfig | undefined> = {
  mainnet: {
    packageId: '0x7f1f6740fce7fc9f12a9e6b80bb10b48a8d85803df0f0737fb834a653b2f3a28',
    configObj: {
      objectId: '0x6dc3b636b40f87a1197019631bf790f6c73847bca9dfe4fb2df700c8638fbc19',
      initialSharedVersion: '1',
      mutable: false,
    },
    verifierPackageId: '0xefbfd064480777699fd9c557a5804d72ace7bc82661fdc8d1f1a44ea6d92ee10',
    stateObj: {
      objectId: '0xd0db9c1e9212a98120384bf78d8b8c985d87b9ee6921dffcf9d1394062911573',
      initialSharedVersion: '85316307',
      mutable: false,
    },
    endpoint: 'https://pyth-lazer.dourolabs.app',
    channel: 'fixed_rate@1000ms',
    feedIds: new Map(MAINNET_LAZER_FEED_IDS.map(([coinType, feedId]) => [normalizeStructTag(coinType), feedId])),
  },
  testnet: undefined,
};

/** The Lazer wiring for `network`, or `undefined` where the rule is not deployed. */
export function getLazerConfig(network: Network): LazerConfig | undefined {
  return LAZER_CONFIG[network];
}

/** The Lazer feed id `pyth_lazer_rule::feed<T>` reads for this coin type, if any. */
export function getLazerFeedId(network: Network, coinType: string): number | undefined {
  return getLazerConfig(network)?.feedIds.get(normalizeStructTag(coinType));
}
