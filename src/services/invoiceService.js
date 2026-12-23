'use strict';

const https = require('https');
const http = require('http');
const { URL } = require('url');
const { query, withTransaction } = require('../db/pool');
const { evaluateBusinessRules } = require('./ruleEngine');
const { cleanDigits } = require('../utils/crypto');
const { parseNFeXml } = require('../utils/xmlParser');
const { generateDanfePdf } = require('../utils/pdfGenerator');
const { extractTextFromPdfBuffer } = require('./legalKnowledgeService');

function stripLeadingZeros(val) {
  const s = String(val ?? '').trim();
  if (!s) return '';
  return s.replace(/^0+/, '') || '0';
}

function normalizeCstForCompare(val) {
  const d = cleanDigits(val);
  if (!d) return '';
  // 3-digit CSOSN codes (101, 102, 103, 201, 202, 203, 300, 400, 500, 900) stay 3 digits;
  // 3-digit CSF with origin prefix + 2-digit ICMS CST (e.g. 000->00, 020->20, 060->60, 100->00, 200->00) normalizes to last 2 digits
  const csosnSet = new Set(['101', '102', '103', '201', '202', '203', '300', '400', '500', '900']);
  if (d.length === 3 && !csosnSet.has(d)) {
    return d.slice(1);
  }
  return d;
}

function hasValidNfeMod11(key44) {
  if (!/^\d{44}$/.test(key44)) return false;
  let weight = 2;
  let sum = 0;
  for (let i = 42; i >= 0; i -= 1) {
    sum += Number(key44[i]) * weight;
    weight = weight === 9 ? 2 : weight + 1;
  }
  const rem = sum % 11;
  const dv = rem === 0 || rem === 1 ? 0 : 11 - rem;
  return dv === Number(key44[43]);
}

function extractAccessKeyFromText(text) {
  const s = String(text || '');
  if (!s) return '';

  const candidates = [];
  const directMatches = s.match(/\d{44}/g) || [];
  candidates.push(...directMatches);

  const groupedRe = /(?:\d{4}[\s.\-/]+){10}\d{4}/g;
  let m;
  while ((m = groupedRe.exec(s)) !== null) {
    const digits = cleanDigits(m[0]);
    if (digits.length === 44) candidates.push(digits);
  }

  for (const c of candidates) {
    const mod = c.slice(20, 22);
    if ((mod === '55' || mod === '65') && hasValidNfeMod11(c)) return c;
  }
  for (const c of candidates) {
    if (hasValidNfeMod11(c)) return c;
  }
  for (const c of candidates) {
    const mod = c.slice(20, 22);
    if (mod === '55' || mod === '65') return c;
  }
  return '';
}

function extractAccessKeyFromPdfBuffer(pdfBuffer, fileName = '') {
  const fromName = extractAccessKeyFromText(fileName);
  if (fromName) return fromName;
  if (!Buffer.isBuffer(pdfBuffer) || pdfBuffer.length < 16) return '';

  try {
    const extracted = extractTextFromPdfBuffer(pdfBuffer);
    const fromExtracted = extractAccessKeyFromText(extracted);
    if (fromExtracted) return fromExtracted;
  } catch {
    // fallback to raw latin1 scan
  }

  return extractAccessKeyFromText(pdfBuffer.toString('latin1'));
}

function compareSaleSqlWithXml(sqlSnapshot, parsedXml) {
  if (!sqlSnapshot || !parsedXml) {
    return {
      status: sqlSnapshot ? 'pending_xml' : 'pending_sql',
      checked_at: new Date().toISOString(),
      difference_count: 0,
      differences: [],
      summary: sqlSnapshot
        ? 'Aguardando importação do XML gerado pelo ERP para conferência.'
        : 'Aguardando sincronização SQL do ERP para conferência.',
    };
  }

  const differences = [];
  const pushDiff = (scope, itemNumber, field, label, sqlVal, xmlVal) => {
    differences.push({
      scope,
      item_number: itemNumber,
      field,
      label,
      sql_value: sqlVal,
      xml_value: xmlVal,
      message: itemNumber
        ? `Item ${itemNumber} (${label}): SQL="${sqlVal}" × XML="${xmlVal}"`
        : `${label}: SQL="${sqlVal}" × XML="${xmlVal}"`,
    });
  };

  const checkNum = (scope, itemNumber, field, label, sqlVal, xmlVal, tol = 0.02) => {
    const a = Number(sqlVal || 0);
    const b = Number(xmlVal || 0);
    if (Math.abs(a - b) > tol) {
      pushDiff(scope, itemNumber, field, label, a.toFixed(2), b.toFixed(2));
    }
  };

  const sqlKey = cleanDigits(sqlSnapshot.access_key);
  const xmlKey = cleanDigits(parsedXml.access_key);
  if (sqlKey && xmlKey && sqlKey !== xmlKey) {
    pushDiff('header', null, 'access_key', 'Chave de Acesso', sqlKey, xmlKey);
  }

  const sqlNum = stripLeadingZeros(sqlSnapshot.nfe_number);
  const xmlNum = stripLeadingZeros(parsedXml.nfe_number);
  if (sqlNum && xmlNum && sqlNum !== xmlNum) {
    pushDiff('header', null, 'nfe_number', 'Número da NF-e', sqlSnapshot.nfe_number, parsedXml.nfe_number);
  }

  const sqlSerie = stripLeadingZeros(sqlSnapshot.series);
  const xmlSerie = stripLeadingZeros(parsedXml.series);
  if (sqlSerie && xmlSerie && sqlSerie !== xmlSerie) {
    pushDiff('header', null, 'series', 'Série', sqlSnapshot.series, parsedXml.series);
  }

  const sqlDest = cleanDigits(sqlSnapshot.dest_cnpj);
  const xmlDest = cleanDigits(parsedXml.dest_cnpj);
  if (sqlDest && xmlDest && sqlDest !== '00000000000000' && sqlDest !== xmlDest) {
    pushDiff('header', null, 'dest_cnpj', 'CPF/CNPJ Cliente', sqlDest, xmlDest);
  }

  const st = sqlSnapshot.totals || {};
  const xt = parsedXml.totals || {};
  const sqlItems = Array.isArray(sqlSnapshot.items) ? sqlSnapshot.items : [];
  const xmlItems = Array.isArray(parsedXml.items) ? parsedXml.items : [];
  const simplesCsosnSet = new Set(['101', '102', '103', '201', '202', '203', '300', '400', '500', '900']);
  const isSimplesNoIcmsHighlight =
    Number(xt.total_icms || 0) === 0 &&
    xmlItems.length > 0 &&
    xmlItems.every((xIt) => {
      const xCst = normalizeCstForCompare(xIt.cst_csosn);
      return Number(xIt.icms_value || 0) === 0 && simplesCsosnSet.has(xCst);
    });

  checkNum('header', null, 'total_products', 'Total Produtos (vProd)', st.total_products, xt.total_products, 0.03);
  checkNum('header', null, 'total_discount', 'Total Desconto (vDesc)', st.total_discount, xt.total_discount, 0.03);
  checkNum('header', null, 'total_freight', 'Total Frete (vFrete)', st.total_freight, xt.total_freight, 0.03);
  checkNum('header', null, 'total_value', 'Valor Total NF (vNF)', st.total_value, xt.total_value, 0.03);
  if (!isSimplesNoIcmsHighlight) {
    checkNum('header', null, 'total_icms', 'Total ICMS', st.total_icms, xt.total_icms, 0.05);
  }
  checkNum('header', null, 'total_icms_st', 'Total ICMS-ST', st.total_icms_st, xt.total_icms_st, 0.05);
  checkNum('header', null, 'total_ipi', 'Total IPI', st.total_ipi, xt.total_ipi, 0.05);
  checkNum('header', null, 'total_pis', 'Total PIS', st.total_pis, xt.total_pis, 0.05);
  checkNum('header', null, 'total_cofins', 'Total COFINS', st.total_cofins, xt.total_cofins, 0.05);

  if (sqlItems.length !== xmlItems.length) {
    pushDiff('header', null, 'items_count', 'Quantidade de Itens', String(sqlItems.length), String(xmlItems.length));
  }

  const maxLen = Math.min(sqlItems.length, xmlItems.length);
  for (let i = 0; i < maxLen; i += 1) {
    const sIt = sqlItems[i];
    const itemNum = Number(sIt.item_number || i + 1);
    const xIt = xmlItems.find((x) => Number(x.item_number) === itemNum) || xmlItems[i];
    if (!xIt) continue;

    const sCode = stripLeadingZeros(sIt.product_code);
    const xCode = stripLeadingZeros(xIt.product_code);
    if (sCode && xCode && sCode !== xCode) {
      pushDiff('item', itemNum, 'product_code', 'Código Produto', sIt.product_code, xIt.product_code);
    }

    const sNcm = cleanDigits(sIt.ncm);
    const xNcm = cleanDigits(xIt.ncm);
    if (sNcm !== xNcm) {
      pushDiff('item', itemNum, 'ncm', 'NCM', sNcm || '-', xNcm || '-');
    }

    const sCfop = cleanDigits(sIt.cfop);
    const xCfop = cleanDigits(xIt.cfop);
    if (sCfop !== xCfop) {
      pushDiff('item', itemNum, 'cfop', 'CFOP', sCfop || '-', xCfop || '-');
    }

    const sCst = normalizeCstForCompare(sIt.cst_csosn);
    const xCst = normalizeCstForCompare(xIt.cst_csosn);
    if (sCst && xCst && sCst !== xCst) {
      pushDiff('item', itemNum, 'cst_csosn', 'CST/CSOSN', sIt.cst_csosn, xIt.cst_csosn);
    }

    checkNum('item', itemNum, 'quantity', 'Quantidade', sIt.quantity, xIt.quantity, 0.002);
    checkNum('item', itemNum, 'unit_value', 'Valor Unitário', sIt.unit_value, xIt.unit_value, 0.02);

    const sGross = sIt.gross_value !== undefined
      ? Number(sIt.gross_value)
      : Number(sIt.total_value || 0) + Number(sIt.discount_value || 0);
    const xGross = Number(xIt.total_value || 0);
    checkNum('item', itemNum, 'gross_value', 'Valor Bruto Item (vProd)', sGross, xGross, 0.03);
    checkNum('item', itemNum, 'discount_value', 'Desconto Item (vDesc)', sIt.discount_value, xIt.discount_value, 0.03);
    if (!isSimplesNoIcmsHighlight) {
      checkNum('item', itemNum, 'icms_value', 'ICMS Item', sIt.icms_value, xIt.icms_value, 0.04);
    }
    checkNum('item', itemNum, 'icms_st_value', 'ICMS-ST Item', sIt.icms_st_value, xIt.icms_st_value, 0.04);
    checkNum('item', itemNum, 'ipi_value', 'IPI Item', sIt.ipi_value, xIt.ipi_value, 0.04);
  }

  return {
    status: differences.length === 0 ? 'matched' : 'divergent',
    checked_at: new Date().toISOString(),
    difference_count: differences.length,
    differences,
    summary:
      differences.length === 0
        ? isSimplesNoIcmsHighlight && Number(st.total_icms || 0) > 0
          ? 'Dados do SQL (EcoCentauro) e XML da NF-e conferidos (Simples Nacional sem destaque de ICMS no XML).'
          : 'Dados do SQL (EcoCentauro) e XML da NF-e conferidos (100% iguais).'
        : `${differences.length} divergência(s) encontrada(s) entre o SQL do ERP e o XML da NF-e.`,
  };
}

