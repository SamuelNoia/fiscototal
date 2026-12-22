'use strict';

const zlib = require('zlib');
const crypto = require('crypto');
const { query, withTransaction } = require('../db/pool');
const { version: appVersion } = require('../../package.json');

const BACKUP_FORMAT = 'fiscototal-backup-v1';

const TABLE_SPECS = [
  {
    name: 'users',
    columns: ['id', 'name', 'email', 'password_hash', 'role', 'created_by', 'active', 'created_at', 'updated_at'],
    jsonb: [],
  },
  {
    name: 'companies',
    columns: [
      'id', 'cnpj', 'razao_social', 'nome_fantasia', 'ie', 'uf', 'crt', 'sefaz_env',
      'cert_pfx_enc', 'cert_password_enc', 'cert_subject', 'cert_valid_until',
      'last_nsu', 'max_nsu', 'last_sync_at', 'erp_webhook_url', 'erp_api_key',
      'active', 'created_by', 'created_at', 'updated_at',
    ],
    jsonb: [],
  },
  {
    name: 'user_company_access',
    columns: ['id', 'user_id', 'company_id', 'granted_by', 'access_level', 'created_at'],
    jsonb: [],
  },
  {
    name: 'business_rules',
    columns: ['id', 'company_id', 'name', 'description', 'rule_type', 'config', 'severity', 'active', 'created_by', 'created_at', 'updated_at'],
    jsonb: ['config'],
  },
  {
    name: 'invoices',
    columns: [
      'id', 'company_id', 'access_key', 'nfe_number', 'series', 'model', 'issued_at', 'received_at',
      'source', 'import_origin', 'nsu', 'supplier_cnpj', 'supplier_name', 'supplier_ie', 'supplier_uf',
      'total_products', 'total_freight', 'total_discount', 'total_icms', 'total_icms_st',
      'total_ipi', 'total_pis', 'total_cofins', 'total_ibs', 'total_cbs', 'total_is', 'total_value',
      'operation_type', 'doc_category', 'status',
      'original_snapshot', 'current_data', 'raw_xml', 'xml_filename',
      'pdf_base64', 'pdf_source', 'pdf_filename', 'sql_snapshot', 'xml_comparison',
      'divergences', 'divergence_count',
      'fiscal_notes', 'resolved_by', 'resolved_at', 'entered_by', 'entered_at', 'erp_protocol',
      'created_at', 'updated_at',
    ],
    jsonb: ['original_snapshot', 'current_data', 'divergences', 'sql_snapshot', 'xml_comparison'],
  },
  {
    name: 'invoice_items',
    columns: [
      'id', 'invoice_id', 'company_id', 'item_number', 'product_code', 'ean_gtin', 'description',
      'ncm', 'cfop', 'cst_csosn', 'unit', 'quantity', 'unit_value', 'total_value', 'discount_value',
      'icms_value', 'icms_st_value', 'ipi_value', 'pis_value', 'cofins_value',
      'original_ncm', 'original_cfop', 'original_cst_csosn', 'original_ean_gtin',
      'fiscal_adjusted', 'adjustment_reason',
    ],
    jsonb: [],
  },
  {
    name: 'invoice_history',
    columns: [
      'id', 'invoice_id', 'company_id', 'actor_id', 'actor_name', 'actor_role',
      'action', 'from_status', 'to_status', 'changes_diff', 'notes', 'created_at',
    ],
    jsonb: ['changes_diff'],
  },
  {
    name: 'sefaz_sync_logs',
    columns: [
      'id', 'company_id', 'triggered_by', 'status', 'nsu_start', 'nsu_end',
      'docs_found', 'invoices_imported', 'message', 'created_at',
    ],
    jsonb: [],
  },
  {
    name: 'system_audit_logs',
    columns: ['id', 'actor_id', 'actor_name', 'actor_role', 'action', 'target_type', 'target_id', 'details', 'created_at'],
    jsonb: ['details'],
  },
];

function computeDataHash(dataObj) {
  return crypto.createHash('sha256').update(JSON.stringify(dataObj)).digest('hex');
}

async function getBackupStats() {
  const counts = {};
  for (const spec of TABLE_SPECS) {
    const r = await query(`SELECT COUNT(*)::int AS total FROM ${spec.name}`);
    counts[spec.name] = r.rows[0].total;
  }
  return counts;
}

