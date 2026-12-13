// Only messages authored by our adapters may be sent to the browser.
// Never return raw SDK errors, request bodies or database details.
export class ConnectionError extends Error {
  constructor(message, code = 'venue_validation', status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export function connectionFailure(error, venue) {
  if (error instanceof ConnectionError) return error;
  const status = /^Upstream HTTP (\d{3})$/.exec(error?.message)?.[1];
  if (status === '429') return new ConnectionError('Venue rate limit reached. Try again shortly.', 'venue_rate_limit', 429);
  if (status === '401' || status === '403') {
    if (venue === 'decibel') return new ConnectionError('Decibel denied the server request. Check the Geomi node key and access on Railway.', 'decibel_node_access', 502);
    return new ConnectionError('The venue denied access. Check the key permissions and any IP restrictions.', 'venue_access');
  }
  if (status === '451') return new ConnectionError('Venue access is restricted in this server region.', 'venue_region', 503);
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError')
    return new ConnectionError('The venue timed out. Retry verification.', 'venue_timeout', 504);
  if (status || error?.cause?.code || error instanceof SyntaxError)
    return new ConnectionError('The venue API is unavailable or returned an unexpected response. Retry shortly.', 'venue_unavailable', 502);
  return new ConnectionError('Could not verify this account. Check the selected network and trading credentials.', 'venue_verification_failed');
}

export async function verifyAndSave(store, owner, venue, adapter, credentials, lockedAccount) {
  // Keep the same canonical key for initial verification and later SDK signing.
  if (['risex', 'txflow', 'tradexyz'].includes(venue) && /^(?:0x)?[0-9a-f]{64}$/i.test(credentials.agentKey)) {
    credentials = { ...credentials, agentKey: '0x' + credentials.agentKey.replace(/^0x/i, '') };
  }
  let account;
  try {
    account = await adapter.validate(credentials);
  } catch (error) {
    throw connectionFailure(error, venue);
  }
  if (lockedAccount !== undefined && lockedAccount !== account)
    throw new ConnectionError('An active pair uses the current venue account.', 'account_in_use', 409);
  try {
    await store.putConnection(owner, venue, account, credentials);
  } catch {
    throw new ConnectionError('Account verified but the connection could not be saved. Check server storage.', 'connection_storage', 503);
  }
}
