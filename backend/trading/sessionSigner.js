import { privateKeyToAccount } from 'viem/accounts';
import { ConnectionError } from './connectionErrors.js';

export function sessionSigner(key, venue) {
  try {
    return privateKeyToAccount(key);
  } catch {
    throw new ConnectionError(venue + ' requires a valid separate trading key.', 'invalid_trading_key');
  }
}