function buildSqlXmlDivergence(comparison) {
  const preview = (comparison.differences || [])
    .slice(0, 4)
    .map((d) => d.message)
    .join('; ');
  return {
    rule_id: null,
    rule_name: 'Divergência SQL ERP × XML NF-e',
    rule_type: 'sql_xml_mismatch',
    severity: 'divergence',
    item_number: null,
    field: 'xml_comparison',
    expected: 'Igualdade entre banco SQL do ERP e XML autorizado',
    actual: `${comparison.difference_count} diferença(s)`,
    message: `${comparison.summary} ${preview}`,
  };
}

function describeImportOrigin({ source, importOrigin, nsu }) {
  if (importOrigin) return String(importOrigin).slice(0, 120);
  if (source === 'sefaz') {
    return nsu ? `SEFAZ DistribuicaoDFe (NSU ${nsu})` : 'SEFAZ DistribuicaoDFe';
  }
  if (source === 'erp_sql') return 'SQL ERP (EcoCentauro)';
  if (source === 'agent_folder') return 'Agente Local (Pasta XML/PDF)';
  if (source === 'simulator') return 'Simulador de Homologação';
  return 'Upload Manual (XML/PDF)';
}

function doesNFeBelongToCompany(parsedNFe, companyCnpj) {
  const cleanComp = cleanDigits(companyCnpj);
  if (!cleanComp || !parsedNFe) return true;
  const emitCnpj = cleanDigits(parsedNFe.supplier_cnpj);
  const destCnpj = cleanDigits(parsedNFe.dest_cnpj);
  if (!emitCnpj && !destCnpj) return true;
  return emitCnpj === cleanComp || destCnpj === cleanComp;
}

function resolveOperationType(parsedNFe, companyCnpj) {
  const cleanComp = cleanDigits(companyCnpj);
  const emitCnpj = cleanDigits(parsedNFe.supplier_cnpj);
  const destCnpj = cleanDigits(parsedNFe.dest_cnpj);
  if (cleanComp && emitCnpj === cleanComp && destCnpj !== cleanComp) {
    return parsedNFe.tp_nf === '0' ? 'entrada' : 'saida';
  }
  if (cleanComp && destCnpj === cleanComp && emitCnpj !== cleanComp) {
    return 'entrada';
  }
  return 'entrada';
}

function buildSnapshot(parsedNFe) {
  return {
    access_key: parsedNFe.access_key,
    nfe_number: parsedNFe.nfe_number || parsedNFe.access_key.slice(25, 34),
    series: parsedNFe.series || parsedNFe.access_key.slice(22, 25).replace(/^0+/, '') || '1',
    model: parsedNFe.model || '55',
    tp_nf: parsedNFe.tp_nf || '1',
    issued_at: parsedNFe.issued_at,
    exit_at: parsedNFe.exit_at || '',
    nature_op: parsedNFe.kind === 'resNFe' ? 'RESUMO_SEFAZ' : (parsedNFe.nature_op || ''),
    supplier_cnpj: parsedNFe.supplier_cnpj,
    supplier_name: parsedNFe.supplier_name,
    supplier_fantasy: parsedNFe.supplier_fantasy || '',
    supplier_ie: parsedNFe.supplier_ie || '',
    supplier_im: parsedNFe.supplier_im || '',
    supplier_crt: parsedNFe.supplier_crt || '',
    supplier_uf: parsedNFe.supplier_uf || '',
    supplier_address: parsedNFe.supplier_address || null,
    dest_cnpj: parsedNFe.dest_cnpj || '',
    dest_name: parsedNFe.dest_name || '',
    dest_ie: parsedNFe.dest_ie || '',
    dest_uf: parsedNFe.dest_uf || '',
    dest_address: parsedNFe.dest_address || null,
    protocol: parsedNFe.protocol || '',
    protocol_date: parsedNFe.protocol_date || '',
    protocol_status: parsedNFe.protocol_status || '',
    protocol_reason: parsedNFe.protocol_reason || '',
    totals: parsedNFe.totals || {
      total_products: parsedNFe.total_value || 0,
      total_freight: 0,
      total_discount: 0,
      total_icms: 0,
      total_icms_st: 0,
      total_ipi: 0,
      total_pis: 0,
      total_cofins: 0,
      total_value: parsedNFe.total_value || 0,
    },
    billing: parsedNFe.billing || { fatura: null, duplicatas: [], pagamentos: [] },
    transport: parsedNFe.transport || { mod_frete: '', transportadora: null, veiculo: null, volumes: [] },
    additional_info: parsedNFe.additional_info || { inf_cpl: '', inf_ad_fisco: '' },
    order_number: parsedNFe.order_number || '',
    items: (parsedNFe.items || []).map((it) => ({ ...it })),
  };
}

function isSummaryInvoice(invoice) {
  return Boolean(invoice && invoice.original_snapshot && invoice.original_snapshot.nature_op === 'RESUMO_SEFAZ');
}

function buildSummaryDivergence() {
  return {
    rule_id: null,
    rule_name: 'Resumo SEFAZ (resNFe)',
    rule_type: 'sefaz_summary',
    severity: 'divergence',
    item_number: null,
    field: 'raw_xml',
    expected: 'XML completo (procNFe)',
    actual: 'Resumo (resNFe)',
    message:
      'NF-e recebida apenas como Resumo da SEFAZ (resNFe), sem os itens fiscais. Manifeste Ciência da Operação (210210) ou importe o XML completo (procNFe) para validar os itens e liberar a entrada.',
  };
}

function buildManualDivergence(reason, ruleName = 'Análise / Devolução Manual') {
  return {
    rule_id: null,
    rule_name: ruleName,
    rule_type: 'manual_analysis',
    severity: 'divergence',
    item_number: null,
    field: 'fiscal_notes',
    expected: 'Liberação / Conferência Fiscal',
    actual: 'Divergência / Análise Informada',
    message: reason,
  };
}

function formatDivergenceReasons(divergences = []) {
  return (divergences || [])
    .map((d) => `${d.rule_name || 'Regra'}: ${d.message || ''}`.trim())
    .filter(Boolean)
    .join(' | ');
}

async function evaluateInvoiceAgainstRules(client, { companyId, header, items, isSummary }) {
  const [rulesRes, catalogRes, compRes] = await Promise.all([
    client.query(
      'SELECT * FROM business_rules WHERE company_id = $1 AND active = TRUE ORDER BY id ASC',
      [companyId]
    ),
    client.query(
      'SELECT * FROM company_ncm_catalog WHERE company_id = $1 AND active = TRUE ORDER BY LENGTH(ncm) DESC, id ASC',
      [companyId]
    ),
    client.query(
      'SELECT tax_regime, st_regime, ibs_cbs_regime, credit_icms_enabled, credit_pis_cofins_enabled, credit_ibs_cbs_enabled FROM companies WHERE id = $1',
      [companyId]
    ),
  ]);
  const evalRes = evaluateBusinessRules(rulesRes.rows, header, items, {
    ncmCatalog: catalogRes.rows,
    companyProfile: compRes.rows[0] || null,
  });
  const summaryOnly = Boolean(isSummary && items.length === 0);
  const divergences = summaryOnly ? [buildSummaryDivergence(), ...evalRes.divergences] : evalRes.divergences;
  return {
    divergences,
    blockingCount: evalRes.blockingCount + (summaryOnly ? 1 : 0),
    hasRuleDivergence: evalRes.hasDivergence,
    hasDivergence: summaryOnly || evalRes.hasDivergence,
    summaryOnly,
  };
}

