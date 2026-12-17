'use strict';

const config = require('../config');
const { query } = require('../db/pool');
const { encryptBuffer, decryptBuffer } = require('../utils/crypto');
const { enqueueConnectorCommand, getConnectorCommand } = require('./connectorService');

async function getAiSettings() {
  try {
    const r = await query("SELECT value FROM system_settings WHERE key = 'ai_settings'");
    const v = (r.rows[0] && r.rows[0].value) || {};
    let apiKey = '';
    if (v.api_key_enc) {
      try {
        apiKey = decryptBuffer(v.api_key_enc).toString('utf8');
      } catch {
        apiKey = '';
      }
    }
    return {
      provider: v.provider || 'ollama',
      model: v.model || config.ollamaModel,
      customBaseUrl: v.custom_base_url || '',
      hasApiKey: Boolean(v.api_key_enc),
      apiKey,
    };
  } catch {
    return {
      provider: 'ollama',
      model: config.ollamaModel,
      customBaseUrl: '',
      hasApiKey: false,
      apiKey: '',
    };
  }
}

async function saveAiSettings({ provider, model, apiKey, customBaseUrl, actor }) {
  const allowed = ['ollama', 'google', 'anthropic', 'deepseek', 'openai'];
  const safeProvider = allowed.includes(provider) ? provider : 'ollama';
  const prevRes = await query("SELECT value FROM system_settings WHERE key = 'ai_settings'");
  const prev = (prevRes.rows[0] && prevRes.rows[0].value) || {};

  const nextVal = {
    provider: safeProvider,
    model: String(model || config.ollamaModel).trim(),
    custom_base_url: customBaseUrl !== undefined ? String(customBaseUrl).trim() : (prev.custom_base_url || ''),
    api_key_enc: apiKey ? encryptBuffer(Buffer.from(String(apiKey).trim(), 'utf8')) : (prev.api_key_enc || ''),
  };

  await query(
    `INSERT INTO system_settings (key, value, updated_by, updated_at)
     VALUES ('ai_settings', $1::jsonb, $2, NOW())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
    [JSON.stringify(nextVal), actor ? actor.id : null]
  );

  return getAiSettings();
}

function normalizeGoogleModelName(rawModel) {
  const m = String(rawModel || '').trim();
  if (!m || /^gemini-3\.5/i.test(m) || /^qwen|^llama|^mistral/i.test(m)) {
    return 'gemini-2.5-flash';
  }
  return m;
}

const FORBIDDEN_SQL_RE = /\b(INSERT|UPDATE|DELETE|DROP|ALTER|TRUNCATE|GRANT|REVOKE|CREATE|COPY|EXECUTE|CALL|DO|PG_SLEEP|PG_READ_FILE|PG_LS_DIR|SET|VACUUM|ANALYZE)\b/i;

function stripSqlFences(raw) {
  let s = String(raw || '').trim();
  const fence = s.match(/```(?:sql)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1].trim();
  s = s.replace(/;\s*$/, '').trim();
  return s;
}

function validateSafeSelectSql(rawSql) {
  const sql = stripSqlFences(rawSql);
  if (!sql) throw new Error('Consulta SQL vazia.');
  if (!/^(SELECT|WITH)\b/i.test(sql)) {
    throw new Error('Apenas consultas SELECT ou WITH são permitidas.');
  }
  if (sql.includes(';')) {
    throw new Error('Múltiplas instruções SQL não são permitidas.');
  }
  if (FORBIDDEN_SQL_RE.test(sql)) {
    throw new Error('Comando SQL bloqueado pela política de segurança somente leitura.');
  }
  if (!/\$1\b/.test(sql)) {
    throw new Error('A consulta deve filtrar obrigatoriamente pelas empresas autorizadas ($1).');
  }
  return sql;
}

async function getOllamaStatus() {
  const settings = await getAiSettings();
  let ollamaOnline = false;
  let models = [];
  try {
    const res = await fetch(`${config.ollamaUrl.replace(/\/+$/, '')}/api/tags`, {
      signal: AbortSignal.timeout(2500),
    });
    if (res.ok) {
      ollamaOnline = true;
      const data = await res.json();
      models = (data.models || []).map((m) => m.name);
    }
  } catch {
    ollamaOnline = false;
  }

  const activeModel =
    settings.provider === 'google'
      ? normalizeGoogleModelName(settings.model)
      : settings.model || config.ollamaModel;
  const baseModel = activeModel.split(':')[0];
  const ollamaModelInstalled = models.some((m) => m === activeModel || m.startsWith(`${baseModel}:`));
  const isCloudReady = settings.provider !== 'ollama' && Boolean(settings.apiKey);

  return {
    provider: settings.provider,
    model: activeModel,
    customBaseUrl: settings.customBaseUrl,
    hasApiKey: settings.hasApiKey,
    online: settings.provider === 'ollama' ? ollamaOnline : isCloudReady,
    ollamaOnline,
    modelInstalled: settings.provider === 'ollama' ? ollamaModelInstalled : isCloudReady,
    installedModels: models,
  };
}

async function deleteOllamaModel(modelName) {
  const name = String(modelName || '').trim();
  if (!name) throw new Error('Informe o nome do modelo a remover.');
  const res = await fetch(`${config.ollamaUrl.replace(/\/+$/, '')}/api/delete`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`Falha ao apagar modelo (${res.status}): ${txt}`);
  }
  return { ok: true, deleted: name };
}

async function pullOllamaModel(modelName = config.ollamaModel) {
  const res = await fetch(`${config.ollamaUrl.replace(/\/+$/, '')}/api/pull`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: modelName, stream: false }),
    signal: AbortSignal.timeout(10 * 60 * 1000),
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`Falha ao baixar modelo Ollama (${res.status}): ${txt}`);
  }
  return res.json();
}

