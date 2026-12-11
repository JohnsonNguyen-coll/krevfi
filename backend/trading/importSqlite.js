import { DatabaseSync } from 'node:sqlite';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnv } from 'vite';
import { credentialCipher } from './credentialCipher.js';
import { tradingPool } from './postgresStore.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const env = { ...loadEnv('production', root, ''), ...process.env };
const key = Buffer.from(env.KREVFI_CREDENTIAL_KEY ?? '', 'base64');

async function migrate() {
  if (!env.KREVFI_DATABASE_URL || key.length !== 32) throw new Error();
  const source = new DatabaseSync(resolve(root, process.argv[2] || env.KREVFI_TRADING_DB || 'work/trading.sqlite'), { readOnly: true });
  const pool = tradingPool(env);
  try {
    const { unseal } = credentialCipher(key);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('LOCK krevfi.connections, krevfi.positions, krevfi.reya_signer_setup, krevfi.quotes IN EXCLUSIVE MODE');
      const { rows: [state] } = await client.query(`SELECT EXISTS(SELECT 1 FROM krevfi.connections)
        OR EXISTS(SELECT 1 FROM krevfi.positions)
        OR EXISTS(SELECT 1 FROM krevfi.reya_signer_setup)
        OR EXISTS(SELECT 1 FROM krevfi.quotes) AS in_use`);
      if (state.in_use) throw new Error();
      source.exec('BEGIN');
      let connections = 0, positions = 0, signers = 0;
      for (const row of source.prepare('SELECT * FROM connections').iterate()) {
        unseal(row.secret, [row.network, row.owner, row.venue, row.account]);
        await client.query('INSERT INTO krevfi.connections (network, owner, venue, account, secret) VALUES ($1,$2,$3,$4,$5)',
          [row.network, row.owner, row.venue, row.account, row.secret]);
        connections++;
      }
      for (const row of source.prepare('SELECT * FROM positions ORDER BY rowid').iterate()) {
        await client.query('INSERT INTO krevfi.positions (network, owner, id, value) VALUES ($1,$2,$3,$4)',
          [row.network, row.owner, row.id, row.value]);
        positions++;
      }
      for (const row of source.prepare('SELECT * FROM reya_signer_setup WHERE expires > ?').iterate(Date.now())) {
        unseal(row.secret, [row.network, row.owner, 'reya-signer-setup']);
        await client.query('INSERT INTO krevfi.reya_signer_setup (network, owner, expires, secret) VALUES ($1,$2,$3,$4)',
          [row.network, row.owner, row.expires, row.secret]);
        signers++;
      }
      source.exec('COMMIT');
      await client.query('COMMIT');
      console.log(JSON.stringify({ connections, positions, pendingReyaSigners: signers }));
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  } finally {
    source.close();
    await pool.end();
  }
}

migrate().catch(() => {
  console.error('Import could not complete. Check the source file, credential key, connection and empty Supabase destination before retrying.');
  process.exitCode = 1;
});
