import { ConnectionError } from './connectionErrors.js';
import { getAddress } from 'viem';
import { Account, DerivableAbstractedAccount, Serializer, Aptos, AptosConfig, Ed25519PrivateKey, Network } from '@aptos-labs/ts-sdk';
import { requestJson } from '../fundingSources.js';
import { dec, onStep, positiveLevels } from './book.js';

const contractPackage = '0x50ead22afd6ffd9769e3b3d6e0e64a2a350d68e8b102c4e72e33d0b8cfdfdb06';
const addressPattern = /^0x[0-9a-f]{1,64}$/i;
const addressKey = value => typeof value === 'string' && addressPattern.test(value)
  ? '0x' + value.slice(2).toLowerCase().padStart(64, '0') : null;

// Decibel's Ethereum login uses Aptos SIWE with an EIP-55 address and a domain-bound identity.
export function decibelOwner(wallet) {
  if (typeof wallet !== 'string' || !/^0x[0-9a-f]{40}$/i.test(wallet))
    throw new ConnectionError('Choose an Ethereum wallet.', 'decibel_owner');
  const identity = new Serializer();
  identity.serializeStr(getAddress(wallet.toLowerCase()));
  identity.serializeStr('app.decibel.trade');
  const bytes = DerivableAbstractedAccount.computeAccountAddress(
    '0x1::ethereum_derivable_account::authenticate', identity.toUint8Array());
  return '0x' + Buffer.from(bytes).toString('hex');
}

function apiWallet(key) {
  if (!/^(?:ed25519-priv-)?(?:0x)?[0-9a-f]{64}$/i.test(key)) throw new ConnectionError('Enter a Decibel API wallet key.');
  return Account.fromPrivateKey({ privateKey: new Ed25519PrivateKey(key, false) });
}

function orderUnits(value, precision) {
  const raw = dec(value).mul(dec(10).pow(precision));
  if (!raw.isInteger() || raw.lte(0) || raw.gt('18446744073709551615')) throw new Error('Invalid Decibel order size or price.');
  return BigInt(raw.toFixed());
}

export function decibelOrderArguments(account, leg, market, reduceOnly, id) {
  return [
    account, leg.marketId, orderUnits(leg.limit, market.pricePlaces), orderUnits(leg.quantity, market.sizePlaces),
    leg.side === 'buy', leg.postOnly ? 1 : 2, reduceOnly, id, null, null, null, null, null, null, null,
  ];
}

export function checkDecibelPermission(result, signer) {
  const entries = result?.[0]?.entries;
  const invalid = () => new ConnectionError('Decibel returned an invalid permissions response.', 'decibel_response', 502);
  if (!Array.isArray(entries)) throw invalid();
  const address = addressKey(signer);
  const wallet = address && entries.find(row => addressKey(row.key) === address);
  if (!wallet) throw new ConnectionError(
    'No delegation for this API wallet on the selected subaccount. Check the wallet in Decibel API settings.', 'decibel_no_delegation');
  const grants = wallet.value?.perms?.entries;
  if (!Array.isArray(grants)) throw invalid();
  const grant = grants.find(row => row.key?.__variant__ === 'TradePerpsAllMarkets');
  if (!grant) throw new ConnectionError(
    'This API wallet needs permission to trade perps on all markets for this subaccount.', 'decibel_permission');
  const kind = grant.value?.__variant__;
  if (['Unlimited', 'UnlimitedVia'].includes(kind) && grant.value.expiration_time_s == null) return;
  const expiry = Number(grant.value?.expiration_time_s);
  if (!['UnlimitedUntil', 'UnlimitedUntilVia'].includes(kind) || !Number.isSafeInteger(expiry) || expiry <= 0) throw invalid();
  if (expiry <= Math.floor(Date.now() / 1000))
    throw new ConnectionError('The Decibel trading delegation has expired. Renew it in Decibel API settings.', 'decibel_expired');
}

