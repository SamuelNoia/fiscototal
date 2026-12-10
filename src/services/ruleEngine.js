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

/**
 * Evaluates all active business rules configured by the accountant for a company
 * against a normalized invoice header + items.
 */
function evaluateBusinessRules(rules, invoiceData, items) {
  const divergences = [];

  for (const rule of rules) {
    if (!rule.active) continue;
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

      default:
        break;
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
