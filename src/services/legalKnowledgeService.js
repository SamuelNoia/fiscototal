'use strict';

const zlib = require('zlib');
const { URL } = require('url');
const { query, withTransaction } = require('../db/pool');
const { cleanDigits } = require('../utils/crypto');

function decodePdfLiteral(str) {
  return str
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\\(/g, '(')
    .replace(/\\\)/g, ')')
    .replace(/\\\\/g, '\\')
    .replace(/\\([0-7]{1,3})/g, (_, oct) => String.fromCharCode(parseInt(oct, 8)));
}

function extractOperatorsFromPdfStream(streamStr) {
  const chunks = [];
  // Match (...) Tj
  const tjRegex = /\(([^()\\]*(?:\\.[^()\\]*)*)\)\s*Tj/g;
  let m;
  while ((m = tjRegex.exec(streamStr)) !== null) {
    chunks.push(decodePdfLiteral(m[1]));
  }
  // Match [...] TJ
  const tjArrRegex = /\[([\s\S]*?)\]\s*TJ/g;
  while ((m = tjArrRegex.exec(streamStr)) !== null) {
    const inner = m[1];
    const partRegex = /\(([^()\\]*(?:\\.[^()\\]*)*)\)/g;
    let pm;
    let line = '';
    while ((pm = partRegex.exec(inner)) !== null) {
      line += decodePdfLiteral(pm[1]);
    }
    if (line.trim()) chunks.push(line);
  }
  return chunks.join(' ');
}

/**
 * Pure-JS PDF text extractor for text-based PDFs (FlateDecode + Tj/TJ operators).
 */
function extractTextFromPdfBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return '';
  const raw = buffer.toString('latin1');
  if (!raw.startsWith('%PDF')) {
    throw new Error('O arquivo enviado não possui cabeçalho PDF válido (%PDF).');
  }

  const out = [];
  const streamRegex = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let match;
  while ((match = streamRegex.exec(raw)) !== null) {
    const streamRaw = match[1];
    const headerSlice = raw.slice(Math.max(0, match.index - 220), match.index);
    const isFlate = /\/FlateDecode/i.test(headerSlice);
    let content = streamRaw;

    if (isFlate || (streamRaw.charCodeAt(0) === 0x78 && (streamRaw.charCodeAt(1) === 0x9c || streamRaw.charCodeAt(1) === 0xda))) {
      try {
        const inflated = zlib.inflateSync(Buffer.from(streamRaw, 'latin1'));
        content = inflated.toString('latin1');
      } catch {
        // Fallback to raw stream if inflate fails
      }
    }

    if (content.includes('Tj') || content.includes('TJ')) {
      const text = extractOperatorsFromPdfStream(content);
      if (text.trim()) out.push(text.trim());
    }
  }

  const joined = out
    .join('\n')
    .replace(/[^\x09\x0A\x0D\x20-\x7E\u00A0-\u00FF]/g, ' ')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();

  return joined;
}

function stripHtmlToText(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<\/(p|div|tr|li|h[1-6]|br)\s*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)))
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function isBlockedHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  if (!h || h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '0.0.0.0') return true;
  if (/^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h)) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(h)) return true;
  return false;
}

