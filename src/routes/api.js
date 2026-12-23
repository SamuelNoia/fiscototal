'use strict';

const fs = require('fs');
const path = require('path');
const { URL } = require('url');
const { version: appVersion } = require('../../package.json');
const { query, withTransaction } = require('../db/pool');
const {
  hashPassword,
  verifyPassword,
  signToken,
  verifyToken,
  encryptBuffer,
  cleanDigits,
  isValidCnpj,
} = require('../utils/crypto');
const { readJson, sendJson, sendError, parseCookies } = require('../utils/http');
const { parseNFeXml } = require('../utils/xmlParser');
const { parsePfxBuffer } = require('../utils/pfxHelper');
const { generateDanfePdf, generateAiReportPdf } = require('../utils/pdfGenerator');
const {
  ingestParsedNFe,
  cleanupMismatchedInvoices,
  attachPdfToInvoice,
  applyFiscalUpdate,
  revalidateInvoice,
  revalidateCompanyInvoices,
  sendToAnalysis,
  unmarkErpEntry,
  registerErpEntry,
  bulkUpdateInvoiceStatus,
  logInvoiceAction,
} = require('../services/invoiceService');
const { syncCompanyWithSefaz, fetchInvoiceByAccessKey, manifestCiencia, simulateCompanyInvoices } = require('../services/sefazService');
const { getReports } = require('../services/reportService');
const {
  getBackupStats,
  createBackupArchive,
  parseBackupBuffer,
  restoreBackupArchive,
} = require('../services/backupService');
const {
  extractTextFromPdfBuffer,
  fetchPublicSourceContent,
  saveSourceAndRules,
  listKnowledgeSources,
  getKnowledgeSourceById,
  applyKnowledgeRulesToCompany,
  syncKnowledgeSource,
  deleteKnowledgeSource,
} = require('../services/legalKnowledgeService');
const {
  listCompanyConnectors,
  createCompanyConnector,
  updateCompanyConnector,
  updateConnectorDbConfig,
  buildAgentReleaseInfo,
  buildRemoteConfigForAgent,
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
} = require('../services/connectorService');
const {
  getOllamaStatus,
  saveAiSettings,
  pullOllamaModel,
  deleteOllamaModel,
  askAccountingAssistant,
} = require('../services/aiAssistantService');

async function getUserCompanyIds(user) {
  if (user.role === 'admin') {
    const res = await query('SELECT id FROM companies WHERE active = TRUE ORDER BY id ASC');
    return res.rows.map((r) => r.id);
  }
  const res = await query(
    `SELECT uca.company_id
     FROM user_company_access uca
     JOIN companies c ON c.id = uca.company_id
     WHERE uca.user_id = $1 AND c.active = TRUE
     ORDER BY uca.company_id ASC`,
    [user.id]
  );
  return res.rows.map((r) => r.company_id);
}

function assertValidAssignedCompanies(actor, actorCompanyIds, requestedIds) {
  if (actor.role !== 'accountant') return;
  for (const cid of requestedIds) {
    if (!actorCompanyIds.includes(cid)) {
      throw Object.assign(
        new Error(`Acesso negado ao CNPJ/empresa ID ${cid}: o contador só pode liberar CNPJs aos quais ele próprio possui acesso.`),
        { statusCode: 403 }
      );
    }
  }
}

async function assertCanManageTargetUser(actor, actorCompanyIds, targetUser, actionLabel) {
  if (actor.role !== 'accountant') return;
  if (targetUser.role !== 'company_user') {
    throw Object.assign(
      new Error(`Contadores só podem ${actionLabel} usuários operacionais da empresa (company_user).`),
      { statusCode: 403 }
    );
  }
  if (targetUser.created_by === actor.id) return;
  const overlapRes = await query(
    'SELECT 1 FROM user_company_access WHERE user_id = $1 AND company_id = ANY($2::int[]) LIMIT 1',
    [targetUser.id, actorCompanyIds.length ? actorCompanyIds : [-1]]
  );
  if (overlapRes.rows.length === 0) {
    throw Object.assign(
      new Error('Você não possui acesso aos CNPJs vinculados a este usuário.'),
      { statusCode: 403 }
    );
  }
}

async function replaceUserCompanyAccess(client, { actor, targetUserId, targetRole, requestedIds, actorCompanyIds }) {
  if (actor.role === 'admin') {
    await client.query('DELETE FROM user_company_access WHERE user_id = $1', [targetUserId]);
  } else {
    // Contador gerencia apenas vínculos das empresas às quais ele possui acesso
    await client.query(
      'DELETE FROM user_company_access WHERE user_id = $1 AND company_id = ANY($2::int[])',
      [targetUserId, actorCompanyIds.length ? actorCompanyIds : [-1]]
    );
  }
  if (targetRole === 'admin') return;
  const level = targetRole === 'accountant' ? 'manage' : 'operate';
  for (const cid of requestedIds) {
    await client.query(
      `INSERT INTO user_company_access (user_id, company_id, granted_by, access_level)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (user_id, company_id) DO UPDATE SET granted_by = EXCLUDED.granted_by`,
      [targetUserId, cid, actor.id, level]
    );
  }
}

async function resolveScopedCompanyIds(user, requestedCompanyId) {
  const permitted = await getUserCompanyIds(user);
  if (requestedCompanyId && requestedCompanyId !== 'all') {
    const cid = Number(requestedCompanyId);
    if (!permitted.includes(cid)) {
      throw Object.assign(new Error('Você não possui acesso a este CNPJ.'), { statusCode: 403 });
    }
    return [cid];
  }
  return permitted;
}

