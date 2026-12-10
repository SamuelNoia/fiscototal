'use strict';

const { query } = require('./pool');
const { hashPassword } = require('../utils/crypto');
const { buildSimulatedNFeXml, parseNFeXml } = require('../utils/xmlParser');
const { ingestParsedNFe, applyFiscalUpdate, registerErpEntry } = require('../services/invoiceService');
const { makeAccessKey } = require('../services/sefazService');

async function seedIfEmpty() {
  const existing = await query('SELECT COUNT(*)::int AS total FROM users');
  if (existing.rows[0].total > 0) {
    return;
  }

  console.log('[SEED] Populando dados iniciais do FiscoTotal...');

  // 1. Users: Admin, Accountant, Company Users
  const adminRes = await query(
    `INSERT INTO users (name, email, password_hash, role)
     VALUES ($1, $2, $3, 'admin') RETURNING *`,
    ['Administrador FiscoTotal', 'admin@fiscototal.com.br', hashPassword('Admin@123')]
  );
  const admin = adminRes.rows[0];

  const accRes = await query(
    `INSERT INTO users (name, email, password_hash, role, created_by)
     VALUES ($1, $2, $3, 'accountant', $4) RETURNING *`,
    ['Carlos Eduardo (Contador)', 'contador@fiscototal.com.br', hashPassword('Contador@123'), admin.id]
  );
  const accountant = accRes.rows[0];

  const user1Res = await query(
    `INSERT INTO users (name, email, password_hash, role, created_by)
     VALUES ($1, $2, $3, 'company_user', $4) RETURNING *`,
    ['Mariana Silva (Operação)', 'operador@empresa.com.br', hashPassword('Usuario@123'), accountant.id]
  );
  const user1 = user1Res.rows[0];

  const user2Res = await query(
    `INSERT INTO users (name, email, password_hash, role, created_by)
     VALUES ($1, $2, $3, 'company_user', $4) RETURNING *`,
    ['João Pereira (Recebimento Alpha)', 'almoxarife@alpha.com.br', hashPassword('Usuario@123'), accountant.id]
  );
  const user2 = user2Res.rows[0];

  // 2. Companies
  const comp1Res = await query(
    `INSERT INTO companies (cnpj, razao_social, nome_fantasia, ie, uf, crt, sefaz_env, created_by)
     VALUES ($1, $2, $3, $4, $5, '3', 'homologacao', $6) RETURNING *`,
    ['12345678000195', 'FiscoTotal Comércio e Tecnologia Ltda', 'FiscoTotal Tech', '110042490114', 'SP', accountant.id]
  );
  const comp1 = comp1Res.rows[0];

  const comp2Res = await query(
    `INSERT INTO companies (cnpj, razao_social, nome_fantasia, ie, uf, crt, sefaz_env, created_by)
     VALUES ($1, $2, $3, $4, $5, '3', 'homologacao', $6) RETURNING *`,
    ['98765432000110', 'Alpha Distribuidora Nacional S/A', 'Alpha Distribuidora', '0621234560011', 'MG', accountant.id]
  );
  const comp2 = comp2Res.rows[0];

  // 3. Company Access Assignments (strictly accountant-scoped)
  for (const cid of [comp1.id, comp2.id]) {
    await query(
      `INSERT INTO user_company_access (user_id, company_id, granted_by, access_level)
       VALUES ($1, $2, $3, 'manage')`,
      [accountant.id, cid, admin.id]
    );
    await query(
      `INSERT INTO user_company_access (user_id, company_id, granted_by, access_level)
       VALUES ($1, $2, $3, 'operate')`,
      [user1.id, cid, accountant.id]
    );
  }
  await query(
    `INSERT INTO user_company_access (user_id, company_id, granted_by, access_level)
     VALUES ($1, $2, $3, 'operate')`,
    [user2.id, comp2.id, accountant.id]
  );

  // 4. Business Rules per Company
  const defaultRules = [
    {
      name: 'CFOPs Autorizados de Compra/Revenda',
      description: 'Aceita automaticamente apenas CFOPs de venda comercialização/industrialização.',
      rule_type: 'cfop_allowed',
      config: { codes: ['5101', '5102', '6101', '6102', '5405', '6403'] },
      severity: 'divergence',
    },
    {
      name: 'Obrigatoriedade de Código de Barras (EAN/GTIN)',
      description: 'Itens sem EAN/GTIN válido devem passar por conferência do fiscal.',
      rule_type: 'require_gtin',
      config: { validate_check_digit: true },
      severity: 'divergence',
    },
    {
      name: 'Alçada Máxima Automática (R$ 30.000)',
      description: 'Notas acima de R$ 30.000,00 exigem validação contábil antes da entrada.',
      rule_type: 'max_invoice_value',
      config: { max_value: 30000 },
      severity: 'divergence',
    },
    {
      name: 'Consistência Matemática dos Totais',
      description: 'Confere se a soma dos itens + impostos/frete bate com o valor total da NF-e.',
      rule_type: 'tax_consistency',
      config: { tolerance: 0.5 },
      severity: 'divergence',
    },
    {
      name: 'NCMs Restritos (Uso/Consumo Especial)',
      description: 'NCMs iniciados com 2710 ou 2402 requerem classificação tributária manual.',
      rule_type: 'ncm_blocked',
      config: { codes: ['2710', '2402'] },
      severity: 'divergence',
    },
  ];

  for (const company of [comp1, comp2]) {
    for (const r of defaultRules) {
      await query(
        `INSERT INTO business_rules (company_id, name, description, rule_type, config, severity, created_by)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)`,
        [company.id, r.name, r.description, r.rule_type, JSON.stringify(r.config), r.severity, accountant.id]
      );
    }
  }

  // 5. Sample Invoices across states
  const sup1 = { cnpj: '11222333000181', name: 'Distribuidora Paulista de Suprimentos Ltda', uf: 'SP', ie: '110220330440' };
  const sup2 = { cnpj: '22333444000195', name: 'TechParts Componentes Eletrônicos S/A', uf: 'MG', ie: '0623344550012' };
  const sup3 = { cnpj: '44555666000177', name: 'Atacado Brasil Ferramentas Ltda', uf: 'PR', ie: '9023456789' };

  const daysAgo = (d) => new Date(Date.now() - d * 86400000).toISOString();

  // NF 1: Clean -> Pronta para Entrada
  const xml1 = buildSimulatedNFeXml({
    accessKey: makeAccessKey(sup1.cnpj, 10421),
    nfeNumber: '10421',
    issuedAt: daysAgo(2),
    supplier: sup1,
    recipient: comp1,
    items: [
      {
        product_code: 'NB-PRO15',
        ean_gtin: '7891234567895',
        description: 'Notebook Corporativo i7 16GB SSD 512GB',
        ncm: '84713019',
        cfop: '5102',
        cst_csosn: '00',
        unit: 'UN',
        quantity: 3,
        unit_value: 4200,
        total_value: 12600,
        icms_value: 2268,
        pis_value: 207.9,
        cofins_value: 957.6,
      },
      {
        product_code: 'MS-WL01',
        ean_gtin: '7891000100103',
        description: 'Mouse Óptico Sem Fio Ergonômico',
        ncm: '84716053',
        cfop: '5102',
        cst_csosn: '00',
        unit: 'UN',
        quantity: 20,
        unit_value: 89.9,
        total_value: 1798,
        icms_value: 323.64,
        pis_value: 29.67,
        cofins_value: 136.65,
      },
    ],
  });
  await ingestParsedNFe({ company: comp1, parsedNFe: parseNFeXml(xml1), source: 'sefaz', nsu: '000000000000101', actor: accountant });

  // NF 2: Divergence (CFOP 6949 + SEM GTIN) -> Divergência / Em Análise no Fiscal
  const xml2 = buildSimulatedNFeXml({
    accessKey: makeAccessKey(sup2.cnpj, 88512),
    nfeNumber: '88512',
    issuedAt: daysAgo(1),
    supplier: sup2,
    recipient: comp1,
    items: [
      {
        product_code: 'SW-L3-48P',
        ean_gtin: 'SEM GTIN',
        description: 'Switch Gerenciável Layer 3 48 Portas PoE+',
        ncm: '85176239',
        cfop: '6949',
        cst_csosn: '60',
        unit: 'UN',
        quantity: 2,
        unit_value: 6400,
        total_value: 12800,
        icms_value: 1536,
        pis_value: 211.2,
        cofins_value: 972.8,
      },
    ],
  });
  await ingestParsedNFe({ company: comp1, parsedNFe: parseNFeXml(xml2), source: 'sefaz', nsu: '000000000000102', actor: accountant });

  // NF 3: Divergence -> Adjusted & Resolved & Entered in ERP (full audit history demo!)
  const xml3 = buildSimulatedNFeXml({
    accessKey: makeAccessKey(sup3.cnpj, 55109),
    nfeNumber: '55109',
    issuedAt: daysAgo(5),
    supplier: sup3,
    recipient: comp1,
    items: [
      {
        product_code: 'FUR-IND500',
        ean_gtin: '7894900011517',
        description: 'Parafusadeira Industrial Brushless 20V',
        ncm: '84672100',
        cfop: '6910',
        cst_csosn: '00',
        unit: 'UN',
        quantity: 10,
        unit_value: 650,
        total_value: 6500,
        icms_value: 780,
        pis_value: 107.25,
        cofins_value: 494,
      },
    ],
  });
  const res3 = await ingestParsedNFe({ company: comp1, parsedNFe: parseNFeXml(xml3), source: 'sefaz', nsu: '000000000000099', actor: accountant });
  if (res3.created) {
    await applyFiscalUpdate({
      invoiceId: res3.invoice.id,
      actor: accountant,
      itemAdjustments: [
        {
          item_number: 1,
          cfop: '6102',
          adjustment_reason: 'Fornecedor emitiu como bonificação 6910; reclassificado pelo fiscal para compra p/ comercialização 6102.',
        },
      ],
      fiscalNotes: 'CFOP corrigido de 6910 para 6102 conforme pedido de compra #4421. Liberada para entrada.',
      targetStatus: 'pronta_entrada',
      revalidateRules: true,
    });
    await registerErpEntry({
      invoiceId: res3.invoice.id,
      actor: user1,
      erpProtocol: 'ERP-2026-000841',
    });
  }

  // NF 4: Alpha Distribuidora - High Value Divergence (> 30k)
  const xml4 = buildSimulatedNFeXml({
    accessKey: makeAccessKey(sup1.cnpj, 10499),
    nfeNumber: '10499',
    issuedAt: daysAgo(0),
    supplier: sup1,
    recipient: comp2,
    items: [
      {
        product_code: 'NOB-10KVA',
        ean_gtin: '7891234567895',
        description: 'Nobreak Senoidal Dupla Conversão 10kVA',
        ncm: '85044040',
        cfop: '6102',
        cst_csosn: '00',
        unit: 'UN',
        quantity: 4,
        unit_value: 8900,
        total_value: 35600,
        icms_value: 4272,
        pis_value: 587.4,
        cofins_value: 2705.6,
      },
    ],
  });
  await ingestParsedNFe({ company: comp2, parsedNFe: parseNFeXml(xml4), source: 'sefaz', nsu: '000000000000201', actor: accountant });

  console.log('[SEED] Dados iniciais criados com sucesso.');
}

module.exports = {
  seedIfEmpty,
};
