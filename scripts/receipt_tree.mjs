// SPDX-License-Identifier: Apache-2.0
// Build one receipt witness from a sparse quarter tree. No chain access.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const { AbiCoder, keccak256, ZeroHash, ZeroAddress } = createRequire(import.meta.url)('ethers');
const abi = AbiCoder.defaultAbiCoder();
const combine = (left, right) => keccak256(left + right.slice(2));

export function paymentKey(chainId, pay, tx, log) {
  return keccak256(abi.encode(['uint256', 'address', 'bytes32', 'uint256'], [chainId, pay, tx, log]));
}

export function receiptProof(q, entries, key) {
  let level = new Map();
  let cursor = BigInt(key);
  let reported = [ZeroAddress, ZeroAddress, ZeroAddress, 0n];
  for (const [k, row] of entries) {
    const index = BigInt(k);
    if (level.has(index)) throw new Error('duplicate payment key');
    if (BigInt(row[0]) === 0n) throw new Error('expected nonzero payer');
    level.set(index, keccak256(abi.encode(
      ['uint256', 'bytes32', 'tuple(address,address,address,uint256)'], [q, k, row])));
    if (index === cursor) reported = row;
  }

  let blank = ZeroHash;
  const siblings = [];
  for (let depth = 0; depth < 256; ++depth) {
    siblings.push(level.get(cursor ^ 1n) ?? blank);
    const parents = new Map();
    for (const index of level.keys()) {
      const parent = index >> 1n;
      if (parents.has(parent)) continue;
      const left = parent << 1n;
      parents.set(parent, combine(level.get(left) ?? blank, level.get(left + 1n) ?? blank));
    }
    level = parents;
    cursor >>= 1n;
    blank = combine(blank, blank);
  }
  return { root: level.get(0n) ?? blank, args: [q, key, reported, siblings] };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const snapshot = JSON.parse(readFileSync(new URL('../data/mainnet_q1_snapshot.json', import.meta.url)));
  const params = snapshot.indexer.parameters;
  const [pay, ...other] = params.admittedFilecoinPayContractAddresses;
  if (!pay || other.length) throw new Error('Q1 example requires one Pay emitter');
  const entries = snapshot.payments.map(row => {
    if (!params.admittedStablecoins.includes(row.token)) throw new Error('Q1 example requires admitted stablecoins');
    const key = paymentKey(snapshot.chain_id, pay, row.tx_hash, row.log_index);
    const gross = BigInt(row.gross_base_units) * 10n ** BigInt(18 - row.token_decimals);
    return [key, [row.payer, row.operator, row.orchestrator, gross]];
  });
  const first = snapshot.payments.findIndex(row => row.rail_id === '2570');
  if (first < 0) throw new Error('Rail 2570 absent');
  const proof = receiptProof(snapshot.quarter.q, entries, entries[first][0]);
  console.log(JSON.stringify({ epoch: snapshot.range.to_epoch, count: entries.length, ...proof },
    (_, value) => typeof value === 'bigint' ? String(value) : value, 2));
}
