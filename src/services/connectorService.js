'use strict';

const crypto = require('crypto');
const { query, withTransaction } = require('../db/pool');
const { parseNFeXml } = require('../utils/xmlParser');
const { cleanDigits, encryptBuffer, decryptBuffer } = require('../utils/crypto');
const { ingestParsedNFe } = require('./invoiceService');

function encryptSecret(plain) {
  if (!plain) return '';
  return encryptBuffer(Buffer.from(String(plain), 'utf8'));
}

function decryptSecret(enc) {
  if (!enc) return '';
  try {
    return decryptBuffer(enc).toString('utf8');
  } catch {
    return '';
  }
}

function hashConnectorToken(token) {
  return crypto.createHash('sha256').update(String(token || '')).digest('hex');
}

function generateConnectorToken() {
  return `ftc_${crypto.randomBytes(24).toString('hex')}`;
}

function computeConnectorStatus(conn) {
  if (!conn.active) return 'inativo';
  if (!conn.last_heartbeat_at) return 'aguardando';
  const ageMs = Date.now() - new Date(conn.last_heartbeat_at).getTime();
  return ageMs <= 60 * 1000 ? 'online' : 'offline';
}

function sanitizeConnector(c) {
  const cfg = c.db_config || {};
  return {
    id: c.id,
    company_id: c.company_id,
    name: c.name,
    erp_type: c.erp_type,
    token_prefix: c.token_prefix,
    active: c.active,
    status: computeConnectorStatus(c),
    last_heartbeat_at: c.last_heartbeat_at,
    last_sync_at: c.last_sync_at,
    agent_version: c.agent_version,
    hostname: c.hostname,
    local_ip: c.local_ip,
    queue_pending: c.queue_pending || 0,
    db_config: {
      xml_path: cfg.xml_path || '',
      db_host: cfg.db_host || '127.0.0.1',
      db_port: cfg.db_port || (c.erp_type === 'eptus_mysql' ? 3306 : 3050),
      db_database: cfg.db_database || '',
      db_user: cfg.db_user || '',
      has_db_password: Boolean(cfg.db_password_enc),
      products_query: cfg.products_query || '',
      invoices_query: cfg.invoices_query || '',
    },
    discovered_tables: Array.isArray(c.discovered_tables) ? c.discovered_tables : [],
    notes: c.notes || '',
    created_at: c.created_at,
    updated_at: c.updated_at,
  };
}

function buildRemoteConfigForAgent(c) {
  const cfg = c.db_config || {};
  return {
    erp_type: c.erp_type,
    xml_path: cfg.xml_path || '',
    db_host: cfg.db_host || '127.0.0.1',
    db_port: Number(cfg.db_port || (c.erp_type === 'eptus_mysql' ? 3306 : 3050)),
    db_database: cfg.db_database || '',
    db_user: cfg.db_user || '',
    db_password: decryptSecret(cfg.db_password_enc),
    products_query: cfg.products_query || '',
    invoices_query: cfg.invoices_query || '',
  };
}

async function writeConnectorLog({ connectorId, companyId, level = 'info', eventType, message, details = {} }) {
  await query(
    `INSERT INTO connector_logs (connector_id, company_id, level, event_type, message, details)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
    [connectorId, companyId, level, eventType, message, JSON.stringify(details)]
  );
}

async function listCompanyConnectors(companyId) {
  const [connRes, logsRes, prodRes] = await Promise.all([
    query('SELECT * FROM company_connectors WHERE company_id = $1 ORDER BY id ASC', [companyId]),
    query(
      `SELECT l.*, c.name AS connector_name
       FROM connector_logs l
       JOIN company_connectors c ON c.id = l.connector_id
       WHERE l.company_id = $1
       ORDER BY l.created_at DESC
       LIMIT 60`,
      [companyId]
    ),
    query('SELECT COUNT(*)::int AS total FROM company_erp_products WHERE company_id = $1', [companyId]),
  ]);

  return {
    connectors: connRes.rows.map(sanitizeConnector),
    logs: logsRes.rows,
    erp_products_count: prodRes.rows[0]?.total || 0,
  };
}

async function createCompanyConnector({ companyId, name, erp_type = 'ecocentauro_firebird', notes = '', actor }) {
  const plainToken = generateConnectorToken();
  const tokenHash = hashConnectorToken(plainToken);
  const tokenPrefix = `${plainToken.slice(0, 10)}...${plainToken.slice(-4)}`;

  const res = await query(
    `INSERT INTO company_connectors (
      company_id, name, erp_type, token_hash, token_prefix, notes, created_by
    ) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
    [companyId, String(name).trim(), erp_type, tokenHash, tokenPrefix, notes || null, actor ? actor.id : null]
  );

  const created = res.rows[0];
  await writeConnectorLog({
    connectorId: created.id,
    companyId,
    level: 'info',
    eventType: 'CONNECTOR_CREATED',
    message: `Agente "${created.name}" (${created.erp_type}) cadastrado por ${actor ? actor.name : 'Sistema'}.`,
  });

  return {
    connector: sanitizeConnector(created),
    plain_token: plainToken,
  };
}

