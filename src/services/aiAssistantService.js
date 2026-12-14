'use strict';

const config = require('../config');
const { query } = require('../db/pool');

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
  try {
    const res = await fetch(`${config.ollamaUrl.replace(/\/+$/, '')}/api/tags`, {
      signal: AbortSignal.timeout(2500),
    });
    if (!res.ok) return { online: false, model: config.ollamaModel, modelInstalled: false, installedModels: [] };
    const data = await res.json();
    const models = (data.models || []).map((m) => m.name);
    const baseModel = config.ollamaModel.split(':')[0];
    const modelInstalled = models.some((m) => m === config.ollamaModel || m.startsWith(`${baseModel}:`));
    return {
      online: true,
      model: config.ollamaModel,
      modelInstalled,
      installedModels: models,
    };
  } catch {
    return { online: false, model: config.ollamaModel, modelInstalled: false, installedModels: [] };
  }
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
  const res = await fetch(`${config.ollamaUrl.replace(/\/+$/, '')}/api/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: config.ollamaModel,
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

  // 5. Products / Sales by product (searches both invoice_items AND company_erp_products)
  if (/\b(produto|produtos|vendid|venda|vendas|item|itens)\b/i.test(lower)) {
    const quoted = q.match(/["']([^"']+)["']/);
    let term = quoted ? quoted[1].trim() : '';
    if (!term) {
      const words = lower
        .replace(/[?!.,;:]/g, ' ')
        .split(/\s+/)
        .filter(
          (w) =>
            w.length >= 3 &&
            ![
              'quais', 'qual', 'que', 'sao', 'são', 'produto', 'produtos', 'item', 'itens',
              'venda', 'vendas', 'vendido', 'vendidos', 'compra', 'compras', 'comprado',
              'comprados', 'com', 'sem', 'por', 'para', 'dos', 'das', 'nos', 'nas', 'mais',
              'menos', 'mostre', 'liste', 'listar', 'buscar', 'todos', 'todas', 'tem',
            ].includes(w)
        );
      if (words.length > 0) term = words[words.length - 1];
    }

    const norm = (col) => `translate(lower(${col}), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc')`;
    const normTerm = term
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');

    if (term) {
      const sql = `
        SELECT
          'NF-e' AS origem,
          it.description AS produto,
          it.ncm,
          it.cst_csosn,
          i.operation_type AS operacao,
          COALESCE(SUM(it.quantity), 0)::numeric(14,2) AS quantidade,
          COALESCE(SUM(it.total_value), 0)::numeric(14,2) AS valor_total,
          COALESCE(SUM(it.icms_st_value), 0)::numeric(14,2) AS icms_st
        FROM invoice_items it
        JOIN invoices i ON i.id = it.invoice_id
        WHERE i.company_id = ANY($1::int[]) AND ${norm('it.description')} LIKE $2
        GROUP BY it.description, it.ncm, it.cst_csosn, i.operation_type
        UNION ALL
        SELECT
          'Cadastro ERP' AS origem,
          p.description AS produto,
          p.ncm,
          p.cst_csosn,
          'catalogo' AS operacao,
          1::numeric(14,2) AS quantidade,
          COALESCE(p.sale_price, 0)::numeric(14,2) AS valor_total,
          0::numeric(14,2) AS icms_st
        FROM company_erp_products p
        WHERE p.company_id = ANY($1::int[]) AND ${norm('p.description')} LIKE $2
        ORDER BY valor_total DESC
        LIMIT 100`;
      const r = await query(sql, [companyIds, `%${normTerm}%`]);
      return {
        matched: true,
        title: `Produtos encontrados para "${term}" (NF-es + Cadastro ERP)`,
        sql: sql.trim(),
        rows: r.rows,
      };
    }

    const sql = `
      SELECT
        it.description AS produto,
        it.ncm,
        it.cst_csosn,
        COALESCE(SUM(it.quantity) FILTER (WHERE i.operation_type = 'entrada'), 0)::numeric(14,2) AS qtd_comprada,
        COALESCE(SUM(it.quantity) FILTER (WHERE i.operation_type = 'saida'), 0)::numeric(14,2) AS qtd_vendida,
        COALESCE(SUM(it.total_value) FILTER (WHERE i.operation_type = 'entrada'), 0)::numeric(14,2) AS valor_compras,
        COALESCE(SUM(it.total_value) FILTER (WHERE i.operation_type = 'saida'), 0)::numeric(14,2) AS valor_vendas,
        COALESCE(SUM(it.icms_st_value), 0)::numeric(14,2) AS icms_st
      FROM invoice_items it
      JOIN invoices i ON i.id = it.invoice_id
      WHERE i.company_id = ANY($1::int[])
      GROUP BY it.description, it.ncm, it.cst_csosn
      ORDER BY valor_vendas DESC, valor_compras DESC
      LIMIT 50`;
    const r = await query(sql, [companyIds]);
    return {
      matched: true,
      title: 'Top Produtos (Compras x Vendas)',
      sql: sql.trim(),
      rows: r.rows,
    };
  }

  return { matched: false };
}

