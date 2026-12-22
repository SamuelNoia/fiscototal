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
  tax_regime VARCHAR(40) NOT NULL DEFAULT 'lucro_real',
  cnae_principal VARCHAR(20),
  st_regime VARCHAR(40) NOT NULL DEFAULT 'padrao',
  ibs_cbs_regime VARCHAR(40) NOT NULL DEFAULT 'transicao',
  credit_icms_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  credit_pis_cofins_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  credit_ibs_cbs_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  fiscal_profile_notes TEXT,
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
  query_role VARCHAR(30) NOT NULL DEFAULT 'custom',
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
      'max_item_discount_pct',
      'st_audit',
      'classtrib_required',
      'ibs_cbs_consistency'
    )
  ),
  config JSONB NOT NULL DEFAULT '{}'::jsonb,
  severity VARCHAR(20) NOT NULL DEFAULT 'divergence' CHECK (severity IN ('divergence', 'warning')),
  applies_to VARCHAR(10) NOT NULL DEFAULT 'all' CHECK (applies_to IN ('all', 'entrada', 'saida')),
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
  source VARCHAR(30) NOT NULL DEFAULT 'xml_import' CHECK (
    source IN ('sefaz', 'xml_import', 'erp_sql', 'agent_folder', 'simulator')
  ),
  import_origin VARCHAR(120),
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
  total_ibs NUMERIC(14, 2) NOT NULL DEFAULT 0,
  total_cbs NUMERIC(14, 2) NOT NULL DEFAULT 0,
  total_is NUMERIC(14, 2) NOT NULL DEFAULT 0,
  total_value NUMERIC(14, 2) NOT NULL DEFAULT 0,
  operation_type VARCHAR(10) NOT NULL DEFAULT 'entrada' CHECK (operation_type IN ('entrada', 'saida')),
  doc_category VARCHAR(20) NOT NULL DEFAULT 'fiscal' CHECK (doc_category IN ('fiscal', 'cupom')),
  status VARCHAR(30) NOT NULL DEFAULT 'divergencia' CHECK (
    status IN ('divergencia', 'em_analise', 'pronta_entrada', 'entrada_realizada')
  ),
  original_snapshot JSONB NOT NULL,
  current_data JSONB NOT NULL,
  raw_xml TEXT NOT NULL DEFAULT '',
  xml_filename VARCHAR(255),
  pdf_base64 TEXT,
  pdf_source VARCHAR(30),
  pdf_filename VARCHAR(255),
  sql_snapshot JSONB,
  xml_comparison JSONB,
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
  icms_st_bc NUMERIC(14, 2) NOT NULL DEFAULT 0,
  icms_st_rate NUMERIC(7, 4) NOT NULL DEFAULT 0,
  ipi_value NUMERIC(14, 2) NOT NULL DEFAULT 0,
  pis_value NUMERIC(14, 2) NOT NULL DEFAULT 0,
  cofins_value NUMERIC(14, 2) NOT NULL DEFAULT 0,
  c_class_trib VARCHAR(20),
  ibscbs_cst VARCHAR(10),
  ibs_value NUMERIC(14, 2) NOT NULL DEFAULT 0,
  cbs_value NUMERIC(14, 2) NOT NULL DEFAULT 0,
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

CREATE TABLE IF NOT EXISTS company_ncm_catalog (
  id SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  ncm VARCHAR(10) NOT NULL,
  description VARCHAR(255),
  cest VARCHAR(10),
  c_class_trib VARCHAR(20),
  st_purchase_expected BOOLEAN NOT NULL DEFAULT FALSE,
  st_sale_expected BOOLEAN NOT NULL DEFAULT FALSE,
  expected_cst_csosn_purchase VARCHAR(10),
  expected_cst_csosn_sale VARCHAR(10),
  ibs_rate NUMERIC(7, 4) NOT NULL DEFAULT 0,
  cbs_rate NUMERIC(7, 4) NOT NULL DEFAULT 0,
  credit_icms_pct NUMERIC(7, 4) NOT NULL DEFAULT 0,
  credit_pis_cofins_pct NUMERIC(7, 4) NOT NULL DEFAULT 0,
  notes TEXT,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (company_id, ncm)
);