async function updateCompanyConnector({ companyId, connectorId, name, erp_type, active, notes }) {
  const res = await query(
    `UPDATE company_connectors
     SET name = COALESCE($1, name),
         erp_type = COALESCE($2, erp_type),
         active = COALESCE($3, active),
         notes = COALESCE($4, notes),
         updated_at = NOW()
     WHERE id = $5 AND company_id = $6
     RETURNING *`,
    [
      name ? String(name).trim() : null,
      erp_type || null,
      typeof active === 'boolean' ? active : null,
      notes !== undefined ? notes : null,
      connectorId,
      companyId,
    ]
  );
  if (res.rows.length === 0) {
    throw Object.assign(new Error('Conector não encontrado.'), { statusCode: 404 });
  }
  return sanitizeConnector(res.rows[0]);
}

async function regenerateConnectorToken({ companyId, connectorId }) {
  const plainToken = generateConnectorToken();
  const tokenHash = hashConnectorToken(plainToken);
  const tokenPrefix = `${plainToken.slice(0, 10)}...${plainToken.slice(-4)}`;

  const res = await query(
    `UPDATE company_connectors
     SET token_hash = $1, token_prefix = $2, updated_at = NOW()
     WHERE id = $3 AND company_id = $4
     RETURNING *`,
    [tokenHash, tokenPrefix, connectorId, companyId]
  );
  if (res.rows.length === 0) {
    throw Object.assign(new Error('Conector não encontrado.'), { statusCode: 404 });
  }
  await writeConnectorLog({
    connectorId,
    companyId,
    level: 'warning',
    eventType: 'TOKEN_REGENERATED',
    message: `Token do agente "${res.rows[0].name}" regenerado.`,
  });
  return {
    connector: sanitizeConnector(res.rows[0]),
    plain_token: plainToken,
  };
}

async function deleteCompanyConnector({ companyId, connectorId }) {
  await query('DELETE FROM company_connectors WHERE id = $1 AND company_id = $2', [connectorId, companyId]);
}

async function authenticateConnector(token) {
  if (!token) {
    throw Object.assign(new Error('Header X-Connector-Token ausente.'), { statusCode: 401 });
  }
  const hash = hashConnectorToken(token);
  const res = await query(
    `SELECT cc.*, c.cnpj, c.razao_social, c.uf, c.active AS company_active
     FROM company_connectors cc
     JOIN companies c ON c.id = cc.company_id
     WHERE cc.token_hash = $1`,
    [hash]
  );
  if (res.rows.length === 0) {
    throw Object.assign(new Error('Token de conector inválido.'), { statusCode: 401 });
  }
  const row = res.rows[0];
  if (!row.active || !row.company_active) {
    throw Object.assign(new Error('Conector ou empresa inativa.'), { statusCode: 403 });
  }
  return {
    connector: row,
    company: {
      id: row.company_id,
      cnpj: row.cnpj,
      razao_social: row.razao_social,
      uf: row.uf,
    },
  };
}

async function recordHeartbeat({ connector, agent_version, hostname, local_ip, queue_pending, level, message, details }) {
  const res = await query(
    `UPDATE company_connectors
     SET last_heartbeat_at = NOW(),
         agent_version = COALESCE($1, agent_version),
         hostname = COALESCE($2, hostname),
         local_ip = COALESCE($3, local_ip),
         queue_pending = COALESCE($4, queue_pending),
         updated_at = NOW()
     WHERE id = $5
     RETURNING *`,
    [
      agent_version || null,
      hostname || null,
      local_ip || null,
      queue_pending !== undefined ? Number(queue_pending) : null,
      connector.id,
    ]
  );

  if (message) {
    await writeConnectorLog({
      connectorId: connector.id,
      companyId: connector.company_id,
      level: level || 'info',
      eventType: level === 'error' ? 'AGENT_ERROR' : 'HEARTBEAT',
      message,
      details: details || {},
    });
  }

  return sanitizeConnector(res.rows[0]);
}

