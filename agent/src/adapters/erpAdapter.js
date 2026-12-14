'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function collectXmlFolder(config, store) {
  const folder = config.xmlFolder && config.xmlFolder.enabled ? config.xmlFolder.path : null;
  if (!folder || !fs.existsSync(folder)) return 0;

  let queued = 0;
  const files = fs.readdirSync(folder).filter((f) => f.toLowerCase().endsWith('.xml'));
  for (const file of files.slice(0, 100)) {
    const fullPath = path.join(folder, file);
    const stat = fs.statSync(fullPath);
    if (!stat.isFile()) continue;
    const xml = fs.readFileSync(fullPath, 'utf8');
    const hash = crypto.createHash('sha256').update(xml).digest('hex');
    if (store.getState(`xml_seen_${hash}`)) continue;

    if (store.enqueue('xml', `xml_${hash}`, { xml, fileName: file })) {
      store.setState(`xml_seen_${hash}`, new Date().toISOString());
      queued += 1;
    }
  }
  return queued;
}

async function collectFirebird(config, store) {
  let Firebird;
  try {
    Firebird = require('node-firebird');
  } catch {
    throw new Error('Driver "node-firebird" não instalado. Execute: npm install node-firebird');
  }

  const fbCfg = config.firebird || {};
  if (!fbCfg.database) return 0;

  const queryFb = (sql) =>
    new Promise((resolve, reject) => {
      Firebird.attach(
        {
          host: fbCfg.host || '127.0.0.1',
          port: Number(fbCfg.port || 3050),
          database: fbCfg.database,
          user: fbCfg.user || 'SYSDBA',
          password: fbCfg.password || 'masterkey',
        },
        (err, db) => {
          if (err) return reject(err);
          db.query(sql, (qErr, rows) => {
            db.detach();
            if (qErr) return reject(qErr);
            resolve(rows || []);
          });
        }
      );
    });

  let queued = 0;
  if (fbCfg.productsQuery) {
    const rows = await queryFb(fbCfg.productsQuery);
    if (rows.length > 0) {
      const hash = crypto.createHash('sha256').update(JSON.stringify(rows)).digest('hex');
      if (store.getState('last_products_hash') !== hash) {
        if (store.enqueue('products', `prod_${hash}`, { products: rows })) {
          store.setState('last_products_hash', hash);
          queued += 1;
        }
      }
    }
  }

  if (fbCfg.invoicesQuery) {
    const rows = await queryFb(fbCfg.invoicesQuery);
    for (const row of rows) {
      const key = row.access_key || crypto.createHash('sha256').update(JSON.stringify(row)).digest('hex');
      if (store.enqueue('invoice', `inv_${key}`, row)) queued += 1;
    }
  }

  return queued;
}

async function collectMysql(config, store) {
  let mysql;
  try {
    mysql = require('mysql2/promise');
  } catch {
    throw new Error('Driver "mysql2" não instalado. Execute: npm install mysql2');
  }

  const myCfg = config.mysql || {};
  if (!myCfg.database) return 0;

  const conn = await mysql.createConnection({
    host: myCfg.host || '127.0.0.1',
    port: Number(myCfg.port || 3306),
    database: myCfg.database,
    user: myCfg.user || 'root',
    password: myCfg.password || '',
  });

  let queued = 0;
  try {
    if (myCfg.productsQuery) {
      const [rows] = await conn.query(myCfg.productsQuery);
      if (Array.isArray(rows) && rows.length > 0) {
        const hash = crypto.createHash('sha256').update(JSON.stringify(rows)).digest('hex');
        if (store.getState('last_products_hash') !== hash) {
          if (store.enqueue('products', `prod_${hash}`, { products: rows })) {
            store.setState('last_products_hash', hash);
            queued += 1;
          }
        }
      }
    }

    if (myCfg.invoicesQuery) {
      const [rows] = await conn.query(myCfg.invoicesQuery);
      for (const row of rows || []) {
        const key = row.access_key || crypto.createHash('sha256').update(JSON.stringify(row)).digest('hex');
        if (store.enqueue('invoice', `inv_${key}`, row)) queued += 1;
      }
    }
  } finally {
    await conn.end();
  }

  return queued;
}

async function collectFromErp(config, store) {
  let totalQueued = 0;
  totalQueued += collectXmlFolder(config, store);

  if (config.erpType === 'ecocentauro_firebird' && config.firebird && config.firebird.productsQuery) {
    totalQueued += await collectFirebird(config, store);
  } else if (config.erpType === 'eptus_mysql' && config.mysql && config.mysql.productsQuery) {
    totalQueued += await collectMysql(config, store);
  }

  return totalQueued;
}

async function discoverDatabaseTables(config) {
  if (config.erpType === 'ecocentauro_firebird') {
    let Firebird;
    try {
      Firebird = require('node-firebird');
    } catch {
      throw new Error('Driver node-firebird não disponível.');
    }
    const fbCfg = config.firebird || {};
    if (!fbCfg.database) throw new Error('Informe o caminho do arquivo .fdb.');
    return new Promise((resolve, reject) => {
      Firebird.attach(
        {
          host: fbCfg.host || '127.0.0.1',
          port: Number(fbCfg.port || 3050),
          database: fbCfg.database,
          user: fbCfg.user || 'SYSDBA',
          password: fbCfg.password || 'masterkey',
        },
        (err, db) => {
          if (err) return reject(err);
          db.query(
            'SELECT TRIM(RDB$RELATION_NAME) AS TABLE_NAME FROM RDB$RELATIONS WHERE COALESCE(RDB$SYSTEM_FLAG, 0) = 0 AND RDB$VIEW_BLR IS NULL ORDER BY 1',
            (qErr, rows) => {
              db.detach();
              if (qErr) return reject(qErr);
              resolve((rows || []).map((r) => String(r.TABLE_NAME || r.table_name || '').trim()).filter(Boolean));
            }
          );
        }
      );
    });
  }

  if (config.erpType === 'eptus_mysql') {
    let mysql;
    try {
      mysql = require('mysql2/promise');
    } catch {
      throw new Error('Driver mysql2 não disponível.');
    }
    const myCfg = config.mysql || {};
    if (!myCfg.database) throw new Error('Informe o nome do banco MySQL.');
    const conn = await mysql.createConnection({
      host: myCfg.host || '127.0.0.1',
      port: Number(myCfg.port || 3306),
      database: myCfg.database,
      user: myCfg.user || 'root',
      password: myCfg.password || '',
    });
    try {
      const [rows] = await conn.query('SHOW TABLES');
      return (rows || []).map((r) => Object.values(r)[0]).filter(Boolean);
    } finally {
      await conn.end();
    }
  }

  return [];
}

module.exports = {
  collectFromErp,
  discoverDatabaseTables,
};