async function fetchPublicSourceContent(urlStr) {
  let parsed;
  try {
    parsed = new URL(urlStr);
  } catch {
    throw Object.assign(new Error('URL inválida.'), { statusCode: 400 });
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw Object.assign(new Error('Apenas links HTTP ou HTTPS são permitidos.'), { statusCode: 400 });
  }
  if (isBlockedHost(parsed.hostname)) {
    throw Object.assign(new Error('Endereços locais ou privados não são permitidos.'), { statusCode: 400 });
  }

  const res = await fetch(parsed.toString(), {
    headers: {
      'User-Agent': 'FiscoTotal-AuditBot/1.1 (+https://github.com/SamuelNoia/fiscototal)',
      Accept: 'text/html,application/json,text/plain,application/pdf,*/*',
    },
    signal: AbortSignal.timeout(15000),
  });

  if (!res.ok) {
    throw Object.assign(new Error(`Falha ao acessar URL pública (HTTP ${res.status}).`), { statusCode: 502 });
  }

  const contentType = String(res.headers.get('content-type') || '').toLowerCase();
  if (contentType.includes('application/pdf') || parsed.pathname.toLowerCase().endsWith('.pdf')) {
    const ab = await res.arrayBuffer();
    return {
      sourceType: 'pdf',
      text: extractTextFromPdfBuffer(Buffer.from(ab)),
    };
  }

  const rawText = await res.text();
  if (contentType.includes('application/json')) {
    try {
      const json = JSON.parse(rawText);
      if (Array.isArray(json)) {
        const lines = json.slice(0, 500).map((row) => {
          const code = row.codigo || row.ncm || row.code || '';
          const desc = row.descricao || row.description || row.nome || '';
          const cst = row.cst || row.cst_csosn || '';
          const ct = row.c_class_trib || row.cClassTrib || '';
          return `NCM ${code} | ${desc}${cst ? ` | CST ${cst}` : ''}${ct ? ` | cClassTrib ${ct}` : ''}`;
        });
        return { sourceType: 'url', text: lines.join('\n') };
      }
      return { sourceType: 'url', text: JSON.stringify(json, null, 2) };
    } catch {
      return { sourceType: 'url', text: rawText };
    }
  }

  if (contentType.includes('text/html') || /<html|<body/i.test(rawText)) {
    return { sourceType: 'url', text: stripHtmlToText(rawText) };
  }

  return { sourceType: 'url', text: rawText };
}

function detectLegalReferences(text) {
  const refs = new Set();
  const patterns = [
    /\b(STF|STJ|CARF|CONFAZ)\b/gi,
    /\bTema\s*(?:n[º°]?\s*)?\d{1,5}(?:\/ST[FJ])?/gi,
    /\b(?:RE|ADI|ADC|ADPF|REsp)\s*(?:n[º°]?\s*)?\d{3,7}(?:\/[A-Z]{2})?/gi,
    /\bS[úu]mula\s*(?:Vinculante\s*)?(?:n[º°]?\s*)?\d{1,4}/gi,
    /\bConv[êe]nio\s+ICMS\s*(?:n[º°]?\s*)?\d{1,4}\/\d{2,4}/gi,
    /\b(?:LC|Lei\s+Complementar|Lei|Decreto|EC)\s*(?:n[º°]?\s*)?\d{1,6}(?:\/\d{2,4})?/gi,
  ];
  for (const re of patterns) {
    const matches = text.match(re) || [];
    for (const m of matches.slice(0, 15)) {
      refs.add(m.replace(/\s+/g, ' ').trim());
    }
  }
  return Array.from(refs).slice(0, 12);
}

/**
 * Extracts structured NCM, CEST, CST/CSOSN, cClassTrib, ST, and IBS/CBS rules from normative text.
 */
