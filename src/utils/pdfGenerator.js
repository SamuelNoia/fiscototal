'use strict';

const { formatCnpj } = require('./crypto');

// Standard Code 128 patterns (widths of bar/space modules, 11 modules per symbol, Stop has 13)
const CODE128_PATTERNS = [
  '212222','222122','222221','121223','121322','131222','122213','122312','132212','221213',
  '221312','231212','112232','122132','122231','113222','123122','123221','223211','221132',
  '221231','213212','223112','312131','311222','321122','321221','312212','322112','322211',
  '212123','212321','232121','111323','131123','131321','112313','132113','132311','211313',
  '231113','231311','112133','112331','132131','113123','113321','133121','313121','211331',
  '231131','213113','213311','213131','311123','311321','331121','312113','312311','332111',
  '314111','221411','431111','111224','111422','121124','121421','141122','141221','112214',
  '112412','122114','122411','142112','142211','241211','221114','413111','241112','134111',
  '111242','121142','121241','114212','124112','124211','411212','421112','421211','212141',
  '214121','412121','111143','111341','131141','114113','114311','411113','411311','113141',
  '114131','311141','411131','211412','211214','211232','2331112',
];

function encodeCode128C(digits) {
  const clean = String(digits || '').replace(/\D/g, '');
  if (clean.length === 0 || clean.length % 2 !== 0) return [];
  const codes = [105]; // Start Code C
  for (let i = 0; i < clean.length; i += 2) {
    codes.push(Number(clean.slice(i, i + 2)));
  }
  let checksum = codes[0];
  for (let i = 1; i < codes.length; i += 1) {
    checksum += codes[i] * i;
  }
  codes.push(checksum % 103);
  codes.push(106); // Stop
  return codes.map((c) => CODE128_PATTERNS[c]);
}

function toWinAnsi(text) {
  return String(text ?? '')
    .normalize('NFC')
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, '?')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function fmtMoney(v, dec = 2) {
  return Number(v || 0).toLocaleString('pt-BR', {
    minimumFractionDigits: dec,
    maximumFractionDigits: dec,
  });
}

function fmtAccessKey(key) {
  return String(key || '').replace(/(\d{4})(?=\d)/g, '$1 ');
}

function fmtDateOnly(d) {
  if (!d) return '';
  const dt = new Date(d);
  return Number.isNaN(dt.getTime()) ? String(d).slice(0, 10) : dt.toLocaleDateString('pt-BR');
}