async function ingestParsedNFe({
  company,
  parsedNFe,
  source = 'xml_import',
  importOrigin = null,
  nsu = null,
  actor,
  docCategory = null,
  operationTypeOverride = null,
  xmlFilename = null,
  pdfBase64 = null,
  pdfFilename = null,
  isSqlSale = false,
}) {
  const snapshot = buildSnapshot(parsedNFe);
  const totals = snapshot.totals;
  const items = snapshot.items;
  const isSummary = parsedNFe.kind === 'resNFe';
  const operationType = operationTypeOverride || resolveOperationType(parsedNFe, company.cnpj);
  const resolvedDocCategory = docCategory || (parsedNFe.doc_category === 'cupom' ? 'cupom' : 'fiscal');
  const originText = describeImportOrigin({ source, importOrigin, nsu });
  const cleanIncomingPdfB64 = pdfBase64 ? String(pdfBase64).replace(/^data:[^;]+;base64,/, '').trim() : '';

  return withTransaction(async (client) => {
    // Check if an ERP-generated PDF arrived earlier and is waiting in pending_invoice_pdfs
    let resolvedPdfBase64 = cleanIncomingPdfB64 || null;
    let resolvedPdfSource = cleanIncomingPdfB64 ? 'erp_original' : null;
    let resolvedPdfFilename = pdfFilename || null;

    if (!resolvedPdfBase64 && snapshot.access_key && snapshot.access_key.length === 44) {
      const pendPdf = await client.query(
        'SELECT id, pdf_base64, pdf_filename FROM pending_invoice_pdfs WHERE company_id = $1 AND access_key = $2',
        [company.id, snapshot.access_key]
      );
      if (pendPdf.rows.length > 0) {
        resolvedPdfBase64 = pendPdf.rows[0].pdf_base64;
        resolvedPdfSource = 'erp_original';
        resolvedPdfFilename = pendPdf.rows[0].pdf_filename || resolvedPdfFilename;
        await client.query('DELETE FROM pending_invoice_pdfs WHERE id = $1', [pendPdf.rows[0].id]);
      }
    }

    // For COMPRAS (entrada), if no original PDF was supplied and we have full XML, generate & persist DANFE PDF
    const buildGeneratedPurchasePdfB64 = (invStatus = 'pronta_entrada') => {
      if (operationType !== 'entrada' || isSummary || !parsedNFe.raw_xml) return null;
      try {
        const buf = generateDanfePdf({
          invoice: {
            access_key: snapshot.access_key,
            nfe_number: snapshot.nfe_number,
            series: snapshot.series,
            issued_at: snapshot.issued_at,
            operation_type: 'entrada',
            status: invStatus,
            source,
            supplier_name: snapshot.supplier_name,
            supplier_cnpj: snapshot.supplier_cnpj,
            supplier_ie: snapshot.supplier_ie,
            supplier_uf: snapshot.supplier_uf,
            total_products: totals.total_products,
            total_freight: totals.total_freight,
            total_discount: totals.total_discount,
            total_icms: totals.total_icms,
            total_icms_st: totals.total_icms_st,
            total_ipi: totals.total_ipi,
            total_pis: totals.total_pis,
            total_cofins: totals.total_cofins,
            total_ibs: totals.total_ibs || 0,
            total_cbs: totals.total_cbs || 0,
            total_value: totals.total_value,
            current_data: snapshot,
          },
          company,
          items,
          xmlDetails: parsedNFe,
        });
        return buf.toString('base64');
      } catch {
        return null;
      }
    };

    const existing = await client.query(
      `SELECT id, status, source, import_origin, nfe_number, operation_type,
              raw_xml, xml_filename, pdf_base64, pdf_source, pdf_filename,
              sql_snapshot, xml_comparison,
              original_snapshot->>'nature_op' AS nature_op
       FROM invoices
       WHERE company_id = $1 AND access_key = $2
       FOR UPDATE`,
      [company.id, snapshot.access_key]
    );

    if (existing.rows.length > 0) {
      const prev = existing.rows[0];
      const effectiveOp = prev.operation_type || operationType;

      // 1) COMPRA upgrade: SEFAZ resNFe -> procNFe full XML
      if (!isSummary && prev.nature_op === 'RESUMO_SEFAZ') {
        const evalResult = await evaluateInvoiceAgainstRules(client, {
          companyId: company.id,
          header: {
            ...totals,
            operation_type: effectiveOp,
            supplier_cnpj: snapshot.supplier_cnpj,
            supplier_name: snapshot.supplier_name,
            supplier_uf: snapshot.supplier_uf,
          },
          items,
          isSummary: false,
        });
        const upgradedStatus = evalResult.hasDivergence ? 'divergencia' : 'pronta_entrada';
        const reasonsSummary = formatDivergenceReasons(evalResult.divergences);
        const nextFiscalNotes = evalResult.hasDivergence
          ? reasonsSummary
          : 'XML completo (procNFe) recebido e aprovado pelas regras de negócio.';

        const nextPdfB64 = resolvedPdfBase64 || prev.pdf_base64 || buildGeneratedPurchasePdfB64(upgradedStatus);
        const nextPdfSrc = resolvedPdfSource || prev.pdf_source || (nextPdfB64 ? 'fiscototal_generated' : null);
        const nextOrigin = prev.source === 'sefaz' && source !== 'sefaz'
          ? `${prev.import_origin || 'SEFAZ'} + ${originText}`
          : originText;

        const upd = await client.query(
          `UPDATE invoices
           SET supplier_ie = $1, supplier_uf = $2,
               total_products = $3, total_freight = $4, total_discount = $5,
               total_icms = $6, total_icms_st = $7, total_ipi = $8, total_pis = $9, total_cofins = $10, total_value = $11,
               total_ibs = $12, total_cbs = $13, total_is = $14, operation_type = $15,
               status = $16, original_snapshot = $17::jsonb, current_data = $18::jsonb,
               raw_xml = $19, xml_filename = COALESCE($20, xml_filename),
               pdf_base64 = COALESCE($21, pdf_base64), pdf_source = COALESCE($22, pdf_source), pdf_filename = COALESCE($23, pdf_filename),
               import_origin = $24,
               divergences = $25::jsonb, divergence_count = $26, fiscal_notes = $27, updated_at = NOW()
           WHERE id = $28 RETURNING *`,
          [
            snapshot.supplier_ie, snapshot.supplier_uf,
            totals.total_products, totals.total_freight, totals.total_discount,
            totals.total_icms, totals.total_icms_st, totals.total_ipi, totals.total_pis, totals.total_cofins, totals.total_value,
            totals.total_ibs || 0, totals.total_cbs || 0, totals.total_is || 0, effectiveOp,
            upgradedStatus, JSON.stringify(snapshot), JSON.stringify(snapshot),
            parsedNFe.raw_xml || '', xmlFilename,
            nextPdfB64, nextPdfSrc, resolvedPdfFilename,
            nextOrigin,
            JSON.stringify(evalResult.divergences), evalResult.divergences.length, nextFiscalNotes,
            prev.id,
          ]
        );
        await client.query('DELETE FROM invoice_items WHERE invoice_id = $1', [prev.id]);
        for (const it of items) {
          await client.query(
            `INSERT INTO invoice_items (
              invoice_id, company_id, item_number, product_code, ean_gtin, description,
              ncm, cfop, cst_csosn, unit, quantity, unit_value, total_value, discount_value,
              icms_value, icms_st_value, icms_st_bc, icms_st_rate, ipi_value, pis_value, cofins_value,
              c_class_trib, ibscbs_cst, ibs_value, cbs_value,
              original_ncm, original_cfop, original_cst_csosn, original_ean_gtin, fiscal_adjusted
            ) VALUES (
              $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28, $29, FALSE
            )`,
            [
              prev.id, company.id, it.item_number, it.product_code, it.ean_gtin, it.description,
              it.ncm, it.cfop, it.cst_csosn, it.unit, it.quantity, it.unit_value, it.total_value, it.discount_value,
              it.icms_value, it.icms_st_value, it.icms_st_bc || 0, it.icms_st_rate || 0, it.ipi_value, it.pis_value, it.cofins_value,
              it.c_class_trib || null, it.ibscbs_cst || null, it.ibs_value || 0, it.cbs_value || 0,
              it.ncm, it.cfop, it.cst_csosn, it.ean_gtin,
            ]
          );
        }
        await client.query(
          `INSERT INTO invoice_history (
            invoice_id, company_id, actor_id, actor_name, actor_role, action, from_status, to_status, changes_diff, notes
          ) VALUES ($1, $2, $3, $4, $5, 'SEFAZ_FULL_XML', $6, $7, '[]'::jsonb, $8)`,
          [
            prev.id, company.id,
            actor ? actor.id : null, actor ? actor.name : 'Sistema FiscoTotal', actor ? actor.role : 'system',
            prev.status, upgradedStatus,
            evalResult.hasDivergence
              ? `XML completo (procNFe) recebido com ${evalResult.divergences.length} divergência(s): ${reasonsSummary}`
              : 'XML completo (procNFe) recebido, PDF armazenado e aprovado pelas regras de negócio.',
          ]
        );
        return { created: false, upgraded: true, duplicate: false, invoice: upd.rows[0] };
      }

      // 2) VENDA (saida): SQL ERP + XML/PDF EcoCentauro integration & comparison
      if (effectiveOp === 'saida') {
        // 2a) Incoming SQL rows for an existing sale (e.g. XML arrived first, or scheduled SQL re-sync)
        if (isSqlSale) {
          let xmlParsedForCompare = null;
          if (prev.raw_xml) {
            try {
              xmlParsedForCompare = parseNFeXml(prev.raw_xml);
            } catch {
              xmlParsedForCompare = null;
            }
          }
          const comparison = compareSaleSqlWithXml(snapshot, xmlParsedForCompare);
          const adjCheck = await client.query(
            'SELECT COUNT(*)::int AS cnt FROM invoice_items WHERE invoice_id = $1 AND fiscal_adjusted = TRUE',
            [prev.id]
          );
          const hasManualEdits = (adjCheck.rows[0]?.cnt || 0) > 0;

          if (!hasManualEdits) {
            await client.query('DELETE FROM invoice_items WHERE invoice_id = $1', [prev.id]);
            for (const it of items) {
              await client.query(
                `INSERT INTO invoice_items (
                  invoice_id, company_id, item_number, product_code, ean_gtin, description,
                  ncm, cfop, cst_csosn, unit, quantity, unit_value, total_value, discount_value,
                  icms_value, icms_st_value, icms_st_bc, icms_st_rate, ipi_value, pis_value, cofins_value,
                  c_class_trib, ibscbs_cst, ibs_value, cbs_value,
                  original_ncm, original_cfop, original_cst_csosn, original_ean_gtin, fiscal_adjusted
                ) VALUES (
                  $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28, $29, FALSE
                )`,
                [
                  prev.id, company.id, it.item_number, it.product_code, it.ean_gtin, it.description,
                  it.ncm, it.cfop, it.cst_csosn, it.unit, it.quantity, it.unit_value, it.total_value, it.discount_value,
                  it.icms_value, it.icms_st_value, it.icms_st_bc || 0, it.icms_st_rate || 0, it.ipi_value, it.pis_value, it.cofins_value,
                  it.c_class_trib || null, it.ibscbs_cst || null, it.ibs_value || 0, it.cbs_value || 0,
                  it.ncm, it.cfop, it.cst_csosn, it.ean_gtin,
                ]
              );
            }
          }

          const evalResult = await evaluateInvoiceAgainstRules(client, {
            companyId: company.id,
            header: {
              ...totals,
              operation_type: 'saida',
              supplier_cnpj: snapshot.supplier_cnpj,
              supplier_name: snapshot.supplier_name,
              supplier_uf: snapshot.supplier_uf,
            },
            items,
            isSummary: false,
          });
          const allDivs = comparison.status === 'divergent'
            ? [buildSqlXmlDivergence(comparison), ...evalResult.divergences]
            : evalResult.divergences;
          const nextStatus = prev.status === 'entrada_realizada' && allDivs.length === 0
            ? 'entrada_realizada'
            : (allDivs.length > 0 ? 'divergencia' : 'pronta_entrada');
          const nextOrigin = prev.raw_xml ? 'SQL ERP + XML/PDF ERP' : originText;
          const prevCompStatus = prev.xml_comparison && prev.xml_comparison.status;

          const upd = await client.query(
            `UPDATE invoices
             SET nfe_number = $1, series = $2, source = 'erp_sql', import_origin = $3,
                 total_products = $4, total_freight = $5, total_discount = $6,
                 total_icms = $7, total_icms_st = $8, total_ipi = $9, total_pis = $10, total_cofins = $11,
                 total_ibs = $12, total_cbs = $13, total_is = $14, total_value = $15,
                 sql_snapshot = $16::jsonb, xml_comparison = $17::jsonb,
                 original_snapshot = CASE WHEN $18 THEN original_snapshot ELSE $16::jsonb END,
                 current_data = CASE WHEN $18 THEN current_data ELSE $16::jsonb END,
                 pdf_base64 = COALESCE($19, pdf_base64),
                 pdf_source = COALESCE($20, pdf_source),
                 pdf_filename = COALESCE($21, pdf_filename),
                 status = $22, divergences = $23::jsonb, divergence_count = $24,
                 fiscal_notes = CASE WHEN $24 > 0 THEN $25 ELSE fiscal_notes END,
                 updated_at = NOW()
             WHERE id = $26 RETURNING *`,
            [
              snapshot.nfe_number, snapshot.series, nextOrigin,
              totals.total_products, totals.total_freight, totals.total_discount,
              totals.total_icms, totals.total_icms_st, totals.total_ipi, totals.total_pis, totals.total_cofins,
              totals.total_ibs || 0, totals.total_cbs || 0, totals.total_is || 0, totals.total_value,
              JSON.stringify(snapshot), JSON.stringify(comparison),
              hasManualEdits,
              resolvedPdfBase64, resolvedPdfSource, resolvedPdfFilename,
              nextStatus, JSON.stringify(allDivs), allDivs.length,
              formatDivergenceReasons(allDivs),
              prev.id,
            ]
          );

          if (prevCompStatus !== comparison.status || prev.source !== 'erp_sql') {
            await client.query(
              `INSERT INTO invoice_history (
                invoice_id, company_id, actor_id, actor_name, actor_role, action, from_status, to_status, changes_diff, notes
              ) VALUES ($1, $2, $3, $4, $5, 'SQL_SALE_SYNCED', $6, $7, '[]'::jsonb, $8)`,
              [
                prev.id, company.id,
                actor ? actor.id : null, actor ? actor.name : 'Conector SQL', actor ? actor.role : 'system',
                prev.status, nextStatus,
                `Dados da venda sincronizados via SQL. ${comparison.summary}`,
              ]
            );
            return { created: false, upgraded: true, duplicate: false, invoice: upd.rows[0], xml_comparison: comparison };
          }
          return { created: false, upgraded: false, duplicate: true, invoiceId: prev.id, status: nextStatus };
        }

        // 2b) Incoming XML (and/or PDF) for an existing sale (e.g. sale was already imported via SQL!)
        const needAttachXml = Boolean(parsedNFe.raw_xml && !prev.raw_xml);
        const needAttachPdf = Boolean(resolvedPdfBase64 && prev.pdf_source !== 'erp_original');
        if (needAttachXml || needAttachPdf || (parsedNFe.raw_xml && prev.sql_snapshot && (!prev.xml_comparison || prev.xml_comparison.status === 'pending_xml'))) {
          const comparison = prev.sql_snapshot
            ? compareSaleSqlWithXml(prev.sql_snapshot, parsedNFe)
            : {
                status: 'pending_sql',
                checked_at: new Date().toISOString(),
                difference_count: 0,
                differences: [],
                summary: 'XML do ERP anexado. Aguardando sincronização SQL de vendas para comparação.',
              };

          const curItemsRes = await client.query('SELECT * FROM invoice_items WHERE invoice_id = $1 ORDER BY item_number ASC', [prev.id]);
          const evalResult = await evaluateInvoiceAgainstRules(client, {
            companyId: company.id,
            header: {
              ...(prev.sql_snapshot ? prev.sql_snapshot.totals : totals),
              operation_type: 'saida',
              supplier_cnpj: snapshot.supplier_cnpj,
              supplier_name: snapshot.supplier_name,
              supplier_uf: snapshot.supplier_uf,
            },
            items: curItemsRes.rows,
            isSummary: false,
          });
          const allDivs = comparison.status === 'divergent'
            ? [buildSqlXmlDivergence(comparison), ...evalResult.divergences]
            : evalResult.divergences;
          const nextStatus = prev.status === 'entrada_realizada' && allDivs.length === 0
            ? 'entrada_realizada'
            : (allDivs.length > 0 ? 'divergencia' : 'pronta_entrada');
          const nextOrigin = prev.source === 'erp_sql' ? 'SQL ERP + XML/PDF ERP' : originText;

          const upd = await client.query(
            `UPDATE invoices
             SET raw_xml = CASE WHEN $1 <> '' THEN $1 ELSE raw_xml END,
                 xml_filename = COALESCE($2, xml_filename),
                 pdf_base64 = COALESCE($3, pdf_base64),
                 pdf_source = COALESCE($4, pdf_source),
                 pdf_filename = COALESCE($5, pdf_filename),
                 import_origin = $6,
                 xml_comparison = $7::jsonb,
                 status = $8,
                 divergences = $9::jsonb,
                 divergence_count = $10,
                 fiscal_notes = CASE WHEN $10 > 0 THEN $11 ELSE fiscal_notes END,
                 updated_at = NOW()
             WHERE id = $12 RETURNING *`,
            [
              parsedNFe.raw_xml || '',
              xmlFilename,
              resolvedPdfBase64,
              resolvedPdfSource,
              resolvedPdfFilename,
              nextOrigin,
              JSON.stringify(comparison),
              nextStatus,
              JSON.stringify(allDivs),
              allDivs.length,
              formatDivergenceReasons(allDivs),
              prev.id,
            ]
          );

          await client.query(
            `INSERT INTO invoice_history (
              invoice_id, company_id, actor_id, actor_name, actor_role, action, from_status, to_status, changes_diff, notes
            ) VALUES ($1, $2, $3, $4, $5, 'XML_ATTACHED_COMPARED', $6, $7, '[]'::jsonb, $8)`,
            [
              prev.id, company.id,
              actor ? actor.id : null, actor ? actor.name : 'Sistema FiscoTotal', actor ? actor.role : 'system',
              prev.status, nextStatus,
              `XML${resolvedPdfBase64 ? ' e PDF' : ''} do ERP anexado(s) à venda. ${comparison.summary}`,
            ]
          );
          return { created: false, upgraded: true, duplicate: false, invoice: upd.rows[0], xml_comparison: comparison };
        }
      }

      // 3) COMPRA (entrada): if original PDF or missing XML arrives for an already-registered purchase, attach it
      if (effectiveOp === 'entrada') {
        const attachXml = Boolean(parsedNFe.raw_xml && !prev.raw_xml);
        const attachPdf = Boolean(resolvedPdfBase64 && prev.pdf_source !== 'erp_original');
        if (attachXml || attachPdf) {
          const upd = await client.query(
            `UPDATE invoices
             SET raw_xml = CASE WHEN $1 <> '' THEN $1 ELSE raw_xml END,
                 xml_filename = COALESCE($2, xml_filename),
                 pdf_base64 = COALESCE($3, pdf_base64),
                 pdf_source = COALESCE($4, pdf_source),
                 pdf_filename = COALESCE($5, pdf_filename),
                 updated_at = NOW()
             WHERE id = $6 RETURNING *`,
            [parsedNFe.raw_xml || '', xmlFilename, resolvedPdfBase64, resolvedPdfSource, resolvedPdfFilename, prev.id]
          );
          await client.query(
            `INSERT INTO invoice_history (
              invoice_id, company_id, actor_id, actor_name, actor_role, action, from_status, to_status, changes_diff, notes
            ) VALUES ($1, $2, $3, $4, $5, 'FILES_ATTACHED', $6, $6, '[]'::jsonb, $7)`,
            [
              prev.id, company.id,
              actor ? actor.id : null, actor ? actor.name : 'Sistema FiscoTotal', actor ? actor.role : 'system',
              prev.status,
              `Arquivo(s) complementar(es) (${[attachXml ? 'XML' : '', attachPdf ? 'PDF' : ''].filter(Boolean).join(' + ')}) armazenado(s) na compra.`,
            ]
          );
          return { created: false, upgraded: true, duplicate: false, invoice: upd.rows[0] };
        }
      }

      return {
        created: false,
        duplicate: true,
        invoiceId: prev.id,
        status: prev.status,
      };
    }

    // NEW INVOICE INSERT
    const evalResult = await evaluateInvoiceAgainstRules(client, {
      companyId: company.id,
      header: {
        ...totals,
        operation_type: operationType,
        supplier_cnpj: snapshot.supplier_cnpj,
        supplier_name: snapshot.supplier_name,
        supplier_uf: snapshot.supplier_uf,
      },
      items,
      isSummary,
    });

    const initialStatus = isSummary ? 'em_analise' : (evalResult.hasDivergence ? 'divergencia' : 'pronta_entrada');
    const reasonsSummary = formatDivergenceReasons(evalResult.divergences);
    const initialFiscalNotes = evalResult.hasDivergence ? reasonsSummary : null;

    if (!resolvedPdfBase64 && operationType === 'entrada') {
      const genPdf = buildGeneratedPurchasePdfB64(initialStatus);
      if (genPdf) {
        resolvedPdfBase64 = genPdf;
        resolvedPdfSource = 'fiscototal_generated';
      }
    }

    const sqlSnapToStore = operationType === 'saida' && isSqlSale ? snapshot : null;
    let initialXmlComparison = null;
    if (operationType === 'saida') {
      initialXmlComparison = isSqlSale
        ? {
            status: 'pending_xml',
            checked_at: new Date().toISOString(),
            difference_count: 0,
            differences: [],
            summary: 'Dados da venda importados via SQL do ERP. Aguardando XML do ERP para conferência.',
          }
        : {
            status: 'pending_sql',
            checked_at: new Date().toISOString(),
            difference_count: 0,
            differences: [],
            summary: 'XML da venda armazenado. Aguardando sincronização SQL do ERP para conferência.',
          };
    }

    const invRes = await client.query(
      `INSERT INTO invoices (
        company_id, access_key, nfe_number, series, model, issued_at,
        source, import_origin, nsu, supplier_cnpj, supplier_name, supplier_ie, supplier_uf,
        total_products, total_freight, total_discount, total_icms, total_icms_st,
        total_ipi, total_pis, total_cofins, total_ibs, total_cbs, total_is, total_value, operation_type, doc_category,
        status, original_snapshot, current_data, raw_xml, xml_filename,
        pdf_base64, pdf_source, pdf_filename, sql_snapshot, xml_comparison,
        divergences, divergence_count, fiscal_notes
      ) VALUES (
        $1, $2, $3, $4, $5, $6,
        $7, $8, $9, $10, $11, $12, $13,
        $14, $15, $16, $17, $18,
        $19, $20, $21, $22, $23, $24, $25, $26, $27,
        $28, $29::jsonb, $30::jsonb, $31, $32,
        $33, $34, $35, $36::jsonb, $37::jsonb,
        $38::jsonb, $39, $40
      ) RETURNING *`,
      [
        company.id,
        snapshot.access_key,
        snapshot.nfe_number,
        snapshot.series,
        snapshot.model,
        new Date(snapshot.issued_at),
        source,
        originText,
        nsu,
        snapshot.supplier_cnpj,
        snapshot.supplier_name,
        snapshot.supplier_ie,
        snapshot.supplier_uf,
        totals.total_products,
        totals.total_freight,
        totals.total_discount,
        totals.total_icms,
        totals.total_icms_st,
        totals.total_ipi,
        totals.total_pis,
        totals.total_cofins,
        totals.total_ibs || 0,
        totals.total_cbs || 0,
        totals.total_is || 0,
        totals.total_value,
        operationType,
        resolvedDocCategory,
        initialStatus,
        JSON.stringify(snapshot),
        JSON.stringify(snapshot),
        parsedNFe.raw_xml || '',
        xmlFilename,
        resolvedPdfBase64,
        resolvedPdfSource,
        resolvedPdfFilename,
        sqlSnapToStore ? JSON.stringify(sqlSnapToStore) : null,
        initialXmlComparison ? JSON.stringify(initialXmlComparison) : null,
        JSON.stringify(evalResult.divergences),
        evalResult.divergences.length,
        initialFiscalNotes,
      ]
    );

    const invoice = invRes.rows[0];

    for (const it of items) {
      await client.query(
        `INSERT INTO invoice_items (
          invoice_id, company_id, item_number, product_code, ean_gtin, description,
          ncm, cfop, cst_csosn, unit, quantity, unit_value, total_value, discount_value,
          icms_value, icms_st_value, icms_st_bc, icms_st_rate, ipi_value, pis_value, cofins_value,
          c_class_trib, ibscbs_cst, ibs_value, cbs_value,
          original_ncm, original_cfop, original_cst_csosn, original_ean_gtin, fiscal_adjusted
        ) VALUES (
          $1, $2, $3, $4, $5, $6,
          $7, $8, $9, $10, $11, $12, $13, $14,
          $15, $16, $17, $18, $19, $20, $21,
          $22, $23, $24, $25,
          $26, $27, $28, $29, FALSE
        )`,
        [
          invoice.id,
          company.id,
          it.item_number,
          it.product_code,
          it.ean_gtin,
          it.description,
          it.ncm,
          it.cfop,
          it.cst_csosn,
          it.unit,
          it.quantity,
          it.unit_value,
          it.total_value,
          it.discount_value,
          it.icms_value,
          it.icms_st_value,
          it.icms_st_bc || 0,
          it.icms_st_rate || 0,
          it.ipi_value,
          it.pis_value,
          it.cofins_value,
          it.c_class_trib || null,
          it.ibscbs_cst || null,
          it.ibs_value || 0,
          it.cbs_value || 0,
          it.ncm,
          it.cfop,
          it.cst_csosn,
          it.ean_gtin,
        ]
      );
    }

    const histAction = source === 'sefaz' ? 'SEFAZ_SYNC' : source === 'erp_sql' ? 'SQL_IMPORTED' : 'IMPORTED';
    await client.query(
      `INSERT INTO invoice_history (
        invoice_id, company_id, actor_id, actor_name, actor_role, action, from_status, to_status, changes_diff, notes
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10)`,
      [
        invoice.id,
        company.id,
        actor ? actor.id : null,
        actor ? actor.name : 'Sistema FiscoTotal',
        actor ? actor.role : 'system',
        histAction,
        null,
        initialStatus,
        JSON.stringify([]),
        evalResult.hasDivergence
          ? `NF-e capturada (${originText}) com ${evalResult.blockingCount} divergência(s): ${reasonsSummary}`
          : `NF-e capturada (${originText}) e aprovada automaticamente pelas regras de negócio.`,
      ]
    );

    return {
      created: true,
      duplicate: false,
      invoice,
      divergences: evalResult.divergences,
    };
  });
}