async function createBackupArchive(actor) {
  const data = {};
  const rowCounts = {};

  for (const spec of TABLE_SPECS) {
    const res = await query(`SELECT ${spec.columns.join(', ')} FROM ${spec.name} ORDER BY id ASC`);
    data[spec.name] = res.rows;
    rowCounts[spec.name] = res.rows.length;
  }

  const sha256 = computeDataHash(data);
  const createdAt = new Date().toISOString();
  const payload = {
    meta: {
      format: BACKUP_FORMAT,
      app_version: appVersion,
      created_at: createdAt,
      created_by: actor ? { id: actor.id, name: actor.name, email: actor.email } : null,
      row_counts: rowCounts,
      sha256,
    },
    data,
  };

  const jsonStr = JSON.stringify(payload);
  const gzBuffer = zlib.gzipSync(Buffer.from(jsonStr, 'utf8'), { level: 6 });
  const stamp = createdAt.replace(/[:.]/g, '-').slice(0, 19);
  const filename = `fiscototal-backup-${stamp}.json.gz`;

  return { buffer: gzBuffer, filename, meta: payload.meta };
}

function parseBackupBuffer(rawBuffer) {
  if (!rawBuffer || rawBuffer.length < 20) {
    throw Object.assign(new Error('Arquivo de backup inválido ou vazio.'), { statusCode: 400 });
  }

  let jsonBytes = rawBuffer;
  // Detect GZIP magic bytes (0x1f 0x8b)
  if (rawBuffer[0] === 0x1f && rawBuffer[1] === 0x8b) {
    try {
      jsonBytes = zlib.gunzipSync(rawBuffer);
    } catch {
      throw Object.assign(new Error('Arquivo .gz corrompido ou inválido.'), { statusCode: 400 });
    }
  }

  let parsed;
  try {
    parsed = JSON.parse(jsonBytes.toString('utf8'));
  } catch {
    throw Object.assign(new Error('Conteúdo do backup não é um JSON válido.'), { statusCode: 400 });
  }

  if (!parsed || !parsed.meta || parsed.meta.format !== BACKUP_FORMAT || !parsed.data) {
    throw Object.assign(new Error('Formato de backup não reconhecido pelo FiscoTotal.'), { statusCode: 400 });
  }

  const expectedHash = computeDataHash(parsed.data);
  if (parsed.meta.sha256 && parsed.meta.sha256 !== expectedHash) {
    throw Object.assign(
      new Error('Falha na verificação de integridade (SHA-256 divergente). O arquivo pode estar corrompido ou adulterado.'),
      { statusCode: 400 }
    );
  }

  return parsed;
}

async function restoreBackupArchive(rawBuffer, actor) {
  const parsed = parseBackupBuffer(rawBuffer);
  const data = parsed.data;
  const restoredCounts = {};

  await withTransaction(async (client) => {
    const reverseNames = [...TABLE_SPECS].reverse().map((s) => s.name).join(', ');
    await client.query(`TRUNCATE TABLE ${reverseNames} RESTART IDENTITY CASCADE`);

    for (const spec of TABLE_SPECS) {
      const rows = Array.isArray(data[spec.name]) ? data[spec.name] : [];
      restoredCounts[spec.name] = rows.length;
      if (rows.length === 0) continue;

      const colsSql = spec.columns.join(', ');
      const placeholders = spec.columns.map((_, idx) => `$${idx + 1}`).join(', ');
      const insertSql = `INSERT INTO ${spec.name} (${colsSql}) VALUES (${placeholders})`;

      for (const row of rows) {
        const values = spec.columns.map((col) => {
          const val = row[col];
          if (val === undefined) return null;
          if (spec.jsonb.includes(col)) {
            return val === null ? null : JSON.stringify(val);
          }
          return val;
        });
        await client.query(insertSql, values);
      }

      // Sync SERIAL sequence with restored max(id)
      await client.query(
        `SELECT setval(
           pg_get_serial_sequence($1, 'id'),
           COALESCE((SELECT MAX(id) FROM ${spec.name}), 1),
           (SELECT COUNT(*) > 0 FROM ${spec.name})
         )`,
        [spec.name]
      );
    }

    await client.query(
      `INSERT INTO system_audit_logs (actor_id, actor_name, actor_role, action, target_type, target_id, details)
       VALUES ($1, $2, $3, 'BACKUP_RESTORED', 'database', 'all', $4::jsonb)`,
      [
        actor ? actor.id : null,
        actor ? actor.name : 'Sistema',
        actor ? actor.role : 'admin',
        JSON.stringify({
          source_created_at: parsed.meta.created_at,
          source_app_version: parsed.meta.app_version,
          restored_counts: restoredCounts,
        }),
      ]
    );
  });

  return {
    ok: true,
    source_meta: parsed.meta,
    restored_counts: restoredCounts,
  };
}

module.exports = {
  BACKUP_FORMAT,
  TABLE_SPECS,
  getBackupStats,
  createBackupArchive,
  parseBackupBuffer,
  restoreBackupArchive,
};