function fmtTimeOnly(d) {
  if (!d) return '';
  const dt = new Date(d);
  return Number.isNaN(dt.getTime()) ? '' : dt.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function fmtModFrete(mod) {
  const map = {
    '0': '0-Por conta do Rem',
    '1': '1-Por conta do Dest',
    '2': '2-Por conta Terceiros',
    '3': '3-Transp. Próprio Rem',
    '4': '4-Transp. Próprio Dest',
    '9': '9-Sem Ocorr. Transp.',
  };
  return map[String(mod)] || String(mod || '-');
}

function truncate(str, max) {
  const s = String(str || '');
  return s.length > max ? s.slice(0, max - 2) + '..' : s;
}

function wrapText(text, maxChars) {
  const words = String(text || '').replace(/\s+/g, ' ').trim().split(' ');
  const lines = [];
  let line = '';
  for (const w of words) {
    if (!w) continue;
    if ((line + ' ' + w).trim().length > maxChars) {
      if (line) lines.push(line);
      line = w.length > maxChars ? w.slice(0, maxChars) : w;
    } else {
      line = line ? `${line} ${w}` : w;
    }
  }
  if (line) lines.push(line);
  return lines;
}

/**
 * Generates a complete, multi-page official Brazilian DANFE PDF 1.4
 * including Code 128C barcode, full addresses, billing/duplicates,
 * freight/volumes, ICMS/IPI/PIS/COFINS, and Reforma Tributária (IBS/CBS/IS/cClassTrib).
 */
function generateDanfePdf({ invoice, company, items, xmlDetails }) {
  const pageW = 595.28;
  const pageH = 841.89;
  const margin = 22;
  const contentW = pageW - margin * 2;

  const snap = xmlDetails || invoice.current_data || invoice.original_snapshot || {};
  const totals = snap.totals || {};
  const supAddr = snap.supplier_address || {};
  const dstAddr = snap.dest_address || {};
  const billing = snap.billing || { fatura: null, duplicatas: [] };
  const transport = snap.transport || { mod_frete: '', transportadora: null, veiculo: null, volumes: [] };
  const addInfo = snap.additional_info || {};
  const mergedItems = (items || []).map((it) => {
    const snapIt = (snap.items || []).find((s) => Number(s.item_number) === Number(it.item_number)) || {};
    return { ...snapIt, ...it };
  });

  const pages = [];
  let cmds = [];

  const addCmd = (line) => cmds.push(line);
  const drawBox = (x, y, w, h, fillGray = null) => {
    if (fillGray !== null) {
      addCmd(`q ${fillGray} g ${x.toFixed(2)} ${y.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re f Q`);
    }
    addCmd(`0.45 w 0.15 0.18 0.24 RG ${x.toFixed(2)} ${y.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re S`);
  };
  const drawText = (x, y, text, size = 7.5, bold = false, rgb = '0.06 0.08 0.12') => {
    const font = bold ? 'F2' : 'F1';
    addCmd(`BT /${font} ${size} Tf ${rgb} rg ${x.toFixed(2)} ${y.toFixed(2)} Td (${toWinAnsi(text)}) Tj ET`);
  };
  const drawLabeledBox = (x, y, w, h, label, value, valSize = 7.8, bold = true, fillGray = null) => {
    drawBox(x, y, w, h, fillGray);
    drawText(x + 3, y + h - 7.5, label, 5.4, true, '0.32 0.36 0.44');
    if (value !== undefined && value !== null && value !== '') {
      drawText(x + 3, y + 3.5, value, valSize, bold);
    }
  };
  const drawLine = (x1, y1, x2, y2) => {
    addCmd(`0.35 w 0.65 0.68 0.75 RG ${x1.toFixed(2)} ${y1.toFixed(2)} m ${x2.toFixed(2)} ${y2.toFixed(2)} l S`);
  };

  function drawBarcode(x, y, maxW, h, keyDigits) {
    const patterns = encodeCode128C(keyDigits);
    if (patterns.length === 0) return;
    const totalModules = patterns.reduce(
      (sum, pat) => sum + pat.split('').reduce((s, d) => s + Number(d), 0),
      0
    );
    const modW = maxW / totalModules;
    let cx = x;
    addCmd('q 0 0 0 rg');
    for (const pat of patterns) {
      for (let i = 0; i < pat.length; i += 1) {
        const w = Number(pat[i]) * modW;
        if (i % 2 === 0) {
          addCmd(`${cx.toFixed(2)} ${y.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re f`);
        }
        cx += w;
      }
    }
    addCmd('Q');
  }

  function renderHeader(pageNum, totalPages) {
    let y = pageH - margin;

    // Top 3-column DANFE header (92pt tall)
    const hdrH = 92;
    const leftW = 212;
    const midW = 92;
    const rightW = contentW - leftW - midW;

    // Left: Emitente
    drawBox(margin, y - hdrH, leftW, hdrH);
    drawText(margin + 5, y - 10, 'IDENTIFICAÇÃO DO EMITENTE', 5.5, true, '0.35 0.4 0.48');
    drawText(margin + 5, y - 24, truncate(invoice.supplier_name, 34), 8.5, true);
    const emitLine1 = [supAddr.logradouro, supAddr.numero, supAddr.complemento].filter(Boolean).join(', ');
    const emitLine2 = [supAddr.bairro, supAddr.cep ? `CEP: ${supAddr.cep}` : ''].filter(Boolean).join(' - ');
    const emitLine3 = [supAddr.municipio, supAddr.uf, supAddr.fone ? `Fone: ${supAddr.fone}` : ''].filter(Boolean).join(' - ');
    drawText(margin + 5, y - 38, truncate(emitLine1 || `UF: ${invoice.supplier_uf || '-'}`, 42), 6.8);
    drawText(margin + 5, y - 49, truncate(emitLine2, 42), 6.8);
    drawText(margin + 5, y - 60, truncate(emitLine3, 42), 6.8);
    const isSaida =
      invoice.operation_type === 'saida' ||
      (String(snap.tp_nf || '1') === '1' &&
        String(invoice.supplier_cnpj || '').replace(/\D/g, '') === String(company.cnpj || '').replace(/\D/g, ''));
    const statusBadge = isSaida
      ? invoice.status === 'pronta_entrada'
        ? 'FiscoTotal: VENDA VALIDADA'
        : invoice.status === 'entrada_realizada'
          ? 'FiscoTotal: VENDA CONFERIDA'
          : 'FiscoTotal: EM ANALISE FISCAL'
      : invoice.status === 'pronta_entrada'
        ? 'FiscoTotal: PRONTA P/ ENTRADA'
        : invoice.status === 'entrada_realizada'
          ? 'FiscoTotal: ENTRADA REALIZADA'
          : 'FiscoTotal: EM ANALISE FISCAL';
    drawText(margin + 5, y - 82, statusBadge, 6.8, true, '0.05 0.42 0.25');

    // Middle: DANFE box
    const midX = margin + leftW;
    drawBox(midX, y - hdrH, midW, hdrH, 0.97);
    drawText(midX + 26, y - 15, 'DANFE', 11, true);
    drawText(midX + 10, y - 26, 'Documento Auxiliar da', 6.4);
    drawText(midX + 11, y - 34, 'Nota Fiscal Eletrônica', 6.4);
    drawText(midX + 8, y - 47, '0 - ENTRADA', 6.4);
    drawText(midX + 8, y - 55, '1 - SAÍDA', 6.4);
    drawBox(midX + 66, y - 57, 16, 14);
    drawText(midX + 71, y - 53, String(snap.tp_nf || '1'), 8.5, true);
    drawText(midX + 12, y - 69, `Nº ${String(invoice.nfe_number).padStart(9, '0')}`, 7.8, true);
    drawText(midX + 18, y - 79, `Série ${String(invoice.series).padStart(3, '0')}`, 7.2, true);
    drawText(midX + 22, y - 88, `Folha ${pageNum}/${totalPages}`, 6.8);

    // Right: Barcode & Access Key
    const rightX = midX + midW;
    drawBox(rightX, y - hdrH, rightW, hdrH);
    drawBarcode(rightX + 12, y - 34, rightW - 24, 28, invoice.access_key);
    drawLine(rightX, y - 40, rightX + rightW, y - 40);
    drawText(rightX + 4, y - 48, 'CHAVE DE ACESSO', 5.4, true, '0.35 0.4 0.48');
    drawText(rightX + 5, y - 59, fmtAccessKey(invoice.access_key), 7.2, true);
    drawLine(rightX, y - 65, rightX + rightW, y - 65);
    drawText(rightX + 12, y - 75, 'Consulta de autenticidade no portal nacional da NF-e', 6.2);
    drawText(rightX + 24, y - 84, 'www.nfe.fazenda.gov.br/portal ou SEFAZ Autorizadora', 6.2);
    y -= hdrH;

    // Row 2: Natureza da Operação + Protocolo
    const r2H = 22;
    drawLabeledBox(margin, y - r2H, 320, r2H, 'NATUREZA DA OPERAÇÃO', truncate(snap.nature_op || 'VENDA DE MERCADORIA', 60), 7.5);
    const protStr = snap.protocol
      ? `${snap.protocol} - ${fmtDateOnly(snap.protocol_date)} ${fmtTimeOnly(snap.protocol_date)}`
      : 'Autorizada (ver XML)';
    drawLabeledBox(margin + 320, y - r2H, contentW - 320, r2H, 'PROTOCOLO DE AUTORIZAÇÃO DE USO', protStr, 7.2);
    y -= r2H;

    // Row 3: IE / IE ST / CNPJ Emitente / CRT
    const r3H = 21;
    const w3 = contentW / 4;
    drawLabeledBox(margin, y - r3H, w3, r3H, 'INSCRIÇÃO ESTADUAL', invoice.supplier_ie || '-', 7.5);
    drawLabeledBox(margin + w3, y - r3H, w3, r3H, 'INSC. EST. DO SUBST. TRIBUT.', '-', 7.5);
    drawLabeledBox(margin + w3 * 2, y - r3H, w3, r3H, 'CNPJ / CPF', formatCnpj(invoice.supplier_cnpj), 7.5);
    drawLabeledBox(margin + w3 * 3, y - r3H, w3, r3H, 'REGIME TRIBUTÁRIO (CRT)', snap.supplier_crt || '-', 7.5);
    y -= r3H + 4;

    if (pageNum === 1) {
      // DESTINATÁRIO / REMETENTE — use XML <dest> fields first, falling back to company only for incoming purchases without dest
      const destName = snap.dest_name || (isSaida ? 'CONSUMIDOR / DESTINATARIO NAO IDENTIFICADO' : company.razao_social || '-');
      const destCnpj = snap.dest_cnpj ? formatCnpj(snap.dest_cnpj) : isSaida ? '-' : formatCnpj(company.cnpj);
      const destUf = snap.dest_uf || dstAddr.uf || (isSaida ? '-' : company.uf || '-');
      const destIe = snap.dest_ie || (isSaida ? '-' : company.ie || '-');

      drawText(margin, y - 6, 'DESTINATÁRIO / REMETENTE', 6.2, true, '0.18 0.22 0.3');
      y -= 8;
      const dh = 21;
      drawLabeledBox(margin, y - dh, 330, dh, 'NOME / RAZÃO SOCIAL', truncate(destName, 56), 7.5);
      drawLabeledBox(margin + 330, y - dh, 130, dh, 'CNPJ / CPF', destCnpj, 7.5);
      drawLabeledBox(margin + 460, y - dh, contentW - 460, dh, 'DATA DA EMISSÃO', fmtDateOnly(invoice.issued_at), 7.5);
      y -= dh;

      const dstStreet = [dstAddr.logradouro, dstAddr.numero, dstAddr.complemento].filter(Boolean).join(', ');
      drawLabeledBox(margin, y - dh, 250, dh, 'ENDEREÇO', truncate(dstStreet || '-', 46), 7.2);
      drawLabeledBox(margin + 250, y - dh, 130, dh, 'BAIRRO / DISTRITO', truncate(dstAddr.bairro || '-', 24), 7.2);
      drawLabeledBox(margin + 380, y - dh, 80, dh, 'CEP', dstAddr.cep || '-', 7.2);
      drawLabeledBox(margin + 460, y - dh, contentW - 460, dh, 'DATA ENTRADA/SAÍDA', fmtDateOnly(snap.exit_at || invoice.issued_at), 7.2);
      y -= dh;

      drawLabeledBox(margin, y - dh, 200, dh, 'MUNICÍPIO', truncate(dstAddr.municipio || '-', 34), 7.2);
      drawLabeledBox(margin + 200, y - dh, 40, dh, 'UF', destUf, 7.2);
      drawLabeledBox(margin + 240, y - dh, 100, dh, 'FONE / FAX', dstAddr.fone || '-', 7.2);
      drawLabeledBox(margin + 340, y - dh, 120, dh, 'INSCRIÇÃO ESTADUAL', destIe, 7.2);
      drawLabeledBox(margin + 460, y - dh, contentW - 460, dh, 'HORA ENTRADA/SAÍDA', fmtTimeOnly(snap.exit_at || invoice.issued_at), 7.2);
      y -= dh + 4;

      // FATURA / DUPLICATA (if present)
      const dups = Array.isArray(billing.duplicatas) ? billing.duplicatas : [];
      if (billing.fatura || dups.length > 0) {
        drawText(margin, y - 6, 'FATURA / DUPLICATA', 6.2, true, '0.18 0.22 0.3');
        y -= 8;
        const maxShow = Math.min(dups.length, 6);
        const dupH = 26;
        if (maxShow > 0) {
          const cellW = contentW / maxShow;
          for (let i = 0; i < maxShow; i += 1) {
            const d = dups[i];
            const dx = margin + i * cellW;
            drawBox(dx, y - dupH, cellW, dupH);
            drawText(dx + 3, y - 8, `Num: ${d.numero || i + 1}`, 6.3, true);
            drawText(dx + 3, y - 16, `Venc: ${fmtDateOnly(d.vencimento)}`, 6.2);
            drawText(dx + 3, y - 24, `Valor: R$ ${fmtMoney(d.valor)}`, 6.5, true);
          }
          y -= dupH + 4;
        } else if (billing.fatura) {
          drawLabeledBox(
            margin, y - 20, contentW, 20,
            'FATURA',
            `Nº ${billing.fatura.numero || '-'}  |  Valor Orig.: R$ ${fmtMoney(billing.fatura.valor_original)}  |  Desc.: R$ ${fmtMoney(billing.fatura.valor_desconto)}  |  Líq.: R$ ${fmtMoney(billing.fatura.valor_liquido)}`,
            7.2
          );
          y -= 24;
        }
      }

      // CÁLCULO DO IMPOSTO
      drawText(margin, y - 6, 'CÁLCULO DO IMPOSTO', 6.2, true, '0.18 0.22 0.3');
      y -= 8;
      const th = 21;
      const c1 = [
        ['BASE CÁLC. ICMS', fmtMoney(totals.total_bc_icms ?? invoice.total_products)],
        ['VALOR DO ICMS', fmtMoney(totals.total_icms ?? invoice.total_icms)],
        ['BASE CÁLC. ICMS ST', fmtMoney(totals.total_bc_icms_st)],
        ['VALOR ICMS SUBST.', fmtMoney(totals.total_icms_st ?? invoice.total_icms_st)],
        ['V. IMP. IMPORTAÇÃO', fmtMoney(totals.total_ii)],
        ['VALOR DO PIS', fmtMoney(totals.total_pis ?? invoice.total_pis)],
        ['V. TOTAL PRODUTOS', fmtMoney(totals.total_products ?? invoice.total_products)],
      ];
      const cw1 = contentW / c1.length;
      c1.forEach(([lbl, val], idx) => {
        drawLabeledBox(margin + idx * cw1, y - th, cw1, th, lbl, val, 7.4, idx === c1.length - 1);
      });
      y -= th;

      const c2 = [
        ['VALOR DO FRETE', fmtMoney(totals.total_freight ?? invoice.total_freight)],
        ['VALOR DO SEGURO', fmtMoney(totals.total_insurance)],
        ['DESCONTO', fmtMoney(totals.total_discount ?? invoice.total_discount)],
        ['OUTRAS DESPESAS', fmtMoney(totals.total_other)],
        ['VALOR TOTAL IPI', fmtMoney(totals.total_ipi ?? invoice.total_ipi)],
        ['V. TOT. TRIB.', fmtMoney(totals.total_trib)],
        ['VALOR DA COFINS', fmtMoney(totals.total_cofins ?? invoice.total_cofins)],
        ['VALOR TOTAL DA NOTA', fmtMoney(totals.total_value ?? invoice.total_value)],
      ];
      const cw2 = contentW / c2.length;
      c2.forEach(([lbl, val], idx) => {
        drawLabeledBox(margin + idx * cw2, y - th, cw2, th, lbl, val, 7.4, idx === c2.length - 1, idx === c2.length - 1 ? 0.96 : null);
      });
      y -= th + 4;

      // TOTAL DO IBS / CBS / IS (Reforma Tributária)
      const hasIbsCbs = Number(totals.total_ibs || 0) > 0 || Number(totals.total_cbs || 0) > 0 || Number(totals.total_is || 0) > 0;
      if (hasIbsCbs) {
        drawText(margin, y - 6, 'TOTAL DO IBS / CBS / IS (REFORMA TRIBUTÁRIA)', 6.2, true, '0.18 0.22 0.3');
        y -= 8;
        const c3 = [
          ['BASE CÁLC. IBS/CBS', fmtMoney(totals.total_bc_ibscbs)],
          ['VALOR DA CBS', fmtMoney(totals.total_cbs)],
          ['VALOR DO IBS UF', fmtMoney(totals.total_ibs_uf)],
          ['VALOR DO IBS MUNICÍPIO', fmtMoney(totals.total_ibs_mun)],
          ['VALOR TOTAL IBS', fmtMoney(totals.total_ibs)],
          ['VALOR IMPOSTO SELETIVO', fmtMoney(totals.total_is)],
        ];
        const cw3 = contentW / c3.length;
        c3.forEach(([lbl, val], idx) => {
          drawLabeledBox(margin + idx * cw3, y - th, cw3, th, lbl, val, 7.4, true, 0.98);
        });
        y -= th + 4;
      }

      // TRANSPORTADOR / VOLUMES TRANSPORTADOS
      drawText(margin, y - 6, 'TRANSPORTADOR / VOLUMES TRANSPORTADOS', 6.2, true, '0.18 0.22 0.3');
      y -= 8;
      const transp = transport.transportadora || {};
      const veic = transport.veiculo || {};
      const vol0 = (transport.volumes && transport.volumes[0]) || {};
      drawLabeledBox(margin, y - th, 200, th, 'NOME / RAZÃO SOCIAL', truncate(transp.nome || '-', 36), 7.1);
      drawLabeledBox(margin + 200, y - th, 110, th, 'FRETE POR CONTA', fmtModFrete(transport.mod_frete), 7.0);
      drawLabeledBox(margin + 310, y - th, 65, th, 'CÓDIGO ANTT', veic.rntc || '-', 7.1);
      drawLabeledBox(margin + 375, y - th, 65, th, 'PLACA VEÍCULO', veic.placa || '-', 7.1);
      drawLabeledBox(margin + 440, y - th, 26, th, 'UF', veic.uf || transp.uf || '-', 7.1);
      drawLabeledBox(margin + 466, y - th, contentW - 466, th, 'CNPJ / CPF', transp.cnpj_cpf ? formatCnpj(transp.cnpj_cpf) : '-', 7.0);
      y -= th;

      drawLabeledBox(margin, y - th, 240, th, 'ENDEREÇO', truncate(transp.endereco || '-', 44), 7.1);
      drawLabeledBox(margin + 240, y - th, 180, th, 'MUNICÍPIO', truncate(transp.municipio || '-', 32), 7.1);
      drawLabeledBox(margin + 420, y - th, 26, th, 'UF', transp.uf || '-', 7.1);
      drawLabeledBox(margin + 446, y - th, contentW - 446, th, 'INSCRIÇÃO ESTADUAL', transp.ie || '-', 7.1);
      y -= th;

      const vw = contentW / 6;
      drawLabeledBox(margin, y - th, vw, th, 'QUANTIDADE', vol0.quantidade ? String(vol0.quantidade) : '0', 7.1);
      drawLabeledBox(margin + vw, y - th, vw, th, 'ESPÉCIE', truncate(vol0.especie || '-', 14), 7.1);
      drawLabeledBox(margin + vw * 2, y - th, vw, th, 'MARCA', truncate(vol0.marca || '-', 14), 7.1);
      drawLabeledBox(margin + vw * 3, y - th, vw, th, 'NUMERAÇÃO', truncate(vol0.numeracao || '-', 14), 7.1);
      drawLabeledBox(margin + vw * 4, y - th, vw, th, 'PESO BRUTO', vol0.peso_bruto ? fmtMoney(vol0.peso_bruto, 3) : '0,000', 7.1);
      drawLabeledBox(margin + vw * 5, y - th, vw, th, 'PESO LÍQUIDO', vol0.peso_liquido ? fmtMoney(vol0.peso_liquido, 3) : '0,000', 7.1);
      y -= th + 5;
    }

    // DADOS DOS PRODUTOS / SERVIÇOS Header
    drawText(margin, y - 6, 'DADOS DOS PRODUTOS / SERVIÇOS', 6.2, true, '0.18 0.22 0.3');
    y -= 8;
    drawBox(margin, y - 16, contentW, 16, 0.92);
    drawText(margin + 3, y - 10.5, 'CÓDIGO', 6, true);
    drawText(margin + 52, y - 10.5, 'DESCRIÇÃO / NCM / cClassTrib / EAN', 6, true);
    drawText(margin + 235, y - 10.5, 'CST', 6, true);
    drawText(margin + 262, y - 10.5, 'CFOP', 6, true);
    drawText(margin + 290, y - 10.5, 'UN', 6, true);
    drawText(margin + 312, y - 10.5, 'QTD', 6, true);
    drawText(margin + 354, y - 10.5, 'VL UNIT', 6, true);
    drawText(margin + 398, y - 10.5, 'VL TOTAL', 6, true);
    drawText(margin + 448, y - 10.5, 'ICMS / IPI', 6, true);
    drawText(margin + 502, y - 10.5, 'IBS / CBS', 6, true);
    y -= 17;

    return y;
  }

  // Reserve space for Dados Adicionais at bottom of last page
  const itemRowH = 26;
  const firstPageCap = 10;
  const nextPageCap = 22;
  const remaining = Math.max(0, mergedItems.length - firstPageCap);
  const totalPages = 1 + Math.ceil(remaining / nextPageCap);

  let idx = 0;
  for (let p = 1; p <= totalPages; p += 1) {
    cmds = [];
    let y = renderHeader(p, totalPages);
    const cap = p === 1 ? firstPageCap : nextPageCap;
    const slice = mergedItems.slice(idx, idx + cap);
    idx += cap;

    for (const it of slice) {
      if (y < margin + 72) break;
      drawText(margin + 3, y - 9, truncate(it.product_code || String(it.item_number), 10), 6.5);
      const desc = truncate(it.description, 38) + (it.fiscal_adjusted ? ' [AJ.FISCAL]' : '');
      drawText(margin + 52, y - 9, desc, 6.7, Boolean(it.fiscal_adjusted));
      const metaSub = `[NCM ${it.ncm || '-'}]${it.c_class_trib ? ` [cClassTrib ${it.c_class_trib}]` : ''} [EAN ${truncate(it.ean_gtin || 'SEM GTIN', 14)}]`;
      drawText(margin + 52, y - 18, truncate(metaSub, 48), 5.6, false, '0.35 0.4 0.48');

      drawText(margin + 235, y - 9, truncate(it.cst_csosn || '-', 5), 6.5);
      drawText(margin + 262, y - 9, truncate(it.cfop || '-', 5), 6.5);
      drawText(margin + 290, y - 9, truncate(it.unit || 'UN', 4), 6.5);
      drawText(margin + 312, y - 9, fmtMoney(it.quantity, 2), 6.5);
      drawText(margin + 354, y - 9, fmtMoney(it.unit_value, 2), 6.5);
      drawText(margin + 398, y - 9, fmtMoney(it.total_value, 2), 6.5, true);
      drawText(margin + 448, y - 9, `IC:${fmtMoney(it.icms_value)}`, 5.9);
      drawText(margin + 448, y - 18, `IP:${fmtMoney(it.ipi_value)}`, 5.9, false, '0.35 0.4 0.48');
      drawText(margin + 502, y - 9, `IB:${fmtMoney(it.ibs_value)}`, 5.9);
      drawText(margin + 502, y - 18, `CB:${fmtMoney(it.cbs_value)}`, 5.9, false, '0.35 0.4 0.48');

      drawLine(margin, y - 23, pageW - margin, y - 23);
      y -= itemRowH;
    }

    if (p === totalPages) {
      const boxH = 56;
      const boxY = margin;
      drawBox(margin, boxY, contentW, boxH, 0.98);
      drawText(margin + 4, boxY + boxH - 8, 'DADOS ADICIONAIS / INFORMAÇÕES COMPLEMENTARES E AUDITORIA FISCOTOTAL', 5.8, true, '0.3 0.35 0.45');
      const fullInfo = [
        addInfo.inf_cpl ? `Inf. Comp.: ${addInfo.inf_cpl}` : '',
        invoice.fiscal_notes ? `Parecer Fiscal: ${invoice.fiscal_notes}` : '',
        `Protocolo ERP: ${invoice.erp_protocol || 'Aguardando entrada'} | Divergências: ${invoice.divergence_count || 0}`,
      ].filter(Boolean).join(' | ');
      const wrapped = wrapText(fullInfo, 118).slice(0, 4);
      wrapped.forEach((ln, li) => {
        drawText(margin + 4, boxY + boxH - 19 - li * 9.5, ln, 6.4);
      });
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
  const pagesPlaceholderId = addObj('');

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

function generateAiReportPdf({ title = 'Relatório Chat IA Contábil - FiscoTotal', question = '', answer = '', columns = [], rows = [] }) {
  const showCols = Array.isArray(rows) && rows.length > 0
    ? (Array.isArray(columns) && columns.length > 0 ? columns : Object.keys(rows[0])).slice(0, 12)
    : [];
  const landscape = showCols.length > 5;
  const pageW = landscape ? 841.89 : 595.28;
  const pageH = landscape ? 595.28 : 841.89;
  const margin = 28;
  const usableW = pageW - margin * 2;
  const maxWrapChars = landscape ? 135 : 92;

  const pages = [];
  let cmds = [];
  let y = pageH - 36;

  const drawRect = (x, yy, w, h, fillRgb, strokeRgb = null) => {
    cmds.push('q');
    if (fillRgb) cmds.push(`${fillRgb} rg`);
    if (strokeRgb) cmds.push(`${strokeRgb} RG 0.4 w`);
    cmds.push(`${x.toFixed(2)} ${yy.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re ${fillRgb && strokeRgb ? 'B' : fillRgb ? 'f' : 'S'}`);
    cmds.push('Q');
  };

  const drawText = (x, yy, text, size = 9, bold = false, rgb = '0.1 0.12 0.16') => {
    const font = bold ? 'F2' : 'F1';
    cmds.push(`BT /${font} ${size} Tf ${rgb} rg ${x.toFixed(2)} ${yy.toFixed(2)} Td (${toWinAnsi(text)}) Tj ET`);
  };

  const newPage = () => {
    if (cmds.length > 0) pages.push(cmds.join('\n'));
    cmds = [];
    y = pageH - 36;
  };

  // Top Header Bar
  drawRect(margin, y - 22, usableW, 28, '0.11 0.22 0.42');
  drawText(margin + 10, y - 12, title, 12, true, '1 1 1');
  drawText(pageW - margin - 145, y - 12, `Gerado: ${new Date().toLocaleString('pt-BR')}`, 7.5, false, '0.85 0.90 0.98');
  y -= 38;

  if (question) {
    drawText(margin, y, 'Pergunta do Contador:', 9.5, true, '0.11 0.22 0.42');
    y -= 13;
    for (const line of wrapText(question, maxWrapChars)) {
      if (y < 45) newPage();
      drawText(margin + 4, y, line, 9, false);
      y -= 12;
    }
    y -= 6;
  }

  if (answer) {
    if (y < 70) newPage();
    drawText(margin, y, 'Análise / Resumo:', 9.5, true, '0.11 0.22 0.42');
    y -= 13;
    const paragraphs = String(answer).replace(/\*\*/g, '').split(/\r?\n/);
    for (const p of paragraphs) {
      const wrapped = p.trim() ? wrapText(p, maxWrapChars) : [''];
      for (const line of wrapped) {
        if (y < 45) newPage();
        if (line) drawText(margin + 4, y, line, 8.6, false);
        y -= 11.5;
      }
    }
    y -= 10;
  }

  if (Array.isArray(rows) && rows.length > 0 && showCols.length > 0) {
    if (y < 85) newPage();
    drawText(margin, y, `Dados Retornados (${rows.length} registro${rows.length === 1 ? '' : 's'}):`, 9.5, true, '0.11 0.22 0.42');
    y -= 10;

    // Proportional column widths based on content length
    const sampleRows = rows.slice(0, 80);
    const weights = showCols.map((c) => {
      let maxLen = String(c).length;
      for (const r of sampleRows) {
        const len = String(r[c] ?? '').length;
        if (len > maxLen) maxLen = len;
      }
      return Math.min(48, Math.max(5, maxLen));
    });
    const totalW = weights.reduce((a, b) => a + b, 0) || 1;
    const colWidths = weights.map((w) => (w / totalW) * usableW);

    const rowH = 15;
    const drawTableHeader = () => {
      if (y - rowH < 36) newPage();
      drawRect(margin, y - rowH, usableW, rowH, '0.15 0.25 0.42');
      let cx = margin;
      showCols.forEach((c, idx) => {
        const w = colWidths[idx];
        const maxChars = Math.max(4, Math.floor((w - 6) / 4.3));
        drawText(cx + 3, y - 10.5, truncate(String(c), maxChars), 7.4, true, '1 1 1');
        cx += w;
      });
      y -= rowH;
    };

    drawTableHeader();
    rows.slice(0, 400).forEach((r, rIdx) => {
      if (y - rowH < 36) {
        newPage();
        drawTableHeader();
      }
      const bg = rIdx % 2 === 1 ? '0.96 0.97 0.99' : '1 1 1';
      drawRect(margin, y - rowH, usableW, rowH, bg, '0.84 0.87 0.92');
      let cx = margin;
      showCols.forEach((c, idx) => {
        const w = colWidths[idx];
        const maxChars = Math.max(4, Math.floor((w - 6) / 4.2));
        drawText(cx + 3, y - 10.5, truncate(String(r[c] ?? ''), maxChars), 7.3, false, '0.12 0.14 0.18');
        cx += w;
      });
      y -= rowH;
    });
  }

  if (cmds.length > 0) pages.push(cmds.join('\n'));

  // Add footer page numbers
  const totalPages = pages.length;
  for (let p = 0; p < totalPages; p += 1) {
    pages[p] += `\nBT /F1 7.5 Tf 0.45 0.5 0.58 rg ${margin.toFixed(2)} 16.00 Td (${toWinAnsi(`FiscoTotal • Página ${p + 1} de ${totalPages}`)}) Tj ET`;
  }

  const objects = [];
  const addObj = (body) => {
    objects.push(body);
    return objects.length;
  };
  const font1Id = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const font2Id = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  const pagesPlaceholderId = addObj('');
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
  generateAiReportPdf,
};
