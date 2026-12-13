import { ConnectionError } from './connectionErrors.js';
import { createPublicClient, http, isAddress, parseAbi, parseSignature, recoverTypedDataAddress } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { requestJson } from '../fundingSources.js';
import { reyaOrdersGateway, reyaPermissionTypedData } from '../../frontend/src/features/trading/reyaPermission.js';

const host = 'https://api.reya.xyz';
const signatureLifetime = 120;
const draftLifetime = 30 * 60_000;
const submittedLifetime = 24 * 60 * 60_000;
const confirmationWindow = 60_000;
const gateway = createPublicClient({ transport: http('https://rpc.reya.network', { timeout: 5_000, retryCount: 0 }) });
const permissionAbi = parseAbi(['function hasPermission(address owner, address target) view returns (bool)']);

function walletAddress(value) {
  if (typeof value !== 'string' || !isAddress(value, { strict: false })) throw new Error('Choose a connected Ethereum wallet.');
  return value.toLowerCase();
}

export class ReyaAccountsUnavailable extends Error {
  constructor(cause) {
    super('Could not load Reya accounts. Try again shortly.', { cause });
  }
}

export async function readReyaPerpAccounts(wallet, request = fetch) {
  const address = walletAddress(wallet);
  let response;
  let accounts;
  try {
    response = await request(new URL('/v2/wallet/' + address + '/accounts', host), {
      headers: { Accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(9_000),
    });
    accounts = await response.json();
  } catch (error) {
    throw new ReyaAccountsUnavailable(error);
  }
  if (response.status === 400 && accounts?.error === 'NO_ACCOUNTS_FOUND_ERROR') return [];
  if (!response.ok || !Array.isArray(accounts)) throw new ReyaAccountsUnavailable();
  return accounts.filter(row => Number.isSafeInteger(row?.accountId) && row.accountId > 0
    && ['MAINPERP', 'SUBPERP', 'AGENTPERP'].includes(row.type))
    .map(row => ({ id: String(row.accountId), name: row.name, type: row.type }));
}

export async function readReyaTradingPermission(wallet, target) {
  try {
    return await gateway.readContract({ address: reyaOrdersGateway, abi: permissionAbi, functionName: 'hasPermission', args: [wallet, target] });
  } catch {
    throw new ConnectionError('Reya permission lookup is unavailable. Retry verification shortly.', 'reya_permission_rpc', 503);
  }
}

async function relayPermission(setup, signature) {
  const { r, s, yParity } = parseSignature(signature);
  return requestJson(host, '/api/transaction-gelato/enable-api-wallet', {}, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      params: { owner: setup.wallet, apiWallet: setup.address, sig: { v: 27 + yParity, r, s, deadline: String(setup.deadline) } },
    }),
  });
}

export function createReyaSetup(store, { accounts = readReyaPerpAccounts, permission = readReyaTradingPermission, relay = relayPermission, now = Date.now } = {}) {
  async function getSetup(owner) {
    const setup = await store.getReyaSetup(owner);
    return setup?.expires > now() ? setup : null;
  }

  function awaiting(setup) {
    return setup.submittedAt != null && now() - setup.submittedAt < confirmationWindow;
  }

  async function finish(owner) {
    if (await store.getConnection(owner, 'reya')) return { state: 'connected' };
    const setup = await getSetup(owner);
    if (!setup) throw new Error('Start a new Reya connection.');
    if (!await permission(setup.wallet, setup.address)) {
      return { state: awaiting(setup) ? 'pending' : 'retry' };
    }
    if (!(await accounts(setup.wallet)).some(account => account.id === setup.accountId)) {
      throw new Error('This Reya account is no longer available. Choose another account.');
    }
    await store.putConnection(owner, 'reya', setup.wallet + ':' + setup.accountId, {
      ownerWallet: setup.wallet, accountId: setup.accountId, agentKey: setup.agentKey,
    });
    await store.clearReyaSetup(owner);
    return { state: 'connected' };
  }

  async function prepare(owner, input) {
    if (await store.getConnection(owner, 'reya')) return { state: 'connected' };
    const wallet = walletAddress(input.ownerWallet);
    const list = await accounts(wallet);
    if (!list.some(account => account.id === input.accountId)) throw new Error('Choose a perp account owned by this wallet.');
    let setup = await getSetup(owner);
    if (setup?.wallet !== wallet) {
      if (setup && awaiting(setup)) throw new Error('Wait for the previous Reya authorization before switching wallets.');
      const agentKey = generatePrivateKey();
      setup = { wallet, agentKey, address: privateKeyToAccount(agentKey).address, expires: now() + draftLifetime };
    }
    setup.accountId = input.accountId;
    if (!awaiting(setup)) setup.deadline = Math.floor(now() / 1_000) + signatureLifetime;
    await store.putReyaSetup(owner, setup);
    if (setup.submittedAt != null) {
      const result = await finish(owner);
      if (result.state !== 'retry') return result;
    }
    return { state: 'sign', address: setup.address, deadline: setup.deadline };
  }

  async function authorize(owner, signature) {
    if (await store.getConnection(owner, 'reya')) return { state: 'connected' };
    const setup = await getSetup(owner);
    if (!setup) throw new Error('Start a new Reya connection.');
    if (setup.submittedAt != null) {
      const result = await finish(owner);
      if (result.state !== 'retry') return result;
    }
    if (!Number.isSafeInteger(setup.deadline) || setup.deadline <= Math.floor(now() / 1_000)) {
      throw new Error('The Reya signature expired. Request a fresh signature.');
    }
    if (typeof signature !== 'string' || !/^0x[0-9a-f]{130}$/i.test(signature)) {
      throw new Error('Reya requires a valid signature from the account owner.');
    }
    const signer = await recoverTypedDataAddress({
      ...reyaPermissionTypedData(setup.wallet, setup.address, setup.deadline), signature,
    }).catch(() => '');
    if (signer.toLowerCase() !== setup.wallet) throw new Error('Sign with the wallet that owns this Reya account.');

    setup.submittedAt = now();
    setup.expires = now() + submittedLifetime;
    await store.putReyaSetup(owner, setup);
    let receipt;
    try {
      receipt = await relay(setup, signature);
    } catch (error) {
      // Only a definite rejection allows another signature. An uncertain submission stays pending.
      if (!/^Upstream HTTP (400|401|403|404|422)$/.test(error.message)) return { state: 'pending' };
      receipt = { txSubmitted: false };
    }
    if (receipt?.txSubmitted === false && !receipt.txHash) {
      if (await permission(setup.wallet, setup.address)) return finish(owner);
      delete setup.submittedAt;
      delete setup.deadline;
      await store.putReyaSetup(owner, setup);
      throw new Error('Reya rejected the authorization. Request a fresh signature and try again.');
    }
    return { state: 'pending' };
  }

  return { list: async wallet => accounts(walletAddress(wallet)), prepare, authorize, finish };
}