function normalizePreTreatedInvoice(inv, company) {
  const accessKey = cleanDigits(inv.access_key);
  if (accessKey.length !== 44) {
    throw new Error(`Chave de acesso inválida (${accessKey.length} dígitos).`);
  }
  const items = Array.isArray(inv.items)
    ? inv.items.map((it, idx) => ({
        item_number: Number(it.item_number || idx + 1),
        product_code: String(it.product_code || ''),
        ean_gtin: String(it.ean_gtin || 'SEM GTIN'),
        description: String(it.description || 'Produto ERP'),
        ncm: cleanDigits(it.ncm),
        cfop: cleanDigits(it.cfop),
        cst_csosn: cleanDigits(it.cst_csosn),
        unit: String(it.unit || 'UN'),
        quantity: Number(it.quantity || 1),
        unit_value: Number(it.unit_value || 0),
        total_value: Number(it.total_value || 0),
        discount_value: Number(it.discount_value || 0),
        icms_value: Number(it.icms_value || 0),
        icms_st_bc: Number(it.icms_st_bc || 0),
        icms_st_rate: Number(it.icms_st_rate || 0),
        icms_st_value: Number(it.icms_st_value || 0),
        ipi_value: Number(it.ipi_value || 0),
        pis_value: Number(it.pis_value || 0),
        cofins_value: Number(it.cofins_value || 0),
        ibscbs_cst: String(it.ibscbs_cst || ''),
        c_class_trib: String(it.c_class_trib || ''),
        ibscbs_bc: Number(it.ibscbs_bc || 0),
        ibs_value: Number(it.ibs_value || 0),
        cbs_value: Number(it.cbs_value || 0),
      }))
    : [];

  return {
    kind: 'procNFe',
    access_key: accessKey,
    nfe_number: String(inv.nfe_number || accessKey.slice(25, 34)),
    series: String(inv.series || '1'),
    model: String(inv.model || '55'),
    tp_nf: inv.operation_type === 'saida' ? '1' : '0',
    issued_at: inv.issued_at || new Date().toISOString(),
    nature_op: inv.nature_op || (inv.operation_type === 'saida' ? 'VENDA' : 'COMPRA'),
    supplier_cnpj: inv.operation_type === 'saida' ? company.cnpj : cleanDigits(inv.supplier_cnpj || ''),
    supplier_name: inv.operation_type === 'saida' ? company.razao_social : String(inv.supplier_name || 'Fornecedor ERP'),
    supplier_ie: String(inv.supplier_ie || ''),
    supplier_uf: String(inv.supplier_uf || company.uf || 'SP'),
    dest_cnpj: inv.operation_type === 'saida' ? cleanDigits(inv.dest_cnpj || '') : company.cnpj,
    dest_name: inv.operation_type === 'saida' ? String(inv.dest_name || 'Cliente') : company.razao_social,
    totals: {
      total_products: Number(inv.total_products ?? inv.total_value ?? 0),
      total_freight: Number(inv.total_freight || 0),
      total_discount: Number(inv.total_discount || 0),
      total_icms: Number(inv.total_icms || 0),
      total_icms_st: Number(inv.total_icms_st || 0),
      total_ipi: Number(inv.total_ipi || 0),
      total_pis: Number(inv.total_pis || 0),
      total_cofins: Number(inv.total_cofins || 0),
      total_ibs: Number(inv.total_ibs || 0),
      total_cbs: Number(inv.total_cbs || 0),
      total_is: Number(inv.total_is || 0),
      total_value: Number(inv.total_value || 0),
    },
    items,
    raw_xml: inv.raw_xml || '',
  };
}

