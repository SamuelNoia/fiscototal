'use strict';

const fs = require('fs');
const path = require('path');

let DatabaseSync = null;
try {
  ({ DatabaseSync } = require('node:sqlite'));
} catch {
  DatabaseSync = null;
}

/**
 * Persistent offline queue backed by SQLite (Node 22.5+ built-in `node:sqlite`),
 * with automatic JSON-file fallback for older Node versions.
 */
class LocalQueueStore {
  constructor(dbPath) {
    this.dbPath = path.resolve(dbPath || './data/fiscototal-agent.db');
    fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });

    if (DatabaseSync) {
      this.mode = 'sqlite';
      this.db = new DatabaseSync(this.dbPath);
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS pending_queue (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          payload_type TEXT NOT NULL,
          dedup_key TEXT NOT NULL UNIQUE,
          payload_json TEXT NOT NULL,
          attempts INTEGER NOT NULL DEFAULT 0,
          last_error TEXT,
          created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS sync_state (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS agent_logs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          level TEXT NOT NULL,
          message TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
      `);
    } else {
      this.mode = 'json';
      this.jsonPath = `${this.dbPath}.json`;
      this.state = fs.existsSync(this.jsonPath)
        ? JSON.parse(fs.readFileSync(this.jsonPath, 'utf8'))
        : { seq: 0, pending_queue: [], sync_state: {}, agent_logs: [] };
    }
  }

  _saveJson() {
    if (this.mode === 'json') {
      fs.writeFileSync(this.jsonPath, JSON.stringify(this.state, null, 2), 'utf8');
    }
  }

  enqueue(payloadType, dedupKey, payload) {
    const now = new Date().toISOString();
    const json = JSON.stringify(payload);
    if (this.mode === 'sqlite') {
      const stmt = this.db.prepare(
        `INSERT OR IGNORE INTO pending_queue (payload_type, dedup_key, payload_json, attempts, created_at)
         VALUES (?, ?, ?, 0, ?)`
      );
      const res = stmt.run(payloadType, String(dedupKey), json, now);
      return res.changes > 0;
    }
    if (this.state.pending_queue.some((r) => r.dedup_key === String(dedupKey))) return false;
    this.state.seq += 1;
    this.state.pending_queue.push({
      id: this.state.seq,
      payload_type: payloadType,
      dedup_key: String(dedupKey),
      payload_json: json,
      attempts: 0,
      last_error: null,
      created_at: now,
    });
    this._saveJson();
    return true;
  }

  getPendingBatch(limit = 20) {
    if (this.mode === 'sqlite') {
      const stmt = this.db.prepare('SELECT * FROM pending_queue ORDER BY id ASC LIMIT ?');
      return stmt.all(limit).map((r) => ({ ...r, payload: JSON.parse(r.payload_json) }));
    }
    return this.state.pending_queue.slice(0, limit).map((r) => ({ ...r, payload: JSON.parse(r.payload_json) }));
  }

  getPendingCount() {
    if (this.mode === 'sqlite') {
      const row = this.db.prepare('SELECT COUNT(*) AS cnt FROM pending_queue').get();
      return Number(row ? row.cnt : 0);
    }
    return this.state.pending_queue.length;
  }

  markSent(ids) {
    if (!ids || ids.length === 0) return;
    if (this.mode === 'sqlite') {
      const placeholders = ids.map(() => '?').join(',');
      this.db.prepare(`DELETE FROM pending_queue WHERE id IN (${placeholders})`).run(...ids);
      return;
    }
    const idSet = new Set(ids);
    this.state.pending_queue = this.state.pending_queue.filter((r) => !idSet.has(r.id));
    this._saveJson();
  }

  markFailed(ids, errorMsg) {
    if (!ids || ids.length === 0) return;
    if (this.mode === 'sqlite') {
      const placeholders = ids.map(() => '?').join(',');
      this.db
        .prepare(`UPDATE pending_queue SET attempts = attempts + 1, last_error = ? WHERE id IN (${placeholders})`)
        .run(String(errorMsg || '').slice(0, 400), ...ids);
      return;
    }
    const idSet = new Set(ids);
    for (const r of this.state.pending_queue) {
      if (idSet.has(r.id)) {
        r.attempts += 1;
        r.last_error = String(errorMsg || '').slice(0, 400);
      }
    }
    this._saveJson();
  }

  getState(key, fallback = null) {
    if (this.mode === 'sqlite') {
      const row = this.db.prepare('SELECT value FROM sync_state WHERE key = ?').get(key);
      return row ? row.value : fallback;
    }
    return this.state.sync_state[key] !== undefined ? this.state.sync_state[key] : fallback;
  }

  setState(key, value) {
    if (this.mode === 'sqlite') {
      this.db
        .prepare('INSERT INTO sync_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
        .run(key, String(value));
      return;
    }
    this.state.sync_state[key] = String(value);
    this._saveJson();
  }

  log(level, message) {
    const now = new Date().toISOString();
    if (this.mode === 'sqlite') {
      this.db.prepare('INSERT INTO agent_logs (level, message, created_at) VALUES (?, ?, ?)').run(level, message, now);
      this.db.exec('DELETE FROM agent_logs WHERE id NOT IN (SELECT id FROM agent_logs ORDER BY id DESC LIMIT 500)');
    } else {
      this.state.agent_logs.push({ level, message, created_at: now });
      if (this.state.agent_logs.length > 500) this.state.agent_logs = this.state.agent_logs.slice(-500);
      this._saveJson();
    }
  }

  getRecentLogs(limit = 25) {
    if (this.mode === 'sqlite') {
      return this.db.prepare('SELECT level, message, created_at FROM agent_logs ORDER BY id DESC LIMIT ?').all(limit);
    }
    return this.state.agent_logs.slice(-limit).reverse();
  }
}

module.exports = {
  LocalQueueStore,
};
