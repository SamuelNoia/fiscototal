'use strict';

const crypto = require('crypto');
const { query, withTransaction } = require('../db/pool');
const { parseNFeXml } = require('../utils/xmlParser');
const { cleanDigits } = require('../utils/crypto');
const { ingestParsedNFe } = require('./invoiceService');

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
    notes: c.notes || '',
    created_at: c.created_at,
    updated_at: c.updated_at,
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
  await query(
    `UPDATE connector_commands
     SET status = $1, result = $2::jsonb, executed_at = NOW()
     WHERE id = $3 AND company_id = $4`,
    [safeStatus, JSON.stringify(result), commandId, connector.company_id]
  );
}

module.exports = {
  hashConnectorToken,
  generateConnectorToken,
  computeConnectorStatus,
  listCompanyConnectors,
  createCompanyConnector,
  updateCompanyConnector,
  regenerateConnectorToken,
  deleteCompanyConnector,
  authenticateConnector,
  recordHeartbeat,
  ingestConnectorInvoices,
  upsertErpProducts,
  getPendingCommands,
  ackCommand,
};