async function ingestConnectorInvoices({ connector, company, xmls = [], invoices = [] }) {
  const actor = { id: null, name: `Conector: ${connector.name}`, role: 'system' };
  const results = [];

  for (const xmlText of xmls) {
    try {
      const parsed = parseNFeXml(xmlText);
      const r = await ingestParsedNFe({ company, parsedNFe: parsed, source: 'xml_import', actor });
      results.push({ ok: true, access_key: parsed.access_key, ...r });
    } catch (err) {
      results.push({ ok: false, error: err.message });
    }
  }

  for (const inv of invoices) {
    try {
      const parsed = inv.raw_xml ? parseNFeXml(inv.raw_xml) : normalizePreTreatedInvoice(inv, company);
      const r = await ingestParsedNFe({ company, parsedNFe: parsed, source: 'xml_import', actor });
      results.push({ ok: true, access_key: parsed.access_key, ...r });
    } catch (err) {
      results.push({ ok: false, access_key: inv.access_key, error: err.message });
    }
  }

  const createdCount = results.filter((r) => r.ok && r.created).length;
  const dupCount = results.filter((r) => r.ok && r.duplicate).length;
  const errCount = results.filter((r) => !r.ok).length;

  await query('UPDATE company_connectors SET last_sync_at = NOW(), last_heartbeat_at = NOW(), updated_at = NOW() WHERE id = $1', [
    connector.id,
  ]);

  await writeConnectorLog({
    connectorId: connector.id,
    companyId: company.id,
    level: errCount > 0 ? 'warning' : 'info',
    eventType: 'INVOICES_SYNCED',
    message: `Sincronização de NF-es: ${createdCount} nova(s), ${dupCount} já existente(s), ${errCount} erro(s).`,
    details: { createdCount, dupCount, errCount },
  });

  return { results, createdCount, dupCount, errCount };
}

async function upsertErpProducts({ connector, company, products = [] }) {
  let upserted = 0;
  await withTransaction(async (client) => {
    for (const p of products) {
      if (!p.erp_code || !p.description) continue;
      await client.query(
        `INSERT INTO company_erp_products (
          company_id, erp_code, ean_gtin, description, ncm, cest, cst_csosn, cfop_default, c_class_trib, unit, sale_price, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, NOW())
        ON CONFLICT (company_id, erp_code) DO UPDATE SET
          ean_gtin = EXCLUDED.ean_gtin,
          description = EXCLUDED.description,
          ncm = EXCLUDED.ncm,
          cest = EXCLUDED.cest,
          cst_csosn = EXCLUDED.cst_csosn,
          cfop_default = EXCLUDED.cfop_default,
          c_class_trib = EXCLUDED.c_class_trib,
          unit = EXCLUDED.unit,
          sale_price = EXCLUDED.sale_price,
          updated_at = NOW()`,
        [
          company.id,
          String(p.erp_code).slice(0, 80),
          p.ean_gtin ? String(p.ean_gtin).slice(0, 30) : null,
          String(p.description).slice(0, 255),
          p.ncm ? cleanDigits(p.ncm) : null,
          p.cest ? cleanDigits(p.cest) : null,
          p.cst_csosn ? cleanDigits(p.cst_csosn) : null,
          p.cfop_default ? cleanDigits(p.cfop_default) : null,
          p.c_class_trib ? String(p.c_class_trib).slice(0, 20) : null,
          p.unit ? String(p.unit).slice(0, 12) : null,
          Number(p.sale_price || 0),
        ]
      );
      upserted += 1;
    }
  });

  await query('UPDATE company_connectors SET last_sync_at = NOW(), last_heartbeat_at = NOW(), updated_at = NOW() WHERE id = $1', [
    connector.id,
  ]);
  await writeConnectorLog({
    connectorId: connector.id,
    companyId: company.id,
    level: 'info',
    eventType: 'PRODUCTS_SYNCED',
    message: `${upserted} produto(s) do ERP sincronizado(s).`,
    details: { upserted },
  });

  return { upserted };
}

async function getPendingCommands(connector) {
  const res = await query(
    `SELECT * FROM connector_commands
     WHERE company_id = $1
       AND (connector_id IS NULL OR connector_id = $2)
       AND status = 'pending'
     ORDER BY created_at ASC
     LIMIT 20`,
    [connector.company_id, connector.id]
  );
  return res.rows;
}