async function attachPdfToInvoice({
  company,
  pdfBase64,
  fileName = null,
  accessKey = null,
  invoiceId = null,
  actor = null,
  originLabel = 'Importação PDF ERP',
}) {
  const cleanB64 = String(pdfBase64 || '').replace(/^data:[^;]+;base64,/, '').trim();
  if (!cleanB64) {
    throw Object.assign(new Error('Conteúdo do arquivo PDF está vazio.'), { statusCode: 400 });
  }
  const pdfBuf = Buffer.from(cleanB64, 'base64');
  if (pdfBuf.length < 16 || pdfBuf.slice(0, 4).toString('latin1') !== '%PDF') {
    throw Object.assign(new Error(`O arquivo "${fileName || 'enviado'}" não é um PDF válido (%PDF).`), { statusCode: 400 });
  }

  let resolvedKey = cleanDigits(accessKey);
  if (resolvedKey.length !== 44 && !invoiceId) {
    resolvedKey = extractAccessKeyFromPdfBuffer(pdfBuf, fileName || '');
  }

  return withTransaction(async (client) => {
    let invRes;
    if (invoiceId) {
      invRes = await client.query('SELECT * FROM invoices WHERE id = $1 AND company_id = $2 FOR UPDATE', [
        Number(invoiceId),
        company.id,
      ]);
    } else {
      if (resolvedKey.length !== 44) {
        throw Object.assign(
          new Error(`Não foi possível identificar a Chave de Acesso de 44 dígitos no PDF "${fileName || 'DANFE.pdf'}". Renomeie com a chave ou anexe direto nos detalhes da NF-e.`),
          { statusCode: 400 }
        );
      }
      invRes = await client.query('SELECT * FROM invoices WHERE company_id = $1 AND access_key = $2 FOR UPDATE', [
        company.id,
        resolvedKey,
      ]);
    }

    if (invRes.rows.length === 0) {
      if (resolvedKey.length === 44) {
        await client.query(
          `INSERT INTO pending_invoice_pdfs (company_id, access_key, pdf_base64, pdf_filename, origin_label, updated_at)
           VALUES ($1, $2, $3, $4, $5, NOW())
           ON CONFLICT (company_id, access_key) DO UPDATE SET
             pdf_base64 = EXCLUDED.pdf_base64,
             pdf_filename = COALESCE(EXCLUDED.pdf_filename, pending_invoice_pdfs.pdf_filename),
             origin_label = EXCLUDED.origin_label,
             updated_at = NOW()`,
          [company.id, resolvedKey, cleanB64, fileName || null, originLabel]
        );
        return {
          ok: true,
          attached: false,
          queued_pending: true,
          access_key: resolvedKey,
          message: 'PDF armazenado e aguardando importação da NF-e (via SQL/XML) para vínculo automático.',
        };
      }
      throw Object.assign(new Error('Nota fiscal não encontrada para anexar o PDF.'), { statusCode: 404 });
    }

    const inv = invRes.rows[0];
    const nextOrigin = inv.source === 'erp_sql' ? 'SQL ERP + XML/PDF ERP' : (inv.import_origin || originLabel);
    const upd = await client.query(
      `UPDATE invoices
       SET pdf_base64 = $1,
           pdf_source = 'erp_original',
           pdf_filename = COALESCE($2, pdf_filename),
           import_origin = $3,
           updated_at = NOW()
       WHERE id = $4
       RETURNING id, access_key, nfe_number, status, pdf_source, pdf_filename`,
      [cleanB64, fileName || `DANFE-${inv.nfe_number}.pdf`, nextOrigin, inv.id]
    );

    await client.query(
      `INSERT INTO invoice_history (
        invoice_id, company_id, actor_id, actor_name, actor_role, action, from_status, to_status, changes_diff, notes
      ) VALUES ($1, $2, $3, $4, $5, 'PDF_ATTACHED', $6, $6, '[]'::jsonb, $7)`,
      [
        inv.id,
        company.id,
        actor ? actor.id : null,
        actor ? actor.name : 'Sistema FiscoTotal',
        actor ? actor.role : 'system',
        inv.status,
        `PDF original (${fileName || 'DANFE.pdf'}) importado e armazenado para visualização e download (${originLabel}).`,
      ]
    );

    return {
      ok: true,
      attached: true,
      queued_pending: false,
      invoice_id: inv.id,
      nfe_number: inv.nfe_number,
      access_key: inv.access_key,
    };
  });
}

