'use strict';

const fs = require('fs');
const path = require('path');
const { pool } = require('./pool');

async function waitForDatabase(maxAttempts = 15, delayMs = 2000) {
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      await pool.query('SELECT 1');
      return;
    } catch (err) {
      console.log(`[DB] Aguardando PostgreSQL (${attempt}/${maxAttempts}): ${err.message}`);
      if (attempt === maxAttempts) throw err;
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
}

async function runMigrations() {
  await waitForDatabase();
  const sqlPath = path.join(__dirname, '..', '..', 'db', 'init.sql');
  const sql = fs.readFileSync(sqlPath, 'utf8');
  await pool.query(sql);
  console.log('[DB] Schema verificado/aplicado com sucesso.');
}

module.exports = {
  runMigrations,
};