async function ackCommand({ connector, commandId, status = 'done', result = {} }) {
  const safeStatus = ['done', 'error'].includes(status) ? status : 'done';
  const upd = await query(
    `UPDATE connector_commands
     SET status = $1, result = $2::jsonb, executed_at = NOW()
     WHERE id = $3 AND company_id = $4
     RETURNING command_type, payload`,
    [safeStatus, JSON.stringify(result), commandId, connector.company_id]
  );
  if (upd.rows.length > 0) {
    const row = upd.rows[0];
    if (row.command_type === 'discover_tables' && safeStatus === 'done' && Array.isArray(result.tables)) {
      await query('UPDATE company_connectors SET discovered_tables = $1::jsonb, updated_at = NOW() WHERE id = $2', [
        JSON.stringify(result.tables),
        connector.id,
      ]);
    } else if (row.command_type === 'run_sql' && row.payload && row.payload.query_id) {
      await ingestConnectorQuerySnapshot({
        connector,
        company: { id: connector.company_id },
        queryId: Number(row.payload.query_id),
        columns: result.columns || [],
        rows: result.rows || [],
        error: safeStatus === 'error' ? (result.error || 'Erro ao executar SQL') : null,
      });
    }
  }
}

async function updateConnectorDbConfig({ companyId, connectorId, erp_type, dbConfig = {} }) {
  const curRes = await query('SELECT * FROM company_connectors WHERE id = $1 AND company_id = $2', [connectorId, companyId]);
  if (curRes.rows.length === 0) {
    throw Object.assign(new Error('Conector não encontrado.'), { statusCode: 404 });
  }
  const prevCfg = curRes.rows[0].db_config || {};
  const nextCfg = {
    xml_path: dbConfig.xml_path !== undefined ? String(dbConfig.xml_path).trim() : prevCfg.xml_path || '',
    db_host: dbConfig.db_host !== undefined ? String(dbConfig.db_host).trim() : prevCfg.db_host || '127.0.0.1',
    db_port: dbConfig.db_port !== undefined ? Number(dbConfig.db_port) : prevCfg.db_port || 3050,
    db_database: dbConfig.db_database !== undefined ? String(dbConfig.db_database).trim() : prevCfg.db_database || '',
    db_user: dbConfig.db_user !== undefined ? String(dbConfig.db_user).trim() : prevCfg.db_user || '',
    db_password_enc: dbConfig.db_password ? encryptSecret(dbConfig.db_password) : prevCfg.db_password_enc || '',
    products_query: dbConfig.products_query !== undefined ? String(dbConfig.products_query).trim() : prevCfg.products_query || '',
    invoices_query: dbConfig.invoices_query !== undefined ? String(dbConfig.invoices_query).trim() : prevCfg.invoices_query || '',
  };

  const upd = await query(
    `UPDATE company_connectors
     SET erp_type = COALESCE($1, erp_type),
         db_config = $2::jsonb,
         updated_at = NOW()
     WHERE id = $3 AND company_id = $4
     RETURNING *`,
    [erp_type || null, JSON.stringify(nextCfg), connectorId, companyId]
  );
  return sanitizeConnector(upd.rows[0]);
}

async function enqueueConnectorCommand({ companyId, connectorId, commandType, payload = {}, actor }) {
  const res = await query(
    `INSERT INTO connector_commands (company_id, connector_id, command_type, payload, status, created_by)
     VALUES ($1, $2, $3, $4::jsonb, 'pending', $5)
     RETURNING *`,
    [companyId, connectorId, commandType, JSON.stringify(payload), actor ? actor.id : null]
  );
  return res.rows[0];
}

async function getConnectorCommand({ companyId, commandId }) {
  const res = await query('SELECT * FROM connector_commands WHERE id = $1 AND company_id = $2', [commandId, companyId]);
  return res.rows[0] || null;
}

async function listSavedQueries({ companyId, connectorId }) {
  const res = await query(
    `SELECT q.*, COALESCE(s.row_count, q.last_row_count, 0) AS snapshot_rows, s.collected_at
     FROM connector_saved_queries q
     LEFT JOIN connector_query_snapshots s ON s.query_id = q.id
     WHERE q.company_id = $1 AND q.connector_id = $2
     ORDER BY q.id DESC`,
    [companyId, connectorId]
  );
  return res.rows;
}

async function saveConnectorQuery({ companyId, connectorId, id, name, description, sql_text, sync_interval_minutes = 0, actor }) {
  const interval = Math.max(0, Number(sync_interval_minutes || 0));
  if (id) {
    const res = await query(
      `UPDATE connector_saved_queries
       SET name = $1, description = $2, sql_text = $3, sync_interval_minutes = $4, updated_at = NOW()
       WHERE id = $5 AND company_id = $6 AND connector_id = $7
       RETURNING *`,
      [name, description || null, sql_text, interval, Number(id), companyId, connectorId]
    );
    return res.rows[0];
  }
  const res = await query(
    `INSERT INTO connector_saved_queries (company_id, connector_id, name, description, sql_text, sync_interval_minutes, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING *`,
    [companyId, connectorId, name, description || null, sql_text, interval, actor ? actor.id : null]
  );
  return res.rows[0];
}