async function applyFiscalUpdate({ invoiceId, actor, itemAdjustments = [], fiscalNotes, targetStatus, revalidateRules = false }) {
  return withTransaction(async (client) => {
    const invRes = await client.query('SELECT * FROM invoices WHERE id = $1 FOR UPDATE', [invoiceId]);
    if (invRes.rows.length === 0) {
      throw Object.assign(new Error('Nota fiscal não encontrada.'), { statusCode: 404 });
    }
    const invoice = invRes.rows[0];
    const itemsRes = await client.query(
      'SELECT * FROM invoice_items WHERE invoice_id = $1 ORDER BY item_number ASC',
      [invoiceId]
    );
    const items = itemsRes.rows;
    const summaryOnly = isSummaryInvoice(invoice) && items.length === 0;

    if (summaryOnly && targetStatus === 'pronta_entrada') {
      throw Object.assign(
        new Error('NF-e capturada apenas como Resumo SEFAZ (resNFe), sem itens. Manifeste Ciência (210210) ou importe o XML completo (procNFe) antes de liberar para entrada.'),
        { statusCode: 409 }
      );
    }

    const trimmedFiscalNotes = fiscalNotes !== undefined && fiscalNotes !== null ? String(fiscalNotes).trim() : '';
    const diffLog = [];
    const pendingItemUpdates = [];

    for (const adj of itemAdjustments) {
      const targetItem = items.find((it) => Number(it.item_number) === Number(adj.item_number));
      if (!targetItem) continue;

      const nextNcm = adj.ncm !== undefined ? cleanDigits(adj.ncm) : targetItem.ncm;
      const nextCfop = adj.cfop !== undefined ? cleanDigits(adj.cfop) : targetItem.cfop;
      const nextCst = adj.cst_csosn !== undefined ? cleanDigits(adj.cst_csosn) : targetItem.cst_csosn;
      const nextEan = adj.ean_gtin !== undefined ? String(adj.ean_gtin).trim() : targetItem.ean_gtin;

      const itemChanges = [];
      if (nextNcm !== targetItem.ncm) {
        itemChanges.push({ field: `item[${targetItem.item_number}].ncm`, before: targetItem.ncm, after: nextNcm });
        targetItem.ncm = nextNcm;
      }
      if (nextCfop !== targetItem.cfop) {
        itemChanges.push({ field: `item[${targetItem.item_number}].cfop`, before: targetItem.cfop, after: nextCfop });
        targetItem.cfop = nextCfop;
      }
      if (nextCst !== targetItem.cst_csosn) {
        itemChanges.push({ field: `item[${targetItem.item_number}].cst_csosn`, before: targetItem.cst_csosn, after: nextCst });
        targetItem.cst_csosn = nextCst;
      }
      if (nextEan !== targetItem.ean_gtin) {
        itemChanges.push({ field: `item[${targetItem.item_number}].ean_gtin`, before: targetItem.ean_gtin, after: nextEan });
        targetItem.ean_gtin = nextEan;
      }

      if (itemChanges.length > 0) {
        const itemReason = String(adj.adjustment_reason || trimmedFiscalNotes || '').trim();
        if (!itemReason) {
          throw Object.assign(
            new Error('Informe obrigatoriamente o Parecer / Justificativa Fiscal para registrar alterações nos itens da NF-e.'),
            { statusCode: 400 }
          );
        }
        diffLog.push(...itemChanges);
        targetItem.fiscal_adjusted = true;
        targetItem.adjustment_reason = itemReason;
        pendingItemUpdates.push([nextNcm, nextCfop, nextCst, nextEan, itemReason, targetItem.id]);
      }
    }

    for (const params of pendingItemUpdates) {
      await client.query(
        `UPDATE invoice_items
         SET ncm = $1, cfop = $2, cst_csosn = $3, ean_gtin = $4, fiscal_adjusted = TRUE, adjustment_reason = $5
         WHERE id = $6`,
        params
      );
    }

    const currentData = {
      ...(invoice.current_data || {}),
      items: items.map((it) => ({
        item_number: it.item_number,
        product_code: it.product_code,
        ean_gtin: it.ean_gtin,
        description: it.description,
        ncm: it.ncm,
        cfop: it.cfop,
        cst_csosn: it.cst_csosn,
        unit: it.unit,
        quantity: Number(it.quantity),
        unit_value: Number(it.unit_value),
        total_value: Number(it.total_value),
        discount_value: Number(it.discount_value),
        fiscal_adjusted: it.fiscal_adjusted,
        adjustment_reason: it.adjustment_reason,
      })),
      fiscal_notes: fiscalNotes !== undefined ? trimmedFiscalNotes : invoice.fiscal_notes,
    };

    let divergences = Array.isArray(invoice.divergences) ? [...invoice.divergences] : [];
    if (revalidateRules || diffLog.length > 0) {
      const evalRes = await evaluateInvoiceAgainstRules(client, {
        companyId: invoice.company_id,
        header: {
          total_products: Number(invoice.total_products),
          total_freight: Number(invoice.total_freight),
          total_discount: Number(invoice.total_discount),
          total_icms_st: Number(invoice.total_icms_st),
          total_ipi: Number(invoice.total_ipi),
          total_value: Number(invoice.total_value),
          operation_type: invoice.operation_type || 'entrada',
          supplier_cnpj: invoice.supplier_cnpj,
          supplier_name: invoice.supplier_name,
          supplier_uf: invoice.supplier_uf,
        },
        items,
        isSummary: isSummaryInvoice(invoice),
      });
      divergences = invoice.xml_comparison && invoice.xml_comparison.status === 'divergent'
        ? [buildSqlXmlDivergence(invoice.xml_comparison), ...evalRes.divergences]
        : evalRes.divergences;
    }

    const nextStatus = targetStatus || invoice.status;
    const isMovingToHold = ['divergencia', 'em_analise'].includes(nextStatus);
    if (isMovingToHold && divergences.length === 0) {
      if (!trimmedFiscalNotes) {
        throw Object.assign(
          new Error('Informe obrigatoriamente o motivo/parecer fiscal ao enviar ou manter a NF-e em Divergência / Em Análise.'),
          { statusCode: 400 }
        );
      }
      divergences = [
        buildManualDivergence(
          trimmedFiscalNotes,
          nextStatus === 'divergencia' ? 'Devolução Manual p/ Divergência' : 'Análise Fiscal Manual'
        ),
      ];
    } else if (nextStatus === 'pronta_entrada') {
      divergences = divergences.filter((d) => d.rule_type !== 'manual_analysis');
    }

    const divergenceCount = divergences.length;
    const isResolving = nextStatus === 'pronta_entrada' && invoice.status !== 'pronta_entrada';
    const nextNotes = trimmedFiscalNotes
      || (divergences.length > 0 ? formatDivergenceReasons(divergences) : invoice.fiscal_notes);

    const updatedRes = await client.query(
      `UPDATE invoices
       SET status = $1,
           current_data = $2::jsonb,
           divergences = $3::jsonb,
           divergence_count = $4,
           fiscal_notes = $5,
           resolved_by = CASE WHEN $6 THEN $7 ELSE resolved_by END,
           resolved_at = CASE WHEN $6 THEN NOW() ELSE resolved_at END,
           updated_at = NOW()
       WHERE id = $8
       RETURNING *`,
      [
        nextStatus,
        JSON.stringify(currentData),
        JSON.stringify(divergences),
        divergenceCount,
        nextNotes,
        isResolving,
        actor.id,
        invoiceId,
      ]
    );

    const actionType = isResolving
      ? 'RESOLVED'
      : diffLog.length > 0
        ? 'FISCAL_EDIT'
        : 'STATUS_CHANGE';

    const historyNote = nextNotes
      ? `${nextNotes}${divergences.length > 0 && trimmedFiscalNotes ? ` (${divergences.length} divergência(s) ativa(s))` : ''}`
      : `Status atualizado de ${invoice.status} para ${nextStatus}.`;

    await client.query(
      `INSERT INTO invoice_history (
        invoice_id, company_id, actor_id, actor_name, actor_role, action, from_status, to_status, changes_diff, notes
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10)`,
      [
        invoiceId,
        invoice.company_id,
        actor.id,
        actor.name,
        actor.role,
        actionType,
        invoice.status,
        nextStatus,
        JSON.stringify(diffLog),
        historyNote,
      ]
    );

    return updatedRes.rows[0];
  });
}

