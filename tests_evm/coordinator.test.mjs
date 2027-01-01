// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { compile } from '../scripts/compile_sol.mjs';
import { paymentKey, receiptProof } from '../scripts/receipt_tree.mjs';

const require = createRequire(import.meta.url);
const { createVM } = require('@ethereumjs/vm');
const { createCustomCommon, Mainnet, Hardfork } = require('@ethereumjs/common');
const { createBlock } = require('@ethereumjs/block');
const { Account, createAddressFromString, hexToBytes, bytesToHex } = require('@ethereumjs/util');
const { Interface, AbiCoder, ZeroHash, ZeroAddress, id, keccak256, toBeHex, getAddress } = require('ethers');

const repo = new URL('../', import.meta.url);
const read = url => readFileSync(url, 'utf8');
const data = JSON.parse(read(new URL('data/phase2_mechanisms.json', repo)));
const fixture = 'tests_evm/FinalizedReceiptsFixture.sol';
const { artifact, contracts } = compile({ [fixture]: { content: read(new URL(fixture, repo)) } });
const abi = new Interface([...artifact.abi, 'error Unavailable()']);
const coder = AbiCoder.defaultAbiCoder();
const address = n => getAddress(toBeHex(n, 20));
const user = address(0x7890);
const panel = [address(0xa001), address(0xa002), address(0xa003)];
const wallet = i => address(0x2001 + i);
const big = values => Array.from(values, BigInt);
const sum = values => values.reduce((a, b) => a + b, 0n);
const SCALE = 10n ** 18n;
const UINT = (1n << 256n) - 1n;
const MAX = UINT / SCALE;
const MIN = 1000n * SCALE;
const CLOSE = 100n;
const POST = 8640n;
const WINDOW = 20n;
const QUARTER = 262974n;
const ROOT = id('quarter receipts');
const HELD_ZERO = 1n, HELD_NO_QUORUM = 2n, HELD_MISMATCH = 3n;

class Chain {
  static async create({ seats = panel, window = WINDOW, initial = user } = {}) {
    const chain = new Chain();
    chain.common = createCustomCommon({ chainId: 314 }, Mainnet, { hardfork: Hardfork.Paris });
    chain.vm = await createVM({ common: chain.common });
    chain.epoch = 1n;
    chain.close = CLOSE;
    chain.q = 1n;
    const source = contracts[fixture].FinalizedReceiptsFixture;
    const oracle = await chain.run(user, undefined, '0x' + source.evm.bytecode.object);
    const args = abi.encodeDeploy([initial, seats, oracle, MIN, CLOSE, 10, window]);
    chain.to = await chain.run(user, undefined, artifact.bytecode + args.slice(2));
    return chain;
  }

  async balance(who) {
    return (await this.vm.stateManager.getAccount(createAddressFromString(who)))?.balance ?? 0n;
  }

  async run(from, to, data, value = 0n, isStatic = false) {
    const caller = createAddressFromString(from);
    if (!await this.vm.stateManager.getAccount(caller)) {
      await this.vm.stateManager.putAccount(caller, new Account(0n, 1000000n * SCALE));
    }
    const block = createBlock({ header: { number: this.epoch, gasLimit: 60000000n } },
      { common: this.common, skipConsensusFormatValidation: true });
    const { createdAddress, execResult: r } = await this.vm.evm.runCall({
      block, caller, origin: caller, data: hexToBytes(data), gasLimit: 30000000n, value, isStatic,
      to: to ? createAddressFromString(to) : undefined,
    });
    const result = bytesToHex(r.returnValue);
    if (r.exceptionError) {
      assert.equal(r.exceptionError.error, 'revert', 'Unexpected VM halt: ' + r.exceptionError.error);
      const error = abi.parseError(result);
      throw new Error(error ? error.name + '(' + error.args.join(',') + ')' : 'Unknown revert ' + result);
    }
    return createdAddress ? createdAddress.toString() : result;
  }