function extractFiscalInsightsFromText(text, meta = {}) {
  const cleanText = String(text || '').trim();
  const refs = detectLegalReferences(cleanText);
  const defaultRef = refs[0] || meta.organ || meta.title || 'Norma Importada';

  const lines = cleanText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length >= 4);

  const rules = [];
  const seen = new Set();

  for (const line of lines) {
    if (rules.length >= 250) break;

    // Detect NCM patterns: 2202.10.00 or NCM 22021000 or CSV starting with 8 digits
    const ncmMatches = [];
    const dottedRe = /\b(\d{4}\.\d{2}\.\d{2})\b/g;
    let dm;
    while ((dm = dottedRe.exec(line)) !== null) {
      ncmMatches.push(cleanDigits(dm[1]));
    }
    const labelRe = /\bNCM\s*[:\-]?\s*(\d{4,8})(?!\.\d)\b/gi;
    let lm;
    while ((lm = labelRe.exec(line)) !== null) {
      ncmMatches.push(cleanDigits(lm[1]));
    }
    if (ncmMatches.length === 0 && /^\d{8}[;,\t|]/.test(line)) {
      ncmMatches.push(line.slice(0, 8));
    }

    if (ncmMatches.length === 0) continue;

    const cestMatch = line.match(/\b(\d{2}\.\d{3}\.\d{2})\b/) || line.match(/\bCEST\s*[:\-]?\s*(\d{7})\b/i);
    const cstMatch = line.match(/\b(?:CST|CSOSN)\s*[:\-]?\s*(\d{2,3})\b/i);
    const classTribMatch = line.match(/\bc?ClassTrib\s*[:\-]?\s*([A-Za-z0-9]{4,12})\b/i);
    const ibsMatch = line.match(/\bIBS\s*[:\-]?\s*(\d{1,2}(?:[.,]\d{1,2})?)\s*%/i);
    const cbsMatch = line.match(/\bCBS\s*[:\-]?\s*(\d{1,2}(?:[.,]\d{1,2})?)\s*%/i);

    const lower = line.toLowerCase();
    const mentionsNoSt = /(sem\s+st|exclus[aã]o\s+da\s+st|n[aã]o\s+se\s+aplica\s+st|inaplic[aá]vel\s+st)/i.test(lower);
    const mentionsSt =
      !mentionsNoSt &&
      /(substitui[cç][aã]o\s+tribut[aá]ria|icms[\s\-]?st|\bst\b|cest\s*[:\-]?\s*\d)/i.test(lower);

    const cstVal = cstMatch ? cstMatch[1] : '';
    const isStCst = ['10', '010', '30', '030', '60', '060', '70', '070', '201', '202', '203', '500'].includes(cstVal);
    const stExpected = mentionsSt || isStCst;

    const lineRefs = detectLegalReferences(line);
    const legalRef = lineRefs[0] || defaultRef;

    for (const ncm of ncmMatches) {
      if (!ncm || ncm.length < 4) continue;
      const key = `${ncm}|${cstVal}|${classTribMatch ? classTribMatch[1] : ''}`;
      if (seen.has(key)) continue;
      seen.add(key);

      rules.push({
        ncm,
        cest: cestMatch ? cleanDigits(cestMatch[1]) : '',
        cst_csosn: cstVal,
        c_class_trib: classTribMatch ? classTribMatch[1] : '',
        st_purchase_expected: stExpected,
        st_sale_expected: stExpected && !/apenas\s+compra|somente\s+entrada/i.test(lower),
        ibs_rate: ibsMatch ? Number(ibsMatch[1].replace(',', '.')) : 0,
        cbs_rate: cbsMatch ? Number(cbsMatch[1].replace(',', '.')) : 0,
        legal_reference: legalRef.slice(0, 250),
        excerpt: line.slice(0, 400),
      });
    }
  }

  const stCount = rules.filter((r) => r.st_purchase_expected || r.st_sale_expected).length;
  const ctCount = rules.filter((r) => r.c_class_trib).length;
  const summaryParts = [
    refs.length > 0 ? `Referências detectadas: ${refs.join(', ')}.` : null,
    `NCMs identificados: ${rules.length} (${stCount} com indicativo de ST, ${ctCount} com cClassTrib).`,
  ].filter(Boolean);

  return {
    references: refs,
    rules,
    summary: summaryParts.join(' '),
  };
}

async function saveSourceAndRules({
  title,
  sourceType,
  category = 'legislacao',
  organ = 'Outro',
  sourceUrl = null,
  fileName = null,
  extractedText,
  autoApplyCompanyId = null,
  actor,
}) {
  const insights = extractFiscalInsightsFromText(extractedText, { title, organ, category });

  const saved = await withTransaction(async (client) => {
    const srcRes = await client.query(
      `INSERT INTO fiscal_knowledge_sources (
        title, source_type, category, organ, source_url, file_name,
        extracted_text, summary, extracted_count, auto_apply, last_synced_at, created_by
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW(), $11)
      RETURNING *`,
      [
        title,
        sourceType,
        category,
        organ,
        sourceUrl,
        fileName,
        extractedText.slice(0, 200000),
        insights.summary,
        insights.rules.length,
        Boolean(autoApplyCompanyId),
        actor ? actor.id : null,
      ]
    );
    const source = srcRes.rows[0];

    const insertedRules = [];
    for (const r of insights.rules) {
      const rr = await client.query(
        `INSERT INTO fiscal_knowledge_rules (
          source_id, ncm, cest, cst_csosn, c_class_trib,
          st_purchase_expected, st_sale_expected, ibs_rate, cbs_rate,
          legal_reference, excerpt, status
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'pendente')
        RETURNING *`,
        [
          source.id,
          r.ncm,
          r.cest || null,
          r.cst_csosn || null,
          r.c_class_trib || null,
          Boolean(r.st_purchase_expected),
          Boolean(r.st_sale_expected),
          Number(r.ibs_rate || 0),
          Number(r.cbs_rate || 0),
          r.legal_reference || null,
          r.excerpt || null,
        ]
      );
      insertedRules.push(rr.rows[0]);
    }

    return { source, rules: insertedRules };
  });

  if (autoApplyCompanyId) {
    await applyKnowledgeRulesToCompany({
      sourceId: saved.source.id,
      companyId: autoApplyCompanyId,
      actor,
    });
  }

  return saved;
}