function postWebhook(urlStr, apiKey, payload) {
  return new Promise((resolve) => {
    try {
      const u = new URL(urlStr);
      const client = u.protocol === 'https:' ? https : http;
      const body = JSON.stringify(payload);
      const req = client.request(
        u,
        {
          method: 'POST',
          timeout: 5000,
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(body),
            ...(apiKey ? { 'X-FiscoTotal-Key': apiKey } : {}),
          },
        },
        (res) => {
          res.resume();
          resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, statusCode: res.statusCode });
        }
      );
      req.on('error', (err) => resolve({ ok: false, error: err.message }));
      req.on('timeout', () => {
        req.destroy();
        resolve({ ok: false, error: 'timeout' });
      });
      req.write(body);
      req.end();
    } catch (err) {
      resolve({ ok: false, error: err.message });
    }
  });
}

async function registerErpEntry({ invoiceId, actor, erpProtocol }) {
  const result = await withTransaction(async (client) => {
    const invRes = await client.query(
      `SELECT i.*, c.erp_webhook_url, c.erp_api_key, c.cnpj AS company_cnpj
       FROM invoices i
       JOIN companies c ON c.id = i.company_id
       WHERE i.id = $1 FOR UPDATE`,
      [invoiceId]
    );
    if (invRes.rows.length === 0) {
      throw Object.assign(new Error('Nota fiscal não encontrada.'), { statusCode: 404 });
    }
    const invoice = invRes.rows[0];
    if (invoice.status !== 'pronta_entrada') {
      throw Object.assign(
        new Error('Somente notas com status "Pronta para Entrada" podem ser lançadas no sistema interno.'),
        { statusCode: 409 }
      );
    }

    const protocol = erpProtocol || `ERP-${Date.now()}`;
    const upd = await client.query(
      `UPDATE invoices
       SET status = 'entrada_realizada', entered_by = $1, entered_at = NOW(), erp_protocol = $2, updated_at = NOW()
       WHERE id = $3
       RETURNING *`,
      [actor.id, protocol, invoiceId]
    );

    await client.query(
      `INSERT INTO invoice_history (
        invoice_id, company_id, actor_id, actor_name, actor_role, action, from_status, to_status, changes_diff, notes
      ) VALUES ($1, $2, $3, $4, $5, 'ERP_ENTRY', $6, 'entrada_realizada', '[]'::jsonb, $7)`,
      [
        invoiceId,
        invoice.company_id,
        actor.id,
        actor.name,
        actor.role,
        invoice.status,
        `Entrada confirmada no sistema interno. Protocolo: ${protocol}.`,
      ]
    );

    return {
      invoice: upd.rows[0],
      webhookUrl: invoice.erp_webhook_url,
      webhookKey: invoice.erp_api_key,
      companyCnpj: invoice.company_cnpj,
    };
  });

  if (result.webhookUrl) {
    const webhookRes = await postWebhook(result.webhookUrl, result.webhookKey, {
      event: 'nfe.entrada_realizada',
      company_cnpj: result.companyCnpj,
      access_key: result.invoice.access_key,
      nfe_number: result.invoice.nfe_number,
      erp_protocol: result.invoice.erp_protocol,
      current_data: result.invoice.current_data,
    });
    result.webhookStatus = webhookRes;
  }

  return result;
}