  async send(name, args = [], from = user, value = 0n, isStatic = false) {
    const out = await this.run(from, this.to, abi.encodeFunctionData(name, args), value, isStatic);
    return abi.decodeFunctionResult(name, out);
  }

  async get(name, ...args) {
    const result = await this.send(name, args, user, 0n, true);
    return result.length === 1 ? result[0] : result.toArray(true);
  }

  async setup(n = 2, seats = 3) {
    for (let i = 0; i < n; ++i) await this.send('register', [], wallet(i), MIN);
    for (const seat of panel.slice(0, seats)) await this.send('bondEvaluator', [], seat, MIN);
    return this;
  }

  async report(i, volumes, root = ROOT, q = this.q, roster) {
    await this.send('submitReport', [q, roster ?? await this.get('registryHash'), root, volumes], panel[i]);
  }

  async agree(volumes, root = ROOT) {
    this.epoch = this.close;
    await this.report(0, volumes, root);
    await this.report(1, volumes, root);
    this.epoch += POST;
  }

  async finish() {
    this.epoch = this.close + POST + WINDOW;
    const [status] = await this.send('finalize');
    this.close += QUARTER;
    ++this.q;
    return status;
  }

  // V07 represents a collateral haircut, unreachable through admission alone.
  // Change only the input balance, using the compiler's declared mapping slot.
  async setBondFixture(who, amount) {
    const layout = contracts[artifact.source].PermissionlessSRACoordinator.storageLayout;
    const slot = layout.storage.find(x => x.label === 'bond').slot;
    const key = keccak256(coder.encode(['address', 'uint256'], [who, slot]));
    await this.vm.stateManager.putStorage(createAddressFromString(this.to), hexToBytes(key), hexToBytes(toBeHex(amount, 32)));
    assert.equal(await this.get('bond', who), amount);
  }
}

test('Bytecode matches the standalone build, including optimizer and target', () => {
  const clean = compile().artifact;
  assert.deepEqual(artifact, clean);
  assert.ok((artifact.deployedBytecode.length - 2) / 2 < 24576);
  const file = new URL('artifacts/PermissionlessSRACoordinator.json', repo);
  if (existsSync(file)) assert.deepEqual(JSON.parse(read(file)), clean, 'stale artifact, run scripts/compile_sol.mjs');
});

test('All Python vectors pass through actual reports, quorum, filtering and finalization', async t => {
  assert.ok(data.evm_test_vectors.length >= 10);
  let largestDiff = 0n;
  for (const v of data.evm_test_vectors) {
    await t.test(v.id, async () => {
      const n = v.volumes.length;
      assert.equal(v.quorum, 2);
      assert.equal(v.evaluator_reports.length, 3);
      assert.equal(BigInt(v.min_bond), MIN);
      const c = await (await Chain.create()).setup(n);
      // A verified, positive previous map is installed via the real lifecycle.
      await c.agree(v.previous_shares);
      assert.equal(await c.finish(), 0n);
      const prior = await c.get('activeMap');
      assert.deepEqual(prior[1], big(v.previous_shares));
      for (const [i, amount] of big(v.bonds).entries()) {
        if (amount !== MIN) await c.setBondFixture(wallet(i), amount);
      }
      c.epoch = c.close;
      for (const [i, values] of v.evaluator_reports.entries()) await c.report(i, values);
      const [raw, effective] = await c.get('proposal');
      const quorum = v.expected_quorum_volumes !== null;
      assert.equal((await c.get('commitment')) !== ZeroHash, quorum);
      assert.deepEqual(raw, big(v.expected_quorum_volumes ?? []));
      assert.deepEqual(effective, big(v.expected_effective_volumes ?? []));
      if (quorum) {
        const [result, remainders, winners] = await c.get('splitDetails', effective);
        assert.deepEqual(remainders, big(v.expected_remainders ?? []));
        assert.deepEqual(winners, big(v.expected_tie_break_winners));
        assert.deepEqual(result, v.expected_status === 'computed' ? big(v.expected_shares) : []);
        assert.deepEqual([...await c.get('computeShares', effective)], result);
      }
      assert.deepEqual(await c.get('activeMap'), prior);
      assert.equal(await c.finish(), { computed: 0n, held_zero_volume: HELD_ZERO, held_no_quorum: HELD_NO_QUORUM }[v.expected_status]);
      const [wallets, shares] = await c.get('activeMap');
      assert.deepEqual(wallets, Array.from({ length: n }, (_, i) => wallet(i)));
      assert.equal(sum(shares), BigInt(v.expected_share_sum));
      for (const [i, expected] of big(v.expected_shares).entries()) {
        const diff = shares[i] > expected ? shares[i] - expected : expected - shares[i];
        if (diff > largestDiff) largestDiff = diff;
      }
      assert.deepEqual(shares, big(v.expected_shares));
    });
  }
  t.diagnostic('Python vectors: ' + data.evm_test_vectors.length + ' | max absolute share diff: ' + largestDiff + ' wei');
});