async function callOllamaGenerate(prompt, timeoutMs = 90000) {
  const settings = await getAiSettings();
  const provider = settings.provider || 'ollama';
  const model = settings.model || config.ollamaModel;

  if (provider === 'google') {
    const primaryModel = normalizeGoogleModelName(model);
    const candidates = primaryModel === 'gemini-2.5-flash' ? [primaryModel, 'gemini-2.0-flash'] : [primaryModel, 'gemini-2.5-flash', 'gemini-2.0-flash'];
    let lastErr = null;
    for (const cand of candidates) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cand)}:generateContent?key=${encodeURIComponent(settings.apiKey)}`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0.1 },
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        return String(data.candidates?.[0]?.content?.parts?.[0]?.text || '').trim();
      }
      lastErr = new Error((data.error && data.error.message) || `Google Gemini HTTP ${res.status}`);
      if (res.status !== 404) throw lastErr;
    }
    throw lastErr || new Error('Falha ao consultar Google Gemini.');
  }

  if (provider === 'anthropic') {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': settings.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model,
        max_tokens: 2048,
        temperature: 0.1,
        messages: [{ role: 'user', content: prompt }],
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error((data.error && data.error.message) || `Anthropic Claude HTTP ${res.status}`);
    return String(data.content?.[0]?.text || '').trim();
  }

  if (provider === 'deepseek' || provider === 'openai') {
    const baseUrl =
      provider === 'deepseek'
        ? 'https://api.deepseek.com/v1'
        : (settings.customBaseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '');
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${settings.apiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0.1,
        messages: [{ role: 'user', content: prompt }],
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error((data.error && data.error.message) || `${provider} HTTP ${res.status}`);
    return String(data.choices?.[0]?.message?.content || '').trim();
  }

  // Default: local isolated Ollama
  const res = await fetch(`${config.ollamaUrl.replace(/\/+$/, '')}/api/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      prompt,
      stream: false,
      options: { temperature: 0.1 },
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`Ollama retornou HTTP ${res.status}`);
  }
  const data = await res.json();
  return String(data.response || '').trim();
}