async function revalidateInvoice({ invoiceId, actor, mode = 'auto', notes }) {
  return withTransaction(async (client) => {
    const invRes = await client.query('SELECT * FROM invoices WHERE id = $1 FOR UPDATE', [invoiceId]);
    if (invRes.rows.length === 0) {
      throw Object.assign(new Error('Nota fiscal não encontrada.'), { statusCode: 404 });
    }
    const invoice = invRes.rows[0];
    const itemsRes = await client.query(
      'SELECT * FROM invoice_items WHERE invoice_id = $1 ORDER BY item_number ASC',
      [invoiceId]
    );
    const items = itemsRes.rows;

    const evalRes = await evaluateInvoiceAgainstRules(client, {
      companyId: invoice.company_id,
      header: {
        total_products: Number(invoice.total_products),
        total_freight: Number(invoice.total_freight),
        total_discount: Number(invoice.total_discount),
        total_icms_st: Number(invoice.total_icms_st),
        total_ipi: Number(invoice.total_ipi),
        total_value: Number(invoice.total_value),
        operation_type: invoice.operation_type || 'entrada',
        supplier_cnpj: invoice.supplier_cnpj,
        supplier_name: invoice.supplier_name,
        supplier_uf: invoice.supplier_uf,
      },
      items,
      isSummary: isSummaryInvoice(invoice),
    });

    let nextXmlComparison = invoice.xml_comparison || null;
    if (invoice.sql_snapshot && invoice.raw_xml) {
      try {
        const parsedXml = parseNFeXml(invoice.raw_xml);
        nextXmlComparison = compareSaleSqlWithXml(invoice.sql_snapshot, parsedXml);
      } catch {
        // Keep previous xml_comparison if stored XML fails to parse
      }
    }

    const trimmedNotes = String(notes || '').trim();
    let divergences = nextXmlComparison && nextXmlComparison.status === 'divergent'
      ? [buildSqlXmlDivergence(nextXmlComparison), ...evalRes.divergences]
      : [...evalRes.divergences];
    let nextStatus = invoice.status;

    if (mode === 'divergencia' || mode === 'em_analise') {
      nextStatus = mode;
      if (divergences.length === 0) {
        if (!trimmedNotes) {
          throw Object.assign(
            new Error('Informe obrigatoriamente o motivo para enviar ou manter a NF-e em divergência/análise.'),
            { statusCode: 400 }
          );
        }
        divergences = [
          buildManualDivergence(
            trimmedNotes,
            mode === 'divergencia' ? 'Devolução p/ Início do Kanban' : 'Retorno p/ Análise Fiscal'
          ),
        ];
      } else if (trimmedNotes) {
        divergences.push(
          buildManualDivergence(
            trimmedNotes,
            mode === 'divergencia' ? 'Motivo adicional (Divergência)' : 'Motivo adicional (Análise)'
          )
        );
      }
    } else if (evalRes.summaryOnly) {
      nextStatus = evalRes.hasRuleDivergence ? 'divergencia' : 'em_analise';
    } else {
      nextStatus = divergences.length > 0 ? 'divergencia' : 'pronta_entrada';
    }

    const reasonsSummary = formatDivergenceReasons(divergences);
    const nextFiscalNotes = trimmedNotes
      || (divergences.length > 0 ? reasonsSummary : 'Aprovada na revalidação automática das regras de negócio.');

    const upd = await client.query(
      `UPDATE invoices
       SET status = $1,
           divergences = $2::jsonb,
           divergence_count = $3,
           fiscal_notes = $4,
           xml_comparison = COALESCE($6::jsonb, xml_comparison),
           updated_at = NOW()
       WHERE id = $5
       RETURNING *`,
      [
        nextStatus,
        JSON.stringify(divergences),
        divergences.length,
        nextFiscalNotes,
        invoiceId,
        nextXmlComparison ? JSON.stringify(nextXmlComparison) : null,
      ]
    );

    const historyNote =
      mode === 'divergencia'
        ? `Nota retornada ao início do Kanban (Divergência) — Motivo: ${trimmedNotes || reasonsSummary}`
        : mode === 'em_analise'
          ? `Nota trazida de volta para Em Análise — Motivo: ${trimmedNotes || reasonsSummary}`
          : divergences.length > 0
            ? `Revalidação das regras (${divergences.length} divergência(s)): ${reasonsSummary}`
            : 'Revalidação automática das regras: nenhuma divergência ativa; nota aprovada.';

    await client.query(
      `INSERT INTO invoice_history (
        invoice_id, company_id, actor_id, actor_name, actor_role, action, from_status, to_status, changes_diff, notes
      ) VALUES ($1, $2, $3, $4, $5, 'REVALIDATED', $6, $7, '[]'::jsonb, $8)`,
      [
        invoiceId,
        invoice.company_id,
        actor.id,
        actor.name,
        actor.role,
        invoice.status,
        nextStatus,
        historyNote,
      ]
    );

    return upd.rows[0];
  });
}

async function revalidateCompanyInvoices({ companyId, actor, includeEntered = false }) {
  const statusFilter = includeEntered
    ? ''
    : `AND status <> 'entrada_realizada'`;
  const list = await query(
    `SELECT id FROM invoices WHERE company_id = $1 ${statusFilter} ORDER BY id ASC`,
    [companyId]
  );
  const updated = [];
  for (const row of list.rows) {
    const inv = await revalidateInvoice({ invoiceId: row.id, actor, mode: 'auto' });
    updated.push({ id: inv.id, status: inv.status, divergence_count: inv.divergence_count });
  }
  return updated;
}

async function sendToAnalysis({ invoiceId, actor, reason }) {
  const trimmedReason = String(reason || '').trim();
  if (!trimmedReason) {
    throw Object.assign(
      new Error('Informe obrigatoriamente o motivo para enviar esta NF-e para Análise Fiscal.'),
      { statusCode: 400 }
    );
  }

  return withTransaction(async (client) => {
    const invRes = await client.query('SELECT * FROM invoices WHERE id = $1 FOR UPDATE', [invoiceId]);
    if (invRes.rows.length === 0) {
      throw Object.assign(new Error('Nota fiscal não encontrada.'), { statusCode: 404 });
    }
    const invoice = invRes.rows[0];
    if (invoice.status === 'entrada_realizada') {
      throw Object.assign(
        new Error('Nota já confirmada no sistema interno. Solicite ao fiscal para desmarcar o lançamento primeiro.'),
        { statusCode: 409 }
      );
    }
    if (['divergencia', 'em_analise'].includes(invoice.status)) {
      throw Object.assign(new Error('Esta nota já está em análise no fiscal.'), { statusCode: 409 });
    }

    const existingReal = (Array.isArray(invoice.divergences) ? invoice.divergences : []).filter(
      (d) => d.rule_type !== 'manual_analysis'
    );
    const nextDivergences = [...existingReal, buildManualDivergence(trimmedReason, 'Solicitação de Análise (Operação)')];

    const upd = await client.query(
      `UPDATE invoices
       SET status = 'em_analise',
           divergences = $1::jsonb,
           divergence_count = $2,
           fiscal_notes = $3,
           updated_at = NOW()
       WHERE id = $4
       RETURNING *`,
      [JSON.stringify(nextDivergences), nextDivergences.length, trimmedReason, invoiceId]
    );

    await client.query(
      `INSERT INTO invoice_history (
        invoice_id, company_id, actor_id, actor_name, actor_role, action, from_status, to_status, changes_diff, notes
      ) VALUES ($1, $2, $3, $4, $5, 'SENT_TO_ANALYSIS', $6, 'em_analise', '[]'::jsonb, $7)`,
      [
        invoiceId,
        invoice.company_id,
        actor.id,
        actor.name,
        actor.role,
        invoice.status,
        `Enviada para análise fiscal por ${actor.name} — Motivo: ${trimmedReason}`,
      ]
    );

    return upd.rows[0];
  });
}

