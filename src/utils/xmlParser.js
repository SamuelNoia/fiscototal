'use strict';

const { cleanDigits } = require('./crypto');

function decodeXmlEntities(str) {
  return String(str || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function escapeXml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Lightweight dependency-free XML parser supporting namespaces, attributes,
 * repeated sibling elements (automatically collected as arrays), and text nodes.
 */
function parseXml(xmlText) {
  if (!xmlText || typeof xmlText !== 'string') {
    throw new Error('Conteúdo XML inválido ou vazio.');
  }

  const cleaned = xmlText
    .replace(/^\uFEFF/, '')
    .replace(/<\?[\s\S]*?\?>/g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, cdata) => escapeXml(cdata));

  const tokenRe = /<(\/?)([^\s>/]+)([^>]*?)(\/?)>|([^<]+)/g;
  const root = { _name: 'root', _children: {} };
  const stack = [root];

  let match;
  while ((match = tokenRe.exec(cleaned)) !== null) {
    const [, isClose, rawTag, rawAttrs, selfClose, text] = match;
    if (text !== undefined) {
      const trimmed = text.trim();
      if (trimmed) {
        const current = stack[stack.length - 1];
        current._text = (current._text || '') + decodeXmlEntities(trimmed);
      }
      continue;
    }

    const tagName = rawTag.includes(':') ? rawTag.split(':').pop() : rawTag;

    if (isClose) {
      if (stack.length > 1) stack.pop();
      continue;
    }

    const node = { _name: tagName, _attrs: {}, _children: {} };
    if (rawAttrs) {
      const attrRe = /([^\s=]+)\s*=\s*"([^"]*)"|([^\s=]+)\s*=\s*'([^']*)'/g;
      let am;
      while ((am = attrRe.exec(rawAttrs)) !== null) {
        const key = am[1] || am[3];
        const val = am[2] ?? am[4] ?? '';
        node._attrs[key] = decodeXmlEntities(val);
      }
    }

    const parent = stack[stack.length - 1];
    if (!parent._children[tagName]) {
      parent._children[tagName] = node;
    } else if (Array.isArray(parent._children[tagName])) {
      parent._children[tagName].push(node);
    } else {
      parent._children[tagName] = [parent._children[tagName], node];
    }

    if (!selfClose) {
      stack.push(node);
    }
  }

  function simplify(node) {
    const childKeys = Object.keys(node._children);
    const attrKeys = Object.keys(node._attrs || {});
    if (childKeys.length === 0 && attrKeys.length === 0) {
      return node._text ?? '';
    }
    const obj = {};
    for (const ak of attrKeys) {
      obj[`@${ak}`] = node._attrs[ak];
    }
    if (node._text) obj['#text'] = node._text;
    for (const ck of childKeys) {
      const child = node._children[ck];
      obj[ck] = Array.isArray(child) ? child.map(simplify) : simplify(child);
    }
    return obj;
  }

  return simplify(root);
}

function asArray(val) {
  if (!val) return [];
  return Array.isArray(val) ? val : [val];
}

