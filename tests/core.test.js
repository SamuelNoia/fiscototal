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

  const sanitizedMatch = evaluateBusinessRules(
    [
      { id: 4, name: 'NCM Autorizado', rule_type: 'ncm_allowed', config: { codes: ['8517.62.34'] }, severity: 'divergence', active: true },
      { id: 5, name: 'CST Permitido', rule_type: 'cst_csosn_allowed', config: { codes: ['0-0', '6.0'] }, severity: 'divergence', active: true },
    ],
    { total_value: 500, supplier_cnpj: '11222333000181' },
    [{ item_number: 1, description: 'Switch', cfop: '5.102', ncm: '8517.62.34', cst_csosn: '6-0', ean_gtin: '7891234567895', total_value: 500 }]
  );
  assert.equal(sanitizedMatch.hasDivergence, false);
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

test('Extended NF-e XML extracts IBS/CBS/cClassTrib, billing duplicates, and freight/volumes', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
  <nfeProc versao="4.00"><NFe><infNFe Id="NFe35261200469860000179550010003020781760373241" versao="4.00">
    <ide><natOp>VENDA PROD.ESTABELEC.</natOp><mod>55</mod><serie>1</serie><nNF>302078</nNF><dhEmi>2026-12-09T13:25:48-03:00</dhEmi><tpNF>1</tpNF></ide>
    <emit><CNPJ>00469860000179</CNPJ><xNome>LAMESA CABOS ELETRICOS LTDA</xNome><enderEmit><xLgr>RUA LAMESA</xLgr><nro>414</nro><xBairro>JD SAO MARCOS</xBairro><xMun>S J BOA VISTA</xMun><UF>SP</UF><CEP>13876023</CEP></enderEmit><IE>639056856111</IE><CRT>3</CRT></emit>
    <dest><CNPJ>25163870000102</CNPJ><xNome>SEGTEC SERVICOS E TECNOLOGIA LTDA</xNome><enderDest><xLgr>AV DR ALFREDO AMANCIO</xLgr><nro>0</nro><xBairro>CIDADE JARDIM</xBairro><xMun>PARAUAPEBAS</xMun><UF>PA</UF><CEP>68515000</CEP></enderDest><IE>155310208</IE></dest>
    <det nItem="1">
      <prod><cProd>0145</cProd><cEAN>7891234567895</cEAN><xProd>CABO FLEXIVEL</xProd><NCM>85444900</NCM><CFOP>6101</CFOP><uCom>MT</uCom><qCom>500</qCom><vUnCom>9.2179</vUnCom><vProd>4608.95</vProd></prod>
      <imposto>
        <ICMS><ICMS00><orig>0</orig><CST>00</CST><vBC>4608.95</vBC><pICMS>7.00</pICMS><vICMS>322.63</vICMS></ICMS00></ICMS>
        <PIS><PISAliq><CST>01</CST><vBC>4608.95</vBC><pPIS>1.65</pPIS><vPIS>76.05</vPIS></PISAliq></PIS>
        <COFINS><COFINSAliq><CST>01</CST><vBC>4608.95</vBC><pCOFINS>7.60</pCOFINS><vCOFINS>350.28</vCOFINS></COFINSAliq></COFINS>
        <IBSCBS><CST>000</CST><cClassTrib>000001</cClassTrib><gIBSCBS><vBC>3889.84</vBC><gIBSUF><pIBSUF>0.10</pIBSUF><vIBSUF>3.89</vIBSUF></gIBSUF><gIBSMun><pIBSMun>0.00</pIBSMun><vIBSMun>0.00</vIBSMun></gIBSMun><gCBS><pCBS>0.90</pCBS><vCBS>35.01</vCBS></gCBS></gIBSCBS></IBSCBS>
      </imposto>
    </det>
    <total>
      <ICMSTot><vBC>4608.95</vBC><vICMS>322.63</vICMS><vProd>4608.95</vProd><vFrete>0.00</vFrete><vDesc>0.00</vDesc><vPIS>76.05</vPIS><vCOFINS>350.28</vCOFINS><vNF>4608.95</vNF></ICMSTot>
      <IBSCBSTot><vBCIBSCBS>3889.84</vBCIBSCBS><gIBS><vIBS>3.89</vIBS><gIBSUF><vIBSUF>3.89</vIBSUF></gIBSUF><gIBSMun><vIBSMun>0.00</vIBSMun></gIBSMun></gIBS><gCBS><vCBS>35.01</vCBS></gCBS></IBSCBSTot>
    </total>
    <transp><modFrete>0</modFrete><transporta><CPF>27339286861</CPF><xNome>FERNANDO CARVALHO</xNome><xMun>SAO JOAO DA BOA VISTA</xMun><UF>SP</UF></transporta><vol><qVol>10</qVol><esp>VOLUMES</esp><pesoL>1846.410</pesoL><pesoB>2056.410</pesoB></vol></transp>
    <cobr><fat><nFat>302078</nFat><vOrig>4608.95</vOrig><vDesc>0.00</vDesc><vLiq>4608.95</vLiq></fat><dup><nDup>001</nDup><dVenc>2027-01-06</dVenc><vDup>2304.48</vDup></dup><dup><nDup>002</nDup><dVenc>2027-01-13</dVenc><vDup>2304.47</vDup></dup></cobr>
    <infAdic><infCpl>DOCUMENTO EMITIDO POR ME OU EPP</infCpl></infAdic>
  </infNFe></NFe></nfeProc>`;

  const p = parseNFeXml(xml);
  assert.equal(p.totals.total_ibs_uf, 3.89);
  assert.equal(p.totals.total_cbs, 35.01);
  assert.equal(p.items[0].c_class_trib, '000001');
  assert.equal(p.billing.duplicatas.length, 2);
  assert.equal(p.transport.mod_frete, '0');
  assert.equal(p.transport.volumes[0].peso_bruto, 2056.41);
  assert.equal(p.additional_info.inf_cpl, 'DOCUMENTO EMITIDO POR ME OU EPP');

  const pdf = generateDanfePdf({
    invoice: { ...p, status: 'pronta_entrada', total_products: p.totals.total_products, total_value: p.totals.total_value },
    company: { razao_social: 'SEGTEC', cnpj: '25163870000102', uf: 'PA', ie: '155310208' },
    items: p.items,
    xmlDetails: p,
  });
  const pdfText = pdf.toString('latin1');
  assert.equal(pdfText.includes('FATURA / DUPLICATA'), true);
  assert.equal(pdfText.includes('REFORMA TRIBUT'), true);
  assert.equal(pdfText.includes('cClassTrib 000001'), true);
});

test('Backup archive parser validates SHA-256 integrity and rejects tampering', () => {
  const zlib = require('zlib');
  const crypto = require('crypto');
  const { parseBackupBuffer, BACKUP_FORMAT } = require('../src/services/backupService');

  const data = { users: [{ id: 1, email: 'admin@fiscototal.com.br' }], companies: [] };
  const sha256 = crypto.createHash('sha256').update(JSON.stringify(data)).digest('hex');
  const payload = {
    meta: { format: BACKUP_FORMAT, app_version: '1.1.0', created_at: new Date().toISOString(), row_counts: { users: 1 }, sha256 },
    data,
  };
  const gz = zlib.gzipSync(Buffer.from(JSON.stringify(payload), 'utf8'));
  const parsed = parseBackupBuffer(gz);
  assert.equal(parsed.data.users[0].email, 'admin@fiscototal.com.br');

  const tampered = { ...payload, data: { users: [{ id: 1, email: 'hacker@test' }], companies: [] } };
  const gzBad = zlib.gzipSync(Buffer.from(JSON.stringify(tampered), 'utf8'));
  assert.throws(() => parseBackupBuffer(gzBad), /SHA-256/);
});

test('Summary resNFe and manual divergence helpers expose explicit reasons', () => {
  const {
    isSummaryInvoice,
    buildSummaryDivergence,
    buildManualDivergence,
    formatDivergenceReasons,
  } = require('../src/services/invoiceService');

  assert.equal(isSummaryInvoice({ original_snapshot: { nature_op: 'RESUMO_SEFAZ' } }), true);
  assert.equal(isSummaryInvoice({ original_snapshot: { nature_op: 'VENDA' } }), false);

  const sumDiv = buildSummaryDivergence();
  assert.equal(sumDiv.rule_type, 'sefaz_summary');
  assert.equal(sumDiv.rule_name.includes('resNFe'), true);

  const manDiv = buildManualDivergence('Conferir alíquota interestadual de ICMS');
  assert.equal(manDiv.rule_type, 'manual_analysis');
  assert.equal(manDiv.message, 'Conferir alíquota interestadual de ICMS');

  const formatted = formatDivergenceReasons([sumDiv, manDiv]);
  assert.equal(formatted.includes('Resumo SEFAZ (resNFe)'), true);
  assert.equal(formatted.includes('Conferir alíquota interestadual de ICMS'), true);
});

test('SEFAZ Ciencia (210210) builder generates valid enveloped RSA-SHA1 XMLDSig', () => {
  const crypto = require('crypto');
  const { buildCienciaEnvEventoXml } = require('../src/services/sefazService');

  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const fakeCertPem = '-----BEGIN CERTIFICATE-----\nTUlJRkZBS0VDRVJU\n-----END CERTIFICATE-----';

  const xml = buildCienciaEnvEventoXml({
    tpAmb: '1',
    cnpj: '25.163.870/0001-02',
    accessKey: '15261208605022000197550020000026611370259814',
    certPem: fakeCertPem,
    keyPem: privateKey,
    dhEvento: '2026-12-12T12:00:00-03:00',
  });

  assert.equal(xml.includes('<tpEvento>210210</tpEvento>'), true);
  assert.equal(xml.includes('<cOrgao>91</cOrgao>'), true);
  assert.equal(xml.includes('<descEvento>Ciencia da Operacao</descEvento>'), true);

  const sigInfoMatch = xml.match(/<SignedInfo>([\s\S]*?)<\/SignedInfo>/);
  const sigValMatch = xml.match(/<SignatureValue>([^<]+)<\/SignatureValue>/);
  assert.ok(sigInfoMatch && sigValMatch);

  const canonicalSignedInfo = `<SignedInfo xmlns="http://www.w3.org/2000/09/xmldsig#">${sigInfoMatch[1]}</SignedInfo>`;
  const verifier = crypto.createVerify('RSA-SHA1');
  verifier.update(canonicalSignedInfo, 'utf8');
  assert.equal(verifier.verify(publicKey, sigValMatch[1], 'base64'), true);
});

test('Rule engine audits ST purchase/sale, cClassTrib, and IBS/CBS against company NCM catalog', () => {
  const { evaluateBusinessRules } = require('../src/services/ruleEngine');

  const catalog = [
    {
      ncm: '22021000',
      c_class_trib: '000001',
      st_purchase_expected: true,
      st_sale_expected: true,
      ibs_rate: 10,
      cbs_rate: 5,
    },
  ];

  // Purchase without ST when catalog expects ST
  const buyNoSt = evaluateBusinessRules(
    [],
    { operation_type: 'entrada', total_value: 1000 },
    [
      {
        item_number: 1,
        description: 'Refrigerante Lata',
        ncm: '22021000',
        cst_csosn: '000',
        icms_st_value: 0,
        c_class_trib: '000002',
        ibscbs_bc: 1000,
        ibs_value: 50, // expected 100
        cbs_value: 50,
      },
    ],
    { ncmCatalog: catalog }
  );
  assert.equal(buyNoSt.hasDivergence, true);
  assert.equal(buyNoSt.divergences.some((d) => d.rule_type === 'st_audit' && d.message.includes('compra')), true);
  assert.equal(buyNoSt.divergences.some((d) => d.rule_type === 'classtrib_required'), true);
  assert.equal(buyNoSt.divergences.some((d) => d.rule_type === 'ibs_cbs_consistency'), true);

  // Sale without ST when catalog expects ST
  const saleNoSt = evaluateBusinessRules(
    [],
    { operation_type: 'saida', total_value: 500 },
    [{ item_number: 1, description: 'Refrigerante Lata', ncm: '22021000', cst_csosn: '102', icms_st_value: 0, c_class_trib: '000001' }],
    { ncmCatalog: catalog }
  );
  assert.equal(saleNoSt.hasDivergence, true);
  assert.equal(saleNoSt.divergences.some((d) => d.rule_type === 'st_audit' && d.message.includes('venda')), true);

  // Clean purchase with ST (CST 060) and matching cClassTrib/IBS/CBS
  const cleanBuy = evaluateBusinessRules(
    [],
    { operation_type: 'entrada', total_value: 1000 },
    [
      {
        item_number: 1,
        description: 'Refrigerante Lata',
        ncm: '22021000',
        cst_csosn: '060',
        icms_st_value: 0,
        c_class_trib: '000001',
        ibscbs_bc: 1000,
        ibs_value: 100,
        cbs_value: 50,
      },
    ],
    { ncmCatalog: catalog }
  );
  assert.equal(cleanBuy.hasDivergence, false);
  assert.equal(cleanBuy.divergences.length, 0);
});

test('Legal knowledge extractor parses PDF streams and extracts NCM, CST, cClassTrib, ST, and STF/CONFAZ refs', () => {
  const zlib = require('zlib');
  const {
    extractTextFromPdfBuffer,
    extractFiscalInsightsFromText,
  } = require('../src/services/legalKnowledgeService');

  const pdfTextStream = 'BT (STF Tema 1093 - NCM 2202.10.00 CEST 03.007.00 CST 060 Substituicao Tributaria cClassTrib 000001 IBS 10% CBS 5%) Tj ET';
  const compressed = zlib.deflateSync(Buffer.from(pdfTextStream, 'latin1'));
  const fakePdf = Buffer.concat([
    Buffer.from('%PDF-1.4\n1 0 obj\n<< /Length ' + compressed.length + ' /Filter /FlateDecode >>\nstream\n', 'latin1'),
    compressed,
    Buffer.from('\nendstream\nendobj\n%%EOF', 'latin1'),
  ]);

  const extracted = extractTextFromPdfBuffer(fakePdf);
  assert.equal(extracted.includes('2202.10.00'), true);
  assert.equal(extracted.includes('STF Tema 1093'), true);

  const insights = extractFiscalInsightsFromText(extracted, { organ: 'STF', title: 'Tema 1093' });
  assert.equal(insights.references.some((r) => r.includes('STF')), true);
  assert.equal(insights.rules.length, 1);
  assert.equal(insights.rules[0].ncm, '22021000');
  assert.equal(insights.rules[0].cest, '0300700');
  assert.equal(insights.rules[0].cst_csosn, '060');
  assert.equal(insights.rules[0].c_class_trib, '000001');
  assert.equal(insights.rules[0].st_purchase_expected, true);
  assert.equal(insights.rules[0].ibs_rate, 10);
  assert.equal(insights.rules[0].cbs_rate, 5);
});

test('Connector service token hashing and status calculation', () => {
  const {
    generateConnectorToken,
    hashConnectorToken,
    computeConnectorStatus,
  } = require('../src/services/connectorService');

  const tok = generateConnectorToken();
  assert.equal(tok.startsWith('ftc_'), true);
  assert.equal(hashConnectorToken(tok).length, 64);
  assert.equal(computeConnectorStatus({ active: false }), 'inativo');
  assert.equal(computeConnectorStatus({ active: true, last_heartbeat_at: null }), 'aguardando');
  assert.equal(computeConnectorStatus({ active: true, last_heartbeat_at: new Date().toISOString() }), 'online');
  assert.equal(
    computeConnectorStatus({ active: true, last_heartbeat_at: new Date(Date.now() - 120000).toISOString() }),
    'offline'
  );
});

test('Local agent offline queue persists, deduplicates, retries failures, and clears sent items', () => {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const { LocalQueueStore } = require('../agent/src/localStore');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fiscototal-agent-test-'));
  const dbPath = path.join(tmpDir, 'queue.db');
  const store = new LocalQueueStore(dbPath);

  assert.equal(store.enqueue('products', 'dedup_1', { products: [{ erp_code: '1', description: 'Prod A' }] }), true);
  assert.equal(store.enqueue('products', 'dedup_1', { products: [{ erp_code: '1', description: 'Prod A' }] }), false);
  assert.equal(store.getPendingCount(), 1);

  const batch = store.getPendingBatch(10);
  assert.equal(batch.length, 1);
  assert.equal(batch[0].payload.products[0].erp_code, '1');

  store.markFailed([batch[0].id], 'ECONNREFUSED');
  const retried = store.getPendingBatch(10);
  assert.equal(retried[0].attempts, 1);
  assert.equal(retried[0].last_error, 'ECONNREFUSED');

  store.markSent([batch[0].id]);
  assert.equal(store.getPendingCount(), 0);
  if (store.db) store.db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('AI assistant SQL guard enforces read-only SELECT and company_id parameter', () => {
  const { validateSafeSelectSql } = require('../src/services/aiAssistantService');

  const ok = validateSafeSelectSql('```sql\nSELECT nfe_number, total_value FROM invoices WHERE company_id = ANY($1::int[]) LIMIT 10;\n```');
  assert.equal(ok.startsWith('SELECT nfe_number'), true);

  assert.throws(() => validateSafeSelectSql('DELETE FROM invoices WHERE company_id = ANY($1::int[])'), /SELECT ou WITH|bloqueado/);
  assert.throws(() => validateSafeSelectSql('SELECT * FROM invoices; DROP TABLE users'), /Múltiplas instruções/);
  assert.throws(() => validateSafeSelectSql('SELECT * FROM invoices'), /empresas autorizadas/);
});

test('Rule engine respects applies_to for Compras (entrada) vs Vendas (saida)', () => {
  const { evaluateBusinessRules } = require('../src/services/ruleEngine');

  const rules = [
    { id: 1, name: 'CFOP Compra', rule_type: 'cfop_allowed', applies_to: 'entrada', active: true, severity: 'divergence', config: { codes: ['1102'] } },
    { id: 2, name: 'CFOP Venda', rule_type: 'cfop_allowed', applies_to: 'saida', active: true, severity: 'divergence', config: { codes: ['5102'] } },
  ];

  const buyOk = evaluateBusinessRules(rules, { operation_type: 'entrada' }, [{ item_number: 1, description: 'A', cfop: '1102' }]);
  assert.equal(buyOk.hasDivergence, false);

  const saleOk = evaluateBusinessRules(rules, { operation_type: 'saida' }, [{ item_number: 1, description: 'A', cfop: '5102' }]);
  assert.equal(saleOk.hasDivergence, false);

  const saleFail = evaluateBusinessRules(rules, { operation_type: 'saida' }, [{ item_number: 1, description: 'A', cfop: '1102' }]);
  assert.equal(saleFail.hasDivergence, true);
});

test('AI report PDF generator produces valid PDF bytes', () => {
  const { generateAiReportPdf } = require('../src/utils/pdfGenerator');
  const buf = generateAiReportPdf({
    title: 'Relatorio Chat IA - Teste',
    question: 'Tem parafuso agulha?',
    answer: 'Encontrados 14 produtos ativos.',
    columns: ['PRODUTO', 'DESCRICAO', 'ESTOQUE'],
    rows: [{ PRODUTO: '016060', DESCRICAO: 'PARAFUSO PONTO AGULHA', ESTOQUE: 19000 }],
  });
  assert.equal(Buffer.isBuffer(buf), true);
  assert.equal(buf.slice(0, 8).toString('latin1'), '%PDF-1.4');
});

test('AI assistant filters negative/zero stock accurately in snapshots and follow-ups', () => {
  const { applyQuestionFilters } = require('../src/services/aiAssistantService');
  const sample = [
    { CODIGO: '016060', DESCRICAO: 'PARAFUSO PONTO AGULHA', QTD_ESTOQUE: '19000,00' },
    { CODIGO: '004822', DESCRICAO: 'PARAFUSO AUTO BROCANTE', QTD_ESTOQUE: '0,00' },
    { CODIGO: '015830', DESCRICAO: 'PARAFUSO AUTO BROCANTE AGULHA', QTD_ESTOQUE: '-200,00' },
    { CODIGO: '019999', DESCRICAO: 'TELHA FIBROCIMENTO 6MM', QTD_ESTOQUE: '-15,00' },
  ];

  const neg = applyQuestionFilters(sample, 'qual parafuso agulha está com estoque negativo?');
  assert.equal(neg.length, 1);
  assert.equal(neg[0].CODIGO, '015830');

  const telhasNeg = applyQuestionFilters(sample, 'na lista de produtos quais telhas estão com estoque negativo?');
  assert.equal(telhasNeg.length, 1);
  assert.equal(telhasNeg[0].CODIGO, '019999');

  const zero = applyQuestionFilters(sample, 'quais desses estão com estoque zerado?');
  assert.equal(zero.length, 1);
  assert.equal(zero[0].CODIGO, '004822');

  const allNeg1 = applyQuestionFilters(sample, 'produtos com estoque negativo, nesse retorno precisa vim codigo, descrição e estoque atual');
  assert.equal(allNeg1.length, 2);

  const allNeg2 = applyQuestionFilters(sample, 'liste os produtos com estoque negativo e liste com as quantidade atuais');
  assert.equal(allNeg2.length, 2);
});

test('Connector maps PT-BR and BRL formatted SQL rows cleanly without NaN', () => {
  const { mapRowsToErpProducts } = require('../src/services/connectorService');
  const mapped = mapRowsToErpProducts([
    {
      CODIGO: '000020',
      DESCRICAO: 'TRELICA TG-8 12 MTS',
      CODBARRAS: '7890000000201',
      VL_CUSTO_FINAL: 'R$ 1.250,40',
      VL_PRECO_VENDA: 'R$ 1.890,90',
      QTD_ESTOQUE: '-15,50',
      ATIVO: 'SIM',
    },
    {
      CODIGO: '000021',
      DESCRICAO: 'PREGO 15 X 15',
      ESTOQUE_DISPONIVEL: '1.050,00',
    },
  ]);

  assert.equal(mapped.length, 2);
  assert.equal(mapped[0].erp_code, '000020');
  assert.equal(mapped[0].cost_price, 1250.4);
  assert.equal(mapped[0].sale_price, 1890.9);
  assert.equal(mapped[0].stock_qty, -15.5);
  assert.equal(mapped[0].active_flag, 'S');
  assert.equal(mapped[1].stock_qty, 1050);
});

test('Agent collectXmlFolder scans nested Year/Month/Series folders recursively and skips non-NFe XMLs', () => {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const { LocalQueueStore } = require('../agent/src/localStore');
  const { collectXmlFolder } = require('../agent/src/adapters/erpAdapter');

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fiscototal-xml-nested-'));
  const serieA = path.join(tmpRoot, '2026', '12', 'Serie_002', '0000');
  const serieB = path.join(tmpRoot, '2025', '11', 'Serie_001', '0000');
  fs.mkdirSync(serieA, { recursive: true });
  fs.mkdirSync(serieB, { recursive: true });

  fs.writeFileSync(path.join(serieA, 'nfe1.xml'), '<nfeProc><NFe><infNFe Id="NFe1"></infNFe></NFe></nfeProc>', 'utf8');
  fs.writeFileSync(path.join(serieA, 'evento-sit.xml'), '<retConsSitNFe><cStat>100</cStat></retConsSitNFe>', 'utf8');
  fs.writeFileSync(path.join(serieB, 'nfe2.xml'), '<nfeProc><NFe><infNFe Id="NFe2"></infNFe></NFe></nfeProc>', 'utf8');

  const store = new LocalQueueStore(path.join(tmpRoot, 'queue.db'));
  const cfg = { xmlFolder: { enabled: true, path: tmpRoot, maxPerCycle: 1 } };

  // Cycle 1 queues 1st NFe (2026/12 first) and skips auxiliary -sit.xml
  assert.equal(collectXmlFolder(cfg, store), 1);
  // Cycle 2 advances past already-seen 2026/12 NFe and queues 2025/11 NFe
  assert.equal(collectXmlFolder(cfg, store), 1);
  // Cycle 3 finds nothing new
  assert.equal(collectXmlFolder(cfg, store), 0);
  assert.equal(store.getPendingCount(), 2);

  if (store.db) store.db.close();
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

test('Agent self-update version comparison and release metadata work accurately', () => {
  const { compareSemver, buildAgentReleaseInfo, LATEST_AGENT_VERSION } = require('../src/services/connectorService');
  const { compareSemver: agentSemver } = require('../agent/src/index');

  assert.equal(compareSemver('1.1.0', '1.0.0'), 1);
  assert.equal(compareSemver('1.1.0', '1.1.0'), 0);
  assert.equal(compareSemver('1.0.9', '1.1.0'), -1);
  assert.equal(agentSemver('v1.2.0', '1.1.0'), 1);

  const relDefault = buildAgentReleaseInfo({ db_config: {} });
  assert.equal(relDefault.latest_version, LATEST_AGENT_VERSION);
  assert.equal(relDefault.auto_update, true);

  const relDisabled = buildAgentReleaseInfo({ db_config: { auto_update: false } });
  assert.equal(relDisabled.auto_update, false);
});

test('AI assistant isolates specific purchased item inside multi-item NF-es and computes exact BRL summary', () => {
  const { applyQuestionFilters, extractSearchKeywords, buildAnalyticalSummary } = require('../src/services/aiAssistantService');

  const question = 'preciso da relação de compra do produto bobina galvalume com o numero da nota fiscal da compra';
  assert.deepEqual(extractSearchKeywords(question), ['bobina', 'galvalume']);

  // Simulate multi-item NF-e #4510 (bobina + parafuso + telha galvalume) and NF-e #4588 (bobina + perfil)
  const invoiceItems = [
    { NUMERO_NF: '4510', PRODUTO: 'BOBINA GALVALUME 0,43MM AZ150', UN: 'KG', QUANTIDADE: '10.000,00', VL_TOTAL_ITEM: 'R$ 95.000,00' },
    { NUMERO_NF: '4510', PRODUTO: 'PARAFUSO AUTO BROCANTE 5,5X25', UN: 'UN', QUANTIDADE: '5.000,00', VL_TOTAL_ITEM: 'R$ 3.500,00' },
    { NUMERO_NF: '4510', PRODUTO: 'TELHA GALVALUME TRAPEZIO 6M', UN: 'PC', QUANTIDADE: '40,00', VL_TOTAL_ITEM: 'R$ 12.000,00' },
    { NUMERO_NF: '4588', PRODUTO: 'BOBINA GALVALUME 0,50MM', UN: 'KG', QUANTIDADE: '2.500,00', VL_TOTAL_ITEM: 'R$ 23.750,00' },
    { NUMERO_NF: '4588', PRODUTO: 'PERFIL U ENRIJECIDO 100X40', UN: 'PC', QUANTIDADE: '100,00', VL_TOTAL_ITEM: 'R$ 18.000,00' },
  ];

  const isolated = applyQuestionFilters(invoiceItems, question);
  assert.equal(isolated.length, 2);
  assert.equal(isolated[0].PRODUTO, 'BOBINA GALVALUME 0,43MM AZ150');
  assert.equal(isolated[1].PRODUTO, 'BOBINA GALVALUME 0,50MM');

  const summary = buildAnalyticalSummary(isolated);
  assert.match(summary, /Notas Fiscais distintas: 2 \(NFs: 4510, 4588\)/);
  assert.match(summary, /12\.500,00 KG/);
  assert.match(summary, /R\$ 118\.750,00/);
  assert.match(summary, /R\$ 9,50/);
});

test('AI assistant extracts year filter cleanly and normalizes Google Gemini model name', () => {
  const { extractSearchKeywords, extractYearFilter, normalizeGoogleModelName } = require('../src/services/aiAssistantService');

  const q = 'no ano de 2026 teve compra de ZINCO GALVALUME?';
  assert.equal(extractYearFilter(q), 2026);
  assert.deepEqual(extractSearchKeywords(q), ['zinco', 'galvalume']);
  assert.equal(normalizeGoogleModelName('gemini-3.5-flash-lite'), 'gemini-2.5-flash');
  assert.equal(normalizeGoogleModelName('gemini-2.5-pro'), 'gemini-2.5-pro');
});

test('DANFE PDF generator prints real XML customer <dest> on outgoing sales invoices (saida)', () => {
  const { generateDanfePdf } = require('../src/utils/pdfGenerator');

  const pdfBuf = generateDanfePdf({
    company: {
      razao_social: 'W. SOUTO OLIVEIRA INDUSTRIA DE METAIS LTDA',
      cnpj: '62552207000126',
      uf: 'PA',
      ie: '750501596',
    },
    invoice: {
      access_key: '15261262552207000126550020000007991896262090',
      nfe_number: '799',
      series: '2',
      issued_at: '2026-12-17T10:32:08-03:00',
      operation_type: 'saida',
      status: 'entrada_realizada',
      supplier_name: 'W. SOUTO OLIVEIRA INDUSTRIA DE METAIS LTDA',
      supplier_cnpj: '62552207000126',
      supplier_ie: '750501596',
      supplier_uf: 'PA',
      total_products: 2936.36,
      total_discount: 568.76,
      total_value: 2367.6,
      current_data: {
        tp_nf: '1',
        nature_op: 'VENDA DE MERCADORIA ESTADUAL - S.F / S.E',
        dest_name: 'REFRIMAQUINAS COMERCIO DE MAQUINAS PECAS E EQUIPAM',
        dest_cnpj: '54756989000197',
        dest_ie: '159513766',
        dest_uf: 'PA',
        dest_address: {
          logradouro: 'QUADRA TRINTA E SETE',
          numero: '33',
          complemento: 'LOTE 33',
          bairro: 'NOVA MARABA',
          municipio: 'Maraba',
          uf: 'PA',
          cep: '68506370',
          fone: '9433235858',
        },
      },
    },
    items: [
      {
        item_number: 1,
        product_code: '015595',
        description: 'TELHA GALVALUME TRAPEZIO 3 MTS (0,43 MM)',
        ncm: '73089010',
        cfop: '5405',
        cst_csosn: '500',
        unit: 'UN',
        quantity: 14,
        unit_value: 183.3,
        total_value: 2566.2,
      },
    ],
  });

  const pdfStr = pdfBuf.toString('latin1');
  assert.match(pdfStr, /REFRIMAQUINAS COMERCIO DE MAQUINAS PECAS E EQUIPAM/);
  assert.match(pdfStr, /54\.756\.989\/0001-97/);
  assert.match(pdfStr, /159513766/);
  assert.match(pdfStr, /FiscoTotal: VENDA CONFERIDA/);
});

test('Sale SQL x XML comparison matches zero-padded NUMERO_NF, discounts, and CRT/CST and flags real mismatches', () => {
  const { compareSaleSqlWithXml, buildSqlXmlDivergence } = require('../src/services/invoiceService');

  const sqlSnapshot = {
    access_key: '15261238380250000177550020000020861623918760',
    nfe_number: '0002086',
    series: '2',
    order_number: '0002805',
    dest_cnpj: '62955505462454',
    totals: {
      total_products: 6192.56,
      total_discount: 1232.56,
      total_freight: 0,
      total_value: 4960.0,
      total_icms: 942.39,
      total_icms_st: 0,
      total_ipi: 0,
      total_pis: 66.28,
      total_cofins: 305.34,
    },
    items: [
      {
        item_number: 1,
        product_code: '022499',
        ncm: '73181400',
        cfop: '5102',
        cst_csosn: '00',
        quantity: 300,
        unit_value: 0.4,
        total_value: 120,
        gross_value: 120,
        discount_value: 23.88,
        icms_value: 18.26,
      },
      {
        item_number: 2,
        product_code: '001401',
        ncm: '72106100',
        cfop: '5102',
        cst_csosn: '00',
        quantity: 120,
        unit_value: 49,
        total_value: 5880,
        gross_value: 5880,
        discount_value: 1170.35,
        icms_value: 894.83,
      },
      {
        item_number: 3,
        product_code: '021471',
        ncm: '72106100',
        cfop: '5102',
        cst_csosn: '00',
        quantity: 8,
        unit_value: 24.07,
        total_value: 192.56,
        gross_value: 192.56,
        discount_value: 38.33,
        icms_value: 29.3,
      },
    ],
  };

  const xmlParsed = {
    access_key: '15261238380250000177550020000020861623918760',
    nfe_number: '2086',
    series: '2',
    dest_cnpj: '62955505462454',
    totals: {
      total_products: 6192.56,
      total_discount: 1232.56,
      total_freight: 0,
      total_value: 4960.0,
      total_icms: 942.39,
      total_icms_st: 0,
      total_ipi: 0,
      total_pis: 66.28,
      total_cofins: 305.34,
    },
    items: [
      { item_number: 1, product_code: '022499', ncm: '73181400', cfop: '5102', cst_csosn: '00', quantity: 300, unit_value: 0.4, total_value: 120, discount_value: 23.88, icms_value: 18.26 },
      { item_number: 2, product_code: '001401', ncm: '72106100', cfop: '5102', cst_csosn: '00', quantity: 120, unit_value: 49, total_value: 5880, discount_value: 1170.35, icms_value: 894.83 },
      { item_number: 3, product_code: '021471', ncm: '72106100', cfop: '5102', cst_csosn: '00', quantity: 8, unit_value: 24.07, total_value: 192.56, discount_value: 38.33, icms_value: 29.3 },
    ],
  };

  const matched = compareSaleSqlWithXml(sqlSnapshot, xmlParsed);
  assert.equal(matched.status, 'matched');
  assert.equal(matched.difference_count, 0);

  const divergentXml = {
    ...xmlParsed,
    totals: { ...xmlParsed.totals, total_value: 5100.0 },
    items: [
      { ...xmlParsed.items[0], cfop: '5405' },
      xmlParsed.items[1],
      xmlParsed.items[2],
    ],
  };
  const mismatch = compareSaleSqlWithXml(sqlSnapshot, divergentXml);
  assert.equal(mismatch.status, 'divergent');
  assert.equal(mismatch.difference_count, 2);
  const divRule = buildSqlXmlDivergence(mismatch);
  assert.equal(divRule.rule_type, 'sql_xml_mismatch');
  assert.match(divRule.message, /Valor Total NF/);
  assert.match(divRule.message, /CFOP/);
});

test('PDF access key extractor and Agent collectPdfFolder detect 44-digit NF-e keys from filenames, sibling XMLs, and PDF streams', () => {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const zlib = require('zlib');
  const { extractAccessKeyFromPdfBuffer, hasValidNfeMod11 } = require('../src/services/invoiceService');
  const { LocalQueueStore } = require('../agent/src/localStore');
  const { collectPdfFolder } = require('../agent/src/adapters/erpAdapter');

  const validKey = '15261238380250000177550020000020861623918760';
  assert.equal(hasValidNfeMod11(validKey), true);

  const groupedKey = validKey.match(/.{1,4}/g).join(' ');
  const compressed = zlib.deflateSync(Buffer.from(`BT (CHAVE DE ACESSO ${groupedKey}) Tj ET`, 'latin1'));
  const fakePdf = Buffer.concat([
    Buffer.from(`%PDF-1.4\n1 0 obj\n<< /Length ${compressed.length} /Filter /FlateDecode >>\nstream\n`, 'latin1'),
    compressed,
    Buffer.from('\nendstream\nendobj\n%%EOF', 'latin1'),
  ]);

  assert.equal(extractAccessKeyFromPdfBuffer(fakePdf, 'DANFE_0002086.pdf'), validKey);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fiscototal-pdf-nested-'));
  const serieDir = path.join(tmpRoot, '2026', '12', 'Serie_002');
  fs.mkdirSync(serieDir, { recursive: true });
  fs.writeFileSync(path.join(serieDir, 'DANFE_2086.xml'), `<nfeProc><protNFe><infProt><chNFe>${validKey}</chNFe></infProt></protNFe></nfeProc>`, 'utf8');
  fs.writeFileSync(path.join(serieDir, 'DANFE_2086.pdf'), fakePdf);

  const store = new LocalQueueStore(path.join(tmpRoot, 'queue.db'));
  const cfg = { xmlFolder: { enabled: true, path: tmpRoot, maxPerCycle: 10 } };

  assert.equal(collectPdfFolder(cfg, store), 1);
  assert.equal(collectPdfFolder(cfg, store), 0);
  const batch = store.getPendingBatch(10);
  assert.equal(batch.length, 1);
  assert.equal(batch[0].payload_type, 'pdf');
  assert.equal(batch[0].payload.access_key, validKey);

  if (store.db) store.db.close();
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

test('SEFAZ decryptCompanyCertificate returns actionable 400 error when CERT_ENCRYPTION_KEY mismatches', () => {
  const { encryptBuffer } = require('../src/utils/crypto');
  const { decryptCompanyCertificate } = require('../src/services/sefazService');

  const validEnc = encryptBuffer(Buffer.from('dummy-pfx-content', 'utf8'));
  const validPwd = encryptBuffer(Buffer.from('secret123', 'utf8'));
  const ok = decryptCompanyCertificate({
    razao_social: 'EMPRESA TESTE',
    cert_pfx_enc: validEnc,
    cert_password_enc: validPwd,
  });
  assert.equal(ok.pfxBuffer.toString('utf8'), 'dummy-pfx-content');
  assert.equal(ok.passphrase, 'secret123');

  // Tamper with auth tag / key mismatch
  const tampered = Buffer.from(validEnc, 'base64');
  tampered[15] ^= 0xff;
  assert.throws(
    () =>
      decryptCompanyCertificate({
        razao_social: 'EMPRESA TESTE',
        cert_pfx_enc: tampered.toString('base64'),
        cert_password_enc: validPwd,
      }),
    (err) => err.statusCode === 400 && /CERT_ENCRYPTION_KEY/.test(err.message) && /Configurar A1/.test(err.message)
  );
});

test('Sale SQL x XML comparison ignores internal ERP ICMS when XML is Simples Nacional (CSOSN) with zero ICMS', () => {
  const { compareSaleSqlWithXml } = require('../src/services/invoiceService');

  const sqlSnapshot = {
    access_key: '15261262552207000126550020000008121643067390',
    nfe_number: '0000812',
    series: '2',
    dest_cnpj: '26535693000100',
    totals: {
      total_products: 33246.66,
      total_discount: 0,
      total_freight: 0,
      total_value: 33246.66,
      total_icms: 6316.87,
      total_icms_st: 0,
      total_ipi: 0,
      total_pis: 0,
      total_cofins: 0,
    },
    items: [
      { item_number: 1, product_code: '001', ncm: '72142000', cfop: '5102', cst_csosn: '102', quantity: 100, unit_value: 332.4666, total_value: 33246.66, icms_value: 6316.87 },
    ],
  };

  const xmlParsed = {
    access_key: '15261262552207000126550020000008121643067390',
    nfe_number: '812',
    series: '2',
    dest_cnpj: '26535693000100',
    totals: {
      total_products: 33246.66,
      total_discount: 0,
      total_freight: 0,
      total_value: 33246.66,
      total_icms: 0,
      total_icms_st: 0,
      total_ipi: 0,
      total_pis: 0,
      total_cofins: 0,
    },
    items: [
      { item_number: 1, product_code: '001', ncm: '72142000', cfop: '5102', cst_csosn: '102', quantity: 100, unit_value: 332.4666, total_value: 33246.66, icms_value: 0 },
    ],
  };

  const res = compareSaleSqlWithXml(sqlSnapshot, xmlParsed);
  assert.equal(res.status, 'matched');
  assert.equal(res.difference_count, 0);
  assert.match(res.summary, /Simples Nacional/);
});

test('doesNFeBelongToCompany rejects XMLs where neither emitter nor recipient matches company CNPJ', () => {
  const { doesNFeBelongToCompany } = require('../src/services/invoiceService');

  const segtecCnpj = '25.163.870/0001-02';
  // GM -> CMAC (neither is SEGTEC)
  assert.equal(
    doesNFeBelongToCompany({ supplier_cnpj: '26535693000100', dest_cnpj: '66168930000167' }, segtecCnpj),
    false
  );
  // SEGTEC is emitter (Venda)
  assert.equal(
    doesNFeBelongToCompany({ supplier_cnpj: '25163870000102', dest_cnpj: '66168930000167' }, segtecCnpj),
    true
  );
  // SEGTEC is recipient (Compra)
  assert.equal(
    doesNFeBelongToCompany({ supplier_cnpj: '26535693000100', dest_cnpj: '25163870000102' }, segtecCnpj),
    true
  );
});