async function runDeterministicQuery(question, companyIds) {
  const q = String(question || '').trim();
  const lower = q.toLowerCase();

  // 1. Specific NCM detected (4 to 8 digits)
  const ncmMatch = q.match(/\b(\d{4}(?:\.?\d{2}(?:\.?\d{2})?)?)\b/);
  if (ncmMatch && /\b(ncm|compra|venda|comparativo|st|ibs|cbs|icms|produto)/i.test(lower)) {
    const ncmDigits = ncmMatch[1].replace(/\D/g, '');
    const sql = `
      SELECT
        it.ncm,
        i.operation_type AS operacao,
        COUNT(DISTINCT i.id)::int AS qtd_notas,
        COUNT(*)::int AS qtd_itens,
        COALESCE(SUM(it.quantity), 0)::numeric(14,2) AS quantidade_total,
        COALESCE(SUM(it.total_value), 0)::numeric(14,2) AS valor_total,
        COALESCE(SUM(it.icms_value), 0)::numeric(14,2) AS icms,
        COALESCE(SUM(it.icms_st_value), 0)::numeric(14,2) AS icms_st,
        COALESCE(SUM(it.pis_value + it.cofins_value), 0)::numeric(14,2) AS pis_cofins,
        COALESCE(SUM(it.ibs_value), 0)::numeric(14,2) AS ibs,
        COALESCE(SUM(it.cbs_value), 0)::numeric(14,2) AS cbs
      FROM invoice_items it
      JOIN invoices i ON i.id = it.invoice_id
      WHERE i.company_id = ANY($1::int[]) AND it.ncm LIKE $2
      GROUP BY it.ncm, i.operation_type
      ORDER BY it.ncm, i.operation_type`;
    const r = await query(sql, [companyIds, `${ncmDigits}%`]);
    return {
      matched: true,
      title: `Comparativo Compras x Vendas — NCM ${ncmDigits}`,
      sql: sql.trim(),
      rows: r.rows,
    };
  }

  // 2. ST divergence / missing ST
  if (/\b(sem st|diverg[eê]ncia.*st|substitui[cç][aã]o)\b/i.test(lower)) {
    const sql = `
      SELECT
        i.nfe_number AS nf,
        i.operation_type AS operacao,
        i.issued_at::date AS emissao,
        it.description AS produto,
        it.ncm,
        it.cst_csosn,
        it.total_value AS valor_item,
        it.icms_st_value AS icms_st
      FROM invoice_items it
      JOIN invoices i ON i.id = it.invoice_id
      WHERE i.company_id = ANY($1::int[])
        AND it.icms_st_value = 0
        AND COALESCE(it.cst_csosn, '') NOT IN ('10','010','30','030','60','060','70','070','201','202','203','500')
      ORDER BY i.issued_at DESC
      LIMIT 100`;
    const r = await query(sql, [companyIds]);
    return {
      matched: true,
      title: 'Itens de Compra/Venda sem ICMS-ST destacado',
      sql: sql.trim(),
      rows: r.rows,
    };
  }

  // 3. Tax balances (Compras vs Vendas)
  if (/\b(saldo|saldos|tributo|icms|ibs|cbs|pis|cofins|comparativo geral)\b/i.test(lower) && !/\bproduto\b/i.test(lower)) {
    const sql = `
      SELECT
        i.operation_type AS operacao,
        COUNT(*)::int AS qtd_notas,
        COALESCE(SUM(i.total_value), 0)::numeric(14,2) AS valor_total,
        COALESCE(SUM(i.total_icms), 0)::numeric(14,2) AS icms,
        COALESCE(SUM(i.total_icms_st), 0)::numeric(14,2) AS icms_st,
        COALESCE(SUM(i.total_ipi), 0)::numeric(14,2) AS ipi,
        COALESCE(SUM(i.total_pis), 0)::numeric(14,2) AS pis,
        COALESCE(SUM(i.total_cofins), 0)::numeric(14,2) AS cofins,
        COALESCE(SUM(i.total_ibs), 0)::numeric(14,2) AS ibs,
        COALESCE(SUM(i.total_cbs), 0)::numeric(14,2) AS cbs
      FROM invoices i
      WHERE i.company_id = ANY($1::int[])
      GROUP BY i.operation_type
      ORDER BY i.operation_type`;
    const r = await query(sql, [companyIds]);
    return {
      matched: true,
      title: 'Saldos Tributários — Compras (Entradas) vs Vendas (Saídas)',
      sql: sql.trim(),
      rows: r.rows,
    };
  }

  // 4. NCM ranking comparing purchase vs sale
  if (/\bncm\b/i.test(lower)) {
    const sql = `
      SELECT
        COALESCE(NULLIF(it.ncm, ''), 'SEM NCM') AS ncm,
        COALESCE(SUM(it.total_value) FILTER (WHERE i.operation_type = 'entrada'), 0)::numeric(14,2) AS total_compras,
        COALESCE(SUM(it.total_value) FILTER (WHERE i.operation_type = 'saida'), 0)::numeric(14,2) AS total_vendas,
        COALESCE(SUM(it.icms_value), 0)::numeric(14,2) AS icms,
        COALESCE(SUM(it.icms_st_value), 0)::numeric(14,2) AS icms_st,
        COALESCE(SUM(it.ibs_value), 0)::numeric(14,2) AS ibs,
        COALESCE(SUM(it.cbs_value), 0)::numeric(14,2) AS cbs
      FROM invoice_items it
      JOIN invoices i ON i.id = it.invoice_id
      WHERE i.company_id = ANY($1::int[])
      GROUP BY COALESCE(NULLIF(it.ncm, ''), 'SEM NCM')
      ORDER BY (COALESCE(SUM(it.total_value), 0)) DESC
      LIMIT 50`;
    const r = await query(sql, [companyIds]);
    return {
      matched: true,
      title: 'Comparativo de Compras e Vendas por NCM',
      sql: sql.trim(),
      rows: r.rows,
    };
  }

  // 5. Direct stock filter (negative / zero / positive stock) on synced ERP catalog
  if (/\b(estoque|negativo|negativos|zerado|zerados|sem\s+estoque)\b/i.test(lower)) {
    const kws = extractSearchKeywords(q);
    if (kws.length === 0) {
      let cond = 'TRUE';
      let label = 'Estoque Atual dos Produtos ERP';
      if (/\b(negativo|negativos)\b/i.test(lower)) {
        cond = 'COALESCE(p.stock_qty, 0) < 0';
        label = 'Produtos com Estoque Negativo (Cadastro ERP)';
      } else if (/\b(zerado|zerados|sem\s+estoque)\b/i.test(lower)) {
        cond = 'COALESCE(p.stock_qty, 0) = 0';
        label = 'Produtos com Estoque Zerado (Cadastro ERP)';
      } else if (/\b(positivo|positivos|com\s+estoque)\b/i.test(lower)) {
        cond = 'COALESCE(p.stock_qty, 0) > 0';
        label = 'Produtos com Estoque Positivo (Cadastro ERP)';
      }
      const sql = `
        SELECT
          p.erp_code AS codigo,
          p.description AS descricao,
          COALESCE(p.stock_qty, 0)::numeric(14,2) AS estoque_atual,
          COALESCE(p.sale_price, 0)::numeric(14,2) AS preco_venda
        FROM company_erp_products p
        WHERE p.company_id = ANY($1::int[])
          AND ${cond}
        ORDER BY p.stock_qty ASC, p.description ASC
        LIMIT 150`;
      const r = await query(sql, [companyIds]);
      if (r.rows.length > 0) {
        return {
          matched: true,
          title: label,
          sql: sql.trim(),
          rows: r.rows,
        };
      }
    }
  }

  // 5b. Detailed item-level Purchase / Sale / Invoice search (isolates ONLY matching items even inside multi-item NF-es)
  const wantsPurchase = /\b(compra|compras|comprei|comprado|comprados|comprada|compradas|entrada|entradas|fornecedor|fornecedores|adquirid)\b/i.test(lower);
  const wantsSale = /\b(venda|vendas|vendi|vendido|vendidos|vendida|vendidas|saida|saidas|faturad|cliente|clientes)\b/i.test(lower);
  const wantsInvoiceDetail =
    wantsPurchase ||
    wantsSale ||
    /\b(nota|notas|nf|nfe|nf-e|cupom|cupons|chave|cfop)\b/i.test(lower);

  if (wantsInvoiceDetail) {
    const quoted = q.match(/["']([^"']+)["']/);
    const kws = quoted
      ? quoted[1]
          .toLowerCase()
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .split(/\s+/)
          .filter(Boolean)
      : extractSearchKeywords(q);

    if (kws.length > 0) {
      const params = [companyIds];
      const likeClauses = kws.map((kw) => {
        params.push(`%${kw}%`);
        return `TRANSLATE(LOWER(COALESCE(it.description, '') || ' ' || COALESCE(it.product_code, '') || ' ' || COALESCE(it.ncm, '') || ' ' || COALESCE(it.ean_gtin, '')), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc') LIKE $${params.length}`;
      });

      const yearFilterVal = extractYearFilter(q);
      let yearClause = '';
      if (yearFilterVal) {
        params.push(yearFilterVal);
        yearClause = `AND EXTRACT(YEAR FROM i.issued_at AT TIME ZONE 'America/Sao_Paulo')::int = $${params.length}`;
      }

      let opFilter = '';
      let opTitle = 'Compras e Vendas';
      if (wantsPurchase && !wantsSale) {
        opFilter = "AND i.operation_type = 'entrada'";
        opTitle = 'Compras (Entradas)';
      } else if (wantsSale && !wantsPurchase) {
        opFilter = "AND i.operation_type = 'saida'";
        opTitle = 'Vendas (Saídas)';
      }

      const sql = `
        SELECT
          i.nfe_number AS numero_nf,
          TO_CHAR(i.issued_at AT TIME ZONE 'America/Sao_Paulo', 'DD/MM/YYYY') AS data_emissao,
          CASE WHEN i.operation_type = 'entrada' THEN 'Compra' ELSE 'Venda' END AS operacao,
          CASE
            WHEN i.operation_type = 'entrada' THEN i.supplier_name
            ELSE COALESCE(NULLIF(i.current_data->>'dest_name', ''), i.supplier_name)
          END AS parceiro,
          COALESCE(it.product_code, '') AS codigo,
          it.description AS produto,
          COALESCE(it.ncm, '') AS ncm,
          COALESCE(it.cfop, '') AS cfop,
          COALESCE(it.unit, 'UN') AS un,
          ROUND(it.quantity, 2) AS qtd_item,
          ROUND(it.unit_value, 2) AS vl_unitario,
          ROUND(it.total_value, 2) AS vl_total_item,
          ROUND(it.icms_value, 2) AS vl_icms_item,
          ROUND(it.icms_st_value, 2) AS vl_st_item
        FROM invoice_items it
        JOIN invoices i ON i.id = it.invoice_id
        WHERE i.company_id = ANY($1::int[])
          ${opFilter}
          ${yearClause}
          AND ${likeClauses.join(' AND ')}
        ORDER BY i.issued_at DESC, i.nfe_number DESC, it.item_number ASC
        LIMIT 500`;
      const r = await query(sql, params);
      if (r.rows.length > 0) {
        return {
          matched: true,
          alreadyFiltered: true,
          title: `Relação por Item em ${opTitle} — "${kws.join(' ')}" (isolado de outros materiais da NF)`,
          sql: sql.trim(),
          rows: formatInvoiceItemRowsPtBr(r.rows),
        };
      }
    }
  }

  // 6. Products / Catalog search using PostgreSQL Full-Text Search ('portuguese') when NOT asking specifically for invoice documents
  if (!wantsInvoiceDetail && /\b(produto|produtos|item|itens|estoque|telha|parafuso|vergalh|bobina)\b/i.test(lower)) {
    const quoted = q.match(/["']([^"']+)["']/);
    const kws = extractSearchKeywords(q);
    const ftsQuery = quoted ? quoted[1].trim() : kws.join(' ');

    if (ftsQuery) {
      const sql = `
        SELECT
          'NF-e' AS origem,
          it.description AS produto,
          it.ncm,
          it.cst_csosn,
          i.operation_type AS operacao,
          COALESCE(SUM(it.quantity), 0)::numeric(14,2) AS quantidade,
          COALESCE(SUM(it.total_value), 0)::numeric(14,2) AS valor_total,
          COALESCE(SUM(it.icms_st_value), 0)::numeric(14,2) AS icms_st,
          MAX(ts_rank(to_tsvector('portuguese', COALESCE(it.description, '') || ' ' || COALESCE(it.product_code, '') || ' ' || COALESCE(it.ncm, '') || ' ' || COALESCE(it.ean_gtin, '')), plainto_tsquery('portuguese', $2))) AS rank
        FROM invoice_items it
        JOIN invoices i ON i.id = it.invoice_id
        WHERE i.company_id = ANY($1::int[])
          AND to_tsvector('portuguese', COALESCE(it.description, '') || ' ' || COALESCE(it.product_code, '') || ' ' || COALESCE(it.ncm, '') || ' ' || COALESCE(it.ean_gtin, '')) @@ plainto_tsquery('portuguese', $2)
        GROUP BY it.description, it.ncm, it.cst_csosn, i.operation_type
        UNION ALL
        SELECT
          'Cadastro ERP' AS origem,
          p.description AS produto,
          p.ncm,
          p.cst_csosn,
          'catalogo' AS operacao,
          COALESCE(p.stock_qty, 0)::numeric(14,2) AS quantidade,
          COALESCE(p.sale_price, 0)::numeric(14,2) AS valor_total,
          0::numeric(14,2) AS icms_st,
          ts_rank(to_tsvector('portuguese', COALESCE(p.description, '') || ' ' || COALESCE(p.erp_code, '') || ' ' || COALESCE(p.ncm, '') || ' ' || COALESCE(p.ean_gtin, '')), plainto_tsquery('portuguese', $2)) AS rank
        FROM company_erp_products p
        WHERE p.company_id = ANY($1::int[])
          AND to_tsvector('portuguese', COALESCE(p.description, '') || ' ' || COALESCE(p.erp_code, '') || ' ' || COALESCE(p.ncm, '') || ' ' || COALESCE(p.ean_gtin, '')) @@ plainto_tsquery('portuguese', $2)
        ORDER BY rank DESC, valor_total DESC
        LIMIT 150`;
      const r = await query(sql, [companyIds, ftsQuery]);
      if (r.rows.length > 0) {
        return {
          matched: true,
          title: `Busca Full-Text para "${ftsQuery}" (NF-es + Cadastro ERP)`,
          sql: sql.trim(),
          rows: r.rows.map(({ rank, ...rest }) => rest),
        };
      }
    }
  }

  return { matched: false };
}

