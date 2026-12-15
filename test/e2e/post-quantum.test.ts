import { MLDSA65Keypair } from '@mysten/sui/keypairs/mldsa65';
import { Transaction } from '@mysten/sui/transactions';
import { SUI_TYPE_ARG } from '@mysten/sui/utils';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import {
  afterFileEnd,
  afterTestDelay,
  assertDryRunSucceeds,
  bucketClient,
  MAINNET_TIMEOUT_MS,
  setupE2E,
  suiClient,
} from './helpers/setup.js';

// The SDK only builds PTBs, so a post-quantum (ML-DSA-65) account needs nothing from it
// beyond what any sender needs. This pins that: a PTB built for an ML-DSA-65 address
// simulates on mainnet, and its bytes sign and verify under the ML-DSA-65 key.
describe('E2E post-quantum (ML-DSA-65) sender', () => {
  // A throwaway key generated per run: it holds no funds and nothing is submitted.
  const keypair = MLDSA65Keypair.generate();
  const sender = keypair.getPublicKey().toSuiAddress();

  beforeAll(setupE2E);
  afterAll(afterFileEnd);
  afterEach(afterTestDelay);

  it(
    'a PTB built for an ML-DSA-65 address simulates',
    async () => {
      const tx = new Transaction();
      tx.setSender(sender);
      await bucketClient.aggregatePrices(tx, { coinTypes: [SUI_TYPE_ARG] });
      await assertDryRunSucceeds(tx);
    },
    MAINNET_TIMEOUT_MS,
  );

  it(
    'built PTB bytes sign and verify under the ML-DSA-65 key',
    async () => {
      const kindTx = new Transaction();
      await bucketClient.aggregatePrices(kindTx, { coinTypes: [SUI_TYPE_ARG] });
      const kindBytes = await kindTx.build({ client: suiClient, onlyTransactionKind: true });

      // The address owns no SUI, so the gas data is a placeholder and the transaction is
      // assembled offline: it is signed and verified here, never submitted.
      const tx = Transaction.fromKind(kindBytes);
      tx.setSender(sender);
      tx.setGasPrice(1000);
      tx.setGasBudget(50_000_000);
      tx.setGasPayment([{ objectId: '0x' + '1'.repeat(64), version: '1', digest: '11111111111111111111111111111111' }]);

      const bytes = await tx.build();
      const { signature } = await keypair.signTransaction(bytes);

      expect(await keypair.getPublicKey().verifyTransaction(bytes, signature)).toBe(true);
      const other = MLDSA65Keypair.generate().getPublicKey();
      await expect(other.verifyTransaction(bytes, signature)).rejects.toThrow('Signature does not match public key');
    },
    MAINNET_TIMEOUT_MS,
  );
});
