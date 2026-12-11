import { credentialCipher } from './credentialCipher.js';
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
    CREATE TABLE IF NOT EXISTS quotes (
      network TEXT, owner TEXT, id TEXT, expires INTEGER, value TEXT, PRIMARY KEY(network, owner)
    );
    CREATE INDEX IF NOT EXISTS quote_expiry_idx ON quotes(expires);
  `);

  const { seal, unseal } = credentialCipher(key);
  const pending = new Set();
  const store = {
    async withOwner(owner, work) {
      if (pending.has(owner)) return false;
      pending.add(owner);
      try {
        await work(store);
        return true;
      } finally {
        pending.delete(owner);
      }
    },
    putQuote(owner, quote) {
      db.prepare('DELETE FROM quotes WHERE expires <= ?').run(Date.now());
      db.prepare(`INSERT INTO quotes VALUES (?,?,?,?,?)
        ON CONFLICT(network, owner) DO UPDATE SET id=excluded.id, expires=excluded.expires, value=excluded.value`)
        .run(network, owner, quote.value.id, quote.value.expires, JSON.stringify(quote));
    },
    consumeQuote(owner, id) {
      const row = db.prepare('DELETE FROM quotes WHERE network=? AND owner=? AND id=? AND expires>? RETURNING value')
        .get(network, owner, id, Date.now());
      return row && JSON.parse(row.value);
    },
    getReyaSetup(owner) {
      const row = db.prepare('SELECT secret FROM reya_signer_setup WHERE network=? AND owner=?').get(network, owner);
      return row && unseal(row.secret, [network, owner, 'reya-signer-setup']);
    },
    putReyaSetup(owner, setup) {
      const secret = seal(setup, [network, owner, 'reya-signer-setup']);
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
      return row && { ...unseal(row.secret, [network, owner, venue, row.account]), account: row.account };
    },
    putConnection(owner, venue, account, credentials) {
      const secret = seal(credentials, [network, owner, venue, account]);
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
    listActivePositions(owner) {
      return db.prepare("SELECT value FROM positions WHERE network=? AND owner=? AND json_extract(value,'$.status') NOT IN ('closed','no_fill')")
        .all(network, owner).map(row => JSON.parse(row.value));
    },
    getPosition(owner, id) {
      const row = db.prepare('SELECT value FROM positions WHERE network=? AND owner=? AND id=?').get(network, owner, id);
      return row && JSON.parse(row.value);
    },
    putPosition(owner, position) {
      db.prepare(`INSERT INTO positions VALUES (?,?,?,?)
        ON CONFLICT(network, owner, id) DO UPDATE SET value=excluded.value`)
        .run(network, owner, position.id, JSON.stringify(position));
    },
  };
  return store;
}
