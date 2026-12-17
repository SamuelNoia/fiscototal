'use strict';

const https = require('https');
const http = require('http');
const { URL } = require('url');
const { query, withTransaction } = require('../db/pool');
const { evaluateBusinessRules } = require('./ruleEngine');
const { cleanDigits } = require('../utils/crypto');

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

async function ingestParsedNFe({ company, parsedNFe, source = 'xml_import', nsu = null, actor, docCategory = null, operationTypeOverride = null }) {
  const snapshot = buildSnapshot(parsedNFe);
  const totals = snapshot.totals;
  const items = snapshot.items;
  const isSummary = parsedNFe.kind === 'resNFe';
  const operationType = operationTypeOverride || resolveOperationType(parsedNFe, company.cnpj);
  const resolvedDocCategory = docCategory || (parsedNFe.doc_category === 'cupom' ? 'cupom' : 'fiscal');

  return withTransaction(async (client) => {
    const existing = await client.query(
      "SELECT id, status, original_snapshot->>'nature_op' AS nature_op FROM invoices WHERE company_id = $1 AND access_key = $2",
      [company.id, snapshot.access_key]
    );

    if (existing.rows.length > 0) {
      const prev = existing.rows[0];
      if (!isSummary && prev.nature_op === 'RESUMO_SEFAZ') {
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
          isSummary: false,
        });
        const upgradedStatus = evalResult.hasDivergence ? 'divergencia' : 'pronta_entrada';
        const reasonsSummary = formatDivergenceReasons(evalResult.divergences);
        const nextFiscalNotes = evalResult.hasDivergence
          ? reasonsSummary
          : 'XML completo (procNFe) recebido e aprovado pelas regras de negócio.';

        const upd = await client.query(
          `UPDATE invoices
           SET supplier_ie = $1, supplier_uf = $2,
               total_products = $3, total_freight = $4, total_discount = $5,
               total_icms = $6, total_icms_st = $7, total_ipi = $8, total_pis = $9, total_cofins = $10, total_value = $11,
               total_ibs = $12, total_cbs = $13, total_is = $14, operation_type = $15,
               status = $16, original_snapshot = $17::jsonb, current_data = $18::jsonb,
               raw_xml = $19, divergences = $20::jsonb, divergence_count = $21, fiscal_notes = $22, updated_at = NOW()
           WHERE id = $23 RETURNING *`,
          [
            snapshot.supplier_ie, snapshot.supplier_uf,
            totals.total_products, totals.total_freight, totals.total_discount,
            totals.total_icms, totals.total_icms_st, totals.total_ipi, totals.total_pis, totals.total_cofins, totals.total_value,
            totals.total_ibs || 0, totals.total_cbs || 0, totals.total_is || 0, operationType,
            upgradedStatus, JSON.stringify(snapshot), JSON.stringify(snapshot),
            parsedNFe.raw_xml || '', JSON.stringify(evalResult.divergences), evalResult.divergences.length, nextFiscalNotes,
            prev.id,
          ]
        );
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
              : 'XML completo (procNFe) recebido e aprovado automaticamente pelas regras de negócio.',
          ]
        );
        return { created: false, upgraded: true, duplicate: false, invoice: upd.rows[0] };
      }

      return {
        created: false,
        duplicate: true,
        invoiceId: prev.id,
        status: prev.status,
      };
    }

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

    const invRes = await client.query(
      `INSERT INTO invoices (
        company_id, access_key, nfe_number, series, model, issued_at,
        source, nsu, supplier_cnpj, supplier_name, supplier_ie, supplier_uf,
        total_products, total_freight, total_discount, total_icms, total_icms_st,
        total_ipi, total_pis, total_cofins, total_ibs, total_cbs, total_is, total_value, operation_type, doc_category,
        status, original_snapshot, current_data, raw_xml, divergences, divergence_count, fiscal_notes
      ) VALUES (
        $1, $2, $3, $4, $5, $6,
        $7, $8, $9, $10, $11, $12,
        $13, $14, $15, $16, $17,
        $18, $19, $20, $21, $22, $23, $24, $25, $26,
        $27, $28::jsonb, $29::jsonb, $30, $31::jsonb, $32, $33
      ) RETURNING *`,
      [
        company.id,
        snapshot.access_key,
        snapshot.nfe_number,
        snapshot.series,
        snapshot.model,
        new Date(snapshot.issued_at),
        source,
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
        source === 'sefaz' ? 'SEFAZ_SYNC' : 'IMPORTED',
        null,
        initialStatus,
        JSON.stringify([]),
        evalResult.hasDivergence
          ? `NF-e capturada (${source}) com ${evalResult.blockingCount} divergência(s): ${reasonsSummary}`
          : `NF-e capturada (${source}) e aprovada automaticamente pelas regras de negócio.`,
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
      divergences = evalRes.divergences;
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

    const trimmedNotes = String(notes || '').trim();
    let divergences = [...evalRes.divergences];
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
      nextStatus = evalRes.hasDivergence ? 'divergencia' : 'pronta_entrada';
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
           updated_at = NOW()
       WHERE id = $5
       RETURNING *`,
      [nextStatus, JSON.stringify(divergences), divergences.length, nextFiscalNotes, invoiceId]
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

module.exports = {
  ingestParsedNFe,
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
