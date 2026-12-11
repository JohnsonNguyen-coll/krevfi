import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function tradingStore(path, key, network) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS connections (
      network TEXT, owner TEXT, venue TEXT, account TEXT, secret TEXT,
      PRIMARY KEY(network, owner, venue), UNIQUE(network, venue, account)
    );
    CREATE TABLE IF NOT EXISTS reya_signer_setup (
      network TEXT, owner TEXT, expires INTEGER, secret TEXT,
      PRIMARY KEY(network, owner)
    );
    CREATE TABLE IF NOT EXISTS positions (
      network TEXT, owner TEXT, id TEXT, value TEXT, PRIMARY KEY(network, owner, id)
    );
  `);

  function seal(value, aad) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv).setAAD(Buffer.from(aad));
    const data = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64');
  }

  function unseal(value, aad) {
    const data = Buffer.from(value, 'base64');
    const cipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12)).setAAD(Buffer.from(aad));
    cipher.setAuthTag(data.subarray(12, 28));
    return JSON.parse(Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]));
  }

  return {
    getReyaSetup(owner) {
      const row = db.prepare('SELECT secret FROM reya_signer_setup WHERE network=? AND owner=?').get(network, owner);
      return row && unseal(row.secret, JSON.stringify([network, owner, 'reya-signer-setup']));
    },
    putReyaSetup(owner, setup) {
      const secret = seal(setup, JSON.stringify([network, owner, 'reya-signer-setup']));
      db.prepare('DELETE FROM reya_signer_setup WHERE expires <= ?').run(Date.now());
      db.prepare(`INSERT INTO reya_signer_setup VALUES (?,?,?,?)
        ON CONFLICT(network, owner) DO UPDATE SET expires=excluded.expires, secret=excluded.secret`)
        .run(network, owner, setup.expires, secret);
    },
    clearReyaSetup(owner) {
      db.prepare('DELETE FROM reya_signer_setup WHERE network=? AND owner=?').run(network, owner);
    },
    listConnections(owner) {
      return db.prepare('SELECT venue FROM connections WHERE network=? AND owner=?').all(network, owner).map(row => row.venue);
    },
    getConnection(owner, venue) {
      const row = db.prepare('SELECT account, secret FROM connections WHERE network=? AND owner=? AND venue=?')
        .get(network, owner, venue);
      return row && { ...unseal(row.secret, JSON.stringify([network, owner, venue, row.account])), account: row.account };
    },
    putConnection(owner, venue, account, credentials) {
      const secret = seal(credentials, JSON.stringify([network, owner, venue, account]));
      db.prepare(`INSERT INTO connections VALUES (?,?,?,?,?)
        ON CONFLICT(network, owner, venue) DO UPDATE SET secret=excluded.secret, account=excluded.account`)
        .run(network, owner, venue, account, secret);
    },
    removeConnection(owner, venue) {
      db.prepare('DELETE FROM connections WHERE network=? AND owner=? AND venue=?').run(network, owner, venue);
    },
    listPositions(owner) {
      return db.prepare('SELECT value FROM positions WHERE network=? AND owner=? ORDER BY rowid DESC')
        .all(network, owner).map(row => JSON.parse(row.value));
    },
    putPosition(owner, position) {
      db.prepare(`INSERT INTO positions VALUES (?,?,?,?)
        ON CONFLICT(network, owner, id) DO UPDATE SET value=excluded.value`)
        .run(network, owner, position.id, JSON.stringify(position));
    },
  };
}