-- Idempotent column migrations for existing databases
ALTER TABLE companies ADD COLUMN IF NOT EXISTS tax_regime VARCHAR(40) NOT NULL DEFAULT 'lucro_real';
ALTER TABLE companies ADD COLUMN IF NOT EXISTS cnae_principal VARCHAR(20);
ALTER TABLE companies ADD COLUMN IF NOT EXISTS st_regime VARCHAR(40) NOT NULL DEFAULT 'padrao';
ALTER TABLE companies ADD COLUMN IF NOT EXISTS ibs_cbs_regime VARCHAR(40) NOT NULL DEFAULT 'transicao';
ALTER TABLE companies ADD COLUMN IF NOT EXISTS credit_icms_enabled BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS credit_pis_cofins_enabled BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS credit_ibs_cbs_enabled BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS fiscal_profile_notes TEXT;

ALTER TABLE invoices ADD COLUMN IF NOT EXISTS total_ibs NUMERIC(14, 2) NOT NULL DEFAULT 0;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS total_cbs NUMERIC(14, 2) NOT NULL DEFAULT 0;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS total_is NUMERIC(14, 2) NOT NULL DEFAULT 0;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS operation_type VARCHAR(10) NOT NULL DEFAULT 'entrada';

ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS icms_st_bc NUMERIC(14, 2) NOT NULL DEFAULT 0;
ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS icms_st_rate NUMERIC(7, 4) NOT NULL DEFAULT 0;
ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS c_class_trib VARCHAR(20);
ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS ibscbs_cst VARCHAR(10);
ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS ibs_value NUMERIC(14, 2) NOT NULL DEFAULT 0;
ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS cbs_value NUMERIC(14, 2) NOT NULL DEFAULT 0;

ALTER TABLE business_rules DROP CONSTRAINT IF EXISTS business_rules_rule_type_check;
ALTER TABLE business_rules ADD CONSTRAINT business_rules_rule_type_check CHECK (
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
    'max_item_discount_pct',
    'st_audit',
    'classtrib_required',
    'ibs_cbs_consistency'
  )
);

CREATE INDEX IF NOT EXISTS idx_invoices_company_op ON invoices(company_id, operation_type);
CREATE INDEX IF NOT EXISTS idx_items_classtrib ON invoice_items(company_id, c_class_trib);
CREATE INDEX IF NOT EXISTS idx_ncm_catalog_company ON company_ncm_catalog(company_id, ncm);

