'use strict';

const { query } = require('../db/pool');

const ST_CSTS_SQL = `('10','010','30','030','60','060','70','070','201','202','203','500')`;

function buildFilters({ companyIds, from, to, operationType, docCategory, ncm, cClassTrib, stFilter }) {
  const params = [companyIds];
  let invClause = '';
  let itemClause = '';

  if (from) {
    params.push(new Date(from));
    const idx = params.length;
    invClause += ` AND i.issued_at >= $${idx}`;
  }
  if (to) {
    const end = new Date(to);
    end.setHours(23, 59, 59, 999);
    params.push(end);
    const idx = params.length;
    invClause += ` AND i.issued_at <= $${idx}`;
  }
  if (operationType && (operationType === 'entrada' || operationType === 'saida')) {
    params.push(operationType);
    invClause += ` AND i.operation_type = $${params.length}`;
  }
  if (docCategory && (docCategory === 'fiscal' || docCategory === 'cupom')) {
    params.push(docCategory);
    invClause += ` AND COALESCE(i.doc_category, 'fiscal') = $${params.length}`;
  }
  if (ncm && String(ncm).trim()) {
    params.push(`${String(ncm).trim().replace(/\D/g, '')}%`);
    const idx = params.length;
    invClause += ` AND EXISTS (SELECT 1 FROM invoice_items it_n WHERE it_n.invoice_id = i.id AND it_n.ncm ILIKE $${idx})`;
    itemClause += ` AND it.ncm ILIKE $${idx}`;
  }
  if (cClassTrib && String(cClassTrib).trim()) {
    params.push(`${String(cClassTrib).trim()}%`);
    const idx = params.length;
    invClause += ` AND EXISTS (SELECT 1 FROM invoice_items it_c WHERE it_c.invoice_id = i.id AND COALESCE(it_c.c_class_trib, '') ILIKE $${idx})`;
    itemClause += ` AND COALESCE(it.c_class_trib, '') ILIKE $${idx}`;
  }
  if (stFilter === 'with_st') {
    invClause += ` AND EXISTS (SELECT 1 FROM invoice_items it_s WHERE it_s.invoice_id = i.id AND (it_s.icms_st_value > 0 OR it_s.cst_csosn IN ${ST_CSTS_SQL}))`;
    itemClause += ` AND (it.icms_st_value > 0 OR it.cst_csosn IN ${ST_CSTS_SQL})`;
  } else if (stFilter === 'without_st') {
    invClause += ` AND EXISTS (SELECT 1 FROM invoice_items it_s WHERE it_s.invoice_id = i.id AND it_s.icms_st_value = 0 AND COALESCE(it_s.cst_csosn, '') NOT IN ${ST_CSTS_SQL})`;
    itemClause += ` AND (it.icms_st_value = 0 AND COALESCE(it.cst_csosn, '') NOT IN ${ST_CSTS_SQL})`;
  } else if (stFilter === 'st_divergence') {
    invClause += ` AND i.divergences::text ILIKE '%st_audit%'`;
  }

  return { params, dateClause: invClause, itemClause };
}