async function listKnowledgeSources() {
  const res = await query(
    `SELECT s.id, s.title, s.source_type, s.category, s.organ, s.source_url, s.file_name,
            s.summary, s.extracted_count, s.last_synced_at, s.created_at,
            u.name AS created_by_name,
            COUNT(r.id) FILTER (WHERE r.status = 'aplicada')::int AS applied_count
     FROM fiscal_knowledge_sources s
     LEFT JOIN users u ON u.id = s.created_by
     LEFT JOIN fiscal_knowledge_rules r ON r.source_id = s.id
     GROUP BY s.id, u.name
     ORDER BY s.created_at DESC`
  );
  return res.rows;
}

async function getKnowledgeSourceById(sourceId) {
  const srcRes = await query('SELECT * FROM fiscal_knowledge_sources WHERE id = $1', [sourceId]);
  if (srcRes.rows.length === 0) return null;
  const rulesRes = await query(
    'SELECT * FROM fiscal_knowledge_rules WHERE source_id = $1 ORDER BY id ASC',
    [sourceId]
  );
  return {
    source: srcRes.rows[0],
    rules: rulesRes.rows,
  };
}

async function applyKnowledgeRulesToCompany({ sourceId, ruleIds = null, companyId, actor }) {
  return withTransaction(async (client) => {
    const srcRes = await client.query('SELECT * FROM fiscal_knowledge_sources WHERE id = $1', [sourceId]);
    if (srcRes.rows.length === 0) {
      throw Object.assign(new Error('Fonte normativa não encontrada.'), { statusCode: 404 });
    }
    const source = srcRes.rows[0];

    const targetCompanies =
      companyId === 'all'
        ? (await client.query('SELECT id, razao_social FROM companies WHERE active = TRUE')).rows
        : (await client.query('SELECT id, razao_social FROM companies WHERE id = $1 AND active = TRUE', [Number(companyId)])).rows;

    if (targetCompanies.length === 0) {
      throw Object.assign(new Error('Empresa de destino não encontrada.'), { statusCode: 404 });
    }

    const rulesRes = ruleIds && Array.isArray(ruleIds) && ruleIds.length > 0
      ? await client.query(
          'SELECT * FROM fiscal_knowledge_rules WHERE source_id = $1 AND id = ANY($2::int[]) ORDER BY id ASC',
          [sourceId, ruleIds.map(Number)]
        )
      : await client.query('SELECT * FROM fiscal_knowledge_rules WHERE source_id = $1 ORDER BY id ASC', [sourceId]);

    let appliedCount = 0;
    for (const comp of targetCompanies) {
      for (const r of rulesRes.rows) {
        if (!r.ncm) continue;
        await client.query(
          `INSERT INTO company_ncm_catalog (
            company_id, ncm, description, cest, c_class_trib,
            st_purchase_expected, st_sale_expected,
            expected_cst_csosn_purchase, expected_cst_csosn_sale,
            ibs_rate, cbs_rate, notes, created_by
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
          ON CONFLICT (company_id, ncm) DO UPDATE SET
            cest = COALESCE(NULLIF(EXCLUDED.cest, ''), company_ncm_catalog.cest),
            c_class_trib = COALESCE(NULLIF(EXCLUDED.c_class_trib, ''), company_ncm_catalog.c_class_trib),
            st_purchase_expected = EXCLUDED.st_purchase_expected OR company_ncm_catalog.st_purchase_expected,
            st_sale_expected = EXCLUDED.st_sale_expected OR company_ncm_catalog.st_sale_expected,
            expected_cst_csosn_purchase = COALESCE(NULLIF(EXCLUDED.expected_cst_csosn_purchase, ''), company_ncm_catalog.expected_cst_csosn_purchase),
            expected_cst_csosn_sale = COALESCE(NULLIF(EXCLUDED.expected_cst_csosn_sale, ''), company_ncm_catalog.expected_cst_csosn_sale),
            ibs_rate = CASE WHEN EXCLUDED.ibs_rate > 0 THEN EXCLUDED.ibs_rate ELSE company_ncm_catalog.ibs_rate END,
            cbs_rate = CASE WHEN EXCLUDED.cbs_rate > 0 THEN EXCLUDED.cbs_rate ELSE company_ncm_catalog.cbs_rate END,
            notes = COALESCE(EXCLUDED.notes, company_ncm_catalog.notes),
            active = TRUE,
            updated_at = NOW()`,
          [
            comp.id,
            r.ncm,
            r.legal_reference ? `${r.legal_reference}` : source.title,
            r.cest || null,
            r.c_class_trib || null,
            Boolean(r.st_purchase_expected),
            Boolean(r.st_sale_expected),
            r.cst_csosn || null,
            r.cst_csosn || null,
            Number(r.ibs_rate || 0),
            Number(r.cbs_rate || 0),
            r.excerpt || null,
            actor ? actor.id : null,
          ]
        );
        appliedCount += 1;
      }
    }

    const ruleIdsToMark = rulesRes.rows.map((r) => r.id);
    if (ruleIdsToMark.length > 0) {
      await client.query(
        `UPDATE fiscal_knowledge_rules
         SET status = 'aplicada'
         WHERE id = ANY($1::int[])`,
        [ruleIdsToMark]
      );
    }

    return {
      applied_count: appliedCount,
      companies_updated: targetCompanies.length,
    };
  });
}

