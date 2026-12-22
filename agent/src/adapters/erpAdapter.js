'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function listFilesByExtRecursive(rootDir, ext = '.xml', maxDepth = 8, maxScan = 25000) {
  const results = [];
  const targetExt = String(ext || '.xml').toLowerCase();

  function walk(currentDir, depth) {
    if (depth > maxDepth || results.length >= maxScan) return;
    let entries;
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      return;
    }
    // Sort descending so recent Year/Month folders (e.g. 2026\12) are scanned first
    entries.sort((a, b) => b.name.localeCompare(a.name, undefined, { numeric: true, sensitivity: 'base' }));

    for (const entry of entries) {
      if (results.length >= maxScan) return;
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath, depth + 1);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith(targetExt)) {
        results.push(fullPath);
      }
    }
  }

  walk(rootDir, 0);
  return results;
}

function listXmlFilesRecursive(rootDir, maxDepth = 8, maxScan = 25000) {
  return listFilesByExtRecursive(rootDir, '.xml', maxDepth, maxScan);
}

function listPdfFilesRecursive(rootDir, maxDepth = 8, maxScan = 25000) {
  return listFilesByExtRecursive(rootDir, '.pdf', maxDepth, maxScan);
}

function collectXmlFolder(config, store) {
  const folder = config.xmlFolder && config.xmlFolder.enabled ? config.xmlFolder.path : null;
  if (!folder || !fs.existsSync(folder)) return 0;

  let queued = 0;
  const maxPerCycle = Number(config.xmlFolder.maxPerCycle || 100);
  const files = listXmlFilesRecursive(folder);

  for (const fullPath of files) {
    if (queued >= maxPerCycle) break;

    let stat;
    try {
      stat = fs.statSync(fullPath);
    } catch {
      continue;
    }
    if (!stat.isFile() || stat.size === 0) continue;

    const pathKey = `xml_fstat_${crypto.createHash('sha1').update(fullPath.toLowerCase()).digest('hex')}`;
    const statSig = `${stat.size}:${Math.floor(stat.mtimeMs)}`;
    if (store.getState(pathKey) === statSig) continue;

    let xml;
    try {
      xml = fs.readFileSync(fullPath, 'utf8');
    } catch {
      continue;
    }

    // Skip non-NFe auxiliary XMLs (status, batch receipts, events, cancellations) in ERP folders
    if (!/<infNFe\b|<resNFe\b/i.test(xml)) {
      store.setState(pathKey, statSig);
      continue;
    }

    const hash = crypto.createHash('sha256').update(xml).digest('hex');
    if (store.getState(`xml_seen_${hash}`)) {
      store.setState(pathKey, statSig);
      continue;
    }

    const relName = path.relative(folder, fullPath) || path.basename(fullPath);
    if (store.enqueue('xml', `xml_${hash}`, { xml, fileName: relName })) {
      store.setState(`xml_seen_${hash}`, new Date().toISOString());
      store.setState(pathKey, statSig);
      queued += 1;
    }
  }
  return queued;
}