async function getReports({ companyIds, from, to, operationType, docCategory, ncm, cClassTrib, stFilter, limit = 25 }) {
  if (!companyIds || companyIds.length === 0) {
    return {
      summary: { total_invoices: 0, total_value: 0, divergence_invoices: 0, adjusted_invoices: 0 },
      taxBalances: {
        compras: { invoice_count: 0, total_value: 0, icms: 0, icms_st: 0, ipi: 0, pis: 0, cofins: 0, ibs: 0, cbs: 0 },
        vendas: { invoice_count: 0, total_value: 0, icms: 0, icms_st: 0, ipi: 0, pis: 0, cofins: 0, ibs: 0, cbs: 0 },
        saldo: { icms: 0, icms_st: 0, ipi: 0, pis: 0, cofins: 0, ibs: 0, cbs: 0 },
      },
      docCategorySummary: [],
      ncmCrossReport: [],
      itemCrossReport: [],
      periodHistory: [],
      ncmRanking: [],
      classTribSummary: [],
      stAuditItems: [],
      barcodeRanking: [],
      valueRanking: [],
      valueBrackets: [],
      supplierRanking: [],
      fiscalAuditReport: [],
    };
  }

  const { params, dateClause, itemClause } = buildFilters({
    companyIds,
    from,
    to,
    operationType,
    docCategory,
    ncm,
    cClassTrib,
    stFilter,
  });
  const limitParamIdx = params.length + 1;

  const summaryRes = await query(
    `SELECT
       COUNT(*)::int AS total_invoices,
       COALESCE(SUM(i.total_value), 0)::numeric(14,2) AS total_value,
       COUNT(*) FILTER (WHERE i.status IN ('divergencia', 'em_analise'))::int AS divergence_invoices,
       COUNT(*) FILTER (WHERE i.status = 'pronta_entrada')::int AS ready_invoices,
       COUNT(*) FILTER (WHERE i.status = 'entrada_realizada')::int AS entered_invoices,
       COUNT(*) FILTER (WHERE i.resolved_at IS NOT NULL)::int AS resolved_invoices
     FROM invoices i
     WHERE i.company_id = ANY($1::int[]) ${dateClause}`,
    params
  );

  const ncmRes = await query(
    `SELECT
       COALESCE(NULLIF(it.ncm, ''), 'SEM NCM') AS ncm,
       COUNT(*)::int AS item_occurrences,
       COUNT(DISTINCT it.invoice_id)::int AS invoice_count,
       COALESCE(SUM(it.quantity), 0)::numeric(14,2) AS total_quantity,
       COALESCE(SUM(it.total_value), 0)::numeric(14,2) AS total_value,
       COALESCE(SUM(it.total_value) FILTER (WHERE i.operation_type = 'entrada'), 0)::numeric(14,2) AS purchase_value,
       COALESCE(SUM(it.total_value) FILTER (WHERE i.operation_type = 'saida'), 0)::numeric(14,2) AS sale_value,
       COALESCE(SUM(it.icms_value), 0)::numeric(14,2) AS icms_value,
       COALESCE(SUM(it.icms_st_value), 0)::numeric(14,2) AS icms_st_value,
       COALESCE(SUM(it.pis_value + it.cofins_value), 0)::numeric(14,2) AS pis_cofins_value,
       COALESCE(SUM(it.ibs_value), 0)::numeric(14,2) AS ibs_value,
       COALESCE(SUM(it.cbs_value), 0)::numeric(14,2) AS cbs_value,
       COUNT(*) FILTER (WHERE it.icms_st_value > 0 OR it.cst_csosn IN ${ST_CSTS_SQL})::int AS st_items_count,
       COUNT(*) FILTER (WHERE it.icms_st_value = 0 AND COALESCE(it.cst_csosn, '') NOT IN ${ST_CSTS_SQL})::int AS without_st_items_count,
       COUNT(*) FILTER (WHERE it.fiscal_adjusted)::int AS adjusted_items
     FROM invoice_items it
     JOIN invoices i ON i.id = it.invoice_id
     WHERE i.company_id = ANY($1::int[]) ${dateClause} ${itemClause}
     GROUP BY COALESCE(NULLIF(it.ncm, ''), 'SEM NCM')
     ORDER BY total_value DESC
     LIMIT $${limitParamIdx}`,
    [...params, limit]
  );

  const balancesRes = await query(
    `SELECT
       i.operation_type,
       COUNT(*)::int AS invoice_count,
       COALESCE(SUM(i.total_value), 0)::numeric(14,2) AS total_value,
       COALESCE(SUM(i.total_icms), 0)::numeric(14,2) AS icms,
       COALESCE(SUM(i.total_icms_st), 0)::numeric(14,2) AS icms_st,
       COALESCE(SUM(i.total_ipi), 0)::numeric(14,2) AS ipi,
       COALESCE(SUM(i.total_pis), 0)::numeric(14,2) AS pis,
       COALESCE(SUM(i.total_cofins), 0)::numeric(14,2) AS cofins,
       COALESCE(SUM(i.total_ibs), 0)::numeric(14,2) AS ibs,
       COALESCE(SUM(i.total_cbs), 0)::numeric(14,2) AS cbs
     FROM invoices i
     WHERE i.company_id = ANY($1::int[]) ${dateClause}
     GROUP BY i.operation_type`,
    params
  );

  const zeroBal = { invoice_count: 0, total_value: 0, icms: 0, icms_st: 0, ipi: 0, pis: 0, cofins: 0, ibs: 0, cbs: 0 };
  const compras = { ...zeroBal };
  const vendas = { ...zeroBal };
  for (const row of balancesRes.rows) {
    const target = row.operation_type === 'saida' ? vendas : compras;
    target.invoice_count = Number(row.invoice_count || 0);
    target.total_value = Number(row.total_value || 0);
    target.icms = Number(row.icms || 0);
    target.icms_st = Number(row.icms_st || 0);
    target.ipi = Number(row.ipi || 0);
    target.pis = Number(row.pis || 0);
    target.cofins = Number(row.cofins || 0);
    target.ibs = Number(row.ibs || 0);
    target.cbs = Number(row.cbs || 0);
  }
  const taxBalances = {
    compras,
    vendas,
    saldo: {
      icms: Number((compras.icms - vendas.icms).toFixed(2)),
      icms_st: Number((compras.icms_st - vendas.icms_st).toFixed(2)),
      ipi: Number((compras.ipi - vendas.ipi).toFixed(2)),
      pis: Number((compras.pis - vendas.pis).toFixed(2)),
      cofins: Number((compras.cofins - vendas.cofins).toFixed(2)),
      ibs: Number((compras.ibs - vendas.ibs).toFixed(2)),
      cbs: Number((compras.cbs - vendas.cbs).toFixed(2)),
    },
  };

  const classTribRes = await query(
    `SELECT
       COALESCE(NULLIF(it.c_class_trib, ''), 'SEM CLASSTRIB') AS c_class_trib,
       COALESCE(NULLIF(it.ibscbs_cst, ''), '-') AS ibscbs_cst,
       COUNT(*)::int AS item_occurrences,
       COUNT(DISTINCT it.invoice_id)::int AS invoice_count,
       COALESCE(SUM(it.total_value), 0)::numeric(14,2) AS total_value,
       COALESCE(SUM(it.total_value) FILTER (WHERE i.operation_type = 'entrada'), 0)::numeric(14,2) AS purchase_value,
       COALESCE(SUM(it.total_value) FILTER (WHERE i.operation_type = 'saida'), 0)::numeric(14,2) AS sale_value,
       COALESCE(SUM(it.ibs_value), 0)::numeric(14,2) AS ibs_value,
       COALESCE(SUM(it.cbs_value), 0)::numeric(14,2) AS cbs_value
     FROM invoice_items it
     JOIN invoices i ON i.id = it.invoice_id
     WHERE i.company_id = ANY($1::int[]) ${dateClause} ${itemClause}
     GROUP BY COALESCE(NULLIF(it.c_class_trib, ''), 'SEM CLASSTRIB'), COALESCE(NULLIF(it.ibscbs_cst, ''), '-')
     ORDER BY total_value DESC
     LIMIT $${limitParamIdx}`,
    [...params, limit]
  );

  const stAuditRes = await query(
    `SELECT
       i.id AS invoice_id,
       i.nfe_number,
       i.issued_at,
       i.operation_type,
       c.razao_social AS company_name,
       i.supplier_name,
       it.item_number,
       it.description,
       it.ncm,
       it.cfop,
       it.cst_csosn,
       it.c_class_trib,
       it.total_value,
       it.icms_st_value,
       it.ibs_value,
       it.cbs_value,
       cat.st_purchase_expected,
       cat.st_sale_expected,
       CASE
         WHEN (it.icms_st_value > 0 OR it.cst_csosn IN ${ST_CSTS_SQL}) THEN 'COM_ST'
         WHEN i.operation_type = 'entrada' AND COALESCE(cat.st_purchase_expected, FALSE) = TRUE THEN 'COMPRA_SEM_ST_DEVIDO'
         WHEN i.operation_type = 'saida' AND COALESCE(cat.st_sale_expected, FALSE) = TRUE THEN 'VENDA_SEM_ST_DEVIDO'
         ELSE 'SEM_ST'
       END AS st_audit_status
     FROM invoice_items it
     JOIN invoices i ON i.id = it.invoice_id
     JOIN companies c ON c.id = i.company_id
     LEFT JOIN company_ncm_catalog cat
       ON cat.company_id = i.company_id
      AND cat.active = TRUE
      AND it.ncm LIKE (cat.ncm || '%')
     WHERE i.company_id = ANY($1::int[]) ${dateClause} ${itemClause}
     ORDER BY
       CASE
         WHEN i.operation_type = 'entrada' AND COALESCE(cat.st_purchase_expected, FALSE) = TRUE AND it.icms_st_value = 0 AND COALESCE(it.cst_csosn, '') NOT IN ${ST_CSTS_SQL} THEN 0
         WHEN i.operation_type = 'saida' AND COALESCE(cat.st_sale_expected, FALSE) = TRUE AND it.icms_st_value = 0 AND COALESCE(it.cst_csosn, '') NOT IN ${ST_CSTS_SQL} THEN 1
         ELSE 2
       END ASC,
       i.issued_at DESC,
       it.item_number ASC
     LIMIT $${limitParamIdx}`,
    [...params, limit]
  );

  const barcodeRes = await query(
    `SELECT
       COALESCE(NULLIF(it.ean_gtin, ''), 'SEM GTIN') AS ean_gtin,
       MAX(it.description) AS sample_description,
       MAX(it.ncm) AS ncm,
       COUNT(*)::int AS item_occurrences,
       COUNT(DISTINCT it.invoice_id)::int AS invoice_count,
       COALESCE(SUM(it.quantity), 0)::numeric(14,2) AS total_quantity,
       COALESCE(SUM(it.total_value), 0)::numeric(14,2) AS total_value
     FROM invoice_items it
     JOIN invoices i ON i.id = it.invoice_id
     WHERE i.company_id = ANY($1::int[]) ${dateClause}
     GROUP BY COALESCE(NULLIF(it.ean_gtin, ''), 'SEM GTIN')
     ORDER BY total_value DESC, total_quantity DESC
     LIMIT $${limitParamIdx}`,
    [...params, limit]
  );

  const valueRes = await query(
    `SELECT
       i.id, i.nfe_number, i.series, i.access_key, i.issued_at, i.status,
       i.supplier_cnpj, i.supplier_name, i.total_value, i.divergence_count,
       c.razao_social AS company_name, c.cnpj AS company_cnpj
     FROM invoices i
     JOIN companies c ON c.id = i.company_id
     WHERE i.company_id = ANY($1::int[]) ${dateClause}
     ORDER BY i.total_value DESC
     LIMIT $${limitParamIdx}`,
    [...params, limit]
  );

  const bracketsRes = await query(
    `SELECT
       CASE
         WHEN i.total_value <= 2000 THEN 'Até R$ 2.000'
         WHEN i.total_value <= 10000 THEN 'R$ 2.000,01 a R$ 10.000'
         WHEN i.total_value <= 50000 THEN 'R$ 10.000,01 a R$ 50.000'
         ELSE 'Acima de R$ 50.000'
       END AS bracket,
       COUNT(*)::int AS invoice_count,
       COALESCE(SUM(i.total_value), 0)::numeric(14,2) AS total_value
     FROM invoices i
     WHERE i.company_id = ANY($1::int[]) ${dateClause}
     GROUP BY 1
     ORDER BY total_value DESC`,
    params
  );

  const supplierRes = await query(
    `SELECT
       i.supplier_cnpj,
       MAX(i.supplier_name) AS supplier_name,
       MAX(i.supplier_uf) AS supplier_uf,
       COUNT(*)::int AS invoice_count,
       COUNT(*) FILTER (WHERE i.divergence_count > 0)::int AS invoices_with_divergence,
       COALESCE(SUM(i.total_value), 0)::numeric(14,2) AS total_value,
       COALESCE(AVG(i.total_value), 0)::numeric(14,2) AS avg_ticket
     FROM invoices i
     WHERE i.company_id = ANY($1::int[]) ${dateClause}
     GROUP BY i.supplier_cnpj
     ORDER BY total_value DESC
     LIMIT $${limitParamIdx}`,
    [...params, limit]
  );

  const auditRes = await query(
    `SELECT
       i.id AS invoice_id,
       i.nfe_number,
       i.access_key,
       i.issued_at,
       i.received_at,
       i.status,
       i.supplier_name,
       i.supplier_cnpj,
       i.total_value,
       i.divergence_count,
       i.fiscal_notes,
       i.resolved_at,
       c.razao_social AS company_name,
       u_res.name AS resolved_by_name,
       (
         SELECT json_agg(json_build_object(
           'id', h.id,
           'action', h.action,
           'actor_name', h.actor_name,
           'actor_role', h.actor_role,
           'from_status', h.from_status,
           'to_status', h.to_status,
           'changes_diff', h.changes_diff,
           'notes', h.notes,
           'created_at', h.created_at
         ) ORDER BY h.created_at ASC)
         FROM invoice_history h
         WHERE h.invoice_id = i.id
       ) AS history,
       (
         SELECT json_agg(json_build_object(
           'item_number', it.item_number,
           'description', it.description,
           'original_ncm', it.original_ncm,
           'current_ncm', it.ncm,
           'original_cfop', it.original_cfop,
           'current_cfop', it.cfop,
           'original_cst_csosn', it.original_cst_csosn,
           'current_cst_csosn', it.cst_csosn,
           'original_ean_gtin', it.original_ean_gtin,
           'current_ean_gtin', it.ean_gtin,
           'fiscal_adjusted', it.fiscal_adjusted,
           'adjustment_reason', it.adjustment_reason
         ) ORDER BY it.item_number ASC)
         FROM invoice_items it
         WHERE it.invoice_id = i.id AND it.fiscal_adjusted = TRUE
       ) AS adjusted_items
     FROM invoices i
     JOIN companies c ON c.id = i.company_id
     LEFT JOIN users u_res ON u_res.id = i.resolved_by
     WHERE i.company_id = ANY($1::int[]) ${dateClause}
       AND (i.divergence_count > 0 OR i.resolved_at IS NOT NULL OR EXISTS (
         SELECT 1 FROM invoice_items it2 WHERE it2.invoice_id = i.id AND it2.fiscal_adjusted = TRUE
       ))
     ORDER BY i.received_at DESC
     LIMIT $${limitParamIdx}`,
    [...params, limit]
  );

  const docCategoryRes = await query(
    `SELECT
       i.operation_type,
       COALESCE(i.doc_category, 'fiscal') AS doc_category,
       CASE
         WHEN i.operation_type = 'entrada' AND COALESCE(i.doc_category, 'fiscal') = 'cupom' THEN 'Compra Cupom'
         WHEN i.operation_type = 'entrada' THEN 'Compra Fiscal'
         WHEN i.operation_type = 'saida' AND COALESCE(i.doc_category, 'fiscal') = 'cupom' THEN 'Venda Cupom'
         ELSE 'Venda Fiscal'
       END AS label,
       COUNT(*)::int AS doc_count,
       COALESCE(SUM(i.total_value), 0)::numeric(14,2) AS total_value,
       COALESCE(SUM(i.total_icms), 0)::numeric(14,2) AS total_icms,
       COALESCE(SUM(i.total_icms_st), 0)::numeric(14,2) AS total_icms_st,
       COALESCE(SUM(i.total_pis + i.total_cofins), 0)::numeric(14,2) AS total_pis_cofins,
       COALESCE(SUM(i.total_ibs), 0)::numeric(14,2) AS total_ibs,
       COALESCE(SUM(i.total_cbs), 0)::numeric(14,2) AS total_cbs
     FROM invoices i
     WHERE i.company_id = ANY($1::int[]) ${dateClause}
     GROUP BY i.operation_type, COALESCE(i.doc_category, 'fiscal')
     ORDER BY i.operation_type ASC, doc_category ASC`,
    params
  );

  const ncmCrossRes = await query(
    `SELECT
       LEFT(COALESCE(NULLIF(it.ncm, ''), '0000'), 4) AS ncm_group,
       COALESCE(NULLIF(it.ncm, ''), 'SEM NCM') AS ncm,
       COALESCE(SUM(it.quantity) FILTER (WHERE i.operation_type = 'entrada'), 0)::numeric(14,2) AS qtd_comprada,
       COALESCE(SUM(it.total_value) FILTER (WHERE i.operation_type = 'entrada'), 0)::numeric(14,2) AS valor_compras,
       COALESCE(SUM(it.quantity) FILTER (WHERE i.operation_type = 'saida'), 0)::numeric(14,2) AS qtd_vendida,
       COALESCE(SUM(it.total_value) FILTER (WHERE i.operation_type = 'saida'), 0)::numeric(14,2) AS valor_vendas,
       (COALESCE(SUM(it.total_value) FILTER (WHERE i.operation_type = 'saida'), 0) - COALESCE(SUM(it.total_value) FILTER (WHERE i.operation_type = 'entrada'), 0))::numeric(14,2) AS saldo_valor,
       COALESCE(SUM(it.icms_value) FILTER (WHERE i.operation_type = 'entrada'), 0)::numeric(14,2) AS icms_compra,
       COALESCE(SUM(it.icms_value) FILTER (WHERE i.operation_type = 'saida'), 0)::numeric(14,2) AS icms_venda,
       COALESCE(SUM(it.icms_st_value) FILTER (WHERE i.operation_type = 'entrada'), 0)::numeric(14,2) AS icms_st_compra,
       COALESCE(SUM(it.icms_st_value) FILTER (WHERE i.operation_type = 'saida'), 0)::numeric(14,2) AS icms_st_venda,
       COALESCE(SUM(it.ibs_value), 0)::numeric(14,2) AS total_ibs,
       COALESCE(SUM(it.cbs_value), 0)::numeric(14,2) AS total_cbs
     FROM invoice_items it
     JOIN invoices i ON i.id = it.invoice_id
     WHERE i.company_id = ANY($1::int[]) ${dateClause} ${itemClause}
     GROUP BY LEFT(COALESCE(NULLIF(it.ncm, ''), '0000'), 4), COALESCE(NULLIF(it.ncm, ''), 'SEM NCM')
     ORDER BY (COALESCE(SUM(it.total_value), 0)) DESC
     LIMIT $${limitParamIdx}`,
    [...params, limit]
  );

  const itemCrossRes = await query(
    `SELECT
       COALESCE(NULLIF(MAX(it.product_code), ''), '-') AS product_code,
       it.description,
       COALESCE(NULLIF(MAX(it.ncm), ''), 'SEM NCM') AS ncm,
       COALESCE(MAX(ep.stock_qty), 0)::numeric(14,2) AS estoque_atual,
       COALESCE(SUM(it.quantity) FILTER (WHERE i.operation_type = 'entrada'), 0)::numeric(14,2) AS qtd_comprada,
       COALESCE(SUM(it.total_value) FILTER (WHERE i.operation_type = 'entrada'), 0)::numeric(14,2) AS valor_compras,
       COALESCE(SUM(it.quantity) FILTER (WHERE i.operation_type = 'saida'), 0)::numeric(14,2) AS qtd_vendida,
       COALESCE(SUM(it.total_value) FILTER (WHERE i.operation_type = 'saida'), 0)::numeric(14,2) AS valor_vendas,
       (COALESCE(SUM(it.quantity) FILTER (WHERE i.operation_type = 'entrada'), 0) - COALESCE(SUM(it.quantity) FILTER (WHERE i.operation_type = 'saida'), 0))::numeric(14,2) AS saldo_qtd,
       COALESCE(SUM(it.icms_st_value), 0)::numeric(14,2) AS total_icms_st
     FROM invoice_items it
     JOIN invoices i ON i.id = it.invoice_id
     LEFT JOIN company_erp_products ep
       ON ep.company_id = i.company_id
      AND (ep.erp_code = it.product_code OR LOWER(ep.description) = LOWER(it.description))
     WHERE i.company_id = ANY($1::int[]) ${dateClause} ${itemClause}
     GROUP BY it.description
     ORDER BY (COALESCE(SUM(it.total_value), 0)) DESC
     LIMIT $${limitParamIdx}`,
    [...params, limit]
  );

  const periodHistoryRes = await query(
    `SELECT
       TO_CHAR(i.issued_at, 'YYYY-MM') AS period,
       COALESCE(SUM(i.total_value) FILTER (WHERE i.operation_type = 'entrada' AND COALESCE(i.doc_category, 'fiscal') = 'fiscal'), 0)::numeric(14,2) AS compra_fiscal,
       COALESCE(SUM(i.total_value) FILTER (WHERE i.operation_type = 'entrada' AND COALESCE(i.doc_category, 'fiscal') = 'cupom'), 0)::numeric(14,2) AS compra_cupom,
       COALESCE(SUM(i.total_value) FILTER (WHERE i.operation_type = 'saida' AND COALESCE(i.doc_category, 'fiscal') = 'fiscal'), 0)::numeric(14,2) AS venda_fiscal,
       COALESCE(SUM(i.total_value) FILTER (WHERE i.operation_type = 'saida' AND COALESCE(i.doc_category, 'fiscal') = 'cupom'), 0)::numeric(14,2) AS venda_cupom,
       COALESCE(SUM(i.total_value) FILTER (WHERE i.operation_type = 'entrada'), 0)::numeric(14,2) AS total_compras,
       COALESCE(SUM(i.total_value) FILTER (WHERE i.operation_type = 'saida'), 0)::numeric(14,2) AS total_vendas,
       COUNT(*)::int AS total_docs
     FROM invoices i
     WHERE i.company_id = ANY($1::int[]) ${dateClause}
     GROUP BY TO_CHAR(i.issued_at, 'YYYY-MM')
     ORDER BY period DESC
     LIMIT 72`,
    params
  );

  return {
    summary: summaryRes.rows[0],
    taxBalances,
    docCategorySummary: docCategoryRes.rows,
    ncmCrossReport: ncmCrossRes.rows,
    itemCrossReport: itemCrossRes.rows,
    periodHistory: periodHistoryRes.rows,
    ncmRanking: ncmRes.rows,
    classTribSummary: classTribRes.rows,
    stAuditItems: stAuditRes.rows,
    barcodeRanking: barcodeRes.rows,
    valueRanking: valueRes.rows,
    valueBrackets: bracketsRes.rows,
    supplierRanking: supplierRes.rows,
    fiscalAuditReport: auditRes.rows,
  };
}

module.exports = {
  getReports,
};
