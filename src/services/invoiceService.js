'use strict';

const https = require('https');
const http = require('http');
const { URL } = require('url');
const { query, withTransaction } = require('../db/pool');
const { evaluateBusinessRules } = require('./ruleEngine');
const { cleanDigits } = require('../utils/crypto');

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

async function ingestParsedNFe({ company, parsedNFe, source = 'xml_import', nsu = null, actor }) {
  const snapshot = buildSnapshot(parsedNFe);
  const totals = snapshot.totals;
  const items = snapshot.items;
  const isSummary = parsedNFe.kind === 'resNFe';

  return withTransaction(async (client) => {
    const existing = await client.query(
      "SELECT id, status, original_snapshot->>'nature_op' AS nature_op FROM invoices WHERE company_id = $1 AND access_key = $2",
      [company.id, snapshot.access_key]
    );

    if (existing.rows.length > 0) {
      const prev = existing.rows[0];
      if (!isSummary && prev.nature_op === 'RESUMO_SEFAZ') {
        const rulesRes = await client.query(
          'SELECT * FROM business_rules WHERE company_id = $1 AND active = TRUE ORDER BY id ASC',
          [company.id]
        );
        const evalResult = evaluateBusinessRules(
          rulesRes.rows,
          {
            ...totals,
            supplier_cnpj: snapshot.supplier_cnpj,
            supplier_name: snapshot.supplier_name,
            supplier_uf: snapshot.supplier_uf,
          },
          items
        );
        const upgradedStatus = evalResult.hasDivergence ? 'divergencia' : 'pronta_entrada';
        const upd = await client.query(
          `UPDATE invoices
           SET supplier_ie = $1, supplier_uf = $2,
               total_products = $3, total_freight = $4, total_discount = $5,
               total_icms = $6, total_icms_st = $7, total_ipi = $8, total_pis = $9, total_cofins = $10, total_value = $11,
               status = $12, original_snapshot = $13::jsonb, current_data = $14::jsonb,
               raw_xml = $15, divergences = $16::jsonb, divergence_count = $17, updated_at = NOW()
           WHERE id = $18 RETURNING *`,
          [
            snapshot.supplier_ie, snapshot.supplier_uf,
            totals.total_products, totals.total_freight, totals.total_discount,
            totals.total_icms, totals.total_icms_st, totals.total_ipi, totals.total_pis, totals.total_cofins, totals.total_value,
            upgradedStatus, JSON.stringify(snapshot), JSON.stringify(snapshot),
            parsedNFe.raw_xml || '', JSON.stringify(evalResult.divergences), evalResult.divergences.length,
            prev.id,
          ]
        );
        for (const it of items) {
          await client.query(
            `INSERT INTO invoice_items (
              invoice_id, company_id, item_number, product_code, ean_gtin, description,
              ncm, cfop, cst_csosn, unit, quantity, unit_value, total_value, discount_value,
              icms_value, icms_st_value, ipi_value, pis_value, cofins_value,
              original_ncm, original_cfop, original_cst_csosn, original_ean_gtin, fiscal_adjusted
            ) VALUES (
              $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, FALSE
            )`,
            [
              prev.id, company.id, it.item_number, it.product_code, it.ean_gtin, it.description,
              it.ncm, it.cfop, it.cst_csosn, it.unit, it.quantity, it.unit_value, it.total_value, it.discount_value,
              it.icms_value, it.icms_st_value, it.ipi_value, it.pis_value, it.cofins_value,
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
            'XML completo (procNFe) recebido da SEFAZ e validado pelas regras de negócio.',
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

    const rulesRes = await client.query(
      'SELECT * FROM business_rules WHERE company_id = $1 AND active = TRUE ORDER BY id ASC',
      [company.id]
    );

    const evalResult = isSummary
      ? {
          divergences: [
            {
              rule_id: null,
              rule_name: 'Resumo SEFAZ (resNFe)',
              rule_type: 'sefaz_summary',
              severity: 'divergence',
              item_number: null,
              field: 'raw_xml',
              expected: 'XML completo (procNFe)',
              actual: 'Resumo (resNFe)',
              message: 'NF-e recebida apenas como resumo da SEFAZ (resNFe). Aguardando XML completo (procNFe) para liberar entrada.',
            },
          ],
          blockingCount: 1,
          hasDivergence: true,
        }
      : evaluateBusinessRules(
          rulesRes.rows,
          {
            ...totals,
            supplier_cnpj: snapshot.supplier_cnpj,
            supplier_name: snapshot.supplier_name,
            supplier_uf: snapshot.supplier_uf,
          },
          items
        );

    const initialStatus = isSummary ? 'em_analise' : (evalResult.hasDivergence ? 'divergencia' : 'pronta_entrada');

    const invRes = await client.query(
      `INSERT INTO invoices (
        company_id, access_key, nfe_number, series, model, issued_at,
        source, nsu, supplier_cnpj, supplier_name, supplier_ie, supplier_uf,
        total_products, total_freight, total_discount, total_icms, total_icms_st,
        total_ipi, total_pis, total_cofins, total_value,
        status, original_snapshot, current_data, raw_xml, divergences, divergence_count
      ) VALUES (
        $1, $2, $3, $4, $5, $6,
        $7, $8, $9, $10, $11, $12,
        $13, $14, $15, $16, $17,
        $18, $19, $20, $21,
        $22, $23::jsonb, $24::jsonb, $25, $26::jsonb, $27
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
        totals.total_value,
        initialStatus,
        JSON.stringify(snapshot),
        JSON.stringify(snapshot),
        parsedNFe.raw_xml || '',
        JSON.stringify(evalResult.divergences),
        evalResult.divergences.length,
      ]
    );

    const invoice = invRes.rows[0];

    for (const it of items) {
      await client.query(
        `INSERT INTO invoice_items (
          invoice_id, company_id, item_number, product_code, ean_gtin, description,
          ncm, cfop, cst_csosn, unit, quantity, unit_value, total_value, discount_value,
          icms_value, icms_st_value, ipi_value, pis_value, cofins_value,
          original_ncm, original_cfop, original_cst_csosn, original_ean_gtin, fiscal_adjusted
        ) VALUES (
          $1, $2, $3, $4, $5, $6,
          $7, $8, $9, $10, $11, $12, $13, $14,
          $15, $16, $17, $18, $19,
          $20, $21, $22, $23, FALSE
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
          it.ipi_value,
          it.pis_value,
          it.cofins_value,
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
          ? `NF-e capturada (${source}) e encaminhada para Divergência (${evalResult.blockingCount} regra(s) violada(s)).`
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
    const diffLog = [];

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
        diffLog.push(...itemChanges);
        const reason = adj.adjustment_reason || fiscalNotes || 'Ajuste fiscal realizado pelo contador';
        targetItem.fiscal_adjusted = true;
        targetItem.adjustment_reason = reason;
        await client.query(
          `UPDATE invoice_items
           SET ncm = $1, cfop = $2, cst_csosn = $3, ean_gtin = $4, fiscal_adjusted = TRUE, adjustment_reason = $5
           WHERE id = $6`,
          [nextNcm, nextCfop, nextCst, nextEan, reason, targetItem.id]
        );
      }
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
      fiscal_notes: fiscalNotes !== undefined ? fiscalNotes : invoice.fiscal_notes,
    };

    let divergences = invoice.divergences || [];
    let divergenceCount = invoice.divergence_count || 0;

    if (revalidateRules || diffLog.length > 0) {
      const rulesRes = await client.query(
        'SELECT * FROM business_rules WHERE company_id = $1 AND active = TRUE ORDER BY id ASC',
        [invoice.company_id]
      );
      const evalRes = evaluateBusinessRules(
        rulesRes.rows,
        {
          total_products: Number(invoice.total_products),
          total_freight: Number(invoice.total_freight),
          total_discount: Number(invoice.total_discount),
          total_icms_st: Number(invoice.total_icms_st),
          total_ipi: Number(invoice.total_ipi),
          total_value: Number(invoice.total_value),
          supplier_cnpj: invoice.supplier_cnpj,
          supplier_name: invoice.supplier_name,
          supplier_uf: invoice.supplier_uf,
        },
        items
      );
      divergences = evalRes.divergences;
      divergenceCount = divergences.length;
    }

    const nextStatus = targetStatus || invoice.status;
    const isResolving = nextStatus === 'pronta_entrada' && invoice.status !== 'pronta_entrada';
    const nextNotes = fiscalNotes !== undefined ? fiscalNotes : invoice.fiscal_notes;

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
        nextNotes || `Status atualizado de ${invoice.status} para ${nextStatus}.`,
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

    const rulesRes = await client.query(
      'SELECT * FROM business_rules WHERE company_id = $1 AND active = TRUE ORDER BY id ASC',
      [invoice.company_id]
    );

    const evalRes = evaluateBusinessRules(
      rulesRes.rows,
      {
        total_products: Number(invoice.total_products),
        total_freight: Number(invoice.total_freight),
        total_discount: Number(invoice.total_discount),
        total_icms_st: Number(invoice.total_icms_st),
        total_ipi: Number(invoice.total_ipi),
        total_value: Number(invoice.total_value),
        supplier_cnpj: invoice.supplier_cnpj,
        supplier_name: invoice.supplier_name,
        supplier_uf: invoice.supplier_uf,
      },
      items
    );

    let nextStatus = invoice.status;
    if (mode === 'divergencia') {
      nextStatus = 'divergencia';
    } else if (mode === 'em_analise') {
      nextStatus = 'em_analise';
    } else {
      nextStatus = evalRes.hasDivergence ? 'divergencia' : 'pronta_entrada';
    }

    const upd = await client.query(
      `UPDATE invoices
       SET status = $1,
           divergences = $2::jsonb,
           divergence_count = $3,
           updated_at = NOW()
       WHERE id = $4
       RETURNING *`,
      [nextStatus, JSON.stringify(evalRes.divergences), evalRes.divergences.length, invoiceId]
    );

    const defaultNote =
      mode === 'divergencia'
        ? `Nota retornada ao início do Kanban (Divergência) após revalidação (${evalRes.divergences.length} divergência(s)).`
        : mode === 'em_analise'
          ? `Nota trazida de volta para Em Análise (${evalRes.divergences.length} divergência(s) encontrada(s)).`
          : `Revalidação automática das regras: ${evalRes.divergences.length} divergência(s) ativa(s).`;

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
        notes || defaultNote,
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

    const upd = await client.query(
      `UPDATE invoices SET status = 'em_analise', updated_at = NOW() WHERE id = $1 RETURNING *`,
      [invoiceId]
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
        reason || `Enviada para análise fiscal por ${actor.name}.`,
      ]
    );

    return upd.rows[0];
  });
}

async function unmarkErpEntry({ invoiceId, actor, targetStatus = 'pronta_entrada', reason }) {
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
    const upd = await client.query(
      `UPDATE invoices
       SET status = $1, entered_by = NULL, entered_at = NULL, erp_protocol = NULL, updated_at = NOW()
       WHERE id = $2
       RETURNING *`,
      [nextStatus, invoiceId]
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
        reason || `Lançamento no sistema desmarcado pelo fiscal (protocolo anterior: ${oldProtocol}).`,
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

module.exports = {
  ingestParsedNFe,
  applyFiscalUpdate,
  revalidateInvoice,
  revalidateCompanyInvoices,
  sendToAnalysis,
  unmarkErpEntry,
  registerErpEntry,
  logInvoiceAction,
};