test('Open registration, minimum, stable cooldown exit, pull payment and re-entry', async () => {
  const c = await Chain.create();
  await assert.rejects(c.send('register', [], wallet(0), MIN - 1n), /Ineligible/);
  await c.setup(3, 0);
  await assert.rejects(c.send('register', [], wallet(0), MIN), /Duplicate/);
  await assert.rejects(c.send('unbond', [], wallet(1)), /Ineligible/);
  await c.send('announceExit', [], wallet(1));
  assert.equal(await c.get('exitEpoch', wallet(1)), 11n);
  await assert.rejects(c.send('announceExit', [], wallet(1)), /Ineligible/);
  c.epoch = 10n;
  await assert.rejects(c.send('unbond', [], wallet(1)), /Ineligible/);
  c.epoch++;
  await c.send('unbond', [], wallet(1));
  assert.equal(await c.get('registry', 1), wallet(2));
  assert.equal(await c.get('bond', wallet(1)), 0n);
  assert.equal(await c.get('credit', wallet(1)), MIN);
  const balance = await c.balance(wallet(1));
  await c.send('claim', [], wallet(1));
  assert.equal(await c.balance(wallet(1)), balance + MIN);
  await assert.rejects(c.send('claim', [], wallet(1)), /Ineligible/);
  await c.send('register', [], wallet(1), MIN + 1n);
  assert.equal(await c.get('registry', 2), wallet(1));
  assert.equal(await c.get('bond', wallet(1)), MIN + 1n);
});

test('Three distinct bonded seats required, no vote reuse, no partial agreement or replay', async () => {
  await assert.rejects(Chain.create({ seats: [panel[0], panel[1], panel[0]] }), /InvalidInput/);
  await assert.rejects(Chain.create({ window: 0 }), /InvalidInput/);
  await assert.rejects(Chain.create({ window: 86401 }), /InvalidInput/);
  const c = await (await Chain.create()).setup(2, 2);
  await assert.rejects(c.send('bondEvaluator', [], user, MIN), /Ineligible/);
  await assert.rejects(c.send('bondEvaluator', [], panel[2], MIN - 1n), /Ineligible/);
  await assert.rejects(c.report(0, [1, 2]), /WrongPhase/);
  c.epoch = CLOSE;
  await assert.rejects(c.report(0, [1, 2]), /Ineligible/);
  assert.equal(await c.finish(), HELD_NO_QUORUM);
  await c.send('bondEvaluator', [], panel[2], MIN);
  c.epoch = c.close;
  await assert.rejects(c.report(0, [1, 2], ROOT, 1n), /WrongPhase/);
  await assert.rejects(c.report(0, [1, 2], ROOT, c.q, ZeroHash), /InvalidInput/);
  await assert.rejects(c.report(0, [1]), /InvalidInput/);
  await assert.rejects(c.report(0, [MAX + 1n, 2]), /InvalidInput/);
  await assert.rejects(c.report(0, [1, 2], ZeroHash), /InvalidInput/);
  await assert.rejects(c.send('submitReport', [c.q, await c.get('registryHash'), ROOT, [1, 2]]), /Ineligible/);
  await c.report(0, [1, 2]);
  await assert.rejects(c.report(0, [9, 2]), /Duplicate/);
  await c.report(1, [1, 2], id('other root'));
  await c.report(2, [1, 3]);
  assert.equal(await c.get('commitment'), ZeroHash);
  assert.equal(await c.finish(), HELD_NO_QUORUM);
  assert.deepEqual(await c.get('activeMap'), [[user], [SCALE]]);
  for (const seat of panel) assert.equal(await c.get('evaluatorBond', seat), MIN);
  await c.agree([3, 1]);
  await assert.rejects(c.report(2, [3, 1]), /WrongPhase/);
  assert.equal(await c.get('receiptRoot'), ROOT);
  assert.deepEqual(await c.get('activeMap'), [[user], [SCALE]]);
  assert.equal(await c.finish(), 0n);
  assert.deepEqual(await c.get('activeMap'), [[wallet(0), wallet(1)], [3n * SCALE / 4n, SCALE / 4n]]);
  await assert.rejects(c.send('finalize'), /WrongPhase/);
  await c.send('releaseEvaluatorBond', [], panel[2]);
  assert.equal(await c.get('credit', panel[2]), MIN);
});