async function generateSqlWithOllama(question) {
  const schemaPrompt = `Você é um especialista em PostgreSQL e contabilidade fiscal brasileira.
Gere APENAS uma consulta SQL SELECT (sem explicações) para responder à pergunta do contador.
Tabelas disponíveis:
- invoices i (id, company_id, nfe_number, issued_at, operation_type ['entrada'|'saida'], supplier_name, total_value, total_icms, total_icms_st, total_ipi, total_pis, total_cofins, total_ibs, total_cbs, status)
- invoice_items it (invoice_id, company_id, description, ncm, cfop, cst_csosn, c_class_trib, quantity, total_value, icms_value, icms_st_value, pis_value, cofins_value, ibs_value, cbs_value)
- company_erp_products p (company_id, erp_code, ean_gtin, description, ncm, cest, cst_csosn, c_class_trib, sale_price)
- company_ncm_catalog c (company_id, ncm, cest, c_class_trib, st_purchase_expected, st_sale_expected, ibs_rate, cbs_rate)

Regras obrigatórias:
1. Sempre filtre por company_id = ANY($1::int[]) (ex: WHERE i.company_id = ANY($1::int[])).
2. Use LIMIT 100 no máximo.
3. Retorne SOMENTE o SQL dentro de \`\`\`sql ... \`\`\`.

Pergunta: ${question}`;

  const raw = await callOllamaGenerate(schemaPrompt);
  return validateSafeSelectSql(raw);
}

async function askAccountingAssistant({ question, companyIds }) {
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
  let det = await runDeterministicQuery(question, companyIds);
  let sqlUsed = det.matched ? det.sql : null;
  let rows = det.matched ? det.rows : [];
  let title = det.matched ? det.title : 'Consulta Contábil';

  if (!det.matched) {
    if (ollama.online && ollama.modelInstalled) {
      try {
        sqlUsed = await generateSqlWithOllama(question);
        const r = await query(sqlUsed, [companyIds]);
        rows = r.rows;
      } catch (err) {
        return {
          answer: `Não consegui executar a consulta automática para essa pergunta (${err.message}). Tente perguntar citando um NCM, "saldos", "produtos" ou "sem ST".`,
          sql: sqlUsed,
          columns: [],
          rows: [],
          engine: 'ollama',
          model: ollama.model,
        };
      }
    } else {
      return {
        answer:
          'No modo analítico local (sem modelo Ollama baixado), posso responder perguntas sobre **NCM específico** (ex.: "comparativo compra e venda NCM 22021000"), **Produtos**, **Saldos Tributários** ou **Notas sem ST**. Para perguntas abertas com IA, baixe o modelo offline clicando em "Baixar Modelo Ollama" acima.',
        sql: null,
        columns: [],
        rows: [],
        engine: 'local_analytical',
      };
    }
  }

  const columns = rows.length > 0 ? Object.keys(rows[0]) : [];
  let answer = `${title}: encontrados ${rows.length} registro(s).`;

  if (ollama.online && ollama.modelInstalled) {
    try {
      const sample = JSON.stringify(rows.slice(0, 30));
      const analysisPrompt = `Você é um auditor fiscal/contábil brasileiro analisando dados reais do sistema FiscoTotal.
Pergunta do contador: "${question}"
Dados exatos retornados do PostgreSQL (${rows.length} linhas):
${sample}

Escreva um resumo objetivo em português destacando totais, comparativos de compras vs vendas, e eventuais pontos de atenção fiscal (ST, NCM, IBS/CBS). Não invente números que não estejam nos dados.`;
      answer = await callOllamaGenerate(analysisPrompt);
      return { answer, sql: sqlUsed, columns, rows, engine: 'ollama', model: ollama.model };
    } catch {
      // fallback to deterministic summary
    }
  }

  return { answer, sql: sqlUsed, columns, rows, engine: 'local_analytical', model: ollama.model };
}

module.exports = {
  validateSafeSelectSql,
  getOllamaStatus,
  pullOllamaModel,
  askAccountingAssistant,
};