async function generateSqlWithOllama(question) {
  const schemaPrompt = `Você é um especialista em PostgreSQL e contabilidade fiscal brasileira.
Gere APENAS uma consulta SQL SELECT (sem explicações) para responder à pergunta do contador.
Tabelas disponíveis:
- invoices i (id, company_id, nfe_number, issued_at, operation_type ['entrada'|'saida'], doc_category ['fiscal'|'cupom'], supplier_name, total_value, total_icms, total_icms_st, total_ipi, total_pis, total_cofins, total_ibs, total_cbs, status)
- invoice_items it (invoice_id, company_id, product_code, description, ncm, cfop, cst_csosn, c_class_trib, quantity, total_value, icms_value, icms_st_value, pis_value, cofins_value, ibs_value, cbs_value)
- company_erp_products p (company_id, erp_code, ean_gtin, description, ncm, cest, cst_csosn, c_class_trib, sale_price, cost_price, stock_qty)
- company_ncm_catalog c (company_id, ncm, cest, c_class_trib, st_purchase_expected, st_sale_expected, ibs_rate, cbs_rate)

Regras obrigatórias:
1. Sempre filtre por company_id = ANY($1::int[]) (ex: WHERE i.company_id = ANY($1::int[])).
2. Quando o contador perguntar quantidade ou valor de compra/venda de um produto específico, filtre e some SEMPRE na tabela de itens (invoice_items it: it.quantity e it.total_value), NUNCA use i.total_value da capa da nota (pois a mesma NF pode conter outros materiais).
3. Para compras use i.operation_type = 'entrada'; para vendas use i.operation_type = 'saida'. Use aliases de colunas em Português do Brasil.
4. Use LIMIT 200 no máximo.
5. Retorne SOMENTE o SQL dentro de \`\`\`sql ... \`\`\`.

Pergunta: ${question}`;

  const raw = await callOllamaGenerate(schemaPrompt);
  return validateSafeSelectSql(raw);
}