const actual = [address(0x1001), address(0x1002), wallet(0), 123456n];
const swapped = [actual[1], actual[0], ...actual.slice(2)];
const empty = [ZeroAddress, ZeroAddress, ZeroAddress, 0n];

function proofFor(row, key = id('settled')) {
  const others = [[id('another settlement'), actual], [id('third settlement'), actual]];
  return receiptProof(1n, row[0] === ZeroAddress ? others : [[key, row], ...others], key);
}

test('Receipt tree separates emitters and log indexes, rejects duplicates and ignores insertion order', () => {
  const key = paymentKey(314, wallet(0), id('tx'), 1);
  const second = paymentKey(314, wallet(0), id('tx'), 2);
  assert.notEqual(key, second);
  assert.notEqual(key, paymentKey(314, wallet(1), id('tx'), 1));
  assert.notEqual(key, paymentKey(314159, wallet(0), id('tx'), 1));
  const entries = [[key, actual], [second, actual]];
  const witness = receiptProof(1, entries, key);
  assert.deepEqual(witness, receiptProof(1, [...entries].reverse(), key));
  assert.notEqual(witness.root, receiptProof(2, entries, key).root);
  assert.deepEqual(receiptProof(1, entries, id('missing')).args[2], empty);
  assert.throws(() => receiptProof(1, [...entries, entries[0]], key), /duplicate/);
  assert.throws(() => receiptProof(1, [[key, empty]], key), /nonzero payer/);
});