export function decibelAdapter(token) {
  const aptos = new Aptos(new AptosConfig({ network: Network.MAINNET, clientConfig: { API_KEY: token } }));
  const read = (route, query) => requestJson('https://api.mainnet.aptoslabs.com', '/decibel/api/v1/' + route, query, {
    headers: { Authorization: 'Bearer ' + token },
  });

  async function subaccounts(owner) {
    if (typeof owner === 'string' && /^0x[0-9a-f]{40}$/i.test(owner.trim()))
      return listOwned(decibelOwner(owner.trim()));
    const input = addressKey(owner?.trim?.());
    if (!input) throw new ConnectionError('Enter a Decibel subaccount or Aptos owner address.', 'decibel_owner');
    const accounts = await listOwned(input);
    if (accounts.length) return accounts;
    // A Decibel subaccount is an Aptos object. Confirm membership before returning siblings.
    const object = await requestJson('https://api.mainnet.aptoslabs.com',
      '/v1/accounts/' + input + '/resource/0x1::object::ObjectCore', {}, {
        headers: { Authorization: 'Bearer ' + token },
      }).catch(error => {
        if (error.message === 'Upstream HTTP 404') return null;
        throw error;
      });
    const parent = addressKey(object?.data?.owner);
    if (!parent || parent === input) return [];
    const siblings = await listOwned(parent);
    return siblings.some(row => row.address === input) ? siblings : [];
  }

  async function listOwned(owner) {
    const address = addressKey(owner?.trim?.());
    if (!address) throw new ConnectionError('Enter the Aptos owner wallet address.', 'decibel_owner');
    const rows = await read('subaccounts', { owner: address });
    if (!Array.isArray(rows)) throw new ConnectionError('Decibel account lookup is unavailable.', 'decibel_response', 502);
    return rows.filter(row => addressKey(row.primary_account_address) === address && row.is_active !== false
      && addressKey(row.subaccount_address)).map(row => ({
      address: addressKey(row.subaccount_address), primary: row.is_primary === true,
    }));
  }

  async function validate(connection) {
    const account = addressKey(connection.subaccount);
    if (!account) throw new ConnectionError('Enter the Decibel trading subaccount address.');
    const signer = addressKey(apiWallet(connection.apiWalletKey).accountAddress.toString());
    // Existing stored connections predate the public address field.
    if (connection.apiWalletAddress && addressKey(connection.apiWalletAddress) !== signer)
      throw new ConnectionError('The key does not match the API wallet address. Use both from the same Decibel API wallet.', 'decibel_key_mismatch');
    if (signer === account) throw new ConnectionError(
      'This is the API wallet address. Enter the trading subaccount address from Decibel instead.', 'decibel_signer_address');
    // A non-subaccount can return a view abort before the more specific overview 404.
    const [permissions, summary] = await Promise.allSettled([
      // The REST delegation summary can omit perp grants when a wallet also trades spot.
      requestJson('https://api.mainnet.aptoslabs.com', '/v1/view', {}, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          function: contractPackage + '::dex_accounts::view_delegated_permissions',
          type_arguments: [], arguments: [account],
        }),
      }),
      read('account_overviews', { account }),
    ]);
    if (summary.status === 'rejected') {
      if (summary.reason?.message === 'Upstream HTTP 404') throw new ConnectionError(
        'Subaccount not found. In Decibel Accounts, copy the address next to Main or your chosen subaccount under Subaccounts. Do not enter an API wallet address.',
        'decibel_subaccount_missing');
      throw summary.reason;
    }
    if (permissions.status === 'rejected') throw permissions.reason;
    const overview = summary.value;
    checkDecibelPermission(permissions.value, signer);
    if (overview?.cross_available_to_trade == null || overview.valuation_unavailable)
      throw new ConnectionError('Decibel account valuation is temporarily unavailable.', 'decibel_valuation', 503);
    return account;
  }

  async function market(asset) {
    const markets = await read('markets');
    const symbol = asset + '/USD';
    const row = markets.find(item => item.asset_type === 'perp' && item.market_name === symbol && !item.is_isolated_only);
    const marketId = addressKey(row?.market_addr);
    if (!marketId || !['Open', 'ReduceOnly', 'CloseOnly'].includes(row.mode)
        || !Number.isInteger(row.px_decimals) || !Number.isInteger(row.sz_decimals)) {
      throw new Error('Decibel market is unavailable for cross-margin pairing.');
    }
    const { bids, asks, timestamp } = await read('orderbook', { market: marketId });
    const tick = dec(row.tick_size).div(dec(10).pow(row.px_decimals));
    const scale = dec(10).pow(row.sz_decimals);
    return {
      symbol, marketId, time: Number(timestamp), bids: positiveLevels(bids), asks: positiveLevels(asks),
      sizePlaces: row.sz_decimals, pricePlaces: row.px_decimals, step: dec(row.lot_size).div(scale),
      minimum: dec(row.min_size).div(scale), reduceOnly: row.mode !== 'Open',
      priceLimit: (cap, side) => side === 'buy' ? onStep(cap, tick) : cap.div(tick).ceil().mul(tick),
    };
  }

  async function accountState(connection, market, inspect = false) {
    const account = addressKey(connection.subaccount);
    const [overview, positions, orders] = await Promise.all([
      read('account_overviews', { account }),
      read('account_positions', { account, market_address: market.marketId }),
      read('open_orders', { account, asset_type: 'perp', limit: inspect ? 10 : 1 }),
    ]);
    if (!Array.isArray(positions) || !Array.isArray(orders.items) || !Number.isFinite(orders.total_count)
        || overview.cross_available_to_trade == null || overview.valuation_unavailable) {
      throw new Error('Decibel account state is unavailable.');
    }
    const rows = positions.filter(row => addressKey(row.market) === market.marketId && !row.is_deleted);
    if (rows.length > 1 || rows.some(row => row.is_isolated)) throw new Error('Decibel pairing requires a cross-margin position.');
    return { size: rows[0]?.size ?? '0', available: overview.cross_available_to_trade, openOrders: orders.total_count > 0, takerFee: null,
      ...(inspect && { working: orders.total_count === orders.items.length ? orders.items : null }) };
  }

  async function submit(connection, leg, reduceOnly, id, market) {
    const signer = apiWallet(connection.apiWalletKey);
    const account = addressKey(connection.subaccount);
    const transaction = await aptos.transaction.build.simple({
      sender: signer.accountAddress,
      data: {
        function: contractPackage + '::dex_accounts_entry::place_order_to_subaccount',
        functionArguments: decibelOrderArguments(account, leg, market, reduceOnly, id),
      },
    });
    const pending = await aptos.signAndSubmitTransaction({ signer, transaction });
    await aptos.waitForTransaction({ transactionHash: pending.hash, options: { timeoutSecs: 8 } });

    for (let attempt = 0; attempt < 4; attempt++) {
      const history = await read('order_history', { account, market: leg.marketId, asset_type: 'perp', limit: 30 });
      const order = history.items?.find(row => row.client_order_id === id && addressKey(row.market) === leg.marketId);
      const status = order?.status?.toUpperCase();
      if (status === 'FILLED' && order.orig_size != null && dec(order.orig_size).eq(leg.quantity)) {
        return { size: leg.quantity, id: order.order_id };
      }
      if (status === 'CANCELLED' && order.size_delta != null && order.orig_size != null) {
        const original = dec(order.orig_size);
        const canceled = dec(order.size_delta);
        if (original.eq(leg.quantity) && canceled.gte(0) && canceled.lte(original)) {
          return { size: original.minus(canceled).toFixed(), id: order.order_id };
        }
      }
      await new Promise(resolveDelay => setTimeout(resolveDelay, 400));
    }
    throw new Error('Decibel IOC fill needs reconciliation.');
  }

  async function write(c, method, args) {
    const signer = apiWallet(c.apiWalletKey);
    const transaction = await aptos.transaction.build.simple({ sender: signer.accountAddress,
      data: { function: contractPackage + '::dex_accounts_entry::' + method, functionArguments: args } });
    const pending = await aptos.signAndSubmitTransaction({ signer, transaction });
    await aptos.waitForTransaction({ transactionHash: pending.hash, options: { timeoutSecs: 8 } });
    return pending.hash;
  }
  const postQuote = (c, q, market) => write(c, 'place_order_to_subaccount',
    decibelOrderArguments(c.account, { ...q, limit: q.price, postOnly: true }, market, false, q.id));
  const cancelQuote = (c, q) => write(c, 'cancel_client_order_to_subaccount', [c.account, q.id, q.marketId]);
  async function settledQuote(c, q) {
    const history = await read('order_history', { account: c.account, market: q.marketId, asset_type: 'perp', limit: 100 });
    const row = history.items.find(r => r.client_order_id === q.id && addressKey(r.market) === q.marketId);
    if (!row || !dec(row.orig_size).eq(q.quantity)) return;
    if (row.status.toUpperCase() === 'FILLED') return q.quantity;
    if (row.status.toUpperCase() === 'CANCELLED') return dec(q.quantity).minus(row.size_delta).toFixed();
  }

  return { subaccounts, validate, market, accountState, submit, makerState: accountState, postQuote, cancelQuote, settledQuote };
}
