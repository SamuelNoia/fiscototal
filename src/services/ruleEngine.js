'use strict';

const { cleanDigits, isValidGtin } = require('../utils/crypto');

function normalizeCodeList(list) {
  if (!Array.isArray(list)) {
    if (typeof list === 'string') {
      return list
        .split(/[\s,;]+/)
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean);
    }
    return [];
  }
  return list.map((s) => String(s).trim().toUpperCase()).filter(Boolean);
}

const ST_CSTS = new Set(['10', '010', '30', '030', '60', '060', '70', '070', '201', '202', '203', '500']);

function itemHasSt(item) {
  const cst = cleanDigits(item.cst_csosn);
  return Number(item.icms_st_value || 0) > 0 || ST_CSTS.has(cst);
}

/**
 * Evaluates all active business rules configured by the accountant for a company
 * against a normalized invoice header + items, plus optional NCM/ClassTrib/ST catalog.
 */
function evaluateBusinessRules(rules, invoiceData, items, options = {}) {
  const divergences = [];
  const operationType = invoiceData.operation_type || 'entrada';
  const ncmCatalog = Array.isArray(options.ncmCatalog) ? options.ncmCatalog : [];

  for (const rule of rules) {
    if (!rule.active) continue;
    if (rule.applies_to && rule.applies_to !== 'all' && rule.applies_to !== operationType) continue;
    const cfg = rule.config || {};
    const severity = rule.severity || 'divergence';

    switch (rule.rule_type) {
      case 'cfop_allowed': {
        const allowed = normalizeCodeList(cfg.codes).map(cleanDigits).filter(Boolean);
        if (allowed.length === 0) break;
        for (const it of items) {
          const cfop = cleanDigits(it.cfop);
          if (!allowed.includes(cfop)) {
            divergences.push({
              rule_id: rule.id,
              rule_name: rule.name,
              rule_type: rule.rule_type,
              severity,
              item_number: it.item_number,
              field: 'cfop',
              expected: `CFOP em [${allowed.join(', ')}]`,
              actual: cfop || '(vazio)',
              message: `Item ${it.item_number} (${it.description}): CFOP ${cfop || 'vazio'} não permitido pela regra "${rule.name}".`,
            });
          }
        }
        break;
      }

      case 'ncm_blocked': {
        const blocked = normalizeCodeList(cfg.codes).map(cleanDigits).filter(Boolean);
        for (const it of items) {
          const ncm = cleanDigits(it.ncm);
          const matched = blocked.find((prefix) => ncm.startsWith(prefix));
          if (matched) {
            divergences.push({
              rule_id: rule.id,
              rule_name: rule.name,
              rule_type: rule.rule_type,
              severity,
              item_number: it.item_number,
              field: 'ncm',
              expected: `NCM não iniciar com [${blocked.join(', ')}]`,
              actual: ncm || '(vazio)',
              message: `Item ${it.item_number} (${it.description}): NCM ${ncm} bloqueado/restrito (${matched}).`,
            });
          }
        }
        break;
      }

      case 'ncm_allowed': {
        const allowed = normalizeCodeList(cfg.codes).map(cleanDigits).filter(Boolean);
        if (allowed.length === 0) break;
        for (const it of items) {
          const ncm = cleanDigits(it.ncm);
          const ok = allowed.some((prefix) => ncm.startsWith(prefix));
          if (!ok) {
            divergences.push({
              rule_id: rule.id,
              rule_name: rule.name,
              rule_type: rule.rule_type,
              severity,
              item_number: it.item_number,
              field: 'ncm',
              expected: `NCM iniciando com [${allowed.join(', ')}]`,
              actual: ncm || '(vazio)',
              message: `Item ${it.item_number} (${it.description}): NCM ${ncm || 'vazio'} fora da lista autorizada.`,
            });
          }
        }
        break;
      }

      case 'cst_csosn_allowed': {
        const allowed = normalizeCodeList(cfg.codes).map(cleanDigits).filter(Boolean);
        if (allowed.length === 0) break;
        for (const it of items) {
          const cst = cleanDigits(it.cst_csosn);
          if (!allowed.includes(cst)) {
            divergences.push({
              rule_id: rule.id,
              rule_name: rule.name,
              rule_type: rule.rule_type,
              severity,
              item_number: it.item_number,
              field: 'cst_csosn',
              expected: `CST/CSOSN em [${allowed.join(', ')}]`,
              actual: cst || '(vazio)',
              message: `Item ${it.item_number} (${it.description}): CST/CSOSN "${cst || 'vazio'}" divergente da parametrização fiscal.`,
            });
          }
        }
        break;
      }

      case 'max_invoice_value': {
        const maxVal = Number(cfg.max_value || 0);
        const total = Number(invoiceData.total_value || 0);
        if (maxVal > 0 && total > maxVal) {
          divergences.push({
            rule_id: rule.id,
            rule_name: rule.name,
            rule_type: rule.rule_type,
            severity,
            item_number: null,
            field: 'total_value',
            expected: `<= R$ ${maxVal.toFixed(2)}`,
            actual: `R$ ${total.toFixed(2)}`,
            message: `Valor total da NF-e (R$ ${total.toFixed(2)}) excede o limite automático de R$ ${maxVal.toFixed(2)}.`,
          });
        }
        break;
      }

      case 'require_gtin': {
        const validateCheckDigit = cfg.validate_check_digit !== false;
        for (const it of items) {
          const ean = String(it.ean_gtin || '').trim();
          const digits = cleanDigits(ean);
          const missing = !ean || ean.toUpperCase() === 'SEM GTIN' || digits.length < 8;
          const invalidDigit = !missing && validateCheckDigit && !isValidGtin(digits);
          if (missing || invalidDigit) {
            divergences.push({
              rule_id: rule.id,
              rule_name: rule.name,
              rule_type: rule.rule_type,
              severity,
              item_number: it.item_number,
              field: 'ean_gtin',
              expected: 'Código de barras EAN/GTIN válido',
              actual: ean || 'SEM GTIN',
              message: `Item ${it.item_number} (${it.description}): ${missing ? 'sem código de barras GTIN/EAN' : `GTIN inválido (${ean})`}.`,
            });
          }
        }
        break;
      }

      case 'supplier_whitelist': {
        const allowed = normalizeCodeList(cfg.cnpjs).map(cleanDigits).filter(Boolean);
        if (allowed.length === 0) break;
        const sup = cleanDigits(invoiceData.supplier_cnpj);
        if (!allowed.includes(sup)) {
          divergences.push({
            rule_id: rule.id,
            rule_name: rule.name,
            rule_type: rule.rule_type,
            severity,
            item_number: null,
            field: 'supplier_cnpj',
            expected: 'Fornecedor homologado',
            actual: sup,
            message: `Fornecedor ${invoiceData.supplier_name} (${sup}) não está na lista de fornecedores homologados.`,
          });
        }
        break;
      }

      case 'supplier_blacklist': {
        const blocked = normalizeCodeList(cfg.cnpjs).map(cleanDigits).filter(Boolean);
        const sup = cleanDigits(invoiceData.supplier_cnpj);
        if (blocked.includes(sup)) {
          divergences.push({
            rule_id: rule.id,
            rule_name: rule.name,
            rule_type: rule.rule_type,
            severity,
            item_number: null,
            field: 'supplier_cnpj',
            expected: 'Fornecedor sem restrição cadastral',
            actual: sup,
            message: `Fornecedor ${invoiceData.supplier_name} (${sup}) está bloqueado pela regra "${rule.name}".`,
          });
        }
        break;
      }

      case 'uf_allowed': {
        const allowed = normalizeCodeList(cfg.ufs);
        if (allowed.length === 0) break;
        const uf = String(invoiceData.supplier_uf || '').trim().toUpperCase();
        if (!allowed.includes(uf)) {
          divergences.push({
            rule_id: rule.id,
            rule_name: rule.name,
            rule_type: rule.rule_type,
            severity,
            item_number: null,
            field: 'supplier_uf',
            expected: `UF em [${allowed.join(', ')}]`,
            actual: uf || '(vazio)',
            message: `UF do emitente (${uf || 'vazia'}) não permitida para entrada automática.`,
          });
        }
        break;
      }

      case 'tax_consistency': {
        const tolerance = Number(cfg.tolerance ?? 0.5);
        const sumItems = items.reduce((acc, it) => acc + Number(it.total_value || 0), 0);
        const expectedTotal =
          sumItems +
          Number(invoiceData.total_freight || 0) +
          Number(invoiceData.total_icms_st || 0) +
          Number(invoiceData.total_ipi || 0) -
          Number(invoiceData.total_discount || 0);
        const diff = Math.abs(expectedTotal - Number(invoiceData.total_value || 0));
        if (items.length > 0 && diff > tolerance) {
          divergences.push({
            rule_id: rule.id,
            rule_name: rule.name,
            rule_type: rule.rule_type,
            severity,
            item_number: null,
            field: 'total_value',
            expected: `R$ ${expectedTotal.toFixed(2)} (± R$ ${tolerance.toFixed(2)})`,
            actual: `R$ ${Number(invoiceData.total_value || 0).toFixed(2)}`,
            message: `Inconsistência matemática nos totais da NF-e: diferença de R$ ${diff.toFixed(2)} entre soma de itens/impostos e valor total.`,
          });
        }
        break;
      }

      case 'max_item_discount_pct': {
        const maxPct = Number(cfg.max_pct ?? 20);
        for (const it of items) {
          const base = Number(it.total_value || 0);
          const disc = Number(it.discount_value || 0);
          if (base > 0 && disc > 0) {
            const pct = (disc / base) * 100;
            if (pct > maxPct) {
              divergences.push({
                rule_id: rule.id,
                rule_name: rule.name,
                rule_type: rule.rule_type,
                severity,
                item_number: it.item_number,
                field: 'discount_value',
                expected: `Desconto <= ${maxPct}%`,
                actual: `${pct.toFixed(2)}%`,
                message: `Item ${it.item_number} (${it.description}): desconto de ${pct.toFixed(2)}% excede o limite de ${maxPct}%.`,
              });
            }
          }
        }
        break;
      }

      case 'st_audit': {
        const targetNcms = normalizeCodeList(cfg.ncms || cfg.codes).map(cleanDigits).filter(Boolean);
        const checkPurchase = cfg.check_purchase !== false;
        const checkSale = cfg.check_sale !== false;
        for (const it of items) {
          const ncm = cleanDigits(it.ncm);
          if (targetNcms.length > 0 && !targetNcms.some((p) => ncm.startsWith(p))) continue;
          const shouldHaveSt =
            (operationType === 'entrada' && checkPurchase) ||
            (operationType === 'saida' && checkSale);
          if (shouldHaveSt && !itemHasSt(it)) {
            divergences.push({
              rule_id: rule.id,
              rule_name: rule.name,
              rule_type: rule.rule_type,
              severity,
              item_number: it.item_number,
              field: 'icms_st_value',
              expected: 'ICMS-ST destacado ou CST/CSOSN de ST',
              actual: `CST ${it.cst_csosn || 'vazio'} / ST R$ ${Number(it.icms_st_value || 0).toFixed(2)}`,
              message: `Item ${it.item_number} (${it.description}, NCM ${ncm || 'vazio'}): ${operationType === 'saida' ? 'venda' : 'compra'} sem ST pela regra "${rule.name}".`,
            });
          }
        }
        break;
      }

      case 'classtrib_required': {
        const allowed = normalizeCodeList(cfg.codes);
        for (const it of items) {
          const ct = String(it.c_class_trib || '').trim();
          if (!ct || (allowed.length > 0 && !allowed.includes(ct.toUpperCase()))) {
            divergences.push({
              rule_id: rule.id,
              rule_name: rule.name,
              rule_type: rule.rule_type,
              severity,
              item_number: it.item_number,
              field: 'c_class_trib',
              expected: allowed.length > 0 ? `cClassTrib em [${allowed.join(', ')}]` : 'cClassTrib preenchido',
              actual: ct || '(vazio)',
              message: `Item ${it.item_number} (${it.description}): cClassTrib ${ct ? `"${ct}" não autorizado` : 'ausente'}.`,
            });
          }
        }
        break;
      }

      case 'ibs_cbs_consistency': {
        const tolerance = Number(cfg.tolerance ?? 0.5);
        for (const it of items) {
          const bc = Number(it.ibscbs_bc || 0);
          if (bc <= 0) continue;
          const ibsCalc = (bc * Number(it.ibs_uf_rate || 0) + bc * Number(it.ibs_mun_rate || 0)) / 100;
          const cbsCalc = (bc * Number(it.cbs_rate || 0)) / 100;
          if (Math.abs(ibsCalc - Number(it.ibs_value || 0)) > tolerance || Math.abs(cbsCalc - Number(it.cbs_value || 0)) > tolerance) {
            divergences.push({
              rule_id: rule.id,
              rule_name: rule.name,
              rule_type: rule.rule_type,
              severity,
              item_number: it.item_number,
              field: 'ibs_cbs',
              expected: `IBS R$ ${ibsCalc.toFixed(2)} / CBS R$ ${cbsCalc.toFixed(2)}`,
              actual: `IBS R$ ${Number(it.ibs_value || 0).toFixed(2)} / CBS R$ ${Number(it.cbs_value || 0).toFixed(2)}`,
              message: `Item ${it.item_number} (${it.description}): divergência no cálculo de IBS/CBS sobre a base R$ ${bc.toFixed(2)}.`,
            });
          }
        }
        break;
      }

      default:
        break;
    }
  }

  // Automatic catalog audit (NCM, ST purchase/sale, cClassTrib, IBS/CBS)
  if (ncmCatalog.length > 0) {
    for (const it of items) {
      const ncm = cleanDigits(it.ncm);
      if (!ncm) continue;
      const cat = ncmCatalog.find((c) => ncm.startsWith(cleanDigits(c.ncm)));
      if (!cat) continue;

      if (operationType === 'entrada' && cat.st_purchase_expected && !itemHasSt(it)) {
        divergences.push({
          rule_id: null,
          rule_name: 'Auditoria ST (Compra)',
          rule_type: 'st_audit',
          severity: 'divergence',
          item_number: it.item_number,
          field: 'icms_st_value',
          expected: 'Compra com ICMS-ST / CST de ST',
          actual: `CST ${it.cst_csosn || 'vazio'} / ST R$ ${Number(it.icms_st_value || 0).toFixed(2)}`,
          message: `Item ${it.item_number} (${it.description}, NCM ${ncm}): compra com direito/exigência de ST no cadastro da empresa, porém NF-e veio sem ST.`,
        });
      }

      if (operationType === 'saida' && cat.st_sale_expected && !itemHasSt(it)) {
        divergences.push({
          rule_id: null,
          rule_name: 'Auditoria ST (Venda)',
          rule_type: 'st_audit',
          severity: 'divergence',
          item_number: it.item_number,
          field: 'icms_st_value',
          expected: 'Venda com ICMS-ST / CST de ST',
          actual: `CST ${it.cst_csosn || 'vazio'} / ST R$ ${Number(it.icms_st_value || 0).toFixed(2)}`,
          message: `Item ${it.item_number} (${it.description}, NCM ${ncm}): venda emitida sem ST, quando o cadastro fiscal prevê saída com Substituição Tributária.`,
        });
      }

      const expectedCst = operationType === 'saida' ? cat.expected_cst_csosn_sale : cat.expected_cst_csosn_purchase;
      if (expectedCst && cleanDigits(it.cst_csosn) !== cleanDigits(expectedCst)) {
        divergences.push({
          rule_id: null,
          rule_name: 'CST/CSOSN Catálogo NCM',
          rule_type: 'st_audit',
          severity: 'warning',
          item_number: it.item_number,
          field: 'cst_csosn',
          expected: `CST/CSOSN ${expectedCst}`,
          actual: it.cst_csosn || '(vazio)',
          message: `Item ${it.item_number} (${it.description}, NCM ${ncm}): CST/CSOSN "${it.cst_csosn || 'vazio'}" difere do parametrizado (${expectedCst}).`,
        });
      }

      if (cat.c_class_trib) {
        const actualCt = String(it.c_class_trib || '').trim();
        const expectedCt = String(cat.c_class_trib).trim();
        if (!actualCt || actualCt !== expectedCt) {
          divergences.push({
            rule_id: null,
            rule_name: 'Auditoria cClassTrib',
            rule_type: 'classtrib_required',
            severity: actualCt ? 'divergence' : 'warning',
            item_number: it.item_number,
            field: 'c_class_trib',
            expected: `cClassTrib ${expectedCt}`,
            actual: actualCt || '(ausente)',
            message: `Item ${it.item_number} (${it.description}, NCM ${ncm}): cClassTrib ${actualCt ? `"${actualCt}" diverge de "${expectedCt}"` : `ausente (esperado "${expectedCt}")`}.`,
          });
        }
      }

      const bc = Number(it.ibscbs_bc || 0);
      if (bc > 0) {
        if (Number(cat.ibs_rate || 0) > 0) {
          const expIbs = (bc * Number(cat.ibs_rate)) / 100;
          if (Math.abs(expIbs - Number(it.ibs_value || 0)) > 0.5) {
            divergences.push({
              rule_id: null,
              rule_name: 'Auditoria IBS (Catálogo)',
              rule_type: 'ibs_cbs_consistency',
              severity: 'warning',
              item_number: it.item_number,
              field: 'ibs_value',
              expected: `IBS R$ ${expIbs.toFixed(2)} (${Number(cat.ibs_rate).toFixed(2)}%)`,
              actual: `IBS R$ ${Number(it.ibs_value || 0).toFixed(2)}`,
              message: `Item ${it.item_number} (${it.description}, NCM ${ncm}): IBS R$ ${Number(it.ibs_value || 0).toFixed(2)} diverge da alíquota cadastrada (${Number(cat.ibs_rate).toFixed(2)}%).`,
            });
          }
        }
        if (Number(cat.cbs_rate || 0) > 0) {
          const expCbs = (bc * Number(cat.cbs_rate)) / 100;
          if (Math.abs(expCbs - Number(it.cbs_value || 0)) > 0.5) {
            divergences.push({
              rule_id: null,
              rule_name: 'Auditoria CBS (Catálogo)',
              rule_type: 'ibs_cbs_consistency',
              severity: 'warning',
              item_number: it.item_number,
              field: 'cbs_value',
              expected: `CBS R$ ${expCbs.toFixed(2)} (${Number(cat.cbs_rate).toFixed(2)}%)`,
              actual: `CBS R$ ${Number(it.cbs_value || 0).toFixed(2)}`,
              message: `Item ${it.item_number} (${it.description}, NCM ${ncm}): CBS R$ ${Number(it.cbs_value || 0).toFixed(2)} diverge da alíquota cadastrada (${Number(cat.cbs_rate).toFixed(2)}%).`,
            });
          }
        }
      }
    }
  }

  const blockingCount = divergences.filter((d) => d.severity === 'divergence').length;
  return {
    divergences,
    blockingCount,
    hasDivergence: blockingCount > 0,
  };
}

module.exports = {
  evaluateBusinessRules,
};