CREATE TABLE IF NOT EXISTS fiscal_knowledge_sources (
  id SERIAL PRIMARY KEY,
  title VARCHAR(255) NOT NULL,
  source_type VARCHAR(20) NOT NULL CHECK (source_type IN ('pdf', 'url', 'text', 'csv')),
  category VARCHAR(40) NOT NULL DEFAULT 'legislacao',
  organ VARCHAR(80),
  source_url TEXT,
  file_name VARCHAR(255),
  extracted_text TEXT,
  summary TEXT,
  extracted_count INTEGER NOT NULL DEFAULT 0,
  auto_apply BOOLEAN NOT NULL DEFAULT FALSE,
  last_synced_at TIMESTAMPTZ,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS fiscal_knowledge_rules (
  id SERIAL PRIMARY KEY,
  source_id INTEGER NOT NULL REFERENCES fiscal_knowledge_sources(id) ON DELETE CASCADE,
  ncm VARCHAR(10),
  cest VARCHAR(10),
  cst_csosn VARCHAR(10),
  c_class_trib VARCHAR(20),
  st_purchase_expected BOOLEAN NOT NULL DEFAULT FALSE,
  st_sale_expected BOOLEAN NOT NULL DEFAULT FALSE,
  ibs_rate NUMERIC(7, 4) NOT NULL DEFAULT 0,
  cbs_rate NUMERIC(7, 4) NOT NULL DEFAULT 0,
  legal_reference VARCHAR(255),
  excerpt TEXT,
  status VARCHAR(20) NOT NULL DEFAULT 'pendente' CHECK (status IN ('pendente', 'aplicada', 'ignorada')),
  applied_companies JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_fk_rules_source ON fiscal_knowledge_rules(source_id);
CREATE INDEX IF NOT EXISTS idx_fk_rules_ncm ON fiscal_knowledge_rules(ncm);

CREATE TABLE IF NOT EXISTS company_connectors (
  id SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name VARCHAR(120) NOT NULL,
  erp_type VARCHAR(40) NOT NULL DEFAULT 'ecocentauro_firebird' CHECK (
    erp_type IN ('ecocentauro_firebird', 'eptus_mysql', 'xml_folder', 'custom_sql')
  ),
  token_hash VARCHAR(128) NOT NULL UNIQUE,
  token_prefix VARCHAR(20) NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  last_heartbeat_at TIMESTAMPTZ,
  last_sync_at TIMESTAMPTZ,
  agent_version VARCHAR(30),
  hostname VARCHAR(120),
  local_ip VARCHAR(60),
  queue_pending INTEGER NOT NULL DEFAULT 0,
  db_config JSONB NOT NULL DEFAULT '{}'::jsonb,
  discovered_tables JSONB NOT NULL DEFAULT '[]'::jsonb,
  notes TEXT,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS connector_saved_queries (
  id SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  connector_id INTEGER NOT NULL REFERENCES company_connectors(id) ON DELETE CASCADE,
  name VARCHAR(160) NOT NULL,
  query_role VARCHAR(30) NOT NULL DEFAULT 'custom',
  description TEXT,
  sql_text TEXT NOT NULL,
  sync_interval_minutes INTEGER NOT NULL DEFAULT 0,
  last_synced_at TIMESTAMPTZ,
  last_row_count INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS connector_query_snapshots (
  id SERIAL PRIMARY KEY,
  query_id INTEGER NOT NULL UNIQUE REFERENCES connector_saved_queries(id) ON DELETE CASCADE,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  connector_id INTEGER NOT NULL REFERENCES company_connectors(id) ON DELETE CASCADE,
  dataset_name VARCHAR(160) NOT NULL,
  columns JSONB NOT NULL DEFAULT '[]'::jsonb,
  rows JSONB NOT NULL DEFAULT '[]'::jsonb,
  row_count INTEGER NOT NULL DEFAULT 0,
  collected_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE company_connectors ADD COLUMN IF NOT EXISTS db_config JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE company_connectors ADD COLUMN IF NOT EXISTS discovered_tables JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE connector_saved_queries ADD COLUMN IF NOT EXISTS sync_interval_minutes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE connector_saved_queries ADD COLUMN IF NOT EXISTS last_synced_at TIMESTAMPTZ;
ALTER TABLE connector_saved_queries ADD COLUMN IF NOT EXISTS last_row_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE connector_saved_queries ADD COLUMN IF NOT EXISTS last_error TEXT;
ALTER TABLE connector_saved_queries ADD COLUMN IF NOT EXISTS query_role VARCHAR(30) NOT NULL DEFAULT 'custom';
ALTER TABLE business_rules ADD COLUMN IF NOT EXISTS applies_to VARCHAR(10) NOT NULL DEFAULT 'all';
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS doc_category VARCHAR(20) NOT NULL DEFAULT 'fiscal';
ALTER TABLE invoices ALTER COLUMN source TYPE VARCHAR(30);
ALTER TABLE invoices DROP CONSTRAINT IF EXISTS invoices_source_check;
ALTER TABLE invoices ADD CONSTRAINT invoices_source_check CHECK (
  source IN ('sefaz', 'xml_import', 'erp_sql', 'agent_folder', 'simulator')
);
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS import_origin VARCHAR(120);
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS xml_filename VARCHAR(255);
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS pdf_base64 TEXT;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS pdf_source VARCHAR(30);
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS pdf_filename VARCHAR(255);
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS sql_snapshot JSONB;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS xml_comparison JSONB;

CREATE TABLE IF NOT EXISTS pending_invoice_pdfs (
  id SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  access_key VARCHAR(44) NOT NULL,
  pdf_base64 TEXT NOT NULL,
  pdf_filename VARCHAR(255),
  origin_label VARCHAR(120),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (company_id, access_key)
);
ALTER TABLE company_erp_products ADD COLUMN IF NOT EXISTS cost_price NUMERIC(14, 4) NOT NULL DEFAULT 0;
ALTER TABLE company_erp_products ADD COLUMN IF NOT EXISTS stock_qty NUMERIC(14, 4) NOT NULL DEFAULT 0;
ALTER TABLE company_erp_products ADD COLUMN IF NOT EXISTS active_flag VARCHAR(10) DEFAULT 'S';
CREATE INDEX IF NOT EXISTS idx_cqs_company ON connector_query_snapshots(company_id);
CREATE INDEX IF NOT EXISTS idx_invoices_op_cat ON invoices(company_id, operation_type, doc_category, issued_at DESC);
CREATE INDEX IF NOT EXISTS idx_fts_erp_products ON company_erp_products USING GIN (to_tsvector('portuguese', COALESCE(description, '') || ' ' || COALESCE(erp_code, '') || ' ' || COALESCE(ncm, '') || ' ' || COALESCE(ean_gtin, '')));
CREATE INDEX IF NOT EXISTS idx_fts_invoice_items ON invoice_items USING GIN (to_tsvector('portuguese', COALESCE(description, '') || ' ' || COALESCE(product_code, '') || ' ' || COALESCE(ncm, '') || ' ' || COALESCE(ean_gtin, '')));

CREATE TABLE IF NOT EXISTS system_settings (
  key VARCHAR(80) PRIMARY KEY,
  value JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS connector_logs (
  id SERIAL PRIMARY KEY,
  connector_id INTEGER NOT NULL REFERENCES company_connectors(id) ON DELETE CASCADE,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  level VARCHAR(20) NOT NULL DEFAULT 'info' CHECK (level IN ('info', 'warning', 'error')),
  event_type VARCHAR(50) NOT NULL,
  message TEXT NOT NULL,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS connector_commands (
  id SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  connector_id INTEGER REFERENCES company_connectors(id) ON DELETE CASCADE,
  command_type VARCHAR(50) NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  status VARCHAR(20) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'done', 'error')),
  result JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  executed_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS company_erp_products (
  id SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  erp_code VARCHAR(80) NOT NULL,
  ean_gtin VARCHAR(30),
  description VARCHAR(255) NOT NULL,
  ncm VARCHAR(10),
  cest VARCHAR(10),
  cst_csosn VARCHAR(10),
  cfop_default VARCHAR(6),
  c_class_trib VARCHAR(20),
  unit VARCHAR(12),
  sale_price NUMERIC(14, 4) NOT NULL DEFAULT 0,
  cost_price NUMERIC(14, 4) NOT NULL DEFAULT 0,
  stock_qty NUMERIC(14, 4) NOT NULL DEFAULT 0,
  active_flag VARCHAR(10) DEFAULT 'S',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (company_id, erp_code)
);

CREATE INDEX IF NOT EXISTS idx_conn_company ON company_connectors(company_id);
CREATE INDEX IF NOT EXISTS idx_conn_logs_company ON connector_logs(company_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_conn_logs_conn ON connector_logs(connector_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_conn_cmds_company ON connector_commands(company_id, status);
CREATE INDEX IF NOT EXISTS idx_erp_products_company ON company_erp_products(company_id, ncm);