async function writeSystemAudit(actor, action, targetType, targetId, details = {}) {
  await query(
    `INSERT INTO system_audit_logs (actor_id, actor_name, actor_role, action, target_type, target_id, details)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
    [actor.id, actor.name, actor.role, action, targetType, String(targetId || ''), JSON.stringify(details)]
  );
}

async function authenticate(req) {
  const auth = req.headers.authorization || '';
  const cookies = parseCookies(req);
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : cookies.fiscototal_token;
  if (!token) return null;
  const decoded = verifyToken(token);
  if (!decoded || !decoded.uid) return null;
  const res = await query(
    'SELECT id, name, email, role, active FROM users WHERE id = $1',
    [decoded.uid]
  );
  if (res.rows.length === 0 || !res.rows[0].active) return null;
  return res.rows[0];
}

function requireRole(user, roles) {
  if (!roles.includes(user.role)) {
    throw Object.assign(new Error('Permissão insuficiente para esta operação.'), { statusCode: 403 });
  }
}

/**
 * Builds parameterized SQL WHERE clauses for invoice queries shared by /api/dashboard and /api/invoices.
 */
function buildInvoiceListWhere(companyIds, searchParams, { includeStatus = true } = {}) {
  const status = searchParams.get('status');
  const operationType = searchParams.get('operation_type');
  const docCategory = searchParams.get('doc_category');
  const search = (searchParams.get('q') || '').trim();
  const fromParam = searchParams.get('from');
  const toParam = searchParams.get('to');
  const dateField = searchParams.get('date_field') === 'received_at' ? 'received_at' : 'issued_at';

  const params = [companyIds];
  const filters = ['i.company_id = ANY($1::int[])'];

  if (operationType && (operationType === 'entrada' || operationType === 'saida')) {
    params.push(operationType);
    filters.push(`i.operation_type = $${params.length}`);
  }
  if (docCategory && (docCategory === 'fiscal' || docCategory === 'cupom')) {
    params.push(docCategory);
    filters.push(`COALESCE(i.doc_category, 'fiscal') = $${params.length}`);
  }

  if (includeStatus && status && status !== 'all') {
    if (status === 'fiscal_pending') {
      filters.push(`i.status IN ('divergencia', 'em_analise')`);
    } else {
      params.push(status);
      filters.push(`i.status = $${params.length}`);
    }
  }
  if (search) {
    params.push(`%${search}%`);
    const idx = params.length;
    filters.push(
      `(i.nfe_number ILIKE $${idx} OR i.access_key ILIKE $${idx} OR i.supplier_name ILIKE $${idx} OR i.supplier_cnpj ILIKE $${idx} OR COALESCE(i.current_data->>'dest_name', '') ILIKE $${idx} OR COALESCE(i.current_data->>'dest_cnpj', '') ILIKE $${idx} OR c.razao_social ILIKE $${idx} OR c.cnpj ILIKE $${idx})`
    );
  }
  if (fromParam) {
    const fromDate = new Date(fromParam);
    if (!Number.isNaN(fromDate.getTime())) {
      params.push(fromDate);
      filters.push(`i.${dateField} >= $${params.length}`);
    }
  }
  if (toParam) {
    const toDate = new Date(toParam);
    if (!Number.isNaN(toDate.getTime())) {
      params.push(toDate);
      filters.push(`i.${dateField} <= $${params.length}`);
    }
  }

  return { whereSql: filters.join(' AND '), params };
}

async function handleApi(req, res) {
  const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = urlObj.pathname;
  const method = req.method.toUpperCase();

  try {
    // Healthcheck (public)
    if (pathname === '/api/health' && method === 'GET') {
      await query('SELECT 1');
      return sendJson(res, 200, { status: 'ok', service: 'fiscototal', version: appVersion, timestamp: new Date().toISOString() });
    }

    // ==================== LOCAL CONNECTOR AGENT API (Token Auth, Outbound HTTPS) ====================
    if (pathname.startsWith('/api/connector/')) {
      const connToken = req.headers['x-connector-token'];
      const { connector, company } = await authenticateConnector(connToken);

      if (pathname === '/api/connector/heartbeat' && method === 'POST') {
        const body = await readJson(req);
        const updated = await recordHeartbeat({
          connector,
          agent_version: body.agent_version,
          hostname: body.hostname,
          local_ip: body.local_ip,
          queue_pending: body.queue_pending,
          level: body.level,
          message: body.message,
          details: body.details,
        });
        const scheduledQueries = await getDueScheduledQueries(connector.id);
        return sendJson(res, 200, {
          ok: true,
          connector: updated,
          remote_config: buildRemoteConfigForAgent(connector),
          agent_release: buildAgentReleaseInfo(connector),
          scheduled_queries: scheduledQueries,
          company: { id: company.id, cnpj: company.cnpj, razao_social: company.razao_social },
        });
      }

      if (pathname === '/api/connector/push-query-results' && method === 'POST') {
        const body = await readJson(req, 25 * 1024 * 1024);
        const resSnap = await ingestConnectorQuerySnapshot({
          connector,
          company,
          queryId: Number(body.query_id),
          columns: body.columns || [],
          rows: body.rows || [],
          error: body.error || null,
        });
        return sendJson(res, 200, { ok: true, ...(resSnap || {}) });
      }

      if (pathname === '/api/connector/push-invoices' && method === 'POST') {
        const body = await readJson(req, 40 * 1024 * 1024);
        const resIngest = await ingestConnectorInvoices({
          connector,
          company,
          xmls: Array.isArray(body.xmls) ? body.xmls : [],
          pdfs: Array.isArray(body.pdfs) ? body.pdfs : [],
          invoices: Array.isArray(body.invoices) ? body.invoices : [],
        });
        return sendJson(res, 200, { ok: true, ...resIngest });
      }

      if (pathname === '/api/connector/push-products' && method === 'POST') {
        const body = await readJson(req, 15 * 1024 * 1024);
        const resProd = await upsertErpProducts({
          connector,
          company,
          products: Array.isArray(body.products) ? body.products : [],
        });
        return sendJson(res, 200, { ok: true, ...resProd });
      }

      if (pathname === '/api/connector/commands' && method === 'GET') {
        const commands = await getPendingCommands(connector);
        return sendJson(res, 200, { ok: true, commands });
      }

      const cmdAckMatch = pathname.match(/^\/api\/connector\/commands\/(\d+)\/ack$/);
      if (cmdAckMatch && method === 'POST') {
        const body = await readJson(req);
        await ackCommand({
          connector,
          commandId: Number(cmdAckMatch[1]),
          status: body.status || 'done',
          result: body.result || {},
        });
        return sendJson(res, 200, { ok: true });
      }

      return sendJson(res, 404, { error: 'Rota de conector não encontrada.' });
    }

    // Auth: Login / Logout
    if (pathname === '/api/auth/login' && method === 'POST') {
      const { email, password } = await readJson(req);
      if (!email || !password) {
        return sendJson(res, 400, { error: 'Informe e-mail e senha.' });
      }
      const uRes = await query('SELECT * FROM users WHERE LOWER(email) = LOWER($1)', [String(email).trim()]);
      if (uRes.rows.length === 0) {
        return sendJson(res, 401, { error: 'Credenciais inválidas.' });
      }
      const user = uRes.rows[0];
      if (!user.active) {
        return sendJson(res, 403, { error: 'Usuário desativado. Contate o contador ou administrador.' });
      }
      if (!verifyPassword(password, user.password_hash)) {
        return sendJson(res, 401, { error: 'Credenciais inválidas.' });
      }

      const token = signToken({ uid: user.id, role: user.role });
      await writeSystemAudit(user, 'LOGIN', 'user', user.id, { email: user.email });
      const companies = await getAccessibleCompaniesPayload(user);
      return sendJson(
        res,
        200,
        {
          token,
          user: { id: user.id, name: user.name, email: user.email, role: user.role },
          companies,
        },
        {
          'Set-Cookie': `fiscototal_token=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Lax`,
        }
      );
    }

    if (pathname === '/api/auth/logout' && method === 'POST') {
      return sendJson(
        res,
        200,
        { ok: true },
        { 'Set-Cookie': 'fiscototal_token=; HttpOnly; Path=/; Max-Age=0; SameSite=Lax' }
      );
    }

    // All routes below require authentication
    const user = await authenticate(req);
    if (!user) {
      return sendJson(res, 401, { error: 'Sessão expirada ou não autenticada.' });
    }

    // Current session context
    if (pathname === '/api/auth/me' && method === 'GET') {
      const companies = await getAccessibleCompaniesPayload(user);
      return sendJson(res, 200, {
        user: { id: user.id, name: user.name, email: user.email, role: user.role },
        companies,
      });
    }

    // Dashboard overview
    if (pathname === '/api/dashboard' && method === 'GET') {
      const companyIds = await resolveScopedCompanyIds(user, urlObj.searchParams.get('company_id'));
      const emptySummary = {
        total_invoices: 0,
        total_value: 0,
        total_products: 0,
        total_icms: 0,
        total_icms_st: 0,
        total_ibs: 0,
        total_cbs: 0,
        compras_total_count: 0,
        compras_total_value: 0,
        compras_fiscal_count: 0,
        compras_fiscal_value: 0,
        compras_cupom_count: 0,
        compras_cupom_value: 0,
        vendas_total_count: 0,
        vendas_total_value: 0,
        vendas_fiscal_count: 0,
        vendas_fiscal_value: 0,
        vendas_cupom_count: 0,
        vendas_cupom_value: 0,
      };
      if (companyIds.length === 0) {
        return sendJson(res, 200, {
          kpis: {
            total_invoices: 0,
            divergencia: 0,
            em_analise: 0,
            pronta_entrada: 0,
            entrada_realizada: 0,
            total_value: 0,
          },
          filteredSummary: emptySummary,
          recentInvoices: [],
          syncLogs: [],
        });
      }

      const kpiFilter = buildInvoiceListWhere(companyIds, urlObj.searchParams, { includeStatus: false });
      const kpiRes = await query(
        `SELECT
           COUNT(*)::int AS total_invoices,
           COUNT(*) FILTER (WHERE i.status = 'divergencia')::int AS divergencia,
           COUNT(*) FILTER (WHERE i.status = 'em_analise')::int AS em_analise,
           COUNT(*) FILTER (WHERE i.status = 'pronta_entrada')::int AS pronta_entrada,
           COUNT(*) FILTER (WHERE i.status = 'entrada_realizada')::int AS entrada_realizada,
           COALESCE(SUM(i.total_value), 0)::numeric(14,2) AS total_value
         FROM invoices i
         JOIN companies c ON c.id = i.company_id
         WHERE ${kpiFilter.whereSql}`,
        kpiFilter.params
      );

      const fullFilter = buildInvoiceListWhere(companyIds, urlObj.searchParams, { includeStatus: true });
      const summaryRes = await query(
        `SELECT
           COUNT(*)::int AS total_invoices,
           COALESCE(SUM(i.total_value), 0)::numeric(14,2) AS total_value,
           COALESCE(SUM(i.total_products), 0)::numeric(14,2) AS total_products,
           COALESCE(SUM(i.total_icms), 0)::numeric(14,2) AS total_icms,
           COALESCE(SUM(i.total_icms_st), 0)::numeric(14,2) AS total_icms_st,
           COALESCE(SUM(i.total_ibs), 0)::numeric(14,2) AS total_ibs,
           COALESCE(SUM(i.total_cbs), 0)::numeric(14,2) AS total_cbs,
           COUNT(*) FILTER (WHERE COALESCE(i.operation_type, 'entrada') = 'entrada')::int AS compras_total_count,
           COALESCE(SUM(i.total_value) FILTER (WHERE COALESCE(i.operation_type, 'entrada') = 'entrada'), 0)::numeric(14,2) AS compras_total_value,
           COUNT(*) FILTER (WHERE COALESCE(i.operation_type, 'entrada') = 'entrada' AND COALESCE(i.doc_category, 'fiscal') = 'fiscal')::int AS compras_fiscal_count,
           COALESCE(SUM(i.total_value) FILTER (WHERE COALESCE(i.operation_type, 'entrada') = 'entrada' AND COALESCE(i.doc_category, 'fiscal') = 'fiscal'), 0)::numeric(14,2) AS compras_fiscal_value,
           COUNT(*) FILTER (WHERE COALESCE(i.operation_type, 'entrada') = 'entrada' AND COALESCE(i.doc_category, 'fiscal') = 'cupom')::int AS compras_cupom_count,
           COALESCE(SUM(i.total_value) FILTER (WHERE COALESCE(i.operation_type, 'entrada') = 'entrada' AND COALESCE(i.doc_category, 'fiscal') = 'cupom'), 0)::numeric(14,2) AS compras_cupom_value,
           COUNT(*) FILTER (WHERE i.operation_type = 'saida')::int AS vendas_total_count,
           COALESCE(SUM(i.total_value) FILTER (WHERE i.operation_type = 'saida'), 0)::numeric(14,2) AS vendas_total_value,
           COUNT(*) FILTER (WHERE i.operation_type = 'saida' AND COALESCE(i.doc_category, 'fiscal') = 'fiscal')::int AS vendas_fiscal_count,
           COALESCE(SUM(i.total_value) FILTER (WHERE i.operation_type = 'saida' AND COALESCE(i.doc_category, 'fiscal') = 'fiscal'), 0)::numeric(14,2) AS vendas_fiscal_value,
           COUNT(*) FILTER (WHERE i.operation_type = 'saida' AND COALESCE(i.doc_category, 'fiscal') = 'cupom')::int AS vendas_cupom_count,
           COALESCE(SUM(i.total_value) FILTER (WHERE i.operation_type = 'saida' AND COALESCE(i.doc_category, 'fiscal') = 'cupom'), 0)::numeric(14,2) AS vendas_cupom_value
         FROM invoices i
         JOIN companies c ON c.id = i.company_id
         WHERE ${fullFilter.whereSql}`,
        fullFilter.params
      );

      const recentRes = await query(
        `SELECT i.id, i.company_id, c.razao_social AS company_name, c.cnpj AS company_cnpj,
                i.access_key, i.nfe_number, i.series, i.issued_at, i.received_at, i.source, i.import_origin, i.nsu,
                (COALESCE(i.raw_xml, '') <> '') AS has_xml,
                (COALESCE(i.pdf_base64, '') <> '') AS has_pdf,
                i.pdf_source, i.xml_filename, i.pdf_filename,
                i.xml_comparison->>'status' AS xml_comp_status,
                COALESCE((i.xml_comparison->>'difference_count')::int, 0) AS xml_comp_diffs,
                COALESCE(NULLIF(i.current_data->>'order_number', ''), NULLIF(i.original_snapshot->>'order_number', '')) AS order_number,
                i.operation_type, COALESCE(i.doc_category, 'fiscal') AS doc_category,
                i.supplier_cnpj, i.supplier_name,
                COALESCE(NULLIF(i.current_data->>'dest_name', ''), NULLIF(i.original_snapshot->>'dest_name', '')) AS dest_name,
                COALESCE(NULLIF(i.current_data->>'dest_cnpj', ''), NULLIF(i.original_snapshot->>'dest_cnpj', '')) AS dest_cnpj,
                COALESCE(NULLIF(i.current_data->>'dest_uf', ''), NULLIF(i.original_snapshot->>'dest_uf', '')) AS dest_uf,
                i.total_value, i.status, i.divergence_count,
                i.erp_protocol
         FROM invoices i
         JOIN companies c ON c.id = i.company_id
         WHERE i.company_id = ANY($1::int[])
         ORDER BY i.received_at DESC
         LIMIT 10`,
        [companyIds]
      );

      const syncRes = await query(
        `SELECT l.*, c.razao_social AS company_name, c.cnpj AS company_cnpj
         FROM sefaz_sync_logs l
         JOIN companies c ON c.id = l.company_id
         WHERE l.company_id = ANY($1::int[])
         ORDER BY l.created_at DESC
         LIMIT 8`,
        [companyIds]
      );

      return sendJson(res, 200, {
        kpis: kpiRes.rows[0],
        filteredSummary: summaryRes.rows[0] || emptySummary,
        recentInvoices: recentRes.rows,
        syncLogs: syncRes.rows,
      });
    }

    // ==================== COMPANIES ====================
    if (pathname === '/api/companies' && method === 'GET') {
      const companies = await getAccessibleCompaniesPayload(user);
      return sendJson(res, 200, { companies });
    }

    if (pathname === '/api/companies' && method === 'POST') {
      requireRole(user, ['admin', 'accountant']);
      const body = await readJson(req);
      const cnpj = cleanDigits(body.cnpj);
      if (!isValidCnpj(cnpj)) {
        return sendJson(res, 400, { error: 'CNPJ inválido. Verifique os 14 dígitos informados.' });
      }
      if (!body.razao_social) {
        return sendJson(res, 400, { error: 'Razão Social é obrigatória.' });
      }

      const company = await withTransaction(async (client) => {
        const dup = await client.query('SELECT id FROM companies WHERE cnpj = $1', [cnpj]);
        if (dup.rows.length > 0) {
          throw Object.assign(new Error('Este CNPJ já está cadastrado no FiscoTotal.'), { statusCode: 409 });
        }

        const cRes = await client.query(
          `INSERT INTO companies (
            cnpj, razao_social, nome_fantasia, ie, uf, crt, sefaz_env, erp_webhook_url, erp_api_key,
            tax_regime, cnae_principal, st_regime, ibs_cbs_regime,
            credit_icms_enabled, credit_pis_cofins_enabled, credit_ibs_cbs_enabled, fiscal_profile_notes,
            created_by
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18) RETURNING *`,
          [
            cnpj,
            body.razao_social.trim(),
            (body.nome_fantasia || body.razao_social).trim(),
            body.ie || '',
            (body.uf || 'SP').toUpperCase().slice(0, 2),
            String(body.crt || '3'),
            body.sefaz_env === 'producao' ? 'producao' : 'homologacao',
            body.erp_webhook_url || null,
            body.erp_api_key || null,
            body.tax_regime || 'lucro_real',
            body.cnae_principal || null,
            body.st_regime || 'padrao',
            body.ibs_cbs_regime || 'transicao',
            body.credit_icms_enabled !== false,
            body.credit_pis_cofins_enabled !== false,
            body.credit_ibs_cbs_enabled !== false,
            body.fiscal_profile_notes || null,
            user.id,
          ]
        );
        const created = cRes.rows[0];

        // Accountant automatically gets manage access to the company they registered
        await client.query(
          `INSERT INTO user_company_access (user_id, company_id, granted_by, access_level)
           VALUES ($1, $2, $3, 'manage')
           ON CONFLICT (user_id, company_id) DO NOTHING`,
          [user.id, created.id, user.id]
        );

        return created;
      });

      await writeSystemAudit(user, 'COMPANY_CREATED', 'company', company.id, { cnpj: company.cnpj });
      return sendJson(res, 201, { company: sanitizeCompany(company) });
    }

    const companyMatch = pathname.match(/^\/api\/companies\/(\d+)$/);
    if (companyMatch && method === 'PUT') {
      requireRole(user, ['admin', 'accountant']);
      const companyId = Number(companyMatch[1]);
      await resolveScopedCompanyIds(user, companyId);
      const body = await readJson(req);

      const upd = await query(
        `UPDATE companies
         SET razao_social = COALESCE($1, razao_social),
             nome_fantasia = COALESCE($2, nome_fantasia),
             ie = COALESCE($3, ie),
             uf = COALESCE($4, uf),
             crt = COALESCE($5, crt),
             sefaz_env = COALESCE($6, sefaz_env),
             erp_webhook_url = $7,
             erp_api_key = $8,
             tax_regime = COALESCE($9, tax_regime),
             cnae_principal = COALESCE($10, cnae_principal),
             st_regime = COALESCE($11, st_regime),
             ibs_cbs_regime = COALESCE($12, ibs_cbs_regime),
             credit_icms_enabled = COALESCE($13, credit_icms_enabled),
             credit_pis_cofins_enabled = COALESCE($14, credit_pis_cofins_enabled),
             credit_ibs_cbs_enabled = COALESCE($15, credit_ibs_cbs_enabled),
             fiscal_profile_notes = COALESCE($16, fiscal_profile_notes),
             updated_at = NOW()
         WHERE id = $17 RETURNING *`,
        [
          body.razao_social || null,
          body.nome_fantasia || null,
          body.ie !== undefined ? body.ie : null,
          body.uf ? body.uf.toUpperCase().slice(0, 2) : null,
          body.crt ? String(body.crt) : null,
          body.sefaz_env || null,
          body.erp_webhook_url || null,
          body.erp_api_key || null,
          body.tax_regime || null,
          body.cnae_principal !== undefined ? body.cnae_principal : null,
          body.st_regime || null,
          body.ibs_cbs_regime || null,
          typeof body.credit_icms_enabled === 'boolean' ? body.credit_icms_enabled : null,
          typeof body.credit_pis_cofins_enabled === 'boolean' ? body.credit_pis_cofins_enabled : null,
          typeof body.credit_ibs_cbs_enabled === 'boolean' ? body.credit_ibs_cbs_enabled : null,
          body.fiscal_profile_notes !== undefined ? body.fiscal_profile_notes : null,
          companyId,
        ]
      );
      await writeSystemAudit(user, 'COMPANY_UPDATED', 'company', companyId, { uf: upd.rows[0].uf });
      return sendJson(res, 200, { company: sanitizeCompany(upd.rows[0]) });
    }

    const cleanupMismatchedMatch = pathname.match(/^\/api\/companies\/(\d+)\/cleanup-mismatched-invoices$/);
    if (cleanupMismatchedMatch && method === 'POST') {
      requireRole(user, ['admin', 'accountant']);
      const companyId = Number(cleanupMismatchedMatch[1]);
      await resolveScopedCompanyIds(user, companyId);
      const result = await cleanupMismatchedInvoices({ companyId, actor: user });
      await writeSystemAudit(user, 'COMPANY_CLEANUP_MISMATCHED_CNPJ', 'company', companyId, {
        deleted_count: result.deleted_count,
      });
      return sendJson(res, 200, { ok: true, ...result });
    }

    // ==================== COMPANY NCM / CLASSTRIB / ST CATALOG ====================
    const catalogMatch = pathname.match(/^\/api\/companies\/(\d+)\/ncm-catalog$/);
    if (catalogMatch && method === 'GET') {
      const companyId = Number(catalogMatch[1]);
      await resolveScopedCompanyIds(user, companyId);
      const r = await query(
        'SELECT * FROM company_ncm_catalog WHERE company_id = $1 AND active = TRUE ORDER BY ncm ASC',
        [companyId]
      );
      return sendJson(res, 200, { items: r.rows });
    }

    if (catalogMatch && method === 'POST') {
      requireRole(user, ['admin', 'accountant']);
      const companyId = Number(catalogMatch[1]);
      await resolveScopedCompanyIds(user, companyId);
      const body = await readJson(req);
      const ncm = cleanDigits(body.ncm);
      if (!ncm || ncm.length < 2 || ncm.length > 10) {
        return sendJson(res, 400, { error: 'Informe um NCM válido (2 a 8 dígitos).' });
      }
      const r = await query(
        `INSERT INTO company_ncm_catalog (
          company_id, ncm, description, cest, c_class_trib,
          st_purchase_expected, st_sale_expected,
          expected_cst_csosn_purchase, expected_cst_csosn_sale,
          ibs_rate, cbs_rate, credit_icms_pct, credit_pis_cofins_pct, notes, created_by
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
        ON CONFLICT (company_id, ncm) DO UPDATE SET
          description = EXCLUDED.description,
          cest = EXCLUDED.cest,
          c_class_trib = EXCLUDED.c_class_trib,
          st_purchase_expected = EXCLUDED.st_purchase_expected,
          st_sale_expected = EXCLUDED.st_sale_expected,
          expected_cst_csosn_purchase = EXCLUDED.expected_cst_csosn_purchase,
          expected_cst_csosn_sale = EXCLUDED.expected_cst_csosn_sale,
          ibs_rate = EXCLUDED.ibs_rate,
          cbs_rate = EXCLUDED.cbs_rate,
          credit_icms_pct = EXCLUDED.credit_icms_pct,
          credit_pis_cofins_pct = EXCLUDED.credit_pis_cofins_pct,
          notes = EXCLUDED.notes,
          active = TRUE,
          updated_at = NOW()
        RETURNING *`,
        [
          companyId,
          ncm,
          body.description ? String(body.description).trim() : null,
          body.cest ? cleanDigits(body.cest) : null,
          body.c_class_trib ? String(body.c_class_trib).trim() : null,
          Boolean(body.st_purchase_expected),
          Boolean(body.st_sale_expected),
          body.expected_cst_csosn_purchase ? cleanDigits(body.expected_cst_csosn_purchase) : null,
          body.expected_cst_csosn_sale ? cleanDigits(body.expected_cst_csosn_sale) : null,
          Number(body.ibs_rate || 0),
          Number(body.cbs_rate || 0),
          Number(body.credit_icms_pct || 0),
          Number(body.credit_pis_cofins_pct || 0),
          body.notes ? String(body.notes).trim() : null,
          user.id,
        ]
      );
      await writeSystemAudit(user, 'NCM_CATALOG_UPSERTED', 'company', companyId, { ncm });
      return sendJson(res, 201, { item: r.rows[0] });
    }

    const catalogItemMatch = pathname.match(/^\/api\/companies\/(\d+)\/ncm-catalog\/(\d+)$/);
    if (catalogItemMatch && method === 'DELETE') {
      requireRole(user, ['admin', 'accountant']);
      const companyId = Number(catalogItemMatch[1]);
      const entryId = Number(catalogItemMatch[2]);
      await resolveScopedCompanyIds(user, companyId);
      await query('DELETE FROM company_ncm_catalog WHERE id = $1 AND company_id = $2', [entryId, companyId]);
      await writeSystemAudit(user, 'NCM_CATALOG_DELETED', 'company', companyId, { entry_id: entryId });
      return sendJson(res, 200, { ok: true });
    }

    // ==================== COMPANY LOCAL CONNECTORS (MULTI-AGENT & LOGS) ====================
    const connListMatch = pathname.match(/^\/api\/companies\/(\d+)\/connectors$/);
    if (connListMatch && method === 'GET') {
      const companyId = Number(connListMatch[1]);
      await resolveScopedCompanyIds(user, companyId);
      const data = await listCompanyConnectors(companyId);
      return sendJson(res, 200, data);
    }

    if (connListMatch && method === 'POST') {
      requireRole(user, ['admin', 'accountant']);
      const companyId = Number(connListMatch[1]);
      await resolveScopedCompanyIds(user, companyId);
      const body = await readJson(req);
      if (!body.name) {
        return sendJson(res, 400, { error: 'Informe o nome identificador do agente local.' });
      }
      const created = await createCompanyConnector({
        companyId,
        name: body.name,
        erp_type: body.erp_type || 'ecocentauro_firebird',
        notes: body.notes || '',
        actor: user,
      });
      await writeSystemAudit(user, 'CONNECTOR_CREATED', 'company', companyId, { name: body.name, erp_type: body.erp_type });
      return sendJson(res, 201, created);
    }

    const connItemMatch = pathname.match(/^\/api\/companies\/(\d+)\/connectors\/(\d+)$/);
    if (connItemMatch && method === 'PUT') {
      requireRole(user, ['admin', 'accountant']);
      const companyId = Number(connItemMatch[1]);
      const connectorId = Number(connItemMatch[2]);
      await resolveScopedCompanyIds(user, companyId);
      const body = await readJson(req);
      const updated = await updateCompanyConnector({
        companyId,
        connectorId,
        name: body.name,
        erp_type: body.erp_type,
        active: body.active,
        notes: body.notes,
      });
      await writeSystemAudit(user, 'CONNECTOR_UPDATED', 'company', companyId, { connectorId });
      return sendJson(res, 200, { connector: updated });
    }

    if (connItemMatch && method === 'DELETE') {
      requireRole(user, ['admin', 'accountant']);
      const companyId = Number(connItemMatch[1]);
      const connectorId = Number(connItemMatch[2]);
      await resolveScopedCompanyIds(user, companyId);
      await deleteCompanyConnector({ companyId, connectorId });
      await writeSystemAudit(user, 'CONNECTOR_DELETED', 'company', companyId, { connectorId });
      return sendJson(res, 200, { ok: true });
    }

    const connRegenMatch = pathname.match(/^\/api\/companies\/(\d+)\/connectors\/(\d+)\/regenerate-token$/);
    if (connRegenMatch && method === 'POST') {
      requireRole(user, ['admin', 'accountant']);
      const companyId = Number(connRegenMatch[1]);
      const connectorId = Number(connRegenMatch[2]);
      await resolveScopedCompanyIds(user, companyId);
      const result = await regenerateConnectorToken({ companyId, connectorId });
      await writeSystemAudit(user, 'CONNECTOR_TOKEN_REGENERATED', 'company', companyId, { connectorId });
      return sendJson(res, 200, result);
    }

    const connConfigMatch = pathname.match(/^\/api\/companies\/(\d+)\/connectors\/(\d+)\/config$/);
    if (connConfigMatch && method === 'PUT') {
      requireRole(user, ['admin', 'accountant']);
      const companyId = Number(connConfigMatch[1]);
      const connectorId = Number(connConfigMatch[2]);
      await resolveScopedCompanyIds(user, companyId);
      const body = await readJson(req);
      const updated = await updateConnectorDbConfig({
        companyId,
        connectorId,
        erp_type: body.erp_type,
        dbConfig: body,
      });
      await writeSystemAudit(user, 'CONNECTOR_DB_CONFIG_UPDATED', 'company', companyId, { connectorId });
      return sendJson(res, 200, { connector: updated });
    }

    const connCmdsMatch = pathname.match(/^\/api\/companies\/(\d+)\/connectors\/(\d+)\/commands$/);
    if (connCmdsMatch && method === 'POST') {
      requireRole(user, ['admin', 'accountant']);
      const companyId = Number(connCmdsMatch[1]);
      const connectorId = Number(connCmdsMatch[2]);
      await resolveScopedCompanyIds(user, companyId);
      const body = await readJson(req);
      const cmd = await enqueueConnectorCommand({
        companyId,
        connectorId,
        commandType: body.command_type,
        payload: body.payload || {},
        actor: user,
      });
      return sendJson(res, 201, { command: cmd });
    }

    const connCmdDetailMatch = pathname.match(/^\/api\/companies\/(\d+)\/connectors\/(\d+)\/commands\/(\d+)$/);
    if (connCmdDetailMatch && method === 'GET') {
      const companyId = Number(connCmdDetailMatch[1]);
      const commandId = Number(connCmdDetailMatch[3]);
      await resolveScopedCompanyIds(user, companyId);
      const cmd = await getConnectorCommand({ companyId, commandId });
      if (!cmd) return sendJson(res, 404, { error: 'Comando não encontrado.' });
      return sendJson(res, 200, { command: cmd });
    }

    const connQueriesMatch = pathname.match(/^\/api\/companies\/(\d+)\/connectors\/(\d+)\/queries$/);
    if (connQueriesMatch && method === 'GET') {
      const companyId = Number(connQueriesMatch[1]);
      const connectorId = Number(connQueriesMatch[2]);
      await resolveScopedCompanyIds(user, companyId);
      const queries = await listSavedQueries({ companyId, connectorId });
      return sendJson(res, 200, { queries });
    }

    if (connQueriesMatch && method === 'POST') {
      requireRole(user, ['admin', 'accountant']);
      const companyId = Number(connQueriesMatch[1]);
      const connectorId = Number(connQueriesMatch[2]);
      await resolveScopedCompanyIds(user, companyId);
      const body = await readJson(req);
      if (!body.name || !body.sql_text) {
        return sendJson(res, 400, { error: 'Informe nome e SQL da consulta.' });
      }
      const saved = await saveConnectorQuery({
        companyId,
        connectorId,
        id: body.id || null,
        name: body.name,
        query_role: body.query_role || 'custom',
        description: body.description,
        sql_text: body.sql_text,
        sync_interval_minutes: Number(body.sync_interval_minutes || 0),
        actor: user,
      });
      return sendJson(res, 201, { query: saved });
    }

    const connQuerySnapMatch = pathname.match(/^\/api\/companies\/(\d+)\/connectors\/(\d+)\/queries\/(\d+)\/snapshot$/);
    if (connQuerySnapMatch && method === 'GET') {
      const companyId = Number(connQuerySnapMatch[1]);
      const queryId = Number(connQuerySnapMatch[3]);
      await resolveScopedCompanyIds(user, companyId);
      const snapshot = await getQuerySnapshot({ companyId, queryId });
      return sendJson(res, 200, { snapshot });
    }

    const connQueryDelMatch = pathname.match(/^\/api\/companies\/(\d+)\/connectors\/(\d+)\/queries\/(\d+)$/);
    if (connQueryDelMatch && method === 'DELETE') {
      requireRole(user, ['admin', 'accountant']);
      const companyId = Number(connQueryDelMatch[1]);
      const connectorId = Number(connQueryDelMatch[2]);
      const queryId = Number(connQueryDelMatch[3]);
      await resolveScopedCompanyIds(user, companyId);
      await deleteConnectorQuery({ companyId, connectorId, queryId });
      return sendJson(res, 200, { ok: true });
    }

    const certMatch = pathname.match(/^\/api\/companies\/(\d+)\/certificate$/);
    if (certMatch && method === 'POST') {
      requireRole(user, ['admin', 'accountant']);
      const companyId = Number(certMatch[1]);
      await resolveScopedCompanyIds(user, companyId);
      const body = await readJson(req);
      if (!body.pfx_base64 || !body.password) {
        return sendJson(res, 400, { error: 'Informe o arquivo .pfx (base64) e a senha do certificado A1.' });
      }
      const rawB64 = String(body.pfx_base64).replace(/^data:[^;]+;base64,/, '');
      const pfxBuf = Buffer.from(rawB64, 'base64');
      if (pfxBuf.length < 32) {
        return sendJson(res, 400, { error: 'Arquivo de certificado A1 inválido.' });
      }

      let parsedMeta;
      try {
        parsedMeta = parsePfxBuffer(pfxBuf, body.password);
      } catch (pfxErr) {
        return sendJson(res, 400, { error: pfxErr.message });
      }

      const pfxEnc = encryptBuffer(pfxBuf);
      const pwdEnc = encryptBuffer(Buffer.from(String(body.password), 'utf8'));

      await query(
        `UPDATE companies
         SET cert_pfx_enc = $1,
             cert_password_enc = $2,
             cert_subject = $3,
             cert_valid_until = $4,
             updated_at = NOW()
         WHERE id = $5`,
        [
          pfxEnc,
          pwdEnc,
          body.cert_subject || parsedMeta.subject || 'Certificado Digital A1 ICP-Brasil',
          body.valid_until ? new Date(body.valid_until) : (parsedMeta.validUntil || null),
          companyId,
        ]
      );
      await writeSystemAudit(user, 'CERT_A1_UPLOADED', 'company', companyId, {
        subject: parsedMeta.subject || null,
      });
      return sendJson(res, 200, {
        ok: true,
        subject: parsedMeta.subject,
        valid_until: parsedMeta.validUntil,
        message: 'Certificado A1 validado e armazenado com criptografia AES-256-GCM.',
      });
    }

    const syncMatch = pathname.match(/^\/api\/companies\/(\d+)\/sync-sefaz$/);
    if (syncMatch && method === 'POST') {
      requireRole(user, ['admin', 'accountant']);
      const companyId = Number(syncMatch[1]);
      await resolveScopedCompanyIds(user, companyId);
      const cRes = await query('SELECT * FROM companies WHERE id = $1', [companyId]);
      const result = await syncCompanyWithSefaz({ company: cRes.rows[0], actor: user });
      return sendJson(res, 200, result);
    }

    const syncKeyMatch = pathname.match(/^\/api\/companies\/(\d+)\/sync-by-key$/);
    if (syncKeyMatch && method === 'POST') {
      requireRole(user, ['admin', 'accountant']);
      const companyId = Number(syncKeyMatch[1]);
      await resolveScopedCompanyIds(user, companyId);
      const body = await readJson(req);
      const cRes = await query('SELECT * FROM companies WHERE id = $1', [companyId]);
      const result = await fetchInvoiceByAccessKey({
        company: cRes.rows[0],
        accessKey: body.access_key,
        actor: user,
      });
      return sendJson(res, 200, result);
    }

    const simMatch = pathname.match(/^\/api\/companies\/(\d+)\/simulate-nfe$/);
    if (simMatch && method === 'POST') {
      requireRole(user, ['admin', 'accountant']);
      const companyId = Number(simMatch[1]);
      await resolveScopedCompanyIds(user, companyId);
      const body = await readJson(req);
      const cRes = await query('SELECT * FROM companies WHERE id = $1', [companyId]);
      const created = await simulateCompanyInvoices({
        company: cRes.rows[0],
        mode: body.mode || 'mixed',
        actor: user,
      });
      return sendJson(res, 201, {
        created_count: created.length,
        invoices: created.map((i) => ({ id: i.id, nfe_number: i.nfe_number, status: i.status })),
      });
    }

    // ==================== USERS & CNPJ ACCESS ====================
    if (pathname === '/api/users' && method === 'GET') {
      requireRole(user, ['admin', 'accountant']);
      let usersRes;
      if (user.role === 'admin') {
        usersRes = await query(
          `SELECT u.id, u.name, u.email, u.role, u.active, u.created_at,
                  COALESCE(
                    (SELECT json_agg(json_build_object('id', c.id, 'cnpj', c.cnpj, 'razao_social', c.razao_social, 'access_level', uca.access_level) ORDER BY c.id)
                     FROM user_company_access uca
                     JOIN companies c ON c.id = uca.company_id
                     WHERE uca.user_id = u.id),
                    '[]'::json
                  ) AS companies
           FROM users u
           ORDER BY u.id ASC`
        );
      } else {
        const myCompanyIds = await getUserCompanyIds(user);
        usersRes = await query(
          `SELECT u.id, u.name, u.email, u.role, u.active, u.created_at,
                  COALESCE(
                    (SELECT json_agg(json_build_object('id', c.id, 'cnpj', c.cnpj, 'razao_social', c.razao_social, 'access_level', uca.access_level) ORDER BY c.id)
                     FROM user_company_access uca
                     JOIN companies c ON c.id = uca.company_id
                     WHERE uca.user_id = u.id AND uca.company_id = ANY($1::int[])),
                    '[]'::json
                  ) AS companies
           FROM users u
           WHERE u.role = 'company_user'
             AND (
               u.created_by = $2
               OR EXISTS (
                 SELECT 1 FROM user_company_access uca2
                 WHERE uca2.user_id = u.id AND uca2.company_id = ANY($1::int[])
               )
             )
           ORDER BY u.id ASC`,
          [myCompanyIds.length ? myCompanyIds : [-1], user.id]
        );
      }
      return sendJson(res, 200, { users: usersRes.rows });
    }

    if (pathname === '/api/users' && method === 'POST') {
      requireRole(user, ['admin', 'accountant']);
      const body = await readJson(req);
      if (!body.name || !body.email || !body.password) {
        return sendJson(res, 400, { error: 'Nome, e-mail e senha são obrigatórios.' });
      }
      const targetRole = user.role === 'admin' ? (body.role || 'company_user') : 'company_user';
      if (user.role === 'accountant' && body.role && body.role !== 'company_user') {
        return sendJson(res, 403, { error: 'Contadores podem cadastrar apenas usuários operacionais da empresa (company_user).' });
      }

      const requestedIds = Array.isArray(body.company_ids) ? body.company_ids.map(Number).filter(Boolean) : [];
      const actorCompanyIds = await getUserCompanyIds(user);

      // STRICT RULE: Accountant can ONLY grant access to CNPJs that the accountant themselves has access to
      if (user.role === 'accountant') {
        for (const cid of requestedIds) {
          if (!actorCompanyIds.includes(cid)) {
            return sendJson(res, 403, {
              error: `Acesso negado ao CNPJ/empresa ID ${cid}: o contador só pode liberar CNPJs aos quais ele próprio possui acesso.`,
            });
          }
        }
      }

      const createdUser = await withTransaction(async (client) => {
        const dup = await client.query('SELECT id FROM users WHERE LOWER(email) = LOWER($1)', [body.email.trim()]);
        if (dup.rows.length > 0) {
          throw Object.assign(new Error('Já existe um usuário com este e-mail.'), { statusCode: 409 });
        }
        const uRes = await client.query(
          `INSERT INTO users (name, email, password_hash, role, created_by)
           VALUES ($1, $2, $3, $4, $5) RETURNING id, name, email, role, active, created_at`,
          [body.name.trim(), body.email.trim().toLowerCase(), hashPassword(body.password), targetRole, user.id]
        );
        const nu = uRes.rows[0];
        const accessLevel = targetRole === 'accountant' ? 'manage' : 'operate';
        for (const cid of requestedIds) {
          await client.query(
            `INSERT INTO user_company_access (user_id, company_id, granted_by, access_level)
             VALUES ($1, $2, $3, $4) ON CONFLICT (user_id, company_id) DO NOTHING`,
            [nu.id, cid, user.id, accessLevel]
          );
        }
        return nu;
      });

      await writeSystemAudit(user, 'USER_CREATED', 'user', createdUser.id, {
        role: createdUser.role,
        company_ids: requestedIds,
      });
      return sendJson(res, 201, { user: createdUser });
    }

    const userCompaniesMatch = pathname.match(/^\/api\/users\/(\d+)\/companies$/);
    if (userCompaniesMatch && method === 'PUT') {
      requireRole(user, ['admin', 'accountant']);
      const targetUserId = Number(userCompaniesMatch[1]);
      const body = await readJson(req);
      const requestedIds = Array.isArray(body.company_ids) ? body.company_ids.map(Number).filter(Boolean) : [];
      const actorCompanyIds = await getUserCompanyIds(user);

      const targetRes = await query('SELECT id, role, created_by FROM users WHERE id = $1', [targetUserId]);
      if (targetRes.rows.length === 0) {
        return sendJson(res, 404, { error: 'Usuário não encontrado.' });
      }
      const targetUser = targetRes.rows[0];
      await assertCanManageTargetUser(user, actorCompanyIds, targetUser, 'gerenciar acessos de');
      assertValidAssignedCompanies(user, actorCompanyIds, requestedIds);

      await withTransaction(async (client) => {
        await replaceUserCompanyAccess(client, {
          actor: user,
          targetUserId,
          targetRole: targetUser.role,
          requestedIds,
          actorCompanyIds,
        });
      });

      await writeSystemAudit(user, 'USER_COMPANIES_UPDATED', 'user', targetUserId, { company_ids: requestedIds });
      return sendJson(res, 200, { ok: true });
    }

    const userToggleMatch = pathname.match(/^\/api\/users\/(\d+)\/toggle$/);
    if (userToggleMatch && method === 'PATCH') {
      requireRole(user, ['admin', 'accountant']);
      const targetId = Number(userToggleMatch[1]);
      if (targetId === user.id) {
        return sendJson(res, 400, { error: 'Você não pode desativar sua própria conta.' });
      }
      const tRes = await query('SELECT id, role, active, created_by FROM users WHERE id = $1', [targetId]);
      if (tRes.rows.length === 0) return sendJson(res, 404, { error: 'Usuário não encontrado.' });
      const actorCompanyIds = await getUserCompanyIds(user);
      await assertCanManageTargetUser(user, actorCompanyIds, tRes.rows[0], 'ativar/desativar');
      const upd = await query('UPDATE users SET active = NOT active, updated_at = NOW() WHERE id = $1 RETURNING id, active', [targetId]);
      await writeSystemAudit(user, 'USER_TOGGLED', 'user', targetId, { active: upd.rows[0].active });
      return sendJson(res, 200, upd.rows[0]);
    }

    const userByIdMatch = pathname.match(/^\/api\/users\/(\d+)$/);
    if (userByIdMatch && method === 'PUT') {
      requireRole(user, ['admin', 'accountant']);
      const targetId = Number(userByIdMatch[1]);
      const body = await readJson(req);
      const tRes = await query(
        'SELECT id, name, email, role, active, created_by FROM users WHERE id = $1',
        [targetId]
      );
      if (tRes.rows.length === 0) return sendJson(res, 404, { error: 'Usuário não encontrado.' });
      const targetUser = tRes.rows[0];
      const actorCompanyIds = await getUserCompanyIds(user);

      await assertCanManageTargetUser(user, actorCompanyIds, targetUser, 'editar');

      if (user.role === 'accountant' && body.role && body.role !== 'company_user') {
        return sendJson(res, 403, { error: 'Contadores não podem alterar o perfil para Administrador ou Contador.' });
      }

      const nextName = body.name !== undefined ? String(body.name).trim() : targetUser.name;
      const nextEmail = body.email !== undefined ? String(body.email).trim().toLowerCase() : targetUser.email;
      const nextRole = user.role === 'admin' && body.role ? String(body.role).trim() : targetUser.role;
      const nextActive = typeof body.active === 'boolean' ? body.active : targetUser.active;

      if (!nextName || !nextEmail || !nextEmail.includes('@')) {
        return sendJson(res, 400, { error: 'Nome e e-mail válido são obrigatórios.' });
      }
      if (!['admin', 'accountant', 'company_user'].includes(nextRole)) {
        return sendJson(res, 400, { error: 'Perfil de usuário inválido.' });
      }
      if (targetId === user.id && nextRole !== user.role) {
        return sendJson(res, 400, { error: 'Você não pode alterar seu próprio perfil de acesso.' });
      }
      if (targetId === user.id && nextActive === false) {
        return sendJson(res, 400, { error: 'Você não pode desativar sua própria conta.' });
      }
      if (body.password !== undefined && String(body.password).length > 0 && String(body.password).length < 6) {
        return sendJson(res, 400, { error: 'A nova senha deve conter pelo menos 6 caracteres.' });
      }

      if (targetUser.role === 'admin' && targetUser.active && (nextRole !== 'admin' || !nextActive)) {
        const admCnt = await query(
          "SELECT COUNT(*)::int AS cnt FROM users WHERE role = 'admin' AND active = TRUE AND id <> $1",
          [targetId]
        );
        if (admCnt.rows[0].cnt === 0) {
          return sendJson(res, 400, { error: 'Não é possível desativar ou rebaixar o único administrador ativo do sistema.' });
        }
      }

      const hasCompanyIds = Array.isArray(body.company_ids);
      const requestedIds = hasCompanyIds ? body.company_ids.map(Number).filter(Boolean) : [];
      if (hasCompanyIds) {
        assertValidAssignedCompanies(user, actorCompanyIds, requestedIds);
      }

      const updatedUser = await withTransaction(async (client) => {
        const dup = await client.query(
          'SELECT id FROM users WHERE LOWER(email) = LOWER($1) AND id <> $2',
          [nextEmail, targetId]
        );
        if (dup.rows.length > 0) {
          throw Object.assign(new Error('Já existe outro usuário cadastrado com este e-mail.'), { statusCode: 409 });
        }

        const hasNewPass = body.password !== undefined && String(body.password).length > 0;
        const updRes = await client.query(
          hasNewPass
            ? `UPDATE users
               SET name = $1, email = $2, role = $3, active = $4, password_hash = $5, updated_at = NOW()
               WHERE id = $6
               RETURNING id, name, email, role, active, created_at, updated_at`
            : `UPDATE users
               SET name = $1, email = $2, role = $3, active = $4, updated_at = NOW()
               WHERE id = $5
               RETURNING id, name, email, role, active, created_at, updated_at`,
          hasNewPass
            ? [nextName, nextEmail, nextRole, nextActive, hashPassword(String(body.password)), targetId]
            : [nextName, nextEmail, nextRole, nextActive, targetId]
        );

        if (hasCompanyIds || nextRole === 'admin') {
          await replaceUserCompanyAccess(client, {
            actor: user,
            targetUserId: targetId,
            targetRole: nextRole,
            requestedIds,
            actorCompanyIds,
          });
        }
        return updRes.rows[0];
      });

      await writeSystemAudit(user, 'USER_UPDATED', 'user', targetId, {
        name: updatedUser.name,
        email: updatedUser.email,
        role: updatedUser.role,
        active: updatedUser.active,
        password_changed: Boolean(body.password),
        company_ids: hasCompanyIds ? requestedIds : undefined,
      });
      return sendJson(res, 200, { user: updatedUser });
    }

    if (userByIdMatch && method === 'DELETE') {
      requireRole(user, ['admin', 'accountant']);
      const targetId = Number(userByIdMatch[1]);
      if (targetId === user.id) {
        return sendJson(res, 400, { error: 'Você não pode excluir sua própria conta.' });
      }
      const tRes = await query(
        'SELECT id, name, email, role, active, created_by FROM users WHERE id = $1',
        [targetId]
      );
      if (tRes.rows.length === 0) return sendJson(res, 404, { error: 'Usuário não encontrado.' });
      const targetUser = tRes.rows[0];
      const actorCompanyIds = await getUserCompanyIds(user);

      await assertCanManageTargetUser(user, actorCompanyIds, targetUser, 'excluir');

      if (user.role === 'accountant') {
        const outsideRes = await query(
          'SELECT COUNT(*)::int AS cnt FROM user_company_access WHERE user_id = $1 AND NOT (company_id = ANY($2::int[]))',
          [targetId, actorCompanyIds.length ? actorCompanyIds : [-1]]
        );
        if (outsideRes.rows[0].cnt > 0) {
          return sendJson(res, 403, {
            error: 'Este usuário também possui vínculo com CNPJs fora da sua gestão. Remova primeiro o acesso aos seus CNPJs em "Gerenciar CNPJs".',
          });
        }
      }

      if (targetUser.role === 'admin' && targetUser.active) {
        const admCnt = await query(
          "SELECT COUNT(*)::int AS cnt FROM users WHERE role = 'admin' AND active = TRUE AND id <> $1",
          [targetId]
        );
        if (admCnt.rows[0].cnt === 0) {
          return sendJson(res, 400, { error: 'Não é possível excluir o único administrador ativo do sistema.' });
        }
      }

      await withTransaction(async (client) => {
        await client.query('DELETE FROM users WHERE id = $1', [targetId]);
      });

      await writeSystemAudit(user, 'USER_DELETED', 'user', targetId, {
        name: targetUser.name,
        email: targetUser.email,
        role: targetUser.role,
      });
      return sendJson(res, 200, { deleted: true, id: targetId });
    }

    // ==================== BUSINESS RULES ====================
    if (pathname === '/api/rules' && method === 'GET') {
      const companyIds = await resolveScopedCompanyIds(user, urlObj.searchParams.get('company_id'));
      if (companyIds.length === 0) return sendJson(res, 200, { rules: [] });
      const resRules = await query(
        `SELECT r.*, c.razao_social AS company_name, c.cnpj AS company_cnpj
         FROM business_rules r
         JOIN companies c ON c.id = r.company_id
         WHERE r.company_id = ANY($1::int[])
         ORDER BY r.company_id ASC, r.id ASC`,
        [companyIds]
      );
      return sendJson(res, 200, { rules: resRules.rows });
    }

function sanitizeRuleConfig(ruleType, cfg = {}) {
  const out = { ...(cfg || {}) };
  if (['cfop_allowed', 'ncm_blocked', 'ncm_allowed', 'cst_csosn_allowed'].includes(ruleType)) {
    const rawList = Array.isArray(out.codes)
      ? out.codes
      : typeof out.codes === 'string'
        ? out.codes.split(/[\s,;]+/)
        : [];
    out.codes = rawList.map(cleanDigits).filter(Boolean);
  }
  if (['supplier_whitelist', 'supplier_blacklist'].includes(ruleType)) {
    const rawList = Array.isArray(out.cnpjs)
      ? out.cnpjs
      : typeof out.cnpjs === 'string'
        ? out.cnpjs.split(/[\s,;]+/)
        : [];
    out.cnpjs = rawList.map(cleanDigits).filter(Boolean);
  }
  return out;
}

    if (pathname === '/api/rules' && method === 'POST') {
      requireRole(user, ['admin', 'accountant']);
      const body = await readJson(req);
      const companyId = Number(body.company_id);
      await resolveScopedCompanyIds(user, companyId);
      if (!body.name || !body.rule_type) {
        return sendJson(res, 400, { error: 'Nome e tipo da regra são obrigatórios.' });
      }
      const cleanConfig = sanitizeRuleConfig(body.rule_type, body.config || {});
      const appliesTo = ['all', 'entrada', 'saida'].includes(body.applies_to) ? body.applies_to : 'all';
      const ins = await query(
        `INSERT INTO business_rules (company_id, name, description, rule_type, config, severity, applies_to, created_by)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8) RETURNING *`,
        [
          companyId,
          body.name.trim(),
          body.description || '',
          body.rule_type,
          JSON.stringify(cleanConfig),
          body.severity === 'warning' ? 'warning' : 'divergence',
          appliesTo,
          user.id,
        ]
      );
      await writeSystemAudit(user, 'RULE_CREATED', 'business_rule', ins.rows[0].id, {
        company_id: companyId,
        rule_type: body.rule_type,
      });
      return sendJson(res, 201, { rule: ins.rows[0] });
    }

    const ruleMatch = pathname.match(/^\/api\/rules\/(\d+)$/);
    if (ruleMatch && method === 'PUT') {
      requireRole(user, ['admin', 'accountant']);
      const ruleId = Number(ruleMatch[1]);
      const existing = await query('SELECT * FROM business_rules WHERE id = $1', [ruleId]);
      if (existing.rows.length === 0) return sendJson(res, 404, { error: 'Regra não encontrada.' });
      await resolveScopedCompanyIds(user, existing.rows[0].company_id);

      const body = await readJson(req);
      const cleanConfig = body.config
        ? sanitizeRuleConfig(existing.rows[0].rule_type, body.config)
        : null;
      const upd = await query(
        `UPDATE business_rules
         SET name = COALESCE($1, name),
             description = COALESCE($2, description),
             config = COALESCE($3::jsonb, config),
             severity = COALESCE($4, severity),
             active = COALESCE($5, active),
             updated_at = NOW()
         WHERE id = $6 RETURNING *`,
        [
          body.name || null,
          body.description !== undefined ? body.description : null,
          cleanConfig ? JSON.stringify(cleanConfig) : null,
          body.severity || null,
          body.active !== undefined ? Boolean(body.active) : null,
          ruleId,
        ]
      );
      return sendJson(res, 200, { rule: upd.rows[0] });
    }

    if (ruleMatch && method === 'DELETE') {
      requireRole(user, ['admin', 'accountant']);
      const ruleId = Number(ruleMatch[1]);
      const existing = await query('SELECT company_id FROM business_rules WHERE id = $1', [ruleId]);
      if (existing.rows.length === 0) return sendJson(res, 404, { error: 'Regra não encontrada.' });
      await resolveScopedCompanyIds(user, existing.rows[0].company_id);
      await query('DELETE FROM business_rules WHERE id = $1', [ruleId]);
      return sendJson(res, 200, { ok: true });
    }

    // ==================== INVOICES ====================
    if (pathname === '/api/invoices' && method === 'GET') {
      const companyIds = await resolveScopedCompanyIds(user, urlObj.searchParams.get('company_id'));
      if (companyIds.length === 0) return sendJson(res, 200, { invoices: [] });

      const { whereSql, params } = buildInvoiceListWhere(companyIds, urlObj.searchParams, { includeStatus: true });
      const rawLimit = Number(urlObj.searchParams.get('limit'));
      const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(Math.floor(rawLimit), 500) : 200;

      const listRes = await query(
        `SELECT i.id, i.company_id, c.razao_social AS company_name, c.cnpj AS company_cnpj,
                i.access_key, i.nfe_number, i.series, i.issued_at, i.received_at, i.source, i.import_origin, i.nsu,
                (COALESCE(i.raw_xml, '') <> '') AS has_xml,
                (COALESCE(i.pdf_base64, '') <> '') AS has_pdf,
                i.pdf_source, i.xml_filename, i.pdf_filename,
                i.xml_comparison->>'status' AS xml_comp_status,
                COALESCE((i.xml_comparison->>'difference_count')::int, 0) AS xml_comp_diffs,
                COALESCE(NULLIF(i.current_data->>'order_number', ''), NULLIF(i.original_snapshot->>'order_number', '')) AS order_number,
                i.operation_type, COALESCE(i.doc_category, 'fiscal') AS doc_category, i.supplier_cnpj, i.supplier_name, i.supplier_uf,
                COALESCE(NULLIF(i.current_data->>'dest_name', ''), NULLIF(i.original_snapshot->>'dest_name', '')) AS dest_name,
                COALESCE(NULLIF(i.current_data->>'dest_cnpj', ''), NULLIF(i.original_snapshot->>'dest_cnpj', '')) AS dest_cnpj,
                COALESCE(NULLIF(i.current_data->>'dest_uf', ''), NULLIF(i.original_snapshot->>'dest_uf', '')) AS dest_uf,
                COALESCE(NULLIF(i.current_data->>'dest_ie', ''), NULLIF(i.original_snapshot->>'dest_ie', '')) AS dest_ie,
                i.total_products, i.total_icms, i.total_icms_st, i.total_ibs, i.total_cbs, i.total_value,
                i.status, i.divergences, i.divergence_count, i.fiscal_notes,
                i.original_snapshot->>'nature_op' AS nature_op,
                i.resolved_at, i.entered_at, i.erp_protocol
         FROM invoices i
         JOIN companies c ON c.id = i.company_id
         WHERE ${whereSql}
         ORDER BY i.received_at DESC
         LIMIT ${limit}`,
        params
      );

      // Map user-facing status label cleanly
      const invoices = listRes.rows.map((inv) => ({
        ...inv,
        user_status_label:
          inv.status === 'divergencia' || inv.status === 'em_analise'
            ? 'Em Análise no Fiscal'
            : inv.status === 'pronta_entrada'
              ? 'Pronta para Entrada'
              : 'Entrada Realizada',
      }));

      return sendJson(res, 200, { invoices });
    }

    if (pathname === '/api/invoices/import-xml' && method === 'POST') {
      requireRole(user, ['admin', 'accountant', 'company_user']);
      const body = await readJson(req, 40 * 1024 * 1024);
      const companyId = Number(body.company_id);
      await resolveScopedCompanyIds(user, companyId);

      const xmlList = Array.isArray(body.xmls) ? body.xmls : body.xml ? [body.xml] : [];
      const pdfList = Array.isArray(body.pdfs) ? body.pdfs : body.pdf_base64 ? [{ pdf_base64: body.pdf_base64, fileName: body.pdf_filename }] : [];
      if (xmlList.length === 0 && pdfList.length === 0) {
        return sendJson(res, 400, { error: 'Envie ao menos um arquivo XML ou PDF de NF-e.' });
      }

      const compRes = await query('SELECT * FROM companies WHERE id = $1', [companyId]);
      const company = compRes.rows[0];
      const results = [];

      for (const xmlEntry of xmlList) {
        try {
          const xmlText = typeof xmlEntry === 'string' ? xmlEntry : xmlEntry.xml;
          const xmlFilename = typeof xmlEntry === 'object' && xmlEntry ? xmlEntry.fileName || null : null;
          const parsed = parseNFeXml(xmlText);
          if (parsed.kind !== 'procNFe') {
            results.push({ ok: false, kind: 'xml', fileName: xmlFilename, error: 'XML é apenas resumo (resNFe) sem itens completos.' });
            continue;
          }
          const isCompanyDest = parsed.dest_cnpj && parsed.dest_cnpj === company.cnpj;
          const isCompanyEmit = parsed.supplier_cnpj && parsed.supplier_cnpj === company.cnpj;
          if (!isCompanyDest && !isCompanyEmit && parsed.dest_cnpj && !body.ignore_dest_mismatch) {
            results.push({
              ok: false,
              kind: 'xml',
              fileName: xmlFilename,
              access_key: parsed.access_key,
              error: `CNPJ do XML (Emitente ${parsed.supplier_cnpj} / Destinatário ${parsed.dest_cnpj}) não pertence à empresa selecionada (${company.cnpj}).`,
            });
            continue;
          }
          const ing = await ingestParsedNFe({
            company,
            parsedNFe: parsed,
            source: 'xml_import',
            importOrigin: 'Upload Manual no Portal',
            xmlFilename,
            actor: user,
          });
          results.push({
            ok: true,
            kind: 'xml',
            fileName: xmlFilename,
            created: ing.created,
            upgraded: ing.upgraded,
            duplicate: ing.duplicate,
            invoice_id: ing.invoice ? ing.invoice.id : ing.invoiceId,
            nfe_number: ing.invoice ? ing.invoice.nfe_number : parsed.nfe_number,
            status: ing.invoice ? ing.invoice.status : ing.status,
            access_key: parsed.access_key,
            xml_comparison: ing.xml_comparison || null,
          });
        } catch (xmlErr) {
          results.push({ ok: false, kind: 'xml', error: xmlErr.message });
        }
      }

      for (const pdfEntry of pdfList) {
        try {
          const pdfBase64 = typeof pdfEntry === 'string' ? pdfEntry : pdfEntry.pdf_base64 || pdfEntry.base64;
          const fileName = typeof pdfEntry === 'object' && pdfEntry ? pdfEntry.fileName || pdfEntry.file_name || null : null;
          const accessKey = typeof pdfEntry === 'object' && pdfEntry ? pdfEntry.access_key || null : null;
          const att = await attachPdfToInvoice({
            company,
            pdfBase64,
            fileName,
            accessKey,
            actor: user,
            originLabel: 'Upload Manual no Portal',
          });
          results.push({
            ok: true,
            kind: 'pdf',
            fileName,
            ...att,
          });
        } catch (pdfErr) {
          results.push({ ok: false, kind: 'pdf', error: pdfErr.message });
        }
      }

      return sendJson(res, 201, { results });
    }

    const invDetailMatch = pathname.match(/^\/api\/invoices\/(\d+)$/);
    if (invDetailMatch && method === 'GET') {
      const invoiceId = Number(invDetailMatch[1]);
      const invRes = await query(
        `SELECT i.*, c.razao_social AS company_name, c.cnpj AS company_cnpj, c.uf AS company_uf, c.ie AS company_ie
         FROM invoices i
         JOIN companies c ON c.id = i.company_id
         WHERE i.id = $1`,
        [invoiceId]
      );
      if (invRes.rows.length === 0) return sendJson(res, 404, { error: 'Nota fiscal não encontrada.' });
      const invoice = invRes.rows[0];
      await resolveScopedCompanyIds(user, invoice.company_id);

      const itemsRes = await query(
        'SELECT * FROM invoice_items WHERE invoice_id = $1 ORDER BY item_number ASC',
        [invoiceId]
      );
      const historyRes = await query(
        'SELECT * FROM invoice_history WHERE invoice_id = $1 ORDER BY created_at DESC',
        [invoiceId]
      );

      let xmlDetails = null;
      if (invoice.raw_xml) {
        try {
          xmlDetails = parseNFeXml(invoice.raw_xml);
          delete xmlDetails.raw_xml;
        } catch {
          xmlDetails = null;
        }
      }

      const hasXml = Boolean(invoice.raw_xml && String(invoice.raw_xml).trim());
      const hasPdf = Boolean(invoice.pdf_base64 && String(invoice.pdf_base64).trim());
      const safeInvoice = { ...invoice, has_xml: hasXml, has_pdf: hasPdf };
      delete safeInvoice.pdf_base64;

      return sendJson(res, 200, {
        invoice: safeInvoice,
        items: itemsRes.rows,
        history: historyRes.rows,
        xml_details: xmlDetails,
      });
    }

    const invAttachMatch = pathname.match(/^\/api\/invoices\/(\d+)\/attachments$/);
    if (invAttachMatch && method === 'POST') {
      requireRole(user, ['admin', 'accountant', 'company_user']);
      const invoiceId = Number(invAttachMatch[1]);
      const body = await readJson(req, 25 * 1024 * 1024);
      const invRes = await query('SELECT * FROM invoices WHERE id = $1', [invoiceId]);
      if (invRes.rows.length === 0) return sendJson(res, 404, { error: 'Nota fiscal não encontrada.' });
      const invoice = invRes.rows[0];
      await resolveScopedCompanyIds(user, invoice.company_id);

      if (!body.xml && !body.pdf_base64) {
        return sendJson(res, 400, { error: 'Envie o arquivo XML e/ou PDF para anexar a esta nota.' });
      }

      const compRes = await query('SELECT * FROM companies WHERE id = $1', [invoice.company_id]);
      const company = compRes.rows[0];
      let xmlResult = null;
      let pdfResult = null;

      if (body.xml) {
        const parsed = parseNFeXml(String(body.xml));
        if (cleanDigits(invoice.access_key).length === 44 && parsed.access_key !== cleanDigits(invoice.access_key)) {
          return sendJson(res, 400, {
            error: `A chave de acesso do XML (${parsed.access_key}) não corresponde à chave desta NF-e (${invoice.access_key}).`,
          });
        }
        xmlResult = await ingestParsedNFe({
          company,
          parsedNFe: parsed,
          source: 'xml_import',
          importOrigin: 'Anexo XML no Portal',
          xmlFilename: body.xml_filename || null,
          pdfBase64: body.pdf_base64 || null,
          pdfFilename: body.pdf_filename || null,
          operationTypeOverride: invoice.operation_type,
          actor: user,
        });
      } else if (body.pdf_base64) {
        pdfResult = await attachPdfToInvoice({
          company,
          pdfBase64: body.pdf_base64,
          fileName: body.pdf_filename || null,
          invoiceId: invoice.id,
          actor: user,
          originLabel: 'Anexo PDF no Portal',
        });
      }

      return sendJson(res, 200, { ok: true, xml_result: xmlResult, pdf_result: pdfResult });
    }

    if (pathname === '/api/invoices/revalidate-all' && method === 'POST') {
      requireRole(user, ['admin', 'accountant']);
      const body = await readJson(req);
      const companyIds = await resolveScopedCompanyIds(user, body.company_id || 'all');
      const allUpdated = [];
      for (const cid of companyIds) {
        const resList = await revalidateCompanyInvoices({
          companyId: cid,
          actor: user,
          includeEntered: Boolean(body.include_entered),
        });
        allUpdated.push(...resList);
      }
      return sendJson(res, 200, {
        updated_count: allUpdated.length,
        invoices: allUpdated,
      });
    }

    if (pathname === '/api/invoices/bulk-status' && method === 'POST') {
      requireRole(user, ['admin', 'accountant']);
      const body = await readJson(req);
      const companyIds = await resolveScopedCompanyIds(user, body.company_id || 'all');
      const result = await bulkUpdateInvoiceStatus({
        companyIds,
        actor: user,
        filters: body.filters || {},
        targetStatus: body.target_status,
        notes: body.notes || '',
      });
      await writeSystemAudit(user, 'BULK_STATUS_UPDATE', 'invoices', String(body.company_id || 'all'), {
        target_status: body.target_status,
        from_status: body.filters?.from_status || 'all',
        updated_count: result.updated_count,
      });
      return sendJson(res, 200, { ok: true, ...result });
    }

    const invRevalMatch = pathname.match(/^\/api\/invoices\/(\d+)\/revalidate$/);
    if (invRevalMatch && method === 'POST') {
      requireRole(user, ['admin', 'accountant']);
      const invoiceId = Number(invRevalMatch[1]);
      const checkRes = await query('SELECT company_id FROM invoices WHERE id = $1', [invoiceId]);
      if (checkRes.rows.length === 0) return sendJson(res, 404, { error: 'Nota fiscal não encontrada.' });
      await resolveScopedCompanyIds(user, checkRes.rows[0].company_id);

      const body = await readJson(req);
      const updated = await revalidateInvoice({
        invoiceId,
        actor: user,
        mode: body.mode || 'auto',
        notes: body.notes,
      });
      return sendJson(res, 200, { invoice: updated });
    }

    const invSendAnalysisMatch = pathname.match(/^\/api\/invoices\/(\d+)\/send-to-analysis$/);
    if (invSendAnalysisMatch && method === 'POST') {
      requireRole(user, ['admin', 'accountant', 'company_user']);
      const invoiceId = Number(invSendAnalysisMatch[1]);
      const checkRes = await query('SELECT company_id FROM invoices WHERE id = $1', [invoiceId]);
      if (checkRes.rows.length === 0) return sendJson(res, 404, { error: 'Nota fiscal não encontrada.' });
      await resolveScopedCompanyIds(user, checkRes.rows[0].company_id);

      const body = await readJson(req);
      const updated = await sendToAnalysis({
        invoiceId,
        actor: user,
        reason: body.reason,
      });
      return sendJson(res, 200, { invoice: updated });
    }

    const invUnmarkMatch = pathname.match(/^\/api\/invoices\/(\d+)\/unmark-entry$/);
    if (invUnmarkMatch && method === 'POST') {
      requireRole(user, ['admin', 'accountant']);
      const invoiceId = Number(invUnmarkMatch[1]);
      const checkRes = await query('SELECT company_id FROM invoices WHERE id = $1', [invoiceId]);
      if (checkRes.rows.length === 0) return sendJson(res, 404, { error: 'Nota fiscal não encontrada.' });
      await resolveScopedCompanyIds(user, checkRes.rows[0].company_id);

      const body = await readJson(req);
      const updated = await unmarkErpEntry({
        invoiceId,
        actor: user,
        targetStatus: body.target_status || 'pronta_entrada',
        reason: body.reason,
      });
      return sendJson(res, 200, { invoice: updated });
    }

    const invCienciaMatch = pathname.match(/^\/api\/invoices\/(\d+)\/manifest-ciencia$/);
    if (invCienciaMatch && method === 'POST') {
      requireRole(user, ['admin', 'accountant']);
      const invoiceId = Number(invCienciaMatch[1]);
      const invRes = await query('SELECT id, company_id, access_key FROM invoices WHERE id = $1', [invoiceId]);
      if (invRes.rows.length === 0) return sendJson(res, 404, { error: 'Nota fiscal não encontrada.' });
      const inv = invRes.rows[0];
      await resolveScopedCompanyIds(user, inv.company_id);

      const compRes = await query('SELECT * FROM companies WHERE id = $1', [inv.company_id]);
      const result = await manifestCiencia({
        company: compRes.rows[0],
        accessKey: inv.access_key,
        invoiceId: inv.id,
        actor: user,
      });
      const updatedInv = await query('SELECT * FROM invoices WHERE id = $1', [invoiceId]);
      return sendJson(res, 200, { ...result, invoice: updatedInv.rows[0] });
    }

    const invFiscalMatch = pathname.match(/^\/api\/invoices\/(\d+)\/fiscal$/);
    if (invFiscalMatch && method === 'PATCH') {
      requireRole(user, ['admin', 'accountant']);
      const invoiceId = Number(invFiscalMatch[1]);
      const checkRes = await query('SELECT company_id FROM invoices WHERE id = $1', [invoiceId]);
      if (checkRes.rows.length === 0) return sendJson(res, 404, { error: 'Nota fiscal não encontrada.' });
      await resolveScopedCompanyIds(user, checkRes.rows[0].company_id);

      const body = await readJson(req);
      const updated = await applyFiscalUpdate({
        invoiceId,
        actor: user,
        itemAdjustments: Array.isArray(body.item_adjustments) ? body.item_adjustments : [],
        fiscalNotes: body.fiscal_notes,
        targetStatus: body.target_status,
        revalidateRules: Boolean(body.revalidate_rules),
      });

      return sendJson(res, 200, { invoice: updated });
    }

    const invEnterMatch = pathname.match(/^\/api\/invoices\/(\d+)\/enter$/);
    if (invEnterMatch && method === 'POST') {
      const invoiceId = Number(invEnterMatch[1]);
      const checkRes = await query('SELECT company_id FROM invoices WHERE id = $1', [invoiceId]);
      if (checkRes.rows.length === 0) return sendJson(res, 404, { error: 'Nota fiscal não encontrada.' });
      await resolveScopedCompanyIds(user, checkRes.rows[0].company_id);

      const body = await readJson(req);
      const result = await registerErpEntry({
        invoiceId,
        actor: user,
        erpProtocol: body.erp_protocol,
      });
      return sendJson(res, 200, result);
    }

    const invXmlMatch = pathname.match(/^\/api\/invoices\/(\d+)\/xml$/);
    if (invXmlMatch && method === 'GET') {
      const invoiceId = Number(invXmlMatch[1]);
      const invRes = await query('SELECT * FROM invoices WHERE id = $1', [invoiceId]);
      if (invRes.rows.length === 0) return sendJson(res, 404, { error: 'Nota fiscal não encontrada.' });
      const invoice = invRes.rows[0];
      await resolveScopedCompanyIds(user, invoice.company_id);

      if (user.role === 'company_user' && !['pronta_entrada', 'entrada_realizada'].includes(invoice.status)) {
        return sendJson(res, 403, {
          error: 'Acesso bloqueado: esta nota está Em Análise no Fiscal e ainda não foi liberada.',
        });
      }

      if (!invoice.raw_xml || !String(invoice.raw_xml).trim()) {
        return sendJson(res, 404, {
          error: 'XML ainda não importado/armazenado para esta nota fiscal. Sincronize pela pasta do Agente ou anexe o XML.',
        });
      }

      const isInline = urlObj.searchParams.get('inline') === '1' || urlObj.searchParams.get('view') === '1';
      await logInvoiceAction({
        invoiceId: invoice.id,
        companyId: invoice.company_id,
        actor: user,
        action: isInline ? 'XML_VIEW' : 'XML_DOWNLOAD',
        notes: `XML ${isInline ? 'visualizado' : 'baixado'} por ${user.name}.`,
      });

      const outName = invoice.xml_filename
        ? path.basename(invoice.xml_filename).replace(/[^\w.\-]/g, '_')
        : `NFe-${invoice.access_key}.xml`;

      res.writeHead(200, {
        'Content-Type': 'application/xml; charset=utf-8',
        'Content-Disposition': `${isInline ? 'inline' : 'attachment'}; filename="${outName}"`,
      });
      return res.end(invoice.raw_xml);
    }

    const invPdfMatch = pathname.match(/^\/api\/invoices\/(\d+)\/pdf$/);
    if (invPdfMatch && method === 'GET') {
      const invoiceId = Number(invPdfMatch[1]);
      const invRes = await query('SELECT * FROM invoices WHERE id = $1', [invoiceId]);
      if (invRes.rows.length === 0) return sendJson(res, 404, { error: 'Nota fiscal não encontrada.' });
      const invoice = invRes.rows[0];
      await resolveScopedCompanyIds(user, invoice.company_id);

      if (user.role === 'company_user' && !['pronta_entrada', 'entrada_realizada'].includes(invoice.status)) {
        return sendJson(res, 403, {
          error: 'Acesso bloqueado: esta nota está Em Análise no Fiscal e ainda não foi liberada.',
        });
      }

      const isInline = urlObj.searchParams.get('inline') === '1' || urlObj.searchParams.get('view') === '1';
      const allowFallback = urlObj.searchParams.get('fallback') === '1';

      let pdfBuffer = null;
      if (invoice.pdf_base64 && String(invoice.pdf_base64).trim()) {
        pdfBuffer = Buffer.from(String(invoice.pdf_base64), 'base64');
      } else if (invoice.operation_type === 'saida' && !allowFallback) {
        return sendJson(res, 404, {
          error: 'O PDF gerado pelo ERP (EcoCentauro) ainda não foi importado para esta venda. Sincronize pela pasta do Agente ou anexe o PDF na nota.',
        });
      } else {
        const compRes = await query('SELECT * FROM companies WHERE id = $1', [invoice.company_id]);
        const itemsRes = await query(
          'SELECT * FROM invoice_items WHERE invoice_id = $1 ORDER BY item_number ASC',
          [invoiceId]
        );
        let xmlDetails = null;
        if (invoice.raw_xml) {
          try {
            xmlDetails = parseNFeXml(invoice.raw_xml);
          } catch {
            xmlDetails = null;
          }
        }
        pdfBuffer = generateDanfePdf({
          invoice,
          company: compRes.rows[0],
          items: itemsRes.rows,
          xmlDetails,
        });
        if (invoice.operation_type !== 'saida' && invoice.raw_xml) {
          await query(
            "UPDATE invoices SET pdf_base64 = $1, pdf_source = 'fiscototal_generated', updated_at = NOW() WHERE id = $2 AND pdf_base64 IS NULL",
            [pdfBuffer.toString('base64'), invoice.id]
          ).catch(() => {});
        }
      }

      await logInvoiceAction({
        invoiceId: invoice.id,
        companyId: invoice.company_id,
        actor: user,
        action: isInline ? 'PDF_VIEW' : 'PDF_DOWNLOAD',
        notes: `PDF DANFE (${invoice.pdf_source === 'erp_original' ? 'original ERP' : 'armazenado'}) ${isInline ? 'visualizado' : 'baixado'} por ${user.name}.`,
      });

      const outName = invoice.pdf_filename
        ? path.basename(invoice.pdf_filename).replace(/[^\w.\-]/g, '_')
        : `DANFE-${invoice.nfe_number}-${invoice.access_key}.pdf`;

      res.writeHead(200, {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `${isInline ? 'inline' : 'attachment'}; filename="${outName}"`,
        'Content-Length': pdfBuffer.length,
      });
      return res.end(pdfBuffer);
    }

    // ==================== REPORTS & RANKINGS ====================
    if (pathname === '/api/reports' && method === 'GET') {
      const companyIds = await resolveScopedCompanyIds(user, urlObj.searchParams.get('company_id'));
      const from = urlObj.searchParams.get('from');
      const to = urlObj.searchParams.get('to');
      const operationType = urlObj.searchParams.get('operation_type') || '';
      const docCategory = urlObj.searchParams.get('doc_category') || '';
      const ncm = urlObj.searchParams.get('ncm') || '';
      const cClassTrib = urlObj.searchParams.get('c_class_trib') || '';
      const stFilter = urlObj.searchParams.get('st_filter') || '';
      const limit = Math.min(100, Math.max(5, Number(urlObj.searchParams.get('limit') || 25)));
      const report = await getReports({
        companyIds,
        from,
        to,
        operationType,
        docCategory,
        ncm,
        cClassTrib,
        stFilter,
        limit,
      });
      return sendJson(res, 200, report);
    }

    // ==================== LEGAL KNOWLEDGE BASE (PDFs, URLs, STF/STJ, NCM/CST) ====================
    if (pathname === '/api/knowledge' && method === 'GET') {
      requireRole(user, ['admin', 'accountant']);
      const sources = await listKnowledgeSources();
      return sendJson(res, 200, { sources });
    }

    if (pathname === '/api/knowledge/upload' && method === 'POST') {
      requireRole(user, ['admin', 'accountant']);
      const body = await readJson(req, 25 * 1024 * 1024);
      const title = String(body.title || body.file_name || 'Documento Normativo').trim();
      const fileName = body.file_name ? String(body.file_name).trim() : null;
      let extractedText = String(body.raw_text || '').trim();
      let sourceType = body.source_type || 'text';

      if (body.file_base64) {
        const b64 = String(body.file_base64).replace(/^data:[^;]+;base64,/, '');
        const buf = Buffer.from(b64, 'base64');
        const isPdf = (fileName && fileName.toLowerCase().endsWith('.pdf')) || buf.slice(0, 4).toString('latin1') === '%PDF';
        if (isPdf) {
          sourceType = 'pdf';
          extractedText = extractTextFromPdfBuffer(buf);
        } else {
          sourceType = fileName && fileName.toLowerCase().endsWith('.csv') ? 'csv' : 'text';
          extractedText = buf.toString('utf8');
        }
      }

      if (!extractedText) {
        return sendJson(res, 400, {
          error: 'Não foi possível extrair texto do arquivo/conteúdo enviado (PDFs digitalizados como imagem exigem OCR prévio ou texto colado).',
        });
      }

      const saved = await saveSourceAndRules({
        title,
        sourceType,
        category: body.category || 'legislacao',
        organ: body.organ || 'Outro',
        fileName,
        extractedText,
        autoApplyCompanyId: body.auto_apply_company_id || null,
        actor: user,
      });

      await writeSystemAudit(user, 'KNOWLEDGE_UPLOADED', 'knowledge', saved.source.id, {
        title,
        sourceType,
        extracted_count: saved.rules.length,
      });
      return sendJson(res, 201, saved);
    }

    if (pathname === '/api/knowledge/from-url' && method === 'POST') {
      requireRole(user, ['admin', 'accountant']);
      const body = await readJson(req);
      const urlStr = String(body.url || '').trim();
      if (!urlStr) {
        return sendJson(res, 400, { error: 'Informe a URL pública da lei, tabela NCM/CST ou decisão judicial.' });
      }
      const fetched = await fetchPublicSourceContent(urlStr);
      if (!fetched.text) {
        return sendJson(res, 400, { error: 'A URL não retornou texto legível para extração.' });
      }
      const saved = await saveSourceAndRules({
        title: String(body.title || urlStr).trim().slice(0, 240),
        sourceType: fetched.sourceType || 'url',
        category: body.category || 'legislacao',
        organ: body.organ || 'Outro',
        sourceUrl: urlStr,
        extractedText: fetched.text,
        autoApplyCompanyId: body.auto_apply_company_id || null,
        actor: user,
      });

      await writeSystemAudit(user, 'KNOWLEDGE_URL_IMPORTED', 'knowledge', saved.source.id, {
        url: urlStr,
        extracted_count: saved.rules.length,
      });
      return sendJson(res, 201, saved);
    }

    const knowledgeDetailMatch = pathname.match(/^\/api\/knowledge\/(\d+)$/);
    if (knowledgeDetailMatch && method === 'GET') {
      requireRole(user, ['admin', 'accountant']);
      const data = await getKnowledgeSourceById(Number(knowledgeDetailMatch[1]));
      if (!data) return sendJson(res, 404, { error: 'Fonte normativa não encontrada.' });
      return sendJson(res, 200, data);
    }

    if (knowledgeDetailMatch && method === 'DELETE') {
      requireRole(user, ['admin', 'accountant']);
      await deleteKnowledgeSource(Number(knowledgeDetailMatch[1]));
      await writeSystemAudit(user, 'KNOWLEDGE_DELETED', 'knowledge', knowledgeDetailMatch[1], {});
      return sendJson(res, 200, { ok: true });
    }

    const knowledgeSyncMatch = pathname.match(/^\/api\/knowledge\/(\d+)\/sync$/);
    if (knowledgeSyncMatch && method === 'POST') {
      requireRole(user, ['admin', 'accountant']);
      const updated = await syncKnowledgeSource(Number(knowledgeSyncMatch[1]));
      await writeSystemAudit(user, 'KNOWLEDGE_SYNCED', 'knowledge', knowledgeSyncMatch[1], {
        extracted_count: updated.rules.length,
      });
      return sendJson(res, 200, updated);
    }

    const knowledgeApplyMatch = pathname.match(/^\/api\/knowledge\/(\d+)\/apply$/);
    if (knowledgeApplyMatch && method === 'POST') {
      requireRole(user, ['admin', 'accountant']);
      const body = await readJson(req);
      if (!body.company_id) {
        return sendJson(res, 400, { error: 'Selecione a empresa de destino (ou "all").' });
      }
      if (body.company_id !== 'all') {
        await resolveScopedCompanyIds(user, Number(body.company_id));
      }
      const result = await applyKnowledgeRulesToCompany({
        sourceId: Number(knowledgeApplyMatch[1]),
        ruleIds: body.rule_ids || null,
        companyId: body.company_id,
        actor: user,
      });
      await writeSystemAudit(user, 'KNOWLEDGE_APPLIED', 'knowledge', knowledgeApplyMatch[1], result);
      return sendJson(res, 200, result);
    }

    // ==================== OFFLINE AI ACCOUNTING ASSISTANT (OLLAMA + POSTGRES) ====================
    if (pathname === '/api/ai/status' && method === 'GET') {
      requireRole(user, ['admin', 'accountant']);
      const status = await getOllamaStatus();
      return sendJson(res, 200, status);
    }

    if (pathname === '/api/ai/pull-model' && method === 'POST') {
      requireRole(user, ['admin']);
      const body = await readJson(req);
      const model = body.model || undefined;
      const result = await pullOllamaModel(model);
      await writeSystemAudit(user, 'OLLAMA_MODEL_PULLED', 'ai', model || 'default', {});
      return sendJson(res, 200, { ok: true, result });
    }

    if (pathname === '/api/ai/config' && method === 'POST') {
      requireRole(user, ['admin']);
      const body = await readJson(req);
      await saveAiSettings({
        provider: body.provider || 'ollama',
        model: body.model,
        apiKey: body.api_key,
        customBaseUrl: body.custom_base_url,
        actor: user,
      });
      await writeSystemAudit(user, 'AI_SETTINGS_UPDATED', 'ai', body.provider || 'ollama', { model: body.model });
      const status = await getOllamaStatus();
      return sendJson(res, 200, { ok: true, status });
    }

    const aiDelModelMatch = pathname.match(/^\/api\/ai\/ollama-model\/(.+)$/);
    if (aiDelModelMatch && method === 'DELETE') {
      requireRole(user, ['admin']);
      const modelName = decodeURIComponent(aiDelModelMatch[1]);
      const result = await deleteOllamaModel(modelName);
      await writeSystemAudit(user, 'OLLAMA_MODEL_DELETED', 'ai', modelName, {});
      return sendJson(res, 200, result);
    }

    if (pathname === '/api/ai/export-pdf' && method === 'POST') {
      requireRole(user, ['admin', 'accountant']);
      const body = await readJson(req, 10 * 1024 * 1024);
      const pdfBuf = generateAiReportPdf({
        title: body.title || 'Relatorio Chat IA Contabil - FiscoTotal',
        question: body.question || '',
        answer: body.answer || '',
        columns: body.columns || [],
        rows: body.rows || [],
      });
      res.writeHead(200, {
        'Content-Type': 'application/pdf',
        'Content-Disposition': 'attachment; filename="fiscototal-ia-relatorio.pdf"',
        'Content-Length': pdfBuf.length,
        'Cache-Control': 'no-store',
      });
      return res.end(pdfBuf);
    }

    if (pathname === '/api/ai/chat' && method === 'POST') {
      requireRole(user, ['admin', 'accountant']);
      const body = await readJson(req);
      const question = String(body.question || '').trim();
      if (!question) {
        return sendJson(res, 400, { error: 'Digite uma pergunta para o assistente contábil.' });
      }
      const companyIds = await resolveScopedCompanyIds(user, body.company_id || 'all');
      const history = Array.isArray(body.history) ? body.history.slice(-6) : [];
      const reply = await askAccountingAssistant({ question, companyIds, history });
      return sendJson(res, 200, reply);
    }

    // ==================== ADMIN AUDIT, BACKUP & MANUALS ====================
    if (pathname === '/api/admin/audit-logs' && method === 'GET') {
      requireRole(user, ['admin']);
      const logs = await query(
        'SELECT * FROM system_audit_logs ORDER BY created_at DESC LIMIT 150'
      );
      return sendJson(res, 200, { logs: logs.rows });
    }

    if (pathname === '/api/admin/backup/stats' && method === 'GET') {
      requireRole(user, ['admin']);
      const counts = await getBackupStats();
      return sendJson(res, 200, { counts });
    }

    if (pathname === '/api/admin/backup/export' && method === 'GET') {
      requireRole(user, ['admin']);
      const { buffer, filename, meta } = await createBackupArchive(user);
      await writeSystemAudit(user, 'BACKUP_EXPORTED', 'database', 'all', {
        filename,
        row_counts: meta.row_counts,
        sha256: meta.sha256,
      });
      res.writeHead(200, {
        'Content-Type': 'application/gzip',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Content-Length': buffer.length,
        'Cache-Control': 'no-store',
      });
      return res.end(buffer);
    }

    if (pathname === '/api/admin/backup/inspect' && method === 'POST') {
      requireRole(user, ['admin']);
      const body = await readJson(req, 100 * 1024 * 1024);
      if (!body.archive_base64) {
        return sendJson(res, 400, { error: 'Envie o arquivo de backup (.json.gz ou .json).' });
      }
      const rawB64 = String(body.archive_base64).replace(/^data:[^;]+;base64,/, '');
      const buf = Buffer.from(rawB64, 'base64');
      const parsed = parseBackupBuffer(buf);
      return sendJson(res, 200, { ok: true, meta: parsed.meta });
    }

    if (pathname === '/api/admin/backup/restore' && method === 'POST') {
      requireRole(user, ['admin']);
      const body = await readJson(req, 100 * 1024 * 1024);
      if (!body.archive_base64) {
        return sendJson(res, 400, { error: 'Envie o arquivo de backup (.json.gz ou .json).' });
      }
      const rawB64 = String(body.archive_base64).replace(/^data:[^;]+;base64,/, '');
      const buf = Buffer.from(rawB64, 'base64');
      const result = await restoreBackupArchive(buf, user);
      return sendJson(res, 200, result);
    }

    if (pathname === '/api/manuals' && method === 'GET') {
      const manualsDir = path.join(__dirname, '..', '..', 'docs');
      const files = [
        { id: 'operacao', title: 'Manual de Operação e Utilização', file: 'MANUAL_OPERACAO_E_UTILIZACAO.md' },
        { id: 'usuario', title: 'Manual do Usuário (Empresa)', file: 'MANUAL_USUARIO.md' },
        { id: 'contador', title: 'Manual do Contador', file: 'MANUAL_CONTADOR.md' },
        { id: 'conector', title: 'Manual do Conector Local (ERP)', file: 'MANUAL_CONECTOR_LOCAL.md' },
        { id: 'administrador', title: 'Manual do Administrador', file: 'MANUAL_ADMINISTRADOR.md' },
      ];
      const payload = files.map((m) => {
        const full = path.join(manualsDir, m.file);
        const content = fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : 'Documento em elaboração.';
        return { ...m, content };
      });
      return sendJson(res, 200, { manuals: payload });
    }

    return sendJson(res, 404, { error: 'Rota API não encontrada.' });
  } catch (err) {
    return sendError(res, err);
  }
}

function sanitizeCompany(c) {
  return {
    id: c.id,
    cnpj: c.cnpj,
    razao_social: c.razao_social,
    nome_fantasia: c.nome_fantasia,
    ie: c.ie,
    uf: c.uf,
    crt: c.crt,
    sefaz_env: c.sefaz_env,
    has_certificate: Boolean(c.cert_pfx_enc),
    cert_subject: c.cert_subject,
    cert_valid_until: c.cert_valid_until,
    last_nsu: c.last_nsu,
    max_nsu: c.max_nsu,
    last_sync_at: c.last_sync_at,
    erp_webhook_url: c.erp_webhook_url,
    tax_regime: c.tax_regime || 'lucro_real',
    cnae_principal: c.cnae_principal || '',
    st_regime: c.st_regime || 'padrao',
    ibs_cbs_regime: c.ibs_cbs_regime || 'transicao',
    credit_icms_enabled: c.credit_icms_enabled !== false,
    credit_pis_cofins_enabled: c.credit_pis_cofins_enabled !== false,
    credit_ibs_cbs_enabled: c.credit_ibs_cbs_enabled !== false,
    fiscal_profile_notes: c.fiscal_profile_notes || '',
    active: c.active,
    created_at: c.created_at,
  };
}

async function getAccessibleCompaniesPayload(user) {
  let rows;
  if (user.role === 'admin') {
    const r = await query(
      `SELECT c.*,
              (SELECT COUNT(*)::int FROM company_connectors cc WHERE cc.company_id = c.id) AS connectors_total,
              (SELECT COUNT(*)::int FROM company_connectors cc WHERE cc.company_id = c.id AND cc.active = TRUE AND cc.last_heartbeat_at >= NOW() - INTERVAL '60 seconds') AS connectors_online
       FROM companies c
       WHERE c.active = TRUE
       ORDER BY c.id ASC`
    );
    rows = r.rows;
  } else {
    const r = await query(
      `SELECT c.*, uca.access_level,
              (SELECT COUNT(*)::int FROM company_connectors cc WHERE cc.company_id = c.id) AS connectors_total,
              (SELECT COUNT(*)::int FROM company_connectors cc WHERE cc.company_id = c.id AND cc.active = TRUE AND cc.last_heartbeat_at >= NOW() - INTERVAL '60 seconds') AS connectors_online
       FROM companies c
       JOIN user_company_access uca ON uca.company_id = c.id
       WHERE uca.user_id = $1 AND c.active = TRUE
       ORDER BY c.id ASC`,
      [user.id]
    );
    rows = r.rows;
  }
  return rows.map((c) => ({
    ...sanitizeCompany(c),
    access_level: c.access_level || 'manage',
    connectors_total: c.connectors_total || 0,
    connectors_online: c.connectors_online || 0,
  }));
}

module.exports = {
  handleApi,
};
