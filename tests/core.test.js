'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  hashPassword,
  verifyPassword,
  signToken,
  verifyToken,
  encryptBuffer,
  decryptBuffer,
  isValidCnpj,
  isValidGtin,
} = require('../src/utils/crypto');
const { buildSimulatedNFeXml, parseNFeXml } = require('../src/utils/xmlParser');
const { evaluateBusinessRules } = require('../src/services/ruleEngine');
const { generateDanfePdf } = require('../src/utils/pdfGenerator');

test('CNPJ and GTIN validation', () => {
  assert.equal(isValidCnpj('12345678000195'), true);
  assert.equal(isValidCnpj('11111111111111'), false);
  assert.equal(isValidGtin('7891234567895'), true);
  assert.equal(isValidGtin('7891234567890'), false);
});

test('Password hashing, HMAC tokens, and AES-256-GCM encryption', () => {
  const hash = hashPassword('SenhaForte@2026');
  assert.equal(verifyPassword('SenhaForte@2026', hash), true);
  assert.equal(verifyPassword('Errada', hash), false);

  const token = signToken({ uid: 42, role: 'accountant' });
  const decoded = verifyToken(token);
  assert.equal(decoded.uid, 42);
  assert.equal(decoded.role, 'accountant');

  const secret = Buffer.from('CertificadoPfxBinarioSimulado');
  const enc = encryptBuffer(secret);
  const dec = decryptBuffer(enc);
  assert.deepEqual(dec, secret);
});

test('NF-e XML builder and parser roundtrip', () => {
  const xml = buildSimulatedNFeXml({
    accessKey: '35261211222333000181550010000104211123456789',
    nfeNumber: '10421',
    supplier: { cnpj: '11222333000181', name: 'Fornecedor Teste Ltda', uf: 'SP' },
    recipient: { cnpj: '12345678000195', razao_social: 'Empresa Destino Ltda', uf: 'SP' },
    items: [
      {
        product_code: 'P01',
        ean_gtin: '7891234567895',
        description: 'Produto Teste',
        ncm: '84713019',
        cfop: '5102',
        cst_csosn: '00',
        unit: 'UN',
        quantity: 2,
        unit_value: 150,
        total_value: 300,
        icms_value: 54,
        pis_value: 4.95,
        cofins_value: 22.8,
      },
    ],
  });

  const parsed = parseNFeXml(xml);
  assert.equal(parsed.kind, 'procNFe');
  assert.equal(parsed.nfe_number, '10421');
  assert.equal(parsed.supplier_cnpj, '11222333000181');
  assert.equal(parsed.dest_cnpj, '12345678000195');
  assert.equal(parsed.items.length, 1);
  assert.equal(parsed.items[0].cfop, '5102');
  assert.equal(parsed.totals.total_value, 300);
});

test('Rule engine detects divergences and approves clean invoices', () => {
  const rules = [
    { id: 1, name: 'CFOP Permitido', rule_type: 'cfop_allowed', config: { codes: ['5102', '6102'] }, severity: 'divergence', active: true },
    { id: 2, name: 'GTIN Obrigatório', rule_type: 'require_gtin', config: { validate_check_digit: true }, severity: 'divergence', active: true },
    { id: 3, name: 'Alçada 10k', rule_type: 'max_invoice_value', config: { max_value: 10000 }, severity: 'divergence', active: true },
  ];

  const clean = evaluateBusinessRules(
    rules,
    { total_value: 1500, supplier_cnpj: '11222333000181' },
    [{ item_number: 1, description: 'Item OK', cfop: '5102', ncm: '84713019', ean_gtin: '7891234567895', total_value: 1500 }]
  );
  assert.equal(clean.hasDivergence, false);

  const bad = evaluateBusinessRules(
    rules,
    { total_value: 12000, supplier_cnpj: '11222333000181' },
    [{ item_number: 1, description: 'Item Divergente', cfop: '6949', ncm: '84713019', ean_gtin: 'SEM GTIN', total_value: 12000 }]
  );
  assert.equal(bad.hasDivergence, true);
  assert.equal(bad.blockingCount, 3);
});

test('Pure JS PDF 1.4 DANFE generator produces valid PDF bytes', () => {
  const pdf = generateDanfePdf({
    invoice: {
      nfe_number: '10421',
      series: '1',
      access_key: '35261211222333000181550010000104211123456789',
      issued_at: new Date().toISOString(),
      supplier_name: 'Fornecedor Teste Ltda',
      supplier_cnpj: '11222333000181',
      status: 'pronta_entrada',
      source: 'sefaz',
      total_products: 300,
      total_freight: 0,
      total_discount: 0,
      total_icms: 54,
      total_icms_st: 0,
      total_ipi: 0,
      total_value: 300,
      divergence_count: 0,
    },
    company: { razao_social: 'Empresa Destino Ltda', cnpj: '12345678000195', uf: 'SP', ie: '110042490114' },
    items: [
      {
        item_number: 1,
        product_code: 'P01',
        ean_gtin: '7891234567895',
        description: 'Produto Teste',
        ncm: '84713019',
        cst_csosn: '00',
        cfop: '5102',
        unit: 'UN',
        quantity: 2,
        unit_value: 150,
        total_value: 300,
        fiscal_adjusted: true,
      },
    ],
  });

  const text = pdf.toString('latin1');
  assert.equal(text.startsWith('%PDF-1.4'), true);
  assert.equal(text.includes('%%EOF'), true);
  assert.equal(text.includes('DANFE'), true);
});
