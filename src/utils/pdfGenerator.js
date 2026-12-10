'use strict';

const { formatCnpj } = require('./crypto');

function toWinAnsi(text) {
  return String(text ?? '')
    .normalize('NFC')
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, '?')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function formatMoney(v) {
  return Number(v || 0).toLocaleString('pt-BR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function formatAccessKey(key) {
  return String(key || '').replace(/(\d{4})(?=\d)/g, '$1 ');
}

function truncate(str, max) {
  const s = String(str || '');
  return s.length > max ? s.slice(0, max - 2) + '..' : s;
}

/**
 * Generates a valid multi-page PDF 1.4 DANFE document using pure JavaScript
 * with zero external dependencies.
 */
function generateDanfePdf({ invoice, company, items }) {
  const pageW = 595.28;
  const pageH = 841.89;
  const margin = 28;
  const contentW = pageW - margin * 2;

  const pages = [];
  let cmds = [];

  const addCmd = (line) => cmds.push(line);
  const drawRect = (x, y, w, h, fillGray = null) => {
    if (fillGray !== null) {
      addCmd(`q ${fillGray} g ${x.toFixed(2)} ${y.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re f Q`);
    }
    addCmd(`0.4 w 0.2 0.25 0.35 RG ${x.toFixed(2)} ${y.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re S`);
  };
  const drawText = (x, y, text, size = 8, bold = false, rgb = '0.08 0.1 0.15') => {
    const font = bold ? 'F2' : 'F1';
    addCmd(`BT /${font} ${size} Tf ${rgb} rg ${x.toFixed(2)} ${y.toFixed(2)} Td (${toWinAnsi(text)}) Tj ET`);
  };
  const drawLine = (x1, y1, x2, y2) => {
    addCmd(`0.4 w 0.75 0.78 0.85 RG ${x1.toFixed(2)} ${y1.toFixed(2)} m ${x2.toFixed(2)} ${y2.toFixed(2)} l S`);
  };

  function startPage(pageNum, totalPagesEst) {
    cmds = [];
    let y = pageH - margin;

    // Header Banner
    drawRect(margin, y - 58, contentW, 58, 0.96);
    drawText(margin + 10, y - 18, 'DANFE - DOCUMENTO AUXILIAR DA NOTA FISCAL ELETRONICA', 11, true, '0.06 0.18 0.42');
    drawText(margin + 10, y - 32, `Emitente: ${truncate(invoice.supplier_name, 52)} (${formatCnpj(invoice.supplier_cnpj)})`, 8, true);
    drawText(margin + 10, y - 44, `NF-e N.: ${invoice.nfe_number}   Serie: ${invoice.series}   Emissao: ${new Date(invoice.issued_at).toLocaleString('pt-BR')}`, 8, false);

    // Status pill right side
    const statusLabel = invoice.status === 'pronta_entrada'
      ? 'PRONTA P/ ENTRADA'
      : invoice.status === 'entrada_realizada'
        ? 'ENTRADA REALIZADA'
        : 'EM ANALISE FISCAL';
    drawText(pageW - margin - 135, y - 18, `FiscoTotal: ${statusLabel}`, 8, true, '0.04 0.45 0.25');
    drawText(pageW - margin - 135, y - 44, `Pagina ${pageNum} de ${totalPagesEst}`, 8, false);
    y -= 66;

    // Access Key box
    drawRect(margin, y - 32, contentW, 32, 0.98);
    drawText(margin + 8, y - 12, 'CHAVE DE ACESSO NF-e', 7, true, '0.35 0.4 0.5');
    drawText(margin + 8, y - 24, formatAccessKey(invoice.access_key), 9.5, true);
    y -= 40;

    if (pageNum === 1) {
      // Destinatario
      drawRect(margin, y - 44, contentW, 44);
      drawText(margin + 8, y - 12, 'DESTINATARIO / REMETENTE', 7, true, '0.35 0.4 0.5');
      drawText(margin + 8, y - 24, `${truncate(company.razao_social, 58)}   |   CNPJ: ${formatCnpj(company.cnpj)}`, 8.5, true);
      drawText(margin + 8, y - 36, `UF: ${company.uf || '-'}   |   IE: ${company.ie || 'ISENTO'}   |   Origem captura: ${String(invoice.source || '').toUpperCase()}`, 8, false);
      y -= 52;

      // Totals
      drawRect(margin, y - 46, contentW, 46, 0.97);
      drawText(margin + 8, y - 12, 'CALCULO DO IMPOSTO / TOTAIS (R$)', 7, true, '0.35 0.4 0.5');
      const cols = [
        ['Valor Produtos', formatMoney(invoice.total_products)],
        ['Frete', formatMoney(invoice.total_freight)],
        ['Desconto', formatMoney(invoice.total_discount)],
        ['ICMS', formatMoney(invoice.total_icms)],
        ['ICMS ST', formatMoney(invoice.total_icms_st)],
        ['IPI', formatMoney(invoice.total_ipi)],
        ['Valor Total NF', formatMoney(invoice.total_value)],
      ];
      const colW = contentW / cols.length;
      cols.forEach(([lbl, val], idx) => {
        const cx = margin + 6 + idx * colW;
        drawText(cx, y - 24, lbl, 6.8, false, '0.35 0.4 0.5');
        drawText(cx, y - 37, val, 8.5, idx === cols.length - 1);
      });
      y -= 54;
    }

    // Items table header
    drawRect(margin, y - 20, contentW, 20, 0.92);
    drawText(margin + 4, y - 13, 'COD', 7, true);
    drawText(margin + 48, y - 13, 'DESCRICAO DO PRODUTO / EAN', 7, true);
    drawText(margin + 235, y - 13, 'NCM', 7, true);
    drawText(margin + 282, y - 13, 'CST', 7, true);
    drawText(margin + 312, y - 13, 'CFOP', 7, true);
    drawText(margin + 345, y - 13, 'UN', 7, true);
    drawText(margin + 370, y - 13, 'QTD', 7, true);
    drawText(margin + 415, y - 13, 'VL UNIT', 7, true);
    drawText(margin + 475, y - 13, 'VL TOTAL', 7, true);
    y -= 22;

    return y;
  }

  const firstPageCap = 18;
  const nextPageCap = 26;
  const remainingAfterFirst = Math.max(0, items.length - firstPageCap);
  const totalPages = 1 + Math.ceil(remainingAfterFirst / nextPageCap);

  let idx = 0;
  for (let p = 1; p <= totalPages; p += 1) {
    let y = startPage(p, totalPages);
    const cap = p === 1 ? firstPageCap : nextPageCap;
    const slice = items.slice(idx, idx + cap);
    idx += cap;

    for (const it of slice) {
      drawText(margin + 4, y - 10, truncate(it.product_code || String(it.item_number), 9), 7, false);
      const desc = truncate(it.description, 38) + (it.fiscal_adjusted ? ' [AJ.FISCAL]' : '');
      drawText(margin + 48, y - 10, desc, 7, Boolean(it.fiscal_adjusted));
      drawText(margin + 48, y - 19, `EAN: ${truncate(it.ean_gtin || 'SEM GTIN', 20)}`, 6.2, false, '0.4 0.45 0.55');
      drawText(margin + 235, y - 10, truncate(it.ncm || '-', 8), 7, false);
      drawText(margin + 282, y - 10, truncate(it.cst_csosn || '-', 5), 7, false);
      drawText(margin + 312, y - 10, truncate(it.cfop || '-', 5), 7, false);
      drawText(margin + 345, y - 10, truncate(it.unit || 'UN', 4), 7, false);
      drawText(margin + 370, y - 10, Number(it.quantity || 0).toFixed(2), 7, false);
      drawText(margin + 415, y - 10, formatMoney(it.unit_value), 7, false);
      drawText(margin + 475, y - 10, formatMoney(it.total_value), 7, true);
      drawLine(margin, y - 22, pageW - margin, y - 22);
      y -= 24;
    }

    if (p === totalPages) {
      y -= 10;
      if (y > margin + 55) {
        drawRect(margin, margin + 12, contentW, 46, 0.98);
        drawText(margin + 8, margin + 46, 'OBSERVACOES FISCAIS E AUDITORIA (FISCOTOTAL)', 7, true, '0.35 0.4 0.5');
        const noteText = invoice.fiscal_notes
          ? truncate(invoice.fiscal_notes, 98)
          : 'Documento auditado pelas regras de negocio da empresa no FiscoTotal.';
        drawText(margin + 8, margin + 33, noteText, 7.5, false);
        drawText(margin + 8, margin + 21, `Protocolo SEFAZ/ERP: ${invoice.erp_protocol || 'Aguardando entrada ERP'}   |   Divergencias: ${invoice.divergence_count || 0}`, 7, false, '0.35 0.4 0.5');
      }
    }

    pages.push(cmds.join('\n'));
  }

  // Assemble PDF 1.4 objects
  const objects = [];
  const addObj = (body) => {
    objects.push(body);
    return objects.length;
  };

  const font1Id = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const font2Id = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  const pagesPlaceholderId = addObj(''); // filled later

  const pageIds = [];
  for (const streamContent of pages) {
    const streamBytes = Buffer.from(streamContent, 'latin1');
    const contentId = addObj(`<< /Length ${streamBytes.length} >>\nstream\n${streamContent}\nendstream`);
    const pageId = addObj(
      `<< /Type /Page /Parent ${pagesPlaceholderId} 0 R /MediaBox [0 0 ${pageW} ${pageH}] ` +
      `/Resources << /Font << /F1 ${font1Id} 0 R /F2 ${font2Id} 0 R >> >> /Contents ${contentId} 0 R >>`
    );
    pageIds.push(pageId);
  }

  objects[pagesPlaceholderId - 1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;
  const catalogId = addObj(`<< /Type /Catalog /Pages ${pagesPlaceholderId} 0 R >>`);

  const chunks = ['%PDF-1.4\n%\xE2\xE3\xCF\xD3\n'];
  const offsets = [0];
  let offset = Buffer.byteLength(chunks[0], 'latin1');

  objects.forEach((objBody, i) => {
    const objStr = `${i + 1} 0 obj\n${objBody}\nendobj\n`;
    offsets.push(offset);
    chunks.push(objStr);
    offset += Buffer.byteLength(objStr, 'latin1');
  });

  const xrefOffset = offset;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i += 1) {
    xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  chunks.push(xref, trailer);

  return Buffer.from(chunks.join(''), 'latin1');
}

module.exports = {
  generateDanfePdf,
};