function detectAccessKeyNearPdf(fullPath) {
  const baseName = path.basename(fullPath);
  const keyInName = baseName.match(/(\d{44})/);
  if (keyInName) return keyInName[1];

  // Check if a sibling .xml file with the same base name exists in the same folder
  const stem = fullPath.slice(0, -path.extname(fullPath).length);
  for (const suffix of ['.xml', '-nfe.xml', '-procNFe.xml']) {
    const siblingXml = `${stem}${suffix}`;
    if (fs.existsSync(siblingXml)) {
      try {
        const xml = fs.readFileSync(siblingXml, 'utf8');
        const m = xml.match(/<chNFe>(\d{44})<\/chNFe>|Id=["']NFe(\d{44})["']/i);
        if (m) return m[1] || m[2] || null;
      } catch {
        // ignore
      }
    }
  }
  return null;
}

function collectPdfFolder(config, store) {
  const candidateFolders = [];
  if (config.pdfFolder && config.pdfFolder.enabled !== false && config.pdfFolder.path) {
    candidateFolders.push(config.pdfFolder.path);
  }
  if (config.xmlFolder && config.xmlFolder.enabled && config.xmlFolder.path) {
    const normXml = path.resolve(config.xmlFolder.path).toLowerCase();
    if (!candidateFolders.some((f) => path.resolve(f).toLowerCase() === normXml)) {
      candidateFolders.push(config.xmlFolder.path);
    }
  }

  let queued = 0;
  const maxPerCycle = Number((config.pdfFolder && config.pdfFolder.maxPerCycle) || (config.xmlFolder && config.xmlFolder.maxPerCycle) || 50);

  for (const folder of candidateFolders) {
    if (!folder || !fs.existsSync(folder)) continue;
    const files = listPdfFilesRecursive(folder);

    for (const fullPath of files) {
      if (queued >= maxPerCycle) break;

      let stat;
      try {
        stat = fs.statSync(fullPath);
      } catch {
        continue;
      }
      if (!stat.isFile() || stat.size < 16 || stat.size > 15 * 1024 * 1024) continue;

      const pathKey = `pdf_fstat_${crypto.createHash('sha1').update(fullPath.toLowerCase()).digest('hex')}`;
      const statSig = `${stat.size}:${Math.floor(stat.mtimeMs)}`;
      if (store.getState(pathKey) === statSig) continue;

      let buf;
      try {
        buf = fs.readFileSync(fullPath);
      } catch {
        continue;
      }
      if (buf.slice(0, 4).toString('latin1') !== '%PDF') {
        store.setState(pathKey, statSig);
        continue;
      }

      const hash = crypto.createHash('sha256').update(buf).digest('hex');
      if (store.getState(`pdf_seen_${hash}`)) {
        store.setState(pathKey, statSig);
        continue;
      }

      const relName = path.relative(folder, fullPath) || path.basename(fullPath);
      const accessKey = detectAccessKeyNearPdf(fullPath);
      if (
        store.enqueue('pdf', `pdf_${hash}`, {
          pdf_base64: buf.toString('base64'),
          fileName: relName,
          access_key: accessKey,
        })
      ) {
        store.setState(`pdf_seen_${hash}`, new Date().toISOString());
        store.setState(pathKey, statSig);
        queued += 1;
      }
    }
  }
  return queued;
}

function normalizeFirebirdDb(dbStr) {
  let s = String(dbStr || '').trim();
  // Strip accidental "127.0.0.1:" or "localhost:" prefix since host is passed separately
  s = s.replace(/^(127\.0\.0\.1|localhost):(?=[\\/A-Za-z])/i, '');
  return s;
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
          database: normalizeFirebirdDb(fbCfg.database),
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
  totalQueued += collectPdfFolder(config, store);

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
          database: normalizeFirebirdDb(fbCfg.database),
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

async function executeReadOnlySql(config, sqlText) {
  const sql = String(sqlText || '').trim();
  if (!/^(SELECT|WITH|SHOW)\b/i.test(sql)) {
    throw new Error('Apenas consultas de leitura (SELECT / WITH / SHOW) são permitidas.');
  }

  let rows = [];
  if (config.erpType === 'ecocentauro_firebird') {
    const Firebird = require('node-firebird');
    const fbCfg = config.firebird || {};
    if (!fbCfg.database) throw new Error('Caminho do banco Firebird não configurado.');
    rows = await new Promise((resolve, reject) => {
      Firebird.attach(
        {
          host: fbCfg.host || '127.0.0.1',
          port: Number(fbCfg.port || 3050),
          database: normalizeFirebirdDb(fbCfg.database),
          user: fbCfg.user || 'SYSDBA',
          password: fbCfg.password || 'masterkey',
        },
        (err, db) => {
          if (err) return reject(err);
          db.query(sql, (qErr, resRows) => {
            db.detach();
            if (qErr) return reject(qErr);
            resolve(resRows || []);
          });
        }
      );
    });
  } else if (config.erpType === 'eptus_mysql') {
    const mysql = require('mysql2/promise');
    const myCfg = config.mysql || {};
    if (!myCfg.database) throw new Error('Nome do banco MySQL não configurado.');
    const conn = await mysql.createConnection({
      host: myCfg.host || '127.0.0.1',
      port: Number(myCfg.port || 3306),
      database: myCfg.database,
      user: myCfg.user || 'root',
      password: myCfg.password || '',
    });
    try {
      const [resRows] = await conn.query(sql);
      rows = Array.isArray(resRows) ? resRows : [];
    } finally {
      await conn.end();
    }
  } else {
    throw new Error(`Tipo de ERP "${config.erpType}" não suporta consulta SQL direta.`);
  }

  const limited = rows.slice(0, 5000);
  const columns = limited.length > 0 ? Object.keys(limited[0]) : [];
  return { columns, rows: limited, total_returned: limited.length, truncated: rows.length > 5000 };
}

module.exports = {
  listXmlFilesRecursive,
  listPdfFilesRecursive,
  collectXmlFolder,
  collectPdfFolder,
  collectFromErp,
  discoverDatabaseTables,
  executeReadOnlySql,
};