async function getDueScheduledQueries(connectorId) {
  const res = await query(
    `SELECT id, name, sql_text, sync_interval_minutes
     FROM connector_saved_queries
     WHERE connector_id = $1
       AND sync_interval_minutes > 0
       AND (last_synced_at IS NULL OR last_synced_at <= NOW() - (sync_interval_minutes * INTERVAL '1 minute'))
     ORDER BY last_synced_at ASC NULLS FIRST
     LIMIT 10`,
    [connectorId]
  );
  return res.rows;
}

async function ingestConnectorQuerySnapshot({ connector, company, queryId, columns = [], rows = [], error = null }) {
  const qRes = await query('SELECT id, name FROM connector_saved_queries WHERE id = $1 AND company_id = $2', [
    queryId,
    company.id,
  ]);
  if (qRes.rows.length === 0) return null;
  const qMeta = qRes.rows[0];

  if (error) {
    await query(
      'UPDATE connector_saved_queries SET last_synced_at = NOW(), last_error = $1, updated_at = NOW() WHERE id = $2',
      [String(error).slice(0, 400), queryId]
    );
    await writeConnectorLog({
      connectorId: connector.id,
      companyId: company.id,
      level: 'error',
      eventType: 'SQL_SYNC_ERROR',
      message: `Erro ao sincronizar SQL "${qMeta.name}": ${error}`,
    });
    return { ok: false, error };
  }

  const safeRows = Array.isArray(rows) ? rows.slice(0, 5000) : [];
  const safeCols = Array.isArray(columns) && columns.length > 0 ? columns : safeRows.length > 0 ? Object.keys(safeRows[0]) : [];

  await query(
    `INSERT INTO connector_query_snapshots (query_id, company_id, connector_id, dataset_name, columns, rows, row_count, collected_at)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7, NOW())
     ON CONFLICT (query_id) DO UPDATE SET
       dataset_name = EXCLUDED.dataset_name,
       columns = EXCLUDED.columns,
       rows = EXCLUDED.rows,
       row_count = EXCLUDED.row_count,
       collected_at = NOW()`,
    [queryId, company.id, connector.id, qMeta.name, JSON.stringify(safeCols), JSON.stringify(safeRows), safeRows.length]
  );

  await query(
    'UPDATE connector_saved_queries SET last_synced_at = NOW(), last_row_count = $1, last_error = NULL, updated_at = NOW() WHERE id = $2',
    [safeRows.length, queryId]
  );

  await writeConnectorLog({
    connectorId: connector.id,
    companyId: company.id,
    level: 'info',
    eventType: 'SQL_SNAPSHOT_SYNCED',
    message: `Dataset "${qMeta.name}" sincronizado: ${safeRows.length} registro(s) armazenado(s) no FiscoTotal.`,
  });

  return { ok: true, row_count: safeRows.length };
}

async function getQuerySnapshot({ companyId, queryId }) {
  const res = await query(
    'SELECT * FROM connector_query_snapshots WHERE company_id = $1 AND query_id = $2',
    [companyId, queryId]
  );
  return res.rows[0] || null;
}

async function deleteConnectorQuery({ companyId, connectorId, queryId }) {
  await query('DELETE FROM connector_saved_queries WHERE id = $1 AND company_id = $2 AND connector_id = $3', [
    queryId,
    companyId,
    connectorId,
  ]);
}

module.exports = {
  hashConnectorToken,
  generateConnectorToken,
  computeConnectorStatus,
  buildRemoteConfigForAgent,
  listCompanyConnectors,
  createCompanyConnector,
  updateCompanyConnector,
  updateConnectorDbConfig,
  regenerateConnectorToken,
  deleteCompanyConnector,
  authenticateConnector,
  recordHeartbeat,
  ingestConnectorInvoices,
  upsertErpProducts,
  getPendingCommands,
  ackCommand,
  enqueueConnectorCommand,
  getConnectorCommand,
  listSavedQueries,
  saveConnectorQuery,
  deleteConnectorQuery,
  getDueScheduledQueries,
  ingestConnectorQuerySnapshot,
  getQuerySnapshot,
};
