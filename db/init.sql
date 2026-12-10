-- FiscoTotal - Schema PostgreSQL

CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  name VARCHAR(160) NOT NULL,
  email VARCHAR(190) NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role VARCHAR(30) NOT NULL CHECK (role IN ('admin', 'accountant', 'company_user')),
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS companies (
  id SERIAL PRIMARY KEY,
  cnpj VARCHAR(14) NOT NULL UNIQUE,
  razao_social VARCHAR(200) NOT NULL,
  nome_fantasia VARCHAR(200),
  ie VARCHAR(30),
  uf VARCHAR(2) NOT NULL DEFAULT 'SP',
  crt VARCHAR(2) NOT NULL DEFAULT '3',
  sefaz_env VARCHAR(20) NOT NULL DEFAULT 'homologacao' CHECK (sefaz_env IN ('producao', 'homologacao')),
  cert_pfx_enc TEXT,
  cert_password_enc TEXT,
  cert_subject VARCHAR(255),
  cert_valid_until TIMESTAMPTZ,
  last_nsu VARCHAR(15) NOT NULL DEFAULT '000000000000000',
  max_nsu VARCHAR(15) NOT NULL DEFAULT '000000000000000',
  last_sync_at TIMESTAMPTZ,
  erp_webhook_url TEXT,
  erp_api_key VARCHAR(120),
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS user_company_access (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  granted_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  access_level VARCHAR(20) NOT NULL DEFAULT 'operate' CHECK (access_level IN ('manage', 'operate', 'readonly')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, company_id)
);

CREATE TABLE IF NOT EXISTS business_rules (
  id SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name VARCHAR(160) NOT NULL,
  description TEXT,
  rule_type VARCHAR(50) NOT NULL CHECK (
    rule_type IN (
      'cfop_allowed',
      'ncm_blocked',
      'ncm_allowed',
      'cst_csosn_allowed',
      'max_invoice_value',
      'require_gtin',
      'supplier_whitelist',
      'supplier_blacklist',
      'uf_allowed',
      'tax_consistency',
      'max_item_discount_pct'
    )
  ),
  config JSONB NOT NULL DEFAULT '{}'::jsonb,
  severity VARCHAR(20) NOT NULL DEFAULT 'divergence' CHECK (severity IN ('divergence', 'warning')),
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS invoices (
  id SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  access_key VARCHAR(44) NOT NULL,
  nfe_number VARCHAR(20) NOT NULL,
  series VARCHAR(10) NOT NULL DEFAULT '1',
  model VARCHAR(4) NOT NULL DEFAULT '55',
  issued_at TIMESTAMPTZ NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  source VARCHAR(20) NOT NULL DEFAULT 'xml_import' CHECK (source IN ('sefaz', 'xml_import', 'simulator')),
  nsu VARCHAR(15),
  supplier_cnpj VARCHAR(14) NOT NULL,
  supplier_name VARCHAR(200) NOT NULL,
  supplier_ie VARCHAR(30),
  supplier_uf VARCHAR(2),
  total_products NUMERIC(14, 2) NOT NULL DEFAULT 0,
  total_freight NUMERIC(14, 2) NOT NULL DEFAULT 0,
  total_discount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  total_icms NUMERIC(14, 2) NOT NULL DEFAULT 0,
  total_icms_st NUMERIC(14, 2) NOT NULL DEFAULT 0,
  total_ipi NUMERIC(14, 2) NOT NULL DEFAULT 0,
  total_pis NUMERIC(14, 2) NOT NULL DEFAULT 0,
  total_cofins NUMERIC(14, 2) NOT NULL DEFAULT 0,
  total_value NUMERIC(14, 2) NOT NULL DEFAULT 0,
  status VARCHAR(30) NOT NULL DEFAULT 'divergencia' CHECK (
    status IN ('divergencia', 'em_analise', 'pronta_entrada', 'entrada_realizada')
  ),
  original_snapshot JSONB NOT NULL,
  current_data JSONB NOT NULL,
  raw_xml TEXT NOT NULL,
  divergences JSONB NOT NULL DEFAULT '[]'::jsonb,
  divergence_count INTEGER NOT NULL DEFAULT 0,
  fiscal_notes TEXT,
  resolved_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  resolved_at TIMESTAMPTZ,
  entered_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  entered_at TIMESTAMPTZ,
  erp_protocol VARCHAR(100),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (company_id, access_key)
);

CREATE TABLE IF NOT EXISTS invoice_items (
  id SERIAL PRIMARY KEY,
  invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  item_number INTEGER NOT NULL,
  product_code VARCHAR(80),
  ean_gtin VARCHAR(30),
  description VARCHAR(255) NOT NULL,
  ncm VARCHAR(10),
  cfop VARCHAR(6),
  cst_csosn VARCHAR(6),
  unit VARCHAR(12),
  quantity NUMERIC(14, 4) NOT NULL DEFAULT 0,
  unit_value NUMERIC(14, 4) NOT NULL DEFAULT 0,
  total_value NUMERIC(14, 2) NOT NULL DEFAULT 0,
  discount_value NUMERIC(14, 2) NOT NULL DEFAULT 0,
  icms_value NUMERIC(14, 2) NOT NULL DEFAULT 0,
  icms_st_value NUMERIC(14, 2) NOT NULL DEFAULT 0,
  ipi_value NUMERIC(14, 2) NOT NULL DEFAULT 0,
  pis_value NUMERIC(14, 2) NOT NULL DEFAULT 0,
  cofins_value NUMERIC(14, 2) NOT NULL DEFAULT 0,
  original_ncm VARCHAR(10),
  original_cfop VARCHAR(6),
  original_cst_csosn VARCHAR(6),
  original_ean_gtin VARCHAR(30),
  fiscal_adjusted BOOLEAN NOT NULL DEFAULT FALSE,
  adjustment_reason TEXT
);

CREATE TABLE IF NOT EXISTS invoice_history (
  id SERIAL PRIMARY KEY,
  invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  actor_name VARCHAR(160) NOT NULL,
  actor_role VARCHAR(30) NOT NULL,
  action VARCHAR(40) NOT NULL,
  from_status VARCHAR(30),
  to_status VARCHAR(30),
  changes_diff JSONB NOT NULL DEFAULT '[]'::jsonb,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sefaz_sync_logs (
  id SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  triggered_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  status VARCHAR(30) NOT NULL,
  nsu_start VARCHAR(15),
  nsu_end VARCHAR(15),
  docs_found INTEGER NOT NULL DEFAULT 0,
  invoices_imported INTEGER NOT NULL DEFAULT 0,
  message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS system_audit_logs (
  id SERIAL PRIMARY KEY,
  actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  actor_name VARCHAR(160) NOT NULL,
  actor_role VARCHAR(30) NOT NULL,
  action VARCHAR(60) NOT NULL,
  target_type VARCHAR(40),
  target_id VARCHAR(60),
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_uca_user ON user_company_access(user_id);
CREATE INDEX IF NOT EXISTS idx_uca_company ON user_company_access(company_id);
CREATE INDEX IF NOT EXISTS idx_rules_company ON business_rules(company_id);
CREATE INDEX IF NOT EXISTS idx_invoices_company_status ON invoices(company_id, status);
CREATE INDEX IF NOT EXISTS idx_invoices_issued ON invoices(issued_at DESC);
CREATE INDEX IF NOT EXISTS idx_invoices_supplier ON invoices(supplier_cnpj);
CREATE INDEX IF NOT EXISTS idx_items_invoice ON invoice_items(invoice_id);
CREATE INDEX IF NOT EXISTS idx_items_ncm ON invoice_items(company_id, ncm);
CREATE INDEX IF NOT EXISTS idx_items_ean ON invoice_items(company_id, ean_gtin);
CREATE INDEX IF NOT EXISTS idx_history_invoice ON invoice_history(invoice_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sync_company ON sefaz_sync_logs(company_id, created_at DESC);