function num(val, fallback = 0) {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function extractTaxField(impostoNode, groupCandidates, field) {
  if (!impostoNode || typeof impostoNode !== 'object') return '';
  for (const grp of groupCandidates) {
    const container = impostoNode[grp];
    if (!container || typeof container !== 'object') continue;
    if (container[field] !== undefined) return container[field];
    for (const subKey of Object.keys(container)) {
      const sub = container[subKey];
      if (sub && typeof sub === 'object') {
        if (sub[field] !== undefined) return sub[field];
        for (const deepKey of Object.keys(sub)) {
          const deep = sub[deepKey];
          if (deep && typeof deep === 'object' && deep[field] !== undefined) {
            return deep[field];
          }
        }
      }
    }
  }
  return '';
}

function extractTaxValue(impostoNode, groupCandidates, field) {
  return num(extractTaxField(impostoNode, groupCandidates, field), 0);
}

function extractCstCsosn(impostoNode) {
  if (!impostoNode || !impostoNode.ICMS || typeof impostoNode.ICMS !== 'object') return '';
  for (const subKey of Object.keys(impostoNode.ICMS)) {
    const sub = impostoNode.ICMS[subKey];
    if (sub && typeof sub === 'object') {
      if (sub.CSOSN) return String(sub.CSOSN);
      if (sub.CST) return String(sub.CST);
    }
  }
  return '';
}

function formatAddr(ender = {}) {
  return {
    logradouro: String(ender.xLgr || ''),
    numero: String(ender.nro || ''),
    complemento: String(ender.xCpl || ''),
    bairro: String(ender.xBairro || ''),
    codigo_municipio: String(ender.cMun || ''),
    municipio: String(ender.xMun || ''),
    uf: String(ender.UF || ''),
    cep: String(ender.CEP || ''),
    pais: String(ender.xPais || ''),
    fone: String(ender.fone || ''),
  };
}

function parseNFeXml(xmlText) {
  const parsed = parseXml(xmlText);
  const nfeProc = parsed.nfeProc || parsed;
  const nfe = nfeProc.NFe || parsed.NFe;

  if (!nfe || !nfe.infNFe) {
    if (parsed.resNFe) {
      const r = parsed.resNFe;
      return {
        kind: 'resNFe',
        access_key: cleanDigits(r.chNFe),
        supplier_cnpj: cleanDigits(r.CNPJ || r.CPF),
        supplier_name: r.xNome || 'Fornecedor (Resumo SEFAZ)',
        supplier_ie: r.IE || '',
        issued_at: r.dhEmi || new Date().toISOString(),
        total_value: num(r.vNF),
        protocol: r.nProt || '',
        raw_xml: xmlText,
      };
    }
    throw new Error('XML não contém estrutura válida de NF-e (NFe/infNFe).');
  }

  const inf = nfe.infNFe;
  const ide = inf.ide || {};
  const emit = inf.emit || {};
  const dest = inf.dest || {};
  const total = (inf.total && inf.total.ICMSTot) || {};
  const ibscbsTot = (inf.total && inf.total.IBSCBSTot) || {};
  const isTot = (inf.total && inf.total.ISTot) || {};
  const cobr = inf.cobr || {};
  const transp = inf.transp || {};
  const infAdic = inf.infAdic || {};
  const prot = (nfeProc.protNFe && nfeProc.protNFe.infProt) || {};

  const rawId = inf['@Id'] || '';
  const accessKey = cleanDigits(prot.chNFe || rawId.replace(/^NFe/i, ''));
  if (accessKey.length !== 44) {
    throw new Error(`Chave de acesso NF-e inválida ou ausente (encontrado: ${accessKey.length} dígitos).`);
  }

  const destCnpj = cleanDigits(dest.CNPJ || dest.CPF);
  const supplierCnpj = cleanDigits(emit.CNPJ || emit.CPF);
  const detList = asArray(inf.det);

  const items = detList.map((det, idx) => {
    const prod = det.prod || {};
    const imp = det.imposto || {};
    const ibscbs = imp.IBSCBS || {};
    const gIbscbs = ibscbs.gIBSCBS || {};
    const gIbsUf = gIbscbs.gIBSUF || {};
    const gIbsMun = gIbscbs.gIBSMun || {};
    const gCbs = gIbscbs.gCBS || {};
    const isNode = imp.IS || {};

    const vIbsUf = num(gIbsUf.vIBSUF);
    const vIbsMun = num(gIbsMun.vIBSMun);
    const vIbs = num(gIbscbs.vIBS, vIbsUf + vIbsMun);
    const vCbs = num(gCbs.vCBS);
    const vIs = num(isNode.vIS);

    return {
      item_number: Number(det['@nItem'] || idx + 1),
      product_code: String(prod.cProd || ''),
      ean_gtin: String(prod.cEAN || prod.cEANTrib || 'SEM GTIN').trim(),
      description: String(prod.xProd || 'Item sem descrição'),
      ncm: cleanDigits(prod.NCM),
      cest: cleanDigits(prod.CEST),
      cfop: cleanDigits(prod.CFOP),
      cst_csosn: extractCstCsosn(imp),
      unit: String(prod.uCom || 'UN'),
      quantity: num(prod.qCom),
      unit_value: num(prod.vUnCom),
      total_value: num(prod.vProd),
      discount_value: num(prod.vDesc),
      freight_value: num(prod.vFrete),
      insurance_value: num(prod.vSeg),
      other_value: num(prod.vOutro),
      order_number: String(prod.xPed || ''),
      order_item: String(prod.nItemPed || ''),
      inf_ad_prod: String(det.infAdProd || ''),
      v_tot_trib: num(imp.vTotTrib),
      icms_bc: extractTaxValue(imp, ['ICMS'], 'vBC'),
      icms_rate: extractTaxValue(imp, ['ICMS'], 'pICMS'),
      icms_value: extractTaxValue(imp, ['ICMS'], 'vICMS'),
      icms_st_bc: extractTaxValue(imp, ['ICMS'], 'vBCST'),
      icms_st_rate: extractTaxValue(imp, ['ICMS'], 'pICMSST'),
      icms_st_value: extractTaxValue(imp, ['ICMS'], 'vICMSST'),
      ipi_cst: String(extractTaxField(imp, ['IPI'], 'CST') || ''),
      ipi_bc: extractTaxValue(imp, ['IPI'], 'vBC'),
      ipi_rate: extractTaxValue(imp, ['IPI'], 'pIPI'),
      ipi_value: extractTaxValue(imp, ['IPI'], 'vIPI'),
      pis_cst: String(extractTaxField(imp, ['PIS'], 'CST') || ''),
      pis_bc: extractTaxValue(imp, ['PIS'], 'vBC'),
      pis_rate: extractTaxValue(imp, ['PIS'], 'pPIS'),
      pis_value: extractTaxValue(imp, ['PIS'], 'vPIS'),
      cofins_cst: String(extractTaxField(imp, ['COFINS'], 'CST') || ''),
      cofins_bc: extractTaxValue(imp, ['COFINS'], 'vBC'),
      cofins_rate: extractTaxValue(imp, ['COFINS'], 'pCOFINS'),
      cofins_value: extractTaxValue(imp, ['COFINS'], 'vCOFINS'),
      ibscbs_cst: String(ibscbs.CST || ''),
      c_class_trib: String(ibscbs.cClassTrib || ''),
      ibscbs_bc: num(gIbscbs.vBC),
      ibs_uf_rate: num(gIbsUf.pIBSUF),
      ibs_uf_value: vIbsUf,
      ibs_mun_rate: num(gIbsMun.pIBSMun),
      ibs_mun_value: vIbsMun,
      ibs_value: vIbs,
      cbs_rate: num(gCbs.pCBS),
      cbs_value: vCbs,
      is_cst: String(isNode.CSTIS || ''),
      is_c_class_trib: String(isNode.cClassTribIS || ''),
      is_value: vIs,
    };
  });

  const sumItemIbsUf = items.reduce((a, it) => a + it.ibs_uf_value, 0);
  const sumItemIbsMun = items.reduce((a, it) => a + it.ibs_mun_value, 0);
  const sumItemCbs = items.reduce((a, it) => a + it.cbs_value, 0);
  const sumItemIs = items.reduce((a, it) => a + it.is_value, 0);

  const gIbsTot = ibscbsTot.gIBS || {};
  const gIbsUfTot = gIbsTot.gIBSUF || {};
  const gIbsMunTot = gIbsTot.gIBSMun || {};
  const gCbsTot = ibscbsTot.gCBS || {};

  const totalIbsUf = num(gIbsUfTot.vIBSUF, sumItemIbsUf);
  const totalIbsMun = num(gIbsMunTot.vIBSMun, sumItemIbsMun);
  const totalIbs = num(gIbsTot.vIBS, totalIbsUf + totalIbsMun);
  const totalCbs = num(gCbsTot.vCBS, sumItemCbs);
  const totalIs = num(isTot.vIS ?? (ibscbsTot.ISTot && ibscbsTot.ISTot.vIS), sumItemIs);

  const duplicates = asArray(cobr.dup).map((d) => ({
    numero: String(d.nDup || ''),
    vencimento: String(d.dVenc || ''),
    valor: num(d.vDup),
  }));

  const billing = {
    fatura: cobr.fat
      ? {
          numero: String(cobr.fat.nFat || ''),
          valor_original: num(cobr.fat.vOrig),
          valor_desconto: num(cobr.fat.vDesc),
          valor_liquido: num(cobr.fat.vLiq),
        }
      : null,
    duplicatas: duplicates,
    pagamentos: asArray(inf.pag && inf.pag.detPag).map((p) => ({
      indicador: String(p.indPag || ''),
      meio: String(p.tPag || ''),
      valor: num(p.vPag),
    })),
  };

  const transport = {
    mod_frete: String(transp.modFrete ?? ''),
    transportadora: transp.transporta
      ? {
          cnpj_cpf: cleanDigits(transp.transporta.CNPJ || transp.transporta.CPF),
          nome: String(transp.transporta.xNome || ''),
          ie: String(transp.transporta.IE || ''),
          endereco: String(transp.transporta.xEnder || ''),
          municipio: String(transp.transporta.xMun || ''),
          uf: String(transp.transporta.UF || ''),
        }
      : null,
    veiculo: transp.veicTransp
      ? {
          placa: String(transp.veicTransp.placa || ''),
          uf: String(transp.veicTransp.UF || ''),
          rntc: String(transp.veicTransp.RNTC || ''),
        }
      : null,
    volumes: asArray(transp.vol).map((v) => ({
      quantidade: num(v.qVol),
      especie: String(v.esp || ''),
      marca: String(v.marca || ''),
      numeracao: String(v.nVol || ''),
      peso_liquido: num(v.pesoL),
      peso_bruto: num(v.pesoB),
    })),
  };

  return {
    kind: 'procNFe',
    access_key: accessKey,
    nfe_number: String(ide.nNF || accessKey.slice(25, 34)),
    series: String(ide.serie || '1'),
    model: String(ide.mod || '55'),
    tp_nf: String(ide.tpNF ?? '1'),
    issued_at: ide.dhEmi || ide.dEmi || new Date().toISOString(),
    exit_at: ide.dhSaiEnt || ide.dSaiEnt || '',
    nature_op: String(ide.natOp || 'Venda de Mercadoria'),
    dest_cnpj: destCnpj,
    dest_name: String(dest.xNome || ''),
    dest_ie: String(dest.IE || ''),
    dest_uf: String((dest.enderDest && dest.enderDest.UF) || ''),
    dest_address: formatAddr(dest.enderDest),
    supplier_cnpj: supplierCnpj,
    supplier_name: String(emit.xNome || emit.xFant || 'Fornecedor Não Informado'),
    supplier_fantasy: String(emit.xFant || ''),
    supplier_ie: String(emit.IE || ''),
    supplier_im: String(emit.IM || ''),
    supplier_crt: String(emit.CRT || ''),
    supplier_uf: String((emit.enderEmit && emit.enderEmit.UF) || ''),
    supplier_address: formatAddr(emit.enderEmit),
    protocol: String(prot.nProt || ''),
    protocol_date: String(prot.dhRecbto || ''),
    protocol_status: String(prot.cStat || ''),
    protocol_reason: String(prot.xMotivo || ''),
    totals: {
      total_bc_icms: num(total.vBC),
      total_icms: num(total.vICMS),
      total_icms_deson: num(total.vICMSDeson),
      total_fcp: num(total.vFCP),
      total_bc_icms_st: num(total.vBCST),
      total_icms_st: num(total.vST),
      total_products: num(total.vProd),
      total_freight: num(total.vFrete),
      total_insurance: num(total.vSeg),
      total_discount: num(total.vDesc),
      total_ii: num(total.vII),
      total_ipi: num(total.vIPI),
      total_pis: num(total.vPIS),
      total_cofins: num(total.vCOFINS),
      total_other: num(total.vOutro),
      total_trib: num(total.vTotTrib),
      total_icms_uf_dest: num(total.vICMSUFDest),
      total_icms_uf_remet: num(total.vICMSUFRemet),
      total_bc_ibscbs: num(ibscbsTot.vBCIBSCBS),
      total_ibs_uf: totalIbsUf,
      total_ibs_mun: totalIbsMun,
      total_ibs: totalIbs,
      total_cbs: totalCbs,
      total_is: totalIs,
      total_value: num(total.vNF),
    },
    billing,
    transport,
    additional_info: {
      inf_cpl: String(infAdic.infCpl || ''),
      inf_ad_fisco: String(infAdic.infAdFisco || ''),
    },
    items,
    raw_xml: xmlText,
  };
}

function buildSimulatedNFeXml(params) {
  const {
    accessKey,
    nfeNumber,
    series = '1',
    issuedAt = new Date().toISOString(),
    natOp = 'Venda de Mercadoria',
    supplier,
    recipient,
    items,
    freight = 0,
    discount = 0,
  } = params;

  const sumProd = items.reduce((acc, it) => acc + Number(it.total_value), 0);
  const sumIcms = items.reduce((acc, it) => acc + Number(it.icms_value || 0), 0);
  const sumSt = items.reduce((acc, it) => acc + Number(it.icms_st_value || 0), 0);
  const sumIpi = items.reduce((acc, it) => acc + Number(it.ipi_value || 0), 0);
  const sumPis = items.reduce((acc, it) => acc + Number(it.pis_value || 0), 0);
  const sumCofins = items.reduce((acc, it) => acc + Number(it.cofins_value || 0), 0);
  const sumDesc = discount || items.reduce((acc, it) => acc + Number(it.discount_value || 0), 0);
  const vNF = Math.max(0, sumProd + Number(freight) + sumSt + sumIpi - sumDesc);

  const detXml = items
    .map((it, idx) => {
      const cstTag = String(it.cst_csosn || '00').length === 3
        ? `<ICMSSN102><orig>0</orig><CSOSN>${escapeXml(it.cst_csosn)}</CSOSN></ICMSSN102>`
        : `<ICMS00><orig>0</orig><CST>${escapeXml(it.cst_csosn || '00')}</CST><modBC>3</modBC><vBC>${Number(it.total_value).toFixed(2)}</vBC><pICMS>18.00</pICMS><vICMS>${Number(it.icms_value || 0).toFixed(2)}</vICMS></ICMS00>`;

      return `
      <det nItem="${idx + 1}">
        <prod>
          <cProd>${escapeXml(it.product_code || `PRD-${idx + 1}`)}</cProd>
          <cEAN>${escapeXml(it.ean_gtin || 'SEM GTIN')}</cEAN>
          <xProd>${escapeXml(it.description)}</xProd>
          <NCM>${escapeXml(it.ncm)}</NCM>
          <CFOP>${escapeXml(it.cfop)}</CFOP>
          <uCom>${escapeXml(it.unit || 'UN')}</uCom>
          <qCom>${Number(it.quantity).toFixed(4)}</qCom>
          <vUnCom>${Number(it.unit_value).toFixed(4)}</vUnCom>
          <vProd>${Number(it.total_value).toFixed(2)}</vProd>
          <cEANTrib>${escapeXml(it.ean_gtin || 'SEM GTIN')}</cEANTrib>
          <uTrib>${escapeXml(it.unit || 'UN')}</uTrib>
          <qTrib>${Number(it.quantity).toFixed(4)}</qTrib>
          <vUnTrib>${Number(it.unit_value).toFixed(4)}</vUnTrib>
          ${Number(it.discount_value || 0) > 0 ? `<vDesc>${Number(it.discount_value).toFixed(2)}</vDesc>` : ''}
          <indTot>1</indTot>
        </prod>
        <imposto>
          <ICMS>${cstTag}</ICMS>
          <IPI><cEnq>999</cEnq><IPINT><CST>53</CST></IPINT></IPI>
          <PIS><PISAliq><CST>01</CST><vBC>${Number(it.total_value).toFixed(2)}</vBC><pPIS>1.65</pPIS><vPIS>${Number(it.pis_value || 0).toFixed(2)}</vPIS></PISAliq></PIS>
          <COFINS><COFINSAliq><CST>01</CST><vBC>${Number(it.total_value).toFixed(2)}</vBC><pCOFINS>7.60</pCOFINS><vCOFINS>${Number(it.cofins_value || 0).toFixed(2)}</vCOFINS></COFINSAliq></COFINS>
        </imposto>
      </det>`;
    })
    .join('');

  return `<?xml version="1.0" encoding="UTF-8"?>
<nfeProc versao="4.00" xmlns="http://www.portalfiscal.inf.br/nfe">
  <NFe xmlns="http://www.portalfiscal.inf.br/nfe">
    <infNFe Id="NFe${escapeXml(accessKey)}" versao="4.00">
      <ide>
        <cUF>35</cUF>
        <cNF>${escapeXml(accessKey.slice(35, 43))}</cNF>
        <natOp>${escapeXml(natOp)}</natOp>
        <mod>55</mod>
        <serie>${escapeXml(series)}</serie>
        <nNF>${escapeXml(nfeNumber)}</nNF>
        <dhEmi>${escapeXml(issuedAt)}</dhEmi>
        <tpNF>1</tpNF>
        <idDest>1</idDest>
        <cMunFG>3550308</cMunFG>
        <tpImp>1</tpImp>
        <tpEmis>1</tpEmis>
        <cDV>${escapeXml(accessKey.slice(43, 44))}</cDV>
        <tpAmb>1</tpAmb>
        <finNFe>1</finNFe>
        <indFinal>0</indFinal>
        <indPres>1</indPres>
      </ide>
      <emit>
        <CNPJ>${escapeXml(cleanDigits(supplier.cnpj))}</CNPJ>
        <xNome>${escapeXml(supplier.name)}</xNome>
        <enderEmit>
          <xLgr>Av. Industrial</xLgr>
          <nro>1000</nro>
          <xBairro>Centro</xBairro>
          <cMun>3550308</cMun>
          <xMun>Sao Paulo</xMun>
          <UF>${escapeXml(supplier.uf || 'SP')}</UF>
          <CEP>01001000</CEP>
        </enderEmit>
        <IE>${escapeXml(supplier.ie || '110042490114')}</IE>
        <CRT>3</CRT>
      </emit>
      <dest>
        <CNPJ>${escapeXml(cleanDigits(recipient.cnpj))}</CNPJ>
        <xNome>${escapeXml(recipient.razao_social)}</xNome>
        <enderDest>
          <xLgr>Rua Comercial</xLgr>
          <nro>500</nro>
          <xBairro>Centro</xBairro>
          <cMun>3550308</cMun>
          <xMun>Sao Paulo</xMun>
          <UF>${escapeXml(recipient.uf || 'SP')}</UF>
          <CEP>01310100</CEP>
        </enderDest>
        <indIEDest>1</indIEDest>
        <IE>${escapeXml(recipient.ie || '111222333444')}</IE>
      </dest>
      ${detXml}
      <total>
        <ICMSTot>
          <vBC>${sumProd.toFixed(2)}</vBC>
          <vICMS>${sumIcms.toFixed(2)}</vICMS>
          <vICMSDeson>0.00</vICMSDeson>
          <vFCP>0.00</vFCP>
          <vBCST>0.00</vBCST>
          <vST>${sumSt.toFixed(2)}</vST>
          <vFCPST>0.00</vFCPST>
          <vFCPSTRet>0.00</vFCPSTRet>
          <vProd>${sumProd.toFixed(2)}</vProd>
          <vFrete>${Number(freight).toFixed(2)}</vFrete>
          <vSeg>0.00</vSeg>
          <vDesc>${sumDesc.toFixed(2)}</vDesc>
          <vII>0.00</vII>
          <vIPI>${sumIpi.toFixed(2)}</vIPI>
          <vIPIDevol>0.00</vIPIDevol>
          <vPIS>${sumPis.toFixed(2)}</vPIS>
          <vCOFINS>${sumCofins.toFixed(2)}</vCOFINS>
          <vOutro>0.00</vOutro>
          <vNF>${vNF.toFixed(2)}</vNF>
        </ICMSTot>
      </total>
    </infNFe>
  </NFe>
  <protNFe versao="4.00">
    <infProt>
      <tpAmb>1</tpAmb>
      <chNFe>${escapeXml(accessKey)}</chNFe>
      <dhRecbto>${escapeXml(issuedAt)}</dhRecbto>
      <nProt>135260000${escapeXml(String(nfeNumber).padStart(6, '0'))}</nProt>
      <cStat>100</cStat>
      <xMotivo>Autorizado o uso da NF-e</xMotivo>
    </infProt>
  </protNFe>
</nfeProc>`;
}

module.exports = {
  parseXml,
  parseNFeXml,
  buildSimulatedNFeXml,
  escapeXml,
};
