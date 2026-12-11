import { readFileSync } from 'node:fs';
import pg from 'pg';
import { credentialCipher } from './credentialCipher.js';

export function tradingPool(env) {
  const url = new URL(env.KREVFI_DATABASE_URL);
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) throw new Error('KREVFI_DATABASE_URL must be a Postgres connection string.');
  if (url.port === '6543') throw new Error('Use the direct or session pooler connection for Krevfi trading.');
  const ca = env.KREVFI_DATABASE_CA_FILE ? readFileSync(env.KREVFI_DATABASE_CA_FILE, 'utf8') : undefined;
  for (const option of ['ssl', 'sslmode', 'sslcert', 'sslkey', 'sslrootcert']) url.searchParams.delete(option);
  const pool = new pg.Pool({
    connectionString: url.toString(), ssl: { rejectUnauthorized: true, ca }, max: 8,
    connectionTimeoutMillis: 3_000, idleTimeoutMillis: 30_000, statement_timeout: 5_000,
  });
  pool.on('error', () => console.error('An idle trading database connection was lost.'));
  return pool;
}

export function postgresTradingStore(pool, key, network) {
  const { seal, unseal } = credentialCipher(key);
  let nextQuoteCleanup = 0;
  function storeFor(db) {
    const query = (text, ...params) => db.query(text, [network, ...params]);
    const one = async (text, ...params) => (await query(text, ...params)).rows[0];
    return {
      async getReyaSetup(owner) {
        const row = await one('SELECT secret FROM krevfi.reya_signer_setup WHERE network=$1 AND owner=$2 AND expires > $3', owner, Date.now());
        return row && unseal(row.secret, [network, owner, 'reya-signer-setup']);
      },
      async putReyaSetup(owner, setup) {
        await query(`INSERT INTO krevfi.reya_signer_setup (network, owner, expires, secret) VALUES ($1,$2,$3,$4)
          ON CONFLICT (network, owner) DO UPDATE SET expires=excluded.expires, secret=excluded.secret`,
        owner, setup.expires, seal(setup, [network, owner, 'reya-signer-setup']));
      },
      async clearReyaSetup(owner) {
        await query('DELETE FROM krevfi.reya_signer_setup WHERE network=$1 AND owner=$2', owner);
      },
      async listConnections(owner) {
        return (await query('SELECT venue FROM krevfi.connections WHERE network=$1 AND owner=$2 ORDER BY venue', owner)).rows.map(row => row.venue);
      },
      async getConnection(owner, venue) {
        const row = await one('SELECT account, secret FROM krevfi.connections WHERE network=$1 AND owner=$2 AND venue=$3', owner, venue);
        return row && { ...unseal(row.secret, [network, owner, venue, row.account]), account: row.account };
      },
      async putConnection(owner, venue, account, credentials) {
        await query(`INSERT INTO krevfi.connections (network, owner, venue, account, secret) VALUES ($1,$2,$3,$4,$5)
          ON CONFLICT (network, owner, venue) DO UPDATE SET account=excluded.account, secret=excluded.secret`,
        owner, venue, account, seal(credentials, [network, owner, venue, account]));
      },
      async removeConnection(owner, venue) {
        await query('DELETE FROM krevfi.connections WHERE network=$1 AND owner=$2 AND venue=$3', owner, venue);
      },
      async listPositions(owner) {
        return (await query('SELECT value FROM krevfi.positions WHERE network=$1 AND owner=$2 ORDER BY sequence DESC', owner)).rows.map(row => row.value);
      },
      async listActivePositions(owner) {
        return (await query(`SELECT value FROM krevfi.positions WHERE network=$1 AND owner=$2
          AND (value->>'status') NOT IN ('closed','no_fill')`, owner)).rows.map(row => row.value);
      },
      async getPosition(owner, id) {
        return (await one('SELECT value FROM krevfi.positions WHERE network=$1 AND owner=$2 AND id=$3', owner, id))?.value;
      },
      async putPosition(owner, position) {
        await query(`INSERT INTO krevfi.positions (network, owner, id, value) VALUES ($1,$2,$3,$4)
          ON CONFLICT (network, owner, id) DO UPDATE SET value=excluded.value`, owner, position.id, position);
      },
      async putQuote(owner, pending) {
        const now = Date.now();
        if (now >= nextQuoteCleanup) {
          nextQuoteCleanup = now + 60_000;
          // Expired rows are unusable even if cleanup is delayed.
          pool.query('DELETE FROM krevfi.quotes WHERE expires <= $1', [now]).catch(() => { nextQuoteCleanup = 0; });
          pool.query('DELETE FROM krevfi.reya_signer_setup WHERE expires <= $1', [now]).catch(() => {});
        }
        await query(`INSERT INTO krevfi.quotes (network, owner, id, expires, value) VALUES ($1,$2,$3,$4,$5)
          ON CONFLICT (network, owner) DO UPDATE SET id=excluded.id, expires=excluded.expires, value=excluded.value`,
        owner, pending.value.id, pending.value.expires, pending);
      },
      async getQuote(owner, id) {
        return (await one('SELECT value FROM krevfi.quotes WHERE network=$1 AND owner=$2 AND id=$3 AND expires>$4',
          owner, id, Date.now()))?.value;
      },
      async listAutomation(owner) {
        return (await query("SELECT value FROM krevfi.automation_jobs WHERE network=$1 AND owner=$2 ORDER BY (value->>'createdAt') DESC", owner))
          .rows.map(row => row.value);
      },
      async getAutomation(owner, id) {
        return (await one('SELECT value FROM krevfi.automation_jobs WHERE network=$1 AND owner=$2 AND id=$3', owner, id))?.value;
      },
      async putAutomation(owner, job) {
        await query(`INSERT INTO krevfi.automation_jobs (network, owner, id, next_at, value) VALUES ($1,$2,$3,$4,$5)
          ON CONFLICT (network, owner, id) DO UPDATE SET next_at=excluded.next_at, value=excluded.value`,
        owner, job.id, job.nextAt, job);
      },
      async listDueAutomation(now) {
        return (await query('SELECT owner, id FROM krevfi.automation_jobs WHERE network=$1 AND next_at<=$2 ORDER BY next_at LIMIT 4', now)).rows;
      },
      async consumeQuote(owner, id) {
        return (await one(`DELETE FROM krevfi.quotes WHERE network=$1 AND owner=$2 AND id=$3 AND expires > $4
          RETURNING value`, owner, id, Date.now()))?.value;
      },
    };
  }

  return {
    ...storeFor(pool),
    async withOwner(owner, work) {
      const client = await pool.connect();
      const scope = JSON.stringify(['krevfi:trading', network, owner]);
      let locked = false;
      let lockChecked = false;
      let discard = false;
      const onError = () => { discard = true; };
      client.on('error', onError);
      try {
        const { rows: [row] } = await client.query('SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS locked', [scope]);
        locked = row.locked;
        lockChecked = true;
        if (!locked) return false;
        await work(storeFor(client));
        return true;
      } finally {
        if (locked) {
          try {
            const { rows: [row] } = await client.query('SELECT pg_advisory_unlock(hashtextextended($1, 0)) AS unlocked', [scope]);
            discard ||= !row.unlocked;
          } catch {
            discard = true;
          }
        }
        client.off('error', onError);
        client.release(discard || !lockChecked);
      }
    },
  };
}
