'use strict';

const { query } = require('../db/pool');

function buildFilters({ companyIds, from, to }) {
  const params = [companyIds];
  let dateClause = '';
  if (from) {
    params.push(new Date(from));
    dateClause += ` AND i.issued_at >= $${params.length}`;
  }
  if (to) {
    const end = new Date(to);
    end.setHours(23, 59, 59, 999);
    params.push(end);
    dateClause += ` AND i.issued_at <= $${params.length}`;
  }
  return { params, dateClause };
}

async function getReports({ companyIds, from, to, limit = 25 }) {
  if (!companyIds || companyIds.length === 0) {
    return {
      summary: { total_invoices: 0, total_value: 0, divergence_invoices: 0, adjusted_invoices: 0 },
      ncmRanking: [],
      barcodeRanking: [],
      valueRanking: [],
      valueBrackets: [],
      supplierRanking: [],
      fiscalAuditReport: [],
    };
  }

  const { params, dateClause } = buildFilters({ companyIds, from, to });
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
       COUNT(*) FILTER (WHERE it.fiscal_adjusted)::int AS adjusted_items
     FROM invoice_items it
     JOIN invoices i ON i.id = it.invoice_id
     WHERE i.company_id = ANY($1::int[]) ${dateClause}
     GROUP BY COALESCE(NULLIF(it.ncm, ''), 'SEM NCM')
     ORDER BY total_value DESC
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

  return {
    summary: summaryRes.rows[0],
    ncmRanking: ncmRes.rows,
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
