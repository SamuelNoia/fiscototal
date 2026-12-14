'use strict';

const crypto = require('crypto');

function deriveKey(raw, fallback) {
  const source = raw || fallback;
  return crypto.createHash('sha256').update(source).digest();
}

const config = {
  port: Number(process.env.PORT || 3303),
  nodeEnv: process.env.NODE_ENV || 'development',
  databaseUrl: process.env.DATABASE_URL || '',
  pg: {
    host: process.env.PGHOST || 'localhost',
    port: Number(process.env.PGPORT || 5432),
    user: process.env.PGUSER || 'fiscototal',
    password: process.env.PGPASSWORD || 'fiscototal_secret',
    database: process.env.PGDATABASE || 'fiscototal',
    ssl: process.env.PGSSL === 'true' ? { rejectUnauthorized: false } : false,
  },
  sessionSecret: process.env.SESSION_SECRET || 'fiscototal_dev_session_secret_change_in_prod_2026',
  certKey: deriveKey(process.env.CERT_ENCRYPTION_KEY, 'fiscototal_32byte_aes_key_prod_26'),
  sessionTtlSeconds: Number(process.env.SESSION_TTL_SECONDS || 60 * 60 * 12),
  sefazAutoSyncMinutes: Number(process.env.SEFAZ_AUTO_SYNC_MINUTES ?? 120),
  ollamaUrl: process.env.OLLAMA_URL || 'http://ollama:11434',
  ollamaModel: process.env.OLLAMA_MODEL || 'qwen2.5:3b',
};

module.exports = config;