function parseBrNumber(val) {
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  let s = String(val ?? '').trim();
  if (!s) return 0;
  s = s.replace(/R\$\s*/gi, '').replace(/%/g, '').replace(/\s+/g, '');
  // If Brazilian format like 1.234,56 or -200,00 -> remove thousand dots, replace comma with dot
  if (s.includes(',')) {
    s = s.replace(/\./g, '').replace(',', '.');
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
}

function formatPtBrNumber(val, decimals = 2) {
  const num = Number(val || 0);
  const safe = Number.isFinite(num) ? num : 0;
  const neg = safe < 0 ? '-' : '';
  const fixed = Math.abs(safe).toFixed(decimals);
  const [intPart, decPart] = fixed.split('.');
  const intWithDots = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return decimals > 0 ? `${neg}${intWithDots},${decPart}` : `${neg}${intWithDots}`;
}

function formatBrl(val) {
  return `R$ ${formatPtBrNumber(val, 2)}`;
}

function formatInvoiceItemRowsPtBr(rows) {
  return (rows || []).map((r) => ({
    NUMERO_NF: r.numero_nf,
    DATA_EMISSAO: r.data_emissao,
    OPERACAO: r.operacao,
    FORNECEDOR_CLIENTE: r.parceiro,
    CODIGO: r.codigo || '',
    PRODUTO: r.produto,
    NCM: r.ncm || '',
    CFOP: r.cfop || '',
    UN: r.un || 'UN',
    QUANTIDADE: formatPtBrNumber(r.qtd_item, 2),
    VL_UNITARIO: formatBrl(r.vl_unitario),
    VL_TOTAL_ITEM: formatBrl(r.vl_total_item),
    VL_ICMS: formatBrl(r.vl_icms_item),
    VL_ICMS_ST: formatBrl(r.vl_st_item),
  }));
}

function buildAnalyticalSummary(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return '';
  const keys = Object.keys(rows[0] || {});
  const nfCol = keys.find((k) => /^(numero_nf|nf|nfe_number|cupom|numero_doc)$/i.test(k));
  const qtyCol = keys.find((k) => /^(qtd_item|quantidade|quantidade_total|qtd|qtde)$/i.test(k));
  const unitCol = keys.find((k) => /^(un|unidade|unit)$/i.test(k));
  const valCol =
    keys.find((k) => /^(vl_total_item|valor_item)$/i.test(k)) ||
    keys.find((k) => /^(vl_total|valor_total|total_value)$/i.test(k));
  const icmsCol = keys.find((k) => /^(vl_icms_item|vl_icms|icms|icms_value)$/i.test(k));
  const stCol = keys.find((k) => /^(vl_st_item|vl_icms_st|icms_st|icms_st_value)$/i.test(k));

  const lines = [`- Total de registros/itens filtrados: ${rows.length}`];

  if (nfCol) {
    const nfs = [...new Set(rows.map((r) => String(r[nfCol] ?? '').trim()).filter(Boolean))];
    if (nfs.length > 0) {
      lines.push(
        `- Quantidade de Notas Fiscais distintas: ${nfs.length} (NFs: ${nfs.slice(0, 25).join(', ')}${nfs.length > 25 ? '...' : ''})`
      );
    }
  }

  let totalQty = 0;
  if (qtyCol) {
    const byUnit = new Map();
    for (const r of rows) {
      const q = parseBrNumber(r[qtyCol]);
      totalQty += q;
      const u = unitCol ? String(r[unitCol] || 'UN').trim().toUpperCase() : '';
      if (u) byUnit.set(u, (byUnit.get(u) || 0) + q);
    }
    if (byUnit.size > 0) {
      const parts = [...byUnit.entries()].map(([u, sum]) => `${formatPtBrNumber(sum, 2)} ${u}`);
      lines.push(`- Quantidade total (somente dos itens filtrados): ${parts.join(' + ')}`);
    } else {
      lines.push(`- Quantidade total (somente dos itens filtrados): ${formatPtBrNumber(totalQty, 2)}`);
    }
  }

  if (valCol) {
    const totalVal = rows.reduce((acc, r) => acc + parseBrNumber(r[valCol]), 0);
    lines.push(`- Valor total exclusivo dos itens filtrados (sem somar outros materiais da mesma NF): ${formatBrl(totalVal)}`);
    if (qtyCol && totalQty > 0) {
      lines.push(`- Preço/custo médio ponderado por unidade: ${formatBrl(totalVal / totalQty)}`);
    }
  }

  if (icmsCol) {
    const sumIcms = rows.reduce((acc, r) => acc + parseBrNumber(r[icmsCol]), 0);
    if (sumIcms > 0) lines.push(`- Total ICMS dos itens filtrados: ${formatBrl(sumIcms)}`);
  }
  if (stCol) {
    const sumSt = rows.reduce((acc, r) => acc + parseBrNumber(r[stCol]), 0);
    if (sumSt > 0) lines.push(`- Total ICMS-ST dos itens filtrados: ${formatBrl(sumSt)}`);
  }

  return lines.join('\n');
}

function extractYearFilter(question) {
  const s = String(question || '');
  if (/\bncm\s*\d{4}\b/i.test(s)) return null;
  const m = s.match(/\b(20[1-3]\d)\b/);
  return m ? Number(m[1]) : null;
}

function extractSearchKeywords(question) {
  const qNorm = String(question || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  const stopWords = new Set([
    'quais', 'qual', 'que', 'sao', 'esta', 'estao', 'produto', 'produtos', 'item', 'itens',
    'venda', 'vendas', 'vendido', 'vendidos', 'compra', 'compras', 'comprado', 'comprados',
    'comprada', 'compradas', 'vendida', 'vendidas',
    'com', 'sem', 'por', 'para', 'dos', 'das', 'nos', 'nas', 'mais', 'menos', 'mostre',
    'liste', 'listar', 'lista', 'buscar', 'todos', 'todas', 'tem', 'nesse', 'neste', 'mes',
    'empresa', 'dados', 'tabela', 'comparativo', 'estoque', 'negativo', 'negativos',
    'zerado', 'zerados', 'positivo', 'positivos', 'nja', 'na', 'no', 'do', 'da', 'de', 'em',
    'desses', 'destes', 'deles', 'delas', 'dessa', 'desta', 'agora', 'apenas', 'somente',
    'codigo', 'codigos', 'descricao', 'descricoes', 'nome', 'nomes', 'preco', 'precos',
    'valor', 'valores', 'custo', 'custos', 'quantidade', 'quantidades', 'qtd', 'qtde',
    'saldo', 'saldos', 'atual', 'atuais', 'disponivel', 'disponiveis', 'retorno', 'retorne',
    'retornar', 'precisa', 'preciso', 'vim', 'vir', 'traga', 'trazer', 'exiba', 'exibir',
    'mostrar', 'coluna', 'colunas', 'campo', 'campos', 'ativo', 'ativos', 'inativo',
    'inativos', 'cadastrado', 'cadastrados', 'cadastro', 'relatorio', 'ordem', 'ordenado',
    'relacao', 'numero', 'numeros', 'nota', 'notas', 'fiscal', 'fiscais', 'nfe', 'cupom',
    'cupons', 'fornecedor', 'fornecedores', 'cliente', 'clientes', 'comprei', 'vendi',
    'material', 'materiais', 'outro', 'outros', 'outra', 'outras', 'junto', 'total',
    'totais', 'resultado', 'resultados', 'obtido', 'obter', 'exclusivo',
    'entrada', 'entradas', 'saida', 'saidas', 'periodo', 'ano', 'anos',
    'teve', 'tiveram', 'houve', 'houveram', 'existe', 'existem', 'foi', 'foram',
    'algum', 'alguma', 'alguns', 'algumas', 'durante', 'referente', 'sobre', 'quanto',
    'quantos', 'quantas', 'adquirido', 'adquirida', 'adquiridos', 'adquiridas',
  ]);
  return qNorm
    .replace(/[?!.,;:'"]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !stopWords.has(w) && !/^20[1-3]\d$/.test(w))
    .map((w) => (w.length >= 5 ? w.replace(/oes$/i, 'ao').replace(/s$/i, '') : w));
}

function applyQuestionFilters(rows, question) {
  if (!Array.isArray(rows) || rows.length === 0) return rows;
  const qNorm = String(question || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

  let filtered = rows;

  const keywords = extractSearchKeywords(question);
  if (keywords.length > 0 && filtered.length > 0) {
    const normalizeStr = (s) =>
      String(s || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');
    const useAnyKeyword = /\bou\b/.test(qNorm);
    const kwFiltered = filtered.filter((row) => {
      const rowText = normalizeStr(Object.values(row).join(' '));
      return useAnyKeyword
        ? keywords.some((kw) => rowText.includes(kw))
        : keywords.every((kw) => rowText.includes(kw));
    });
    if (kwFiltered.length > 0 || !/\b(todos|todas|lista completa|resumo)\b/i.test(qNorm)) {
      filtered = kwFiltered;
    }
  }

  if (filtered.length === 0) return filtered;

  const findStockCol = (row) => {
    const keys = Object.keys(row || {});
    return (
      keys.find((k) => /estoque|estdisponivel|qtd_estoque|stock_qty|saldo_qtd/i.test(k)) ||
      keys.find((k) => /qtd|quantidade/i.test(k))
    );
  };

  if (/\b(estoque\s+negativo|negativo|negativos)\b/i.test(qNorm)) {
    const col = findStockCol(filtered[0]);
    if (col) filtered = filtered.filter((r) => parseBrNumber(r[col]) < 0);
  } else if (/\b(estoque\s+zerado|zerado|zerados|sem\s+estoque)\b/i.test(qNorm)) {
    const col = findStockCol(filtered[0]);
    if (col) filtered = filtered.filter((r) => parseBrNumber(r[col]) === 0);
  } else if (/\b(com\s+estoque|estoque\s+positivo|positivo|positivos)\b/i.test(qNorm)) {
    const col = findStockCol(filtered[0]);
    if (col) filtered = filtered.filter((r) => parseBrNumber(r[col]) > 0);
  }

  return filtered;
}

async function searchCachedSnapshots(question, companyIds) {
  const snapRes = await query(
    `SELECT dataset_name, columns, rows, row_count, collected_at
     FROM connector_query_snapshots
     WHERE company_id = ANY($1::int[])
     ORDER BY collected_at DESC`,
    [companyIds]
  );
  if (snapRes.rows.length === 0) return { matched: false };

  const normalizeStr = (s) =>
    String(s || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');

  const qNorm = normalizeStr(question);
  const keywords = extractSearchKeywords(question);
  const useAnyKeyword = /\bou\b/.test(qNorm);
  const wantsInvoiceOnly = /\b(compra|compras|comprei|comprado|comprados|comprada|compradas|fornecedor|fornecedores|nota\s+fiscal|notas\s+fiscais|numero\s+da\s+nota|nfe|nf-e)\b/i.test(
    qNorm
  );

  // First try matching rows by keywords across all synced snapshots
  for (const snap of snapRes.rows) {
    const snapRows = Array.isArray(snap.rows) ? snap.rows : [];
    if (snapRows.length === 0) continue;
    const snapKeys = Object.keys(snapRows[0] || {});
    const isInvoiceSnap = snapKeys.some((k) => /^(numero_nf|nf|nfe_number|chave|chave_nfe|fornecedor|cfop|numero_doc|cupom)$/i.test(k));
    if (wantsInvoiceOnly && !isInvoiceSnap) continue;

    if (keywords.length > 0) {
      let filtered = snapRows.filter((row) => {
        const rowText = normalizeStr(Object.values(row).join(' '));
        return useAnyKeyword
          ? keywords.some((kw) => rowText.includes(kw))
          : keywords.every((kw) => rowText.includes(kw));
      });
      filtered = applyQuestionFilters(filtered, question);
      if (filtered.length > 0) {
        return {
          matched: true,
          title: `Dados de "${snap.dataset_name}" (coletado em ${new Date(snap.collected_at).toLocaleString('pt-BR')})`,
          sql: `-- Snapshot sincronizado no FiscoTotal: ${snap.dataset_name} (${snap.row_count} linhas totais)`,
          rows: filtered.slice(0, 150),
          sourceLabel: `Snapshot SQL (${snap.dataset_name})`,
        };
      }
    }
  }

  // Next, if question asks about stock without specific item keywords, check snapshots containing stock columns
  if (keywords.length === 0 && /\b(estoque|negativo|negativos|zerado|zerados|positivo|positivos)\b/i.test(qNorm)) {
    for (const snap of snapRes.rows) {
      const snapRows = Array.isArray(snap.rows) ? snap.rows : [];
      if (snapRows.length === 0) continue;
      const keys = Object.keys(snapRows[0] || {});
      const hasStock = keys.some((k) => /estoque|estdisponivel|qtd_estoque|stock_qty|saldo/i.test(k));
      if (!hasStock) continue;
      const filtered = applyQuestionFilters(snapRows, question);
      if (filtered.length > 0) {
        return {
          matched: true,
          title: `Dataset "${snap.dataset_name}" (coletado em ${new Date(snap.collected_at).toLocaleString('pt-BR')})`,
          sql: `-- Snapshot sincronizado no FiscoTotal: ${snap.dataset_name} (${snap.row_count} linhas totais)`,
          rows: filtered.slice(0, 150),
          sourceLabel: `Snapshot SQL (${snap.dataset_name})`,
        };
      }
    }
  }

  // Next, if question mentions the dataset name directly (e.g. "vendas" or "produtos")
  for (const snap of snapRes.rows) {
    const dsNorm = normalizeStr(snap.dataset_name);
    if (dsNorm && (qNorm.includes(dsNorm) || dsNorm.split(/\s+/).some((w) => w.length >= 4 && qNorm.includes(w)))) {
      const snapRows = applyQuestionFilters(Array.isArray(snap.rows) ? snap.rows : [], question);
      return {
        matched: true,
        title: `Dataset "${snap.dataset_name}" (coletado em ${new Date(snap.collected_at).toLocaleString('pt-BR')})`,
        sql: `-- Snapshot sincronizado no FiscoTotal: ${snap.dataset_name} (${snap.row_count} linhas totais)`,
        rows: snapRows.slice(0, 150),
        sourceLabel: `Snapshot SQL (${snap.dataset_name})`,
      };
    }
  }

  return { matched: false };
}

async function getOnlineConnectorsContext(companyIds) {
  const connRes = await query(
    `SELECT cc.id, cc.company_id, cc.name, cc.erp_type, cc.discovered_tables,
            (cc.active = TRUE AND cc.last_heartbeat_at >= NOW() - INTERVAL '60 seconds') AS is_online,
            c.razao_social
     FROM company_connectors cc
     JOIN companies c ON c.id = cc.company_id
     WHERE cc.company_id = ANY($1::int[]) AND cc.active = TRUE
     ORDER BY is_online DESC, cc.id ASC`,
    [companyIds]
  );
  const qRes = await query(
    `SELECT id, company_id, connector_id, name, description, sql_text
     FROM connector_saved_queries
     WHERE company_id = ANY($1::int[])
     ORDER BY id DESC`,
    [companyIds]
  );
  return {
    connectors: connRes.rows,
    savedQueries: qRes.rows,
  };
}

async function executeSqlOnAgentAndWait({ companyId, connectorId, sqlText, timeoutMs = 22000 }) {
  const sql = stripSqlFences(sqlText);
  if (!/^(SELECT|WITH|SHOW)\b/i.test(sql) || FORBIDDEN_SQL_RE.test(sql) || sql.includes(';')) {
    throw new Error('SQL gerado para o agente não é uma consulta SELECT segura.');
  }
  const cmd = await enqueueConnectorCommand({
    companyId,
    connectorId,
    commandType: 'run_sql',
    payload: { sql_text: sql },
    actor: null,
  });
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 1200));
    const current = await getConnectorCommand({ companyId, commandId: cmd.id });
    if (!current) break;
    if (current.status === 'done') {
      return { sql, result: current.result || {} };
    }
    if (current.status === 'error') {
      throw new Error((current.result && current.result.error) || 'Erro ao executar SQL no agente.');
    }
  }
  throw new Error('Tempo limite aguardando resposta do agente local.');
}

async function generateAgentSqlWithOllama(question, connector) {
  const tables = Array.isArray(connector.discovered_tables) ? connector.discovered_tables : [];
  const dialect = connector.erp_type === 'eptus_mysql' ? 'MySQL (use LIMIT 50)' : 'Firebird SQL (use SELECT FIRST 50 ..., NÃO use LIMIT)';
  const prompt = `Você é um especialista em ${dialect}.
Gere APENAS uma consulta SQL SELECT somente leitura para responder à pergunta abaixo usando as tabelas descobertas no ERP do cliente (${connector.razao_social}).
Tabelas disponíveis no banco do cliente: ${tables.slice(0, 120).join(', ')}

Regras:
1. Use sintaxe ${dialect}.
2. Retorne SOMENTE o SQL dentro de \`\`\`sql ... \`\`\`.

Pergunta: ${question}`;
  const raw = await callOllamaGenerate(prompt);
  return stripSqlFences(raw);
}

async function askAccountingAssistant({ question, companyIds, history = [] }) {
  if (!companyIds || companyIds.length === 0) {
    return {
      answer: 'Nenhuma empresa selecionada ou acessível para consulta.',
      sql: null,
      columns: [],
      rows: [],
      engine: 'local_analytical',
    };
  }

  const ollama = await getOllamaStatus();
  const forceAgent = /\b(no erp|no eco|no agente|no firebird|no mysql|banco do cliente|banco local)\b/i.test(question);
  const isFollowUp =
    Array.isArray(history) &&
    history.length > 0 &&
    /\b(desses|destes|deles|delas|anterior|acima|filtre|filtrar|ordene|ordenar|negativo|zerado|positivo|maior|menor|resuma|explique|quantos|qual deles|quais deles)\b/i.test(
      question.toLowerCase()
    );

  let det = { matched: false };
  let sqlUsed = null;
  let rows = [];
  let title = 'Consulta Contábil';
  let sourceLabel = 'PostgreSQL FiscoTotal';

  // 0. Conversational follow-up on previous result rows
  if (isFollowUp && !forceAgent) {
    const lastWithRows = [...history].reverse().find((m) => m.role === 'assistant' && Array.isArray(m.rows) && m.rows.length > 0);
    if (lastWithRows) {
      rows = applyQuestionFilters(lastWithRows.rows, question);
      sqlUsed = lastWithRows.sql || '-- Continuação da conversa anterior';
      title = 'Acompanhamento da consulta anterior';
      sourceLabel = 'Contexto da Conversa';
    }
  }

  if (rows.length === 0 && !forceAgent) {
    det = await runDeterministicQuery(question, companyIds);
    if (det.matched) {
      sqlUsed = det.sql;
      rows = det.alreadyFiltered ? det.rows : applyQuestionFilters(det.rows, question);
      title = det.title;
    }
  }

  if (!det.matched && rows.length === 0 && !forceAgent && ollama.online && ollama.modelInstalled) {
    try {
      sqlUsed = await generateSqlWithOllama(question);
      const r = await query(sqlUsed, [companyIds]);
      rows = applyQuestionFilters(r.rows, question);
    } catch {
      rows = [];
    }
  }

  // 1. Check cached SQL snapshots stored in FiscoTotal PostgreSQL (works even if agent is offline!)
  if (rows.length === 0) {
    const snapHit = await searchCachedSnapshots(question, companyIds);
    if (snapHit.matched) {
      sqlUsed = snapHit.sql;
      rows = snapHit.rows;
      title = snapHit.title;
      sourceLabel = snapHit.sourceLabel;
    }
  }

  // 2. Fallback / Direct query to Online ERP Agent if still 0 rows or user asked for ERP directly
  if (rows.length === 0) {
    const ctx = await getOnlineConnectorsContext(companyIds);
    const onlineConn = ctx.connectors.find((c) => c.is_online);

    if (onlineConn) {
      // 1. Check matching saved predefined query first
      const qLower = question.toLowerCase();
      const matchedSaved = ctx.savedQueries.find(
        (sq) =>
          sq.connector_id === onlineConn.id &&
          (qLower.includes(sq.name.toLowerCase()) ||
            sq.name
              .toLowerCase()
              .split(/\s+/)
              .some((w) => w.length >= 4 && qLower.includes(w)))
      );

      let agentSql = matchedSaved ? matchedSaved.sql_text : null;
      if (!agentSql && forceAgent && ollama.online && ollama.modelInstalled && Array.isArray(onlineConn.discovered_tables) && onlineConn.discovered_tables.length > 0) {
        try {
          agentSql = await generateAgentSqlWithOllama(question, onlineConn);
        } catch {
          agentSql = null;
        }
      }

      if (agentSql) {
        try {
          const agentExec = await executeSqlOnAgentAndWait({
            companyId: onlineConn.company_id,
            connectorId: onlineConn.id,
            sqlText: agentSql,
          });
          sqlUsed = agentExec.sql;
          const rawAgentRows = Array.isArray(agentExec.result.rows) ? agentExec.result.rows : [];
          rows = applyQuestionFilters(rawAgentRows, question);
          sourceLabel = `Agente Local (${onlineConn.name} - ${onlineConn.erp_type})`;
          title = `Consulta direta no ERP (${onlineConn.razao_social})`;
        } catch (agentErr) {
          return {
            answer: `Tentei consultar diretamente o agente online "${onlineConn.name}", mas houve erro: ${agentErr.message}`,
            sql: agentSql,
            columns: [],
            rows: [],
            engine: ollama.online && ollama.modelInstalled ? ollama.provider || 'ollama' : 'local_analytical',
            provider: ollama.provider,
            model: ollama.online && ollama.modelInstalled ? ollama.model : 'analitico-local',
          };
        }
      } else {
        const [statsRes, snapStatsRes] = await Promise.all([
          query(
            `SELECT
               (SELECT COUNT(*)::int FROM invoices WHERE company_id = ANY($1::int[]) AND operation_type = 'entrada') AS total_compras,
               (SELECT COUNT(*)::int FROM invoices WHERE company_id = ANY($1::int[]) AND operation_type = 'saida') AS total_vendas,
               (SELECT COUNT(*)::int FROM company_erp_products WHERE company_id = ANY($1::int[])) AS total_prod`,
            [companyIds]
          ),
          query(
            `SELECT dataset_name, row_count, collected_at FROM connector_query_snapshots WHERE company_id = ANY($1::int[]) ORDER BY collected_at DESC`,
            [companyIds]
          ),
        ]);
        const st = statsRes.rows[0] || { total_compras: 0, total_vendas: 0, total_prod: 0 };
        const snaps = snapStatsRes.rows || [];
        const snapInfo = snaps.length > 0
          ? `Snapshots sincronizados: ${snaps.map((s) => `${s.dataset_name} (${s.row_count} linhas)`).join(', ')}.`
          : 'Nenhum snapshot SQL sincronizado ainda.';
        let emptyAnswer =
          `Não foram encontradas notas/registros que atendam a "${question}" no banco atual desta empresa ` +
          `(NF-es de Compra importadas: ${st.total_compras} | NF-es de Venda importadas: ${st.total_vendas} | Produtos cadastrados: ${st.total_prod}). ${snapInfo}`;

        if (ollama.online && ollama.modelInstalled) {
          try {
            const zeroPrompt = `Você é um auditor fiscal e contábil brasileiro sênior respondendo em Português do Brasil no sistema FiscoTotal.
Pergunta do contador: "${question}"

Situação real verificada agora no banco de dados PostgreSQL desta empresa:
- Resultado da busca para o filtro pedido: 0 registros encontrados.
- Total de NF-es de Compra (entradas) importadas no banco desta empresa: ${st.total_compras}
- Total de NF-es de Venda (saídas) importadas no banco desta empresa: ${st.total_vendas}
- Total de Produtos no cadastro sincronizado: ${st.total_prod}
- ${snapInfo}

Responda de forma natural, direta e educada ao contador em Português do Brasil explicando exatamente por que não retornou registros (por exemplo, se a pergunta for sobre compras e o banco ainda estiver com 0 NF-es de Compra importadas, explique que ainda não há notas de entrada importadas no FiscoTotal para esta empresa e oriente importar os XMLs de compra/SEFAZ A1 ou cadastrar o SQL de Compra Fiscal no conector). Não use asteriscos excessivos nem invente dados.`;
            emptyAnswer = await callOllamaGenerate(zeroPrompt);
          } catch (llmErr) {
            emptyAnswer += `\n\n[Aviso IA (${ollama.model}): ${llmErr.message}]`;
          }
        }

        return {
          answer: emptyAnswer,
          sql: sqlUsed,
          columns: [],
          rows: [],
          engine: ollama.online && ollama.modelInstalled ? ollama.provider || 'ollama' : 'local_analytical',
          provider: ollama.provider,
          model: ollama.online && ollama.modelInstalled ? ollama.model : 'analitico-local',
        };
      }
    }
  }

  const columns = rows.length > 0 ? Object.keys(rows[0]) : [];
  if (rows.length === 0) {
    return {
      answer: `${title} (${sourceLabel}): nenhum registro atendeu ao filtro solicitado.`,
      sql: sqlUsed,
      columns: [],
      rows: [],
      engine: ollama.online && ollama.modelInstalled ? ollama.provider || 'ollama' : 'local_analytical',
      provider: ollama.provider,
      model: ollama.online && ollama.modelInstalled ? ollama.model : 'analitico-local',
    };
  }

  const analyticalSummary = buildAnalyticalSummary(rows);
  let answer = `${title} (${sourceLabel}): encontrados ${rows.length} registro(s).${analyticalSummary ? `\n\nResumo Consolidado:\n${analyticalSummary}` : ''}`;

  if (ollama.online && ollama.modelInstalled) {
    try {
      const recentHistory = (Array.isArray(history) ? history : [])
        .slice(-4)
        .map((m) => `${m.role === 'user' ? 'Contador' : 'Assistente'}: ${String(m.text || '').slice(0, 350)}`)
        .join('\n');
      const sample = JSON.stringify(rows.slice(0, 60));
      const analysisPrompt = `Você é um auditor fiscal e contábil brasileiro sênior conversando em Português do Brasil com o contador no sistema FiscoTotal (${sourceLabel}).
${recentHistory ? `Histórico recente da conversa:\n${recentHistory}\n` : ''}
Pergunta atual do contador: "${question}"

Resumo matemático exato já calculado sobre TODAS as ${rows.length} linhas filtradas (considerando EXCLUSIVAMENTE os itens que batem com o filtro, sem misturar outros materiais comprados/vendidos na mesma Nota Fiscal):
${analyticalSummary}

Amostra detalhada dos itens filtrados (até 60 linhas):
${sample}

Instruções obrigatórias:
1. Responda sempre em Português do Brasil claro e objetivo, formatando todos os valores monetários em Real Brasileiro (R$ 1.234,56) e quantidades no padrão brasileiro (1.234,56).
2. Apresente primeiro o resumo executivo exato (quantidade total comprada/vendida do item, valor total exclusivo desses itens em R$, preço/custo médio e números das Notas Fiscais envolvidas) usando os totais verificados acima.
3. Em seguida destaque as notas/fornecedores relevantes sem inventar nenhum número.`;
      answer = await callOllamaGenerate(analysisPrompt);
      return {
        answer,
        sql: sqlUsed,
        columns,
        rows,
        engine: ollama.provider || 'ollama',
        provider: ollama.provider,
        model: ollama.model,
      };
    } catch (llmErr) {
      answer += `\n\n[Aviso IA (${ollama.model || ollama.provider}): ${llmErr.message}]`;
    }
  }

  return {
    answer,
    sql: sqlUsed,
    columns,
    rows,
    engine: 'local_analytical',
    provider: ollama.provider,
    model: 'analitico-local',
  };
}

module.exports = {
  validateSafeSelectSql,
  applyQuestionFilters,
  extractSearchKeywords,
  extractYearFilter,
  buildAnalyticalSummary,
  normalizeGoogleModelName,
  getAiSettings,
  saveAiSettings,
  getOllamaStatus,
  pullOllamaModel,
  deleteOllamaModel,
  askAccountingAssistant,
};