async function syncKnowledgeSource(sourceId) {
  const existing = await getKnowledgeSourceById(sourceId);
  if (!existing) {
    throw Object.assign(new Error('Fonte normativa não encontrada.'), { statusCode: 404 });
  }
  if (!existing.source.source_url) {
    throw Object.assign(new Error('Esta fonte não possui URL pública vinculada para sincronização.'), { statusCode: 400 });
  }
  const fetched = await fetchPublicSourceContent(existing.source.source_url);
  const insights = extractFiscalInsightsFromText(fetched.text, {
    title: existing.source.title,
    organ: existing.source.organ,
    category: existing.source.category,
  });

  await withTransaction(async (client) => {
    await client.query(
      `UPDATE fiscal_knowledge_sources
       SET extracted_text = $1, summary = $2, extracted_count = $3, last_synced_at = NOW(), updated_at = NOW()
       WHERE id = $4`,
      [fetched.text.slice(0, 200000), insights.summary, insights.rules.length, sourceId]
    );
    await client.query(`DELETE FROM fiscal_knowledge_rules WHERE source_id = $1 AND status = 'pendente'`, [sourceId]);
    for (const r of insights.rules) {
      await client.query(
        `INSERT INTO fiscal_knowledge_rules (
          source_id, ncm, cest, cst_csosn, c_class_trib,
          st_purchase_expected, st_sale_expected, ibs_rate, cbs_rate,
          legal_reference, excerpt, status
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'pendente')`,
        [
          sourceId,
          r.ncm,
          r.cest || null,
          r.cst_csosn || null,
          r.c_class_trib || null,
          Boolean(r.st_purchase_expected),
          Boolean(r.st_sale_expected),
          Number(r.ibs_rate || 0),
          Number(r.cbs_rate || 0),
          r.legal_reference || null,
          r.excerpt || null,
        ]
      );
    }
  });

  return getKnowledgeSourceById(sourceId);
}

async function deleteKnowledgeSource(sourceId) {
  await query('DELETE FROM fiscal_knowledge_sources WHERE id = $1', [sourceId]);
}

module.exports = {
  extractTextFromPdfBuffer,
  fetchPublicSourceContent,
  extractFiscalInsightsFromText,
  saveSourceAndRules,
  listKnowledgeSources,
  getKnowledgeSourceById,
  applyKnowledgeRulesToCompany,
  syncKnowledgeSource,
  deleteKnowledgeSource,
};