async function unmarkErpEntry({ invoiceId, actor, targetStatus = 'pronta_entrada', reason }) {
  const trimmedReason = String(reason || '').trim();
  if (!trimmedReason) {
    throw Object.assign(
      new Error('Informe obrigatoriamente o motivo para desmarcar o lançamento no sistema interno.'),
      { statusCode: 400 }
    );
  }

  const allowedTargets = ['pronta_entrada', 'em_analise', 'divergencia'];
  const nextStatus = allowedTargets.includes(targetStatus) ? targetStatus : 'pronta_entrada';

  return withTransaction(async (client) => {
    const invRes = await client.query('SELECT * FROM invoices WHERE id = $1 FOR UPDATE', [invoiceId]);
    if (invRes.rows.length === 0) {
      throw Object.assign(new Error('Nota fiscal não encontrada.'), { statusCode: 404 });
    }
    const invoice = invRes.rows[0];
    if (invoice.status !== 'entrada_realizada') {
      throw Object.assign(new Error('Esta nota não está marcada como Entrada Realizada.'), { statusCode: 409 });
    }

    const oldProtocol = invoice.erp_protocol || '';
    let nextDivergences = Array.isArray(invoice.divergences) ? [...invoice.divergences] : [];
    if (['em_analise', 'divergencia'].includes(nextStatus) && nextDivergences.length === 0) {
      nextDivergences = [buildManualDivergence(trimmedReason, 'Lançamento ERP Desmarcado')];
    }

    const upd = await client.query(
      `UPDATE invoices
       SET status = $1,
           divergences = $2::jsonb,
           divergence_count = $3,
           fiscal_notes = $4,
           entered_by = NULL,
           entered_at = NULL,
           erp_protocol = NULL,
           updated_at = NOW()
       WHERE id = $5
       RETURNING *`,
      [nextStatus, JSON.stringify(nextDivergences), nextDivergences.length, trimmedReason, invoiceId]
    );

    await client.query(
      `INSERT INTO invoice_history (
        invoice_id, company_id, actor_id, actor_name, actor_role, action, from_status, to_status, changes_diff, notes
      ) VALUES ($1, $2, $3, $4, $5, 'ERP_ENTRY_REVERTED', 'entrada_realizada', $6, $7::jsonb, $8)`,
      [
        invoiceId,
        invoice.company_id,
        actor.id,
        actor.name,
        actor.role,
        nextStatus,
        JSON.stringify([{ field: 'erp_protocol', before: oldProtocol, after: '' }]),
        `Lançamento desmarcado por ${actor.name} (protocolo anterior: ${oldProtocol}) — Motivo: ${trimmedReason}`,
      ]
    );

    return upd.rows[0];
  });
}

async function logInvoiceAction({ invoiceId, companyId, actor, action, notes }) {
  await query(
    `INSERT INTO invoice_history (
      invoice_id, company_id, actor_id, actor_name, actor_role, action, notes
    ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [invoiceId, companyId, actor.id, actor.name, actor.role, action, notes]
  );
}

async function bulkUpdateInvoiceStatus({ companyIds, actor, filters = {}, targetStatus, notes = '' }) {
  const validStatuses = ['divergencia', 'em_analise', 'pronta_entrada', 'entrada_realizada'];
  if (!validStatuses.includes(targetStatus)) {
    throw Object.assign(new Error('Status de destino inválido.'), { statusCode: 400 });
  }
  if (!companyIds || companyIds.length === 0) {
    return { updated_count: 0 };
  }

  return withTransaction(async (client) => {
    const params = [companyIds];
    const where = ['i.company_id = ANY($1::int[])'];

    if (filters.operation_type === 'entrada' || filters.operation_type === 'saida') {
      params.push(filters.operation_type);
      where.push(`i.operation_type = $${params.length}`);
    }
    if (filters.doc_category === 'fiscal' || filters.doc_category === 'cupom') {
      params.push(filters.doc_category);
      where.push(`COALESCE(i.doc_category, 'fiscal') = $${params.length}`);
    }
    if (filters.from_status && filters.from_status !== 'all') {
      if (filters.from_status === 'pending_all') {
        where.push(`i.status IN ('divergencia', 'em_analise', 'pronta_entrada')`);
      } else {
        params.push(filters.from_status);
        where.push(`i.status = $${params.length}`);
      }
    }
    if (filters.q && String(filters.q).trim()) {
      params.push(`%${String(filters.q).trim()}%`);
      const idx = params.length;
      where.push(
        `(i.nfe_number ILIKE $${idx} OR i.access_key ILIKE $${idx} OR i.supplier_name ILIKE $${idx} OR i.supplier_cnpj ILIKE $${idx} OR COALESCE(i.current_data->>'dest_name', '') ILIKE $${idx} OR COALESCE(i.current_data->>'dest_cnpj', '') ILIKE $${idx})`
      );
    }
    const dateField = filters.date_field === 'received_at' ? 'received_at' : 'issued_at';
    if (filters.from) {
      const d = new Date(filters.from);
      if (!Number.isNaN(d.getTime())) {
        params.push(d);
        where.push(`i.${dateField} >= $${params.length}`);
      }
    }
    if (filters.to) {
      const d = new Date(filters.to);
      if (!Number.isNaN(d.getTime())) {
        params.push(d);
        where.push(`i.${dateField} <= $${params.length}`);
      }
    }

    where.push(`i.status <> '${targetStatus}'`);

    const sel = await client.query(
      `SELECT i.id, i.company_id, i.status
       FROM invoices i
       WHERE ${where.join(' AND ')}
       FOR UPDATE`,
      params
    );

    if (sel.rows.length === 0) {
      return { updated_count: 0 };
    }

    const ids = sel.rows.map((r) => r.id);
    const trimmedNotes = String(notes || '').trim() || `Movimentação em lote para ${targetStatus} por ${actor.name}`;
    const setResolved = targetStatus === 'pronta_entrada' || targetStatus === 'entrada_realizada';
    const setEntered = targetStatus === 'entrada_realizada';

    await client.query(
      `UPDATE invoices
       SET status = $1,
           resolved_by = CASE WHEN $2 THEN COALESCE(resolved_by, $3) ELSE resolved_by END,
           resolved_at = CASE WHEN $2 THEN COALESCE(resolved_at, NOW()) ELSE resolved_at END,
           entered_by = CASE WHEN $4 THEN COALESCE(entered_by, $3) ELSE NULL END,
           entered_at = CASE WHEN $4 THEN COALESCE(entered_at, NOW()) ELSE NULL END,
           fiscal_notes = CASE WHEN $5 <> '' THEN $5 ELSE fiscal_notes END,
           updated_at = NOW()
       WHERE id = ANY($6::int[])`,
      [targetStatus, setResolved, actor.id, setEntered, trimmedNotes, ids]
    );

    for (const row of sel.rows) {
      await client.query(
        `INSERT INTO invoice_history (
          invoice_id, company_id, actor_id, actor_name, actor_role, action, from_status, to_status, notes
        ) VALUES ($1, $2, $3, $4, $5, 'BULK_STATUS_CHANGE', $6, $7, $8)`,
        [row.id, row.company_id, actor.id, actor.name, actor.role, row.status, targetStatus, trimmedNotes]
      );
    }

    return { updated_count: sel.rows.length };
  });
}

async function cleanupMismatchedInvoices({ companyId, actor }) {
  return withTransaction(async (client) => {
    const compRes = await client.query('SELECT id, cnpj, razao_social FROM companies WHERE id = $1', [companyId]);
    if (compRes.rows.length === 0) {
      throw Object.assign(new Error('Empresa não encontrada.'), { statusCode: 404 });
    }
    const company = compRes.rows[0];
    const cleanComp = cleanDigits(company.cnpj);
    if (!cleanComp) {
      throw Object.assign(new Error('CNPJ da empresa inválido.'), { statusCode: 400 });
    }

    const delRes = await client.query(
      `DELETE FROM invoices
       WHERE company_id = $1
         AND LENGTH(REGEXP_REPLACE(COALESCE(supplier_cnpj, ''), '\\D', '', 'g')) = 14
         AND REGEXP_REPLACE(COALESCE(supplier_cnpj, ''), '\\D', '', 'g') <> $2
         AND REGEXP_REPLACE(COALESCE(NULLIF(current_data->>'dest_cnpj', ''), NULLIF(original_snapshot->>'dest_cnpj', ''), ''), '\\D', '', 'g') <> $2
       RETURNING id, nfe_number, access_key, supplier_cnpj, supplier_name`,
      [companyId, cleanComp]
    );

    await logInvoiceAction(client, {
      companyId,
      actorId: actor ? actor.id : null,
      actorName: actor ? actor.name : 'Sistema',
      actorRole: actor ? actor.role : 'system',
      action: 'CLEANUP_MISMATCHED_CNPJ',
      details: {
        company_cnpj: cleanComp,
        deleted_count: delRes.rows.length,
        sample_keys: delRes.rows.slice(0, 10).map((r) => r.access_key),
      },
    });

    return {
      deleted_count: delRes.rows.length,
      deleted_invoices: delRes.rows.map((r) => ({
        id: r.id,
        nfe_number: r.nfe_number,
        access_key: r.access_key,
        supplier_cnpj: r.supplier_cnpj,
        supplier_name: r.supplier_name,
      })),
    };
  });
}

module.exports = {
  ingestParsedNFe,
  doesNFeBelongToCompany,
  cleanupMismatchedInvoices,
  attachPdfToInvoice,
  compareSaleSqlWithXml,
  buildSqlXmlDivergence,
  extractAccessKeyFromPdfBuffer,
  extractAccessKeyFromText,
  hasValidNfeMod11,
  applyFiscalUpdate,
  revalidateInvoice,
  revalidateCompanyInvoices,
  sendToAnalysis,
  unmarkErpEntry,
  registerErpEntry,
  bulkUpdateInvoiceStatus,
  logInvoiceAction,
  isSummaryInvoice,
  buildSummaryDivergence,
  buildManualDivergence,
  formatDivergenceReasons,
};