for (const [label, row] of [['role mismatch', swapped], ['omitted settlement', empty]]) {
  test('Bonded ' + label + ' pins the old map and transfers only matching signers’ stakes', async () => {
    const { root, args } = proofFor(row);
    const c = await (await Chain.create()).setup();
    const previous = await c.get('activeMap');
    await c.send('announceExit', [], wallet(0));
    c.epoch = CLOSE;
    await c.report(0, [10, 90], root);
    await c.report(1, [9, 91], ROOT);
    assert.equal(await c.get('commitment'), ZeroHash);
    await c.report(2, [10, 90], root);
    const roster = await c.get('registryHash');
    const digest = keccak256(coder.encode(
      ['uint256', 'address', 'uint256', 'bytes32', 'bytes32', 'uint256[]'], [314, c.to, 1, roster, root, [10, 90]]));
    assert.equal(await c.get('commitment'), digest);
    await assert.rejects(c.send('register', [], wallet(2), MIN), /WrongPhase/);
    await assert.rejects(c.send('openChallenge', args, user, MIN), /WrongPhase/);
    c.epoch += POST;
    await assert.rejects(c.send('openChallenge', args, user, MIN - 1n), /Ineligible/);
    const corrupt = [...args[3]];
    corrupt[42] = id('incorrect path');
    await assert.rejects(c.send('openChallenge', [...args.slice(0, 3), corrupt], user, MIN), /Unproven/);
    const before = await c.balance(user);
    await c.send('openChallenge', args, user, MIN);
    assert.equal(await c.balance(user), before - MIN);
    assert.equal(await c.get('challenger'), user);
    assert.equal(await c.get('deadline'), CLOSE + POST + WINDOW);
    await assert.rejects(c.send('openChallenge', args, wallet(2), MIN), /Ineligible/);
    await assert.rejects(c.send('unbond', [], wallet(0)), /WrongPhase/);
    await assert.rejects(c.send('releaseEvaluatorBond', [], panel[0]), /WrongPhase/);
    c.epoch += WINDOW - 1n;
    await assert.rejects(c.send('finalize'), /WrongPhase/);
    assert.deepEqual(await c.get('activeMap'), previous);
    assert.equal(await c.get('credit', user), 0n);
    assert.equal(await c.finish(), HELD_MISMATCH);
    assert.equal(await c.get('challenger'), ZeroAddress);
    assert.deepEqual(await c.get('activeMap'), previous);
    assert.equal(await c.get('credit', user), 3n * MIN);
    assert.equal(await c.get('evaluatorBond', panel[0]), 0n);
    assert.equal(await c.get('evaluatorBond', panel[1]), MIN);
    assert.equal(await c.get('evaluatorBond', panel[2]), 0n);
    assert.equal(await c.get('bond', wallet(0)), MIN);
    await c.send('claim');
    assert.equal(await c.balance(user), before + 2n * MIN);
    assert.equal(await c.balance(c.to), 3n * MIN);
    await c.send('unbond', [], wallet(0));
    await c.send('claim', [], wallet(0));
    for (const seat of [panel[0], panel[2]]) await c.send('bondEvaluator', [], seat, MIN);
    await c.agree([101]);
    assert.equal(await c.finish(), 0n);
    assert.deepEqual(await c.get('activeMap'), [[wallet(1)], [SCALE]]);
  });
}

test('A zero-gross settlement has a leaf distinct from an absent key', async () => {
  const zero = [...actual.slice(0, 3), 0n];
  const present = proofFor(zero, id('zero gross'));
  const missing = proofFor(empty, id('zero gross'));
  assert.notEqual(present.root, missing.root);
  const c = await (await Chain.create()).setup();
  await c.agree([4, 6], present.root);
  await assert.rejects(c.send('openChallenge', present.args, user, MIN), /Unproven/);
  const second = await (await Chain.create()).setup();
  await second.agree([4, 6], missing.root);
  await second.send('openChallenge', missing.args, user, MIN);
  assert.equal(await second.finish(), HELD_MISMATCH);
});

test('Equal records, unknown keys, unavailable reads and late evidence cannot reduce a bond', async () => {
  for (const [key, row, error] of [
    ['settled', actual, /Unproven/], ['unknown', empty, /Unproven/], ['unavailable', swapped, /Unavailable/],
  ]) {
    const c = await (await Chain.create()).setup();
    const { root, args } = proofFor(row, id(key));
    await c.agree([5, 5], root);
    const before = await c.balance(user);
    await assert.rejects(c.send('openChallenge', args, user, MIN), error);
    assert.equal(await c.balance(user), before);
    assert.equal(await c.get('challenger'), ZeroAddress);
    c.epoch += WINDOW;
    await assert.rejects(c.send('openChallenge', args, user, MIN), /WrongPhase/);
    assert.equal(await c.finish(), 0n);
    for (const seat of panel) assert.equal(await c.get('evaluatorBond', seat), MIN);
  }
});

