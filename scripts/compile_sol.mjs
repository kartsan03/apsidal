// SPDX-License-Identifier: Apache-2.0
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const solc = createRequire(import.meta.url)('solc');
const root = new URL('../', import.meta.url);
const name = 'PermissionlessSRACoordinator';
const source = 'contracts/' + name + '.sol';

export function compile(extraSources = {}) {
  const compiler = solc.version();
  if (compiler.split('+')[0] !== '0.8.33') throw new Error('Expected solc 0.8.33, got ' + compiler);
  const settings = {
    optimizer: { enabled: true, runs: 200 },
    evmVersion: 'paris',
    outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object', 'evm.deployedBytecode.object', 'storageLayout'] } },
  };
  const input = {
    language: 'Solidity',
    sources: { [source]: { content: readFileSync(new URL(source, root), 'utf8') }, ...extraSources },
    settings,
  };
  const result = JSON.parse(solc.compile(JSON.stringify(input)));
  const problems = (result.errors ?? []).filter(e => ['error', 'warning'].includes(e.severity));
  if (problems.length) throw new Error(problems.map(e => e.formattedMessage).join('\n'));
  const contract = result.contracts[source][name];
  const artifact = {
    compiler, source, optimizer: settings.optimizer, evmVersion: settings.evmVersion,
    abi: contract.abi, bytecode: '0x' + contract.evm.bytecode.object,
    deployedBytecode: '0x' + contract.evm.deployedBytecode.object,
  };
  return { artifact, input, contracts: result.contracts };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { artifact, input } = compile();
  const out = new URL('artifacts/', root);
  mkdirSync(out, { recursive: true });
  for (const [file, value] of [[name + '.json', artifact], ['standard-input.json', input]]) {
    writeFileSync(new URL(file, out), JSON.stringify(value, null, 2) + '\n');
  }
  console.log('solc ' + artifact.compiler + ' | optimizer 200 | paris | 0 warnings');
  console.log(name + ' | creation ' + (artifact.bytecode.length - 2) / 2 +
    ' bytes | runtime ' + (artifact.deployedBytecode.length - 2) / 2 + ' bytes');
}
