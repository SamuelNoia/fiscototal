'use strict';

const crypto = require('crypto');
const { query, withTransaction } = require('../db/pool');
const { parseNFeXml } = require('../utils/xmlParser');
const { cleanDigits, encryptBuffer, decryptBuffer } = require('../utils/crypto');
const { ingestParsedNFe, attachPdfToInvoice, doesNFeBelongToCompany } = require('./invoiceService');

const LATEST_AGENT_VERSION = process.env.LATEST_AGENT_VERSION || '1.1.0';
const AGENT_DOWNLOAD_URL =
  process.env.AGENT_DOWNLOAD_URL ||
  'https://github.com/SamuelNoia/fiscototal/releases/download/agent-latest/fiscototal-agent.exe';

function compareSemver(a, b) {
  const pa = String(a || '0.0.0').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '0.0.0').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i += 1) {
    if ((pa[i] || 0) > (pb[i] || 0)) return 1;
    if ((pa[i] || 0) < (pb[i] || 0)) return -1;
  }
  return 0;
}

function buildAgentReleaseInfo(c) {
  const cfg = (c && c.db_config) || {};
  return {
    latest_version: LATEST_AGENT_VERSION,
    download_url: AGENT_DOWNLOAD_URL,
    auto_update: cfg.auto_update !== false,
  };
}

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
    latest_agent_version: LATEST_AGENT_VERSION,
    update_available: Boolean(c.agent_version && compareSemver(LATEST_AGENT_VERSION, c.agent_version) > 0),
    hostname: c.hostname,
    local_ip: c.local_ip,
    queue_pending: c.queue_pending || 0,
    db_config: {
      xml_path: cfg.xml_path || '',
      pdf_path: cfg.pdf_path || '',
      db_host: cfg.db_host || '127.0.0.1',
      db_port: cfg.db_port || (c.erp_type === 'eptus_mysql' ? 3306 : 3050),
      db_database: cfg.db_database || '',
      db_user: cfg.db_user || '',
      has_db_password: Boolean(cfg.db_password_enc),
      products_query: cfg.products_query || '',
      invoices_query: cfg.invoices_query || '',
      auto_update: cfg.auto_update !== false,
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
    pdf_path: cfg.pdf_path || '',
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
    latest_agent_version: LATEST_AGENT_VERSION,
    agent_download_url: AGENT_DOWNLOAD_URL,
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

async function ingestConnectorInvoices({ connector, company, xmls = [], pdfs = [], invoices = [] }) {
  const actor = { id: null, name: `Conector: ${connector.name}`, role: 'system' };
  const originLabel = `Agente Local (${connector.name})`;
  const results = [];
  const skippedMismatch = [];

  for (const xmlEntry of xmls) {
    try {
      const xmlText = typeof xmlEntry === 'string' ? xmlEntry : xmlEntry.xml;
      const xmlFilename = typeof xmlEntry === 'object' && xmlEntry ? xmlEntry.fileName || null : null;
      const parsed = parseNFeXml(xmlText);
      if (!doesNFeBelongToCompany(parsed, company.cnpj)) {
        skippedMismatch.push({
          nfe_number: parsed.nfe_number,
          access_key: parsed.access_key,
          emit_cnpj: parsed.supplier_cnpj,
          dest_cnpj: parsed.dest_cnpj || '',
          fileName: xmlFilename,
        });
        results.push({ ok: true, kind: 'xml', skipped: true, reason: 'cnpj_mismatch', access_key: parsed.access_key });
        continue;
      }
      const r = await ingestParsedNFe({
        company,
        parsedNFe: parsed,
        source: 'agent_folder',
        importOrigin: originLabel,
        xmlFilename,
        actor,
      });
      results.push({ ok: true, kind: 'xml', access_key: parsed.access_key, ...r });
    } catch (err) {
      results.push({ ok: false, kind: 'xml', error: err.message });
    }
  }

  for (const inv of invoices) {
    try {
      const parsed = inv.raw_xml ? parseNFeXml(inv.raw_xml) : normalizePreTreatedInvoice(inv, company);
      if (!doesNFeBelongToCompany(parsed, company.cnpj)) {
        skippedMismatch.push({
          nfe_number: parsed.nfe_number,
          access_key: parsed.access_key,
          emit_cnpj: parsed.supplier_cnpj,
          dest_cnpj: parsed.dest_cnpj || '',
        });
        results.push({ ok: true, kind: 'invoice', skipped: true, reason: 'cnpj_mismatch', access_key: parsed.access_key });
        continue;
      }
      const r = await ingestParsedNFe({
        company,
        parsedNFe: parsed,
        source: inv.raw_xml ? 'agent_folder' : 'erp_sql',
        importOrigin: inv.raw_xml ? originLabel : `SQL ERP (${connector.name})`,
        pdfBase64: inv.pdf_base64 || null,
        pdfFilename: inv.pdf_filename || null,
        isSqlSale: !inv.raw_xml && (parsed.tp_nf === '1' || inv.operation_type === 'saida'),
        actor,
      });
      results.push({ ok: true, kind: 'invoice', access_key: parsed.access_key, ...r });
    } catch (err) {
      results.push({ ok: false, kind: 'invoice', access_key: inv.access_key, error: err.message });
    }
  }

  for (const pdfEntry of pdfs) {
    try {
      const pdfBase64 = typeof pdfEntry === 'string' ? pdfEntry : pdfEntry.pdf_base64 || pdfEntry.base64;
      const fileName = typeof pdfEntry === 'object' && pdfEntry ? pdfEntry.fileName || pdfEntry.file_name || null : null;
      const accessKey = typeof pdfEntry === 'object' && pdfEntry ? pdfEntry.access_key || null : null;
      const r = await attachPdfToInvoice({
        company,
        pdfBase64,
        fileName,
        accessKey,
        actor,
        originLabel,
      });
      results.push({ ok: true, kind: 'pdf', ...r });
    } catch (err) {
      results.push({ ok: false, kind: 'pdf', error: err.message });
    }
  }

  const createdCount = results.filter((r) => r.ok && !r.skipped && (r.created || r.upgraded || r.attached || r.queued_pending)).length;
  const dupCount = results.filter((r) => r.ok && r.duplicate).length;
  const skippedCount = skippedMismatch.length;
  const errCount = results.filter((r) => !r.ok).length;

  await query('UPDATE company_connectors SET last_sync_at = NOW(), last_heartbeat_at = NOW(), updated_at = NOW() WHERE id = $1', [
    connector.id,
  ]);

  if (skippedCount > 0) {
    await writeConnectorLog({
      connectorId: connector.id,
      companyId: company.id,
      level: 'warning',
      eventType: 'CNPJ_MISMATCH_SKIPPED',
      message: `${skippedCount} documento(s) ignorado(s) porque Emitente e Destinatário não pertencem ao CNPJ ${company.cnpj}. Verifique xml_path / filtro EMPRESA no SQL.`,
      details: { skippedCount, sample: skippedMismatch.slice(0, 5) },
    });
  }

  await writeConnectorLog({
    connectorId: connector.id,
    companyId: company.id,
    level: errCount > 0 ? 'warning' : 'info',
    eventType: 'INVOICES_SYNCED',
    message: `Sincronização de NF-es/PDFs: ${createdCount} processada(s)/anexada(s), ${dupCount} já existente(s), ${skippedCount} ignorada(s) (CNPJ diferente), ${errCount} erro(s).`,
    details: { createdCount, dupCount, skippedCount, errCount, xmlCount: xmls.length, pdfCount: pdfs.length },
  });

  return { results, createdCount, dupCount, skippedCount, errCount };
}

async function upsertErpProducts({ connector, company, products = [] }) {
  let upserted = 0;
  await withTransaction(async (client) => {
    for (const p of products) {
      if (!p.erp_code || !p.description) continue;
      await client.query(
        `INSERT INTO company_erp_products (
          company_id, erp_code, ean_gtin, description, ncm, cest, cst_csosn, cfop_default, c_class_trib, unit, sale_price, cost_price, stock_qty, active_flag, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, NOW())
        ON CONFLICT (company_id, erp_code) DO UPDATE SET
          ean_gtin = COALESCE(NULLIF(EXCLUDED.ean_gtin, ''), company_erp_products.ean_gtin),
          description = CASE WHEN EXCLUDED.description <> EXCLUDED.erp_code THEN EXCLUDED.description ELSE company_erp_products.description END,
          ncm = COALESCE(NULLIF(EXCLUDED.ncm, ''), company_erp_products.ncm),
          cest = COALESCE(NULLIF(EXCLUDED.cest, ''), company_erp_products.cest),
          cst_csosn = COALESCE(NULLIF(EXCLUDED.cst_csosn, ''), company_erp_products.cst_csosn),
          cfop_default = COALESCE(NULLIF(EXCLUDED.cfop_default, ''), company_erp_products.cfop_default),
          c_class_trib = COALESCE(NULLIF(EXCLUDED.c_class_trib, ''), company_erp_products.c_class_trib),
          unit = COALESCE(NULLIF(EXCLUDED.unit, ''), company_erp_products.unit),
          sale_price = CASE WHEN EXCLUDED.sale_price > 0 THEN EXCLUDED.sale_price ELSE company_erp_products.sale_price END,
          cost_price = CASE WHEN EXCLUDED.cost_price > 0 THEN EXCLUDED.cost_price ELSE company_erp_products.cost_price END,
          stock_qty = EXCLUDED.stock_qty,
          active_flag = COALESCE(EXCLUDED.active_flag, company_erp_products.active_flag),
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
          Number(p.cost_price || 0),
          Number(p.stock_qty || 0),
          p.active_flag ? String(p.active_flag).slice(0, 10) : 'S',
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
    pdf_path: dbConfig.pdf_path !== undefined ? String(dbConfig.pdf_path).trim() : prevCfg.pdf_path || '',
    db_host: dbConfig.db_host !== undefined ? String(dbConfig.db_host).trim() : prevCfg.db_host || '127.0.0.1',
    db_port: dbConfig.db_port !== undefined ? Number(dbConfig.db_port) : prevCfg.db_port || 3050,
    db_database: dbConfig.db_database !== undefined ? String(dbConfig.db_database).trim() : prevCfg.db_database || '',
    db_user: dbConfig.db_user !== undefined ? String(dbConfig.db_user).trim() : prevCfg.db_user || '',
    db_password_enc: dbConfig.db_password ? encryptSecret(dbConfig.db_password) : prevCfg.db_password_enc || '',
    products_query: dbConfig.products_query !== undefined ? String(dbConfig.products_query).trim() : prevCfg.products_query || '',
    invoices_query: dbConfig.invoices_query !== undefined ? String(dbConfig.invoices_query).trim() : prevCfg.invoices_query || '',
    auto_update: dbConfig.auto_update !== undefined ? Boolean(dbConfig.auto_update) : prevCfg.auto_update !== false,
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
  const finalPayload =
    commandType === 'update_agent'
      ? {
          download_url: payload.download_url || AGENT_DOWNLOAD_URL,
          target_version: payload.target_version || LATEST_AGENT_VERSION,
          ...payload,
        }
      : payload;
  const res = await query(
    `INSERT INTO connector_commands (company_id, connector_id, command_type, payload, status, created_by)
     VALUES ($1, $2, $3, $4::jsonb, 'pending', $5)
     RETURNING *`,
    [companyId, connectorId, commandType, JSON.stringify(finalPayload), actor ? actor.id : null]
  );
  if (commandType === 'update_agent') {
    await writeConnectorLog({
      connectorId,
      companyId,
      level: 'info',
      eventType: 'AGENT_UPDATE_REQUESTED',
      message: `Atualização remota do agente solicitada pelo portal (alvo: v${finalPayload.target_version}).`,
      details: finalPayload,
    });
  }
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

async function saveConnectorQuery({ companyId, connectorId, id, name, query_role = 'custom', description, sql_text, sync_interval_minutes = 0, actor }) {
  const interval = Math.max(0, Number(sync_interval_minutes || 0));
  const role = ['produtos', 'estoque', 'compra_fiscal', 'compra_cupom', 'venda_fiscal', 'venda_cupom', 'custom'].includes(query_role)
    ? query_role
    : 'custom';
  if (id) {
    const res = await query(
      `UPDATE connector_saved_queries
       SET name = $1, query_role = $2, description = $3, sql_text = $4, sync_interval_minutes = $5, updated_at = NOW()
       WHERE id = $6 AND company_id = $7 AND connector_id = $8
       RETURNING *`,
      [name, role, description || null, sql_text, interval, Number(id), companyId, connectorId]
    );
    return res.rows[0];
  }
  const res = await query(
    `INSERT INTO connector_saved_queries (company_id, connector_id, name, query_role, description, sql_text, sync_interval_minutes, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING *`,
    [companyId, connectorId, name, role, description || null, sql_text, interval, actor ? actor.id : null]
  );
  return res.rows[0];
}

function pickField(row, candidates, fallback = '') {
  if (!row || typeof row !== 'object') return fallback;
  const keys = Object.keys(row);
  for (const cand of candidates) {
    const found = keys.find((k) => k.toLowerCase() === cand.toLowerCase());
    if (found !== undefined && row[found] !== null && row[found] !== undefined && row[found] !== '') {
      return row[found];
    }
  }
  return fallback;
}

function parseBrNumber(val, fallback = 0) {
  if (typeof val === 'number') return Number.isFinite(val) ? val : fallback;
  let s = String(val ?? '').trim();
  if (!s) return fallback;
  s = s.replace(/R\$\s*/gi, '').replace(/%/g, '').replace(/\s+/g, '');
  if (s.includes(',')) {
    s = s.replace(/\./g, '').replace(',', '.');
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : fallback;
}

function mapRowsToErpProducts(rows) {
  return rows
    .map((r) => {
      const code = String(pickField(r, ['erp_code', 'codigo', 'cod_produto', 'produto', 'codprod', 'id'])).trim();
      if (!code) return null;
      const desc = String(pickField(r, ['description', 'descricao', 'desc_produto', 'nome', 'produto_nome'], code)).trim();
      const rawActive = String(pickField(r, ['active_flag', 'ativo', 'situacao'], 'S')).trim().toUpperCase();
      const activeFlag = rawActive === 'NAO' || rawActive === 'NÃO' || rawActive === 'N' || rawActive === '0' ? 'N' : 'S';
      return {
        erp_code: code,
        ean_gtin: String(pickField(r, ['ean_gtin', 'ean', 'codbarras', 'codbarra', 'cod_barra', 'codigobarra', 'cod_barras', 'codigo_barras', 'gtin', 'ean13'], '')).trim(),
        description: desc,
        ncm: String(pickField(r, ['ncm', 'codncm', 'clasfiscal', 'classificacaofiscal'], '')).trim(),
        cest: String(pickField(r, ['cest'], '')).trim(),
        cst_csosn: String(pickField(r, ['cst_csosn', 'cst', 'csosn'], '')).trim(),
        cfop_default: String(pickField(r, ['cfop_default', 'cfop'], '')).trim(),
        c_class_trib: String(pickField(r, ['c_class_trib', 'classtrib'], '')).trim(),
        unit: String(pickField(r, ['unit', 'unidade', 'und', 'un'], 'UN')).trim(),
        sale_price: parseBrNumber(pickField(r, ['sale_price', 'vl_preco_venda', 'vl_venda', 'preco_venda', 'venda', 'prpraticado', 'precovenda', 'preco', 'valor_venda'], 0)),
        cost_price: parseBrNumber(pickField(r, ['cost_price', 'vl_custo_final', 'custo_final', 'custofinal', 'vl_custo_fab', 'custo_fabrica', 'custofabrica', 'custo'], 0)),
        stock_qty: parseBrNumber(pickField(r, ['stock_qty', 'estoque_disponivel', 'qtd_estoque', 'estoque_atual', 'estdisponivel', 'estoque', 'saldo', 'qtde'], 0)),
        active_flag: activeFlag,
      };
    })
    .filter(Boolean);
}

async function ingestRoleRowsIntoCoreTables({ connector, company, queryRole, rows }) {
  if (!rows || rows.length === 0) return;

  if (queryRole === 'produtos' || queryRole === 'estoque') {
    const mapped = mapRowsToErpProducts(rows);
    if (mapped.length > 0) {
      await upsertErpProducts({ connector, company, products: mapped });
    }
    return;
  }

  if (['compra_fiscal', 'compra_cupom', 'venda_fiscal', 'venda_cupom'].includes(queryRole)) {
    const operationType = queryRole.startsWith('venda') ? 'saida' : 'entrada';
    const docCategory = queryRole.endsWith('cupom') ? 'cupom' : 'fiscal';
    const actor = { id: null, name: `Conector (${queryRole})`, role: 'system' };

    // Group rows by document key / number
    const grouped = new Map();
    for (let idx = 0; idx < rows.length; idx += 1) {
      const r = rows[idx];
      const rawXml = String(pickField(r, ['raw_xml', 'xml'], '')).trim();
      const rawKey = cleanDigits(pickField(r, ['access_key', 'chave_nfe', 'chave_acesso', 'chave', 'chavenfe', 'chnfe'], ''));
      const docNum = String(pickField(r, ['nfe_number', 'numero_nf', 'numero_doc', 'numero_cupom', 'numero', 'nf', 'cupom', 'coo', 'doc_id', 'documento'], `D${idx + 1}`)).trim();
      const issuedAt = pickField(r, ['issued_at', 'data_emissao', 'data', 'emissao', 'dtemissao', 'dtmov'], new Date().toISOString());
      const dateTag = String(issuedAt).slice(0, 10).replace(/\D/g, '');
      const syntheticKey =
        rawKey.length === 44
          ? rawKey
          : `${docCategory === 'cupom' ? 'CUP' : 'ERP'}${operationType === 'saida' ? 'S' : 'E'}${dateTag}${docNum.replace(/\W/g, '')}`.slice(0, 44).padEnd(16, '0');

      if (!grouped.has(syntheticKey)) {
        const rawSeries = String(pickField(r, ['series', 'serie', 'serienfe', 'sr'], '1')).trim();
        const orderNum = String(pickField(r, ['pedido', 'order_number', 'cod_pedido'], '')).trim();
        grouped.set(syntheticKey, {
          rawXml,
          accessKey: syntheticKey,
          nfeNumber: docNum.slice(0, 20),
          series: rawSeries.slice(0, 10) || '1',
          orderNumber: orderNum,
          issuedAt,
          partyCnpj: cleanDigits(pickField(r, ['cnpj', 'supplier_cnpj', 'dest_cnpj', 'cpf_cnpj'], company.cnpj || '00000000000000')),
          partyName: String(pickField(r, ['supplier_name', 'dest_name', 'fornecedor', 'cliente', 'razao_social', 'nome'], docCategory === 'cupom' ? 'Consumidor / Cupom' : 'Parceiro ERP')).slice(0, 200),
          partyIe: String(pickField(r, ['ie_cliente', 'ie_fornecedor', 'ie', 'rgie', 'dest_ie', 'supplier_ie'], '')).trim().slice(0, 30),
          partyUf: String(pickField(r, ['uf', 'supplier_uf', 'dest_uf'], company.uf || 'SP')).trim().slice(0, 2),
          headerProducts: pickField(r, ['vl_produtos_nf', 'total_products'], null),
          headerFreight: pickField(r, ['vl_frete_nf', 'total_freight'], null),
          headerInsurance: pickField(r, ['vl_seguro_nf', 'total_insurance'], null),
          headerOther: pickField(r, ['vl_despesas_nf', 'total_other'], null),
          headerDiscount: pickField(r, ['vl_desconto_nf', 'total_discount'], null),
          headerTotal: pickField(r, ['vl_total_nf', 'valortotalnota'], null),
          items: [],
        });
      }

      const doc = grouped.get(syntheticKey);
      const qty = parseBrNumber(pickField(r, ['quantity', 'quantidade', 'qtd_item', 'qtde', 'qtd'], 1), 1);
      const netVal = parseBrNumber(pickField(r, ['total_value', 'vl_total', 'valor_total', 'vltotal', 'valor', 'total'], 0));
      const discountVal = parseBrNumber(pickField(r, ['discount_value', 'vl_desconto', 'desconto'], 0));
      const rawGrossItem = pickField(r, ['vl_bruto_item', 'gross_value', 'valor_bruto_item'], null);
      const grossVal = rawGrossItem !== null && rawGrossItem !== ''
        ? parseBrNumber(rawGrossItem, netVal + discountVal)
        : (discountVal > 0 ? Number((netVal + discountVal).toFixed(2)) : netVal);
      const unitVal = parseBrNumber(
        pickField(r, ['unit_value', 'vl_unitario', 'valor_unitario', 'vlunit'], qty > 0 ? grossVal / qty : grossVal)
      );
      const explicitItemNum = Number(pickField(r, ['num_item', 'item_number', 'nitem'], 0));

      doc.items.push({
        item_number: explicitItemNum > 0 ? explicitItemNum : doc.items.length + 1,
        product_code: String(pickField(r, ['product_code', 'erp_code', 'cod_produto', 'codigo', 'produto'], '')).slice(0, 80),
        ean_gtin: String(pickField(r, ['ean_gtin', 'ean', 'codbarras', 'codigobarra', 'cod_barras', 'gtin'], 'SEM GTIN')).slice(0, 30),
        description: String(pickField(r, ['description', 'descricao', 'desc_produto', 'produto_nome'], `Item ${docNum}`)).slice(0, 255),
        ncm: cleanDigits(pickField(r, ['ncm', 'codncm'], '')),
        cfop: cleanDigits(pickField(r, ['cfop'], operationType === 'saida' ? '5102' : '1102')),
        cst_csosn: cleanDigits(pickField(r, ['cst_csosn', 'cst', 'csosn'], '')),
        unit: String(pickField(r, ['unit', 'unidade', 'und', 'un'], 'UN')).slice(0, 12),
        quantity: qty,
        unit_value: unitVal,
        total_value: grossVal,
        gross_value: grossVal,
        net_value: netVal,
        discount_value: discountVal,
        freight_value: parseBrNumber(pickField(r, ['vl_frete_item', 'freight_value'], 0)),
        icms_bc: parseBrNumber(pickField(r, ['bc_icms', 'icms_bc'], 0)),
        icms_rate: parseBrNumber(pickField(r, ['aliq_icms', 'icms_rate'], 0)),
        icms_value: parseBrNumber(pickField(r, ['icms_value', 'vl_icms', 'icms', 'vlicms'], 0)),
        icms_st_bc: parseBrNumber(pickField(r, ['icms_st_bc', 'vl_bc_st', 'bc_icms_st', 'bc_st'], 0)),
        icms_st_rate: parseBrNumber(pickField(r, ['icms_st_rate', 'aliq_icms_st', 'aliq_st'], 0)),
        icms_st_value: parseBrNumber(pickField(r, ['icms_st_value', 'vl_icms_st', 'icms_st', 'vlst'], 0)),
        ipi_value: parseBrNumber(pickField(r, ['ipi_value', 'vl_ipi', 'ipi'], 0)),
        pis_value: parseBrNumber(pickField(r, ['pis_value', 'vl_pis', 'pis'], 0)),
        cofins_value: parseBrNumber(pickField(r, ['cofins_value', 'vl_cofins', 'cofins'], 0)),
        ibscbs_cst: String(pickField(r, ['ibscbs_cst'], '')),
        c_class_trib: String(pickField(r, ['c_class_trib', 'classtrib'], '')),
        ibscbs_bc: parseBrNumber(pickField(r, ['ibscbs_bc', 'vl_bc_ibscbs'], 0)),
        ibs_value: parseBrNumber(pickField(r, ['ibs_value', 'vl_ibs', 'ibs'], 0)),
        cbs_value: parseBrNumber(pickField(r, ['cbs_value', 'vl_cbs', 'cbs'], 0)),
        is_value: parseBrNumber(pickField(r, ['is_value', 'vl_is', 'is'], 0)),
      });
    }

    for (const doc of grouped.values()) {
      try {
        if (doc.rawXml) {
          const parsed = parseNFeXml(doc.rawXml);
          await ingestParsedNFe({
            company,
            parsedNFe: parsed,
            source: 'erp_sql',
            importOrigin: `SQL ERP (${queryRole})`,
            actor,
            docCategory,
            operationTypeOverride: operationType,
          });
        } else {
          const sumGross = Number(doc.items.reduce((a, it) => a + it.total_value, 0).toFixed(2));
          const sumDisc = Number(doc.items.reduce((a, it) => a + it.discount_value, 0).toFixed(2));
          const sumFreight = Number(doc.items.reduce((a, it) => a + (it.freight_value || 0), 0).toFixed(2));
          const sumIcms = Number(doc.items.reduce((a, it) => a + it.icms_value, 0).toFixed(2));
          const sumSt = Number(doc.items.reduce((a, it) => a + it.icms_st_value, 0).toFixed(2));
          const sumIpi = Number(doc.items.reduce((a, it) => a + it.ipi_value, 0).toFixed(2));
          const sumPis = Number(doc.items.reduce((a, it) => a + it.pis_value, 0).toFixed(2));
          const sumCof = Number(doc.items.reduce((a, it) => a + it.cofins_value, 0).toFixed(2));
          const sumIbs = Number(doc.items.reduce((a, it) => a + it.ibs_value, 0).toFixed(2));
          const sumCbs = Number(doc.items.reduce((a, it) => a + it.cbs_value, 0).toFixed(2));
          const sumIs = Number(doc.items.reduce((a, it) => a + (it.is_value || 0), 0).toFixed(2));

          const totProducts = doc.headerProducts !== null ? parseBrNumber(doc.headerProducts, sumGross) : sumGross;
          const totDiscount = doc.headerDiscount !== null ? parseBrNumber(doc.headerDiscount, sumDisc) : sumDisc;
          const totFreight = doc.headerFreight !== null ? parseBrNumber(doc.headerFreight, sumFreight) : sumFreight;
          const totInsurance = doc.headerInsurance !== null ? parseBrNumber(doc.headerInsurance, 0) : 0;
          const totOther = doc.headerOther !== null ? parseBrNumber(doc.headerOther, 0) : 0;
          const computedVnf = Number((totProducts + totFreight + totInsurance + totOther + sumSt + sumIpi - totDiscount).toFixed(2));
          const totValue = doc.headerTotal !== null ? parseBrNumber(doc.headerTotal, computedVnf) : computedVnf;

          const parsedLike = {
            kind: 'procNFe',
            access_key: doc.accessKey,
            nfe_number: doc.nfeNumber,
            series: doc.series || '1',
            order_number: doc.orderNumber || '',
            model: docCategory === 'cupom' ? '65' : '55',
            tp_nf: operationType === 'saida' ? '1' : '0',
            doc_category: docCategory,
            issued_at: doc.issuedAt,
            nature_op: docCategory === 'cupom' ? (operationType === 'saida' ? 'VENDA_CUPOM' : 'COMPRA_CUPOM') : (operationType === 'saida' ? 'VENDA' : 'COMPRA'),
            supplier_cnpj: operationType === 'saida' ? (company.cnpj || '00000000000000') : doc.partyCnpj,
            supplier_name: operationType === 'saida' ? (company.razao_social || 'Empresa') : doc.partyName,
            supplier_ie: operationType === 'saida' ? (company.ie || '') : doc.partyIe,
            supplier_uf: operationType === 'saida' ? (company.uf || 'PA') : doc.partyUf,
            dest_cnpj: operationType === 'saida' ? doc.partyCnpj : (company.cnpj || '00000000000000'),
            dest_name: operationType === 'saida' ? doc.partyName : (company.razao_social || 'Empresa'),
            dest_ie: operationType === 'saida' ? doc.partyIe : (company.ie || ''),
            dest_uf: operationType === 'saida' ? doc.partyUf : (company.uf || 'PA'),
            totals: {
              total_products: totProducts,
              total_freight: totFreight,
              total_insurance: totInsurance,
              total_other: totOther,
              total_discount: totDiscount,
              total_icms: sumIcms,
              total_icms_st: sumSt,
              total_ipi: sumIpi,
              total_pis: sumPis,
              total_cofins: sumCof,
              total_ibs: sumIbs,
              total_cbs: sumCbs,
              total_is: sumIs,
              total_value: totValue,
            },
            items: doc.items,
            raw_xml: '',
          };
          await ingestParsedNFe({
            company,
            parsedNFe: parsedLike,
            source: 'erp_sql',
            importOrigin: `SQL ERP (${connector.name || 'EcoCentauro'})`,
            actor,
            docCategory,
            operationTypeOverride: operationType,
            isSqlSale: operationType === 'saida',
          });
        }
      } catch {
        // skip malformed individual row without failing whole batch
      }
    }
  }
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
  const qRes = await query('SELECT id, name, query_role FROM connector_saved_queries WHERE id = $1 AND company_id = $2', [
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
    message: `Dataset "${qMeta.name}" (${qMeta.query_role}) sincronizado: ${safeRows.length} registro(s) armazenado(s) no FiscoTotal.`,
  });

  if (qMeta.query_role && qMeta.query_role !== 'custom') {
    await ingestRoleRowsIntoCoreTables({
      connector,
      company,
      queryRole: qMeta.query_role,
      rows: safeRows,
    });
  }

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
  LATEST_AGENT_VERSION,
  AGENT_DOWNLOAD_URL,
  compareSemver,
  buildAgentReleaseInfo,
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
  parseBrNumber,
  mapRowsToErpProducts,
  ingestConnectorQuerySnapshot,
  getQuerySnapshot,
};