test('Registry and arithmetic boundaries, checked scaling and addition', async () => {
  const c = await (await Chain.create()).setup(64);
  await assert.rejects(c.send('register', [], wallet(64), MIN), /Ineligible/);
  const split = v => c.get('computeShares', v);
  assert.deepEqual([...await split([])], []);
  assert.deepEqual([...await split([MAX])], [SCALE]);
  await assert.rejects(split([MAX + 1n]), /Panic\(17\)/);
  await assert.rejects(split([UINT, 1]), /Panic\(17\)/);
  await assert.rejects(split(Array(65).fill(1)), /InvalidInput/);
  // Increasing residues force the maximum insertion-sort work at the roster cap.
  const dense = Array.from({ length: 64 }, (_, i) => BigInt(i + 1));
  dense[63] = MAX;
  await c.agree(dense);
  assert.equal(await c.finish(), 0n);
  assert.deepEqual((await c.get('activeMap'))[1], reference(dense));
  const previous = await c.get('activeMap');
  await c.send('announceExit', [], wallet(1));
  c.epoch += 10n;
  await c.send('unbond', [], wallet(1));
  await c.agree(Array(63).fill(0));
  assert.equal(await c.finish(), HELD_ZERO);
  assert.deepEqual(await c.get('activeMap'), previous);
});

function reference(volumes) {
  const total = sum(volumes);
  if (!total) return [];
  const shares = volumes.map(x => x * SCALE / total);
  const ranked = volumes.map((x, i) => ({ i, r: x * SCALE % total }))
    .sort((a, b) => a.r === b.r ? a.i - b.i : a.r > b.r ? -1 : 1);
  for (const { i } of ranked.slice(0, Number(SCALE - sum(shares)))) ++shares[i];
  return shares;
}

test('Seeded EVM properties against independent BigInt ranking', async t => {
  let seed = 0xf1042570n;
  function next() {
    seed = (6364136223846793005n * seed + 1442695040888963407n) & ((1n << 64n) - 1n);
    return seed >> 8n;
  }
  const c = await (await Chain.create()).setup(3);
  const split = async v => [...await c.get('computeShares', v)];
  for (let k = 0; k < 256; ++k) {
    const n = Number(1n + next() % 12n);
    const v = Array.from({ length: n }, () => {
      const r = next();
      switch (k % 5) {
        case 0: return r % 9n;
        case 1: return (r % 3n) ? 0n : r;
        case 2: return MAX - r - 1n;
        case 3: return r * SCALE;
        default: return r % 2n === 0n ? 1n : MAX / (r + 2n);
      }
    });
    const index = Number(next() % BigInt(n));
    if (!sum(v)) v[index] = 1n;
    const shares = await split(v);
    assert.deepEqual(shares, reference(v), 'case ' + k);
    assert.equal(sum(shares), SCALE);
    for (let i = 0; i < n; ++i) {
      if (v[i] === 0n) assert.equal(shares[i], 0n);
      if (v[i] < v[index]) assert.ok(shares[i] <= shares[index]);
    }
    const raised = [...v];
    raised[index] += 1n + next() % (MAX - raised[index]);
    const higher = await split(raised);
    assert.deepEqual(higher, reference(raised));
    assert.ok(higher[index] >= shares[index], 'own volume monotonicity ' + k);
    assert.equal(sum(higher), SCALE);
    if (k % 8 === 0) {
      await assert.rejects(split([MAX + next() + 1n, BigInt(k)]), /Panic\(17\)/);
      assert.deepEqual(await split(Array(n).fill(0)), []);
    }
    if (k % 32 === 0) {
      await c.agree([next(), next(), next()]);
      assert.equal(await c.finish(), 0n);
      const old = await c.get('activeMap');
      await c.agree([0, 0, 0]);
      assert.equal(await c.finish(), HELD_ZERO);
      assert.deepEqual(await c.get('activeMap'), old);
    }
  }
  t.diagnostic('seed 0xf1042570 | 256 monotonic pairs | 32 overflow reverts | 32 zero vectors | 8 stateful holds');
});
