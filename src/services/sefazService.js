'use strict';

const https = require('https');
const zlib = require('zlib');
const crypto = require('crypto');
const { query } = require('../db/pool');
const { decryptBuffer, cleanDigits } = require('../utils/crypto');
const { parsePfxBuffer, getSefazCaList } = require('../utils/pfxHelper');
const { parseXml, parseNFeXml, buildSimulatedNFeXml } = require('../utils/xmlParser');
const { ingestParsedNFe } = require('./invoiceService');

const UF_CODE_MAP = {
  RO: '11', AC: '12', AM: '13', RR: '14', PA: '15', AP: '16', TO: '17',
  MA: '21', PI: '22', CE: '23', RN: '24', PB: '25', PE: '26', AL: '27',
  SE: '28', BA: '29', MG: '31', ES: '32', RJ: '33', SP: '35', PR: '41',
  SC: '42', RS: '43', MS: '50', MT: '51', GO: '52', DF: '53',
};

function buildDistDFeSoap({ cUFAutor, tpAmb, cnpj, ultNSU }) {
  const paddedNsu = String(ultNSU || '0').replace(/\D/g, '').padStart(15, '0');
  return (
    '<?xml version="1.0" encoding="utf-8"?>' +
    '<soap12:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:soap12="http://www.w3.org/2003/05/soap-envelope">' +
    '<soap12:Body>' +
    '<nfeDistDFeInteresse xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/NFeDistribuicaoDFe">' +
    '<nfeDadosMsg>' +
    `<distDFeInt xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.01"><tpAmb>${tpAmb}</tpAmb><cUFAutor>${cUFAutor}</cUFAutor><CNPJ>${cleanDigits(cnpj)}</CNPJ><distNSU><ultNSU>${paddedNsu}</ultNSU></distNSU></distDFeInt>` +
    '</nfeDadosMsg>' +
    '</nfeDistDFeInteresse>' +
    '</soap12:Body>' +
    '</soap12:Envelope>'
  );
}

function buildConsChNFeSoap({ cUFAutor, tpAmb, cnpj, accessKey }) {
  return (
    '<?xml version="1.0" encoding="utf-8"?>' +
    '<soap12:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:soap12="http://www.w3.org/2003/05/soap-envelope">' +
    '<soap12:Body>' +
    '<nfeDistDFeInteresse xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/NFeDistribuicaoDFe">' +
    '<nfeDadosMsg>' +
    `<distDFeInt xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.01"><tpAmb>${tpAmb}</tpAmb><cUFAutor>${cUFAutor}</cUFAutor><CNPJ>${cleanDigits(cnpj)}</CNPJ><consChNFe><chNFe>${cleanDigits(accessKey)}</chNFe></consChNFe></distDFeInt>` +
    '</nfeDadosMsg>' +
    '</nfeDistDFeInteresse>' +
    '</soap12:Body>' +
    '</soap12:Envelope>'
  );
}

async function sendSoapRequest({
  host,
  path,
  soapBody,
  pfxBuffer,
  passphrase,
  soapAction = 'http://www.portalfiscal.inf.br/nfe/wsdl/NFeDistribuicaoDFe/nfeDistDFeInteresse',
}) {
  const parsedCert = parsePfxBuffer(pfxBuffer, passphrase);
  const caList = await getSefazCaList(host);

  const tlsOpts = parsedCert.fallbackPfx
    ? { pfx: pfxBuffer, passphrase }
    : { cert: parsedCert.certPem, key: parsedCert.keyPem };

  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        hostname: host,
        port: 443,
        path,
        method: 'POST',
        ...tlsOpts,
        ca: caList,
        rejectUnauthorized: true,
        timeout: 25000,
        headers: {
          'Content-Type': `application/soap+xml; charset=utf-8; action="${soapAction}"`,
          'Content-Length': Buffer.byteLength(soapBody, 'utf8'),
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      }
    );
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy(new Error('Timeout na comunicação com o webservice SEFAZ NFeDistribuicaoDFe.'));
    });
    req.write(soapBody, 'utf8');
    req.end();
  });
}

function decryptCompanyCertificate(company) {
  try {
    const pfxBuffer = decryptBuffer(company.cert_pfx_enc);
    const passphrase = decryptBuffer(company.cert_password_enc).toString('utf8');
    if (!pfxBuffer) {
      throw new Error('Certificado A1 vazio ou ausente.');
    }
    return { pfxBuffer, passphrase };
  } catch (err) {
    throw Object.assign(
      new Error(
        `Falha ao descriptografar o Certificado Digital A1 (.pfx) de ${company.razao_social || company.cnpj || 'empresa'}. ` +
          `A chave CERT_ENCRYPTION_KEY do servidor mudou desde o envio do certificado ou o arquivo foi corrompido. ` +
          `Reenvie o certificado .pfx e a senha em "Configurar A1 (.pfx)" (ou restaure a CERT_ENCRYPTION_KEY original no Docker).`
      ),
      { statusCode: 400, cause: err }
    );
  }
}

async function syncCompanyWithSefaz({ company, actor }) {
  const nsuStart = company.last_nsu || '000000000000000';

  if (!company.cert_pfx_enc || !company.cert_password_enc) {
    const msg = 'Certificado Digital A1 (.pfx) não configurado para esta empresa. Configure o certificado na aba Empresas ou utilize a Importação XML / Simulador.';
    await query(
      `INSERT INTO sefaz_sync_logs (company_id, triggered_by, status, nsu_start, nsu_end, docs_found, invoices_imported, message)
       VALUES ($1, $2, 'cert_missing', $3, $3, 0, 0, $4)`,
      [company.id, actor ? actor.id : null, nsuStart, msg]
    );
    return {
      ok: false,
      requires_certificate: true,
      status: 'cert_missing',
      message: msg,
    };
  }

  const { pfxBuffer, passphrase } = decryptCompanyCertificate(company);
  const tpAmb = company.sefaz_env === 'producao' ? '1' : '2';
  const cUFAutor = UF_CODE_MAP[(company.uf || 'SP').toUpperCase()] || '35';
  const host = company.sefaz_env === 'producao'
    ? 'www1.nfe.fazenda.gov.br'
    : 'hom1.nfe.fazenda.gov.br';
  const path = '/NFeDistribuicaoDFe/NFeDistribuicaoDFe.asmx';

  try {
    let currentNsu = nsuStart;
    let ultNSU = nsuStart;
    let maxNSU = nsuStart;
    let cStat = '';
    let xMotivo = '';
    let totalDocsFound = 0;
    let totalImported = 0;
    let batches = 0;
    const maxBatches = 20;

    while (batches < maxBatches) {
      batches += 1;
      const soapBody = buildDistDFeSoap({
        cUFAutor,
        tpAmb,
        cnpj: company.cnpj,
        ultNSU: currentNsu,
      });

      const response = await sendSoapRequest({ host, path, soapBody, pfxBuffer, passphrase });
      const parsed = parseXml(response.body);
      const env = parsed.Envelope || parsed;
      const body = env.Body || env;
      const resp = body.nfeDistDFeInteresseResponse || body;
      const result = resp.nfeDistDFeInteresseResult || resp;
      const ret = result.retDistDFeInt;

      if (!ret) {
        throw new Error(`Resposta inesperada da SEFAZ (HTTP ${response.statusCode}).`);
      }

      cStat = String(ret.cStat || '');
      xMotivo = String(ret.xMotivo || '');
      ultNSU = String(ret.ultNSU || currentNsu).padStart(15, '0');
      maxNSU = String(ret.maxNSU || ultNSU).padStart(15, '0');

      if (ret.loteDistDFeInt && ret.loteDistDFeInt.docZip) {
        const docZips = Array.isArray(ret.loteDistDFeInt.docZip)
          ? ret.loteDistDFeInt.docZip
          : [ret.loteDistDFeInt.docZip];

        totalDocsFound += docZips.length;

        for (const dz of docZips) {
          const schema = String(dz['@schema'] || '');
          const docNsu = String(dz['@NSU'] || ultNSU);
          const b64 = typeof dz === 'string' ? dz : dz['#text'];
          if (!b64) continue;

          const xmlStr = zlib.gunzipSync(Buffer.from(b64, 'base64')).toString('utf8');
          if (schema.startsWith('procNFe') || schema.startsWith('resNFe')) {
            try {
              const parsedNFe = parseNFeXml(xmlStr);
              const res = await ingestParsedNFe({
                company,
                parsedNFe,
                source: 'sefaz',
                importOrigin: docNsu ? `SEFAZ DistribuicaoDFe (NSU ${docNsu})` : 'SEFAZ DistribuicaoDFe',
                nsu: docNsu,
                actor,
              });
              if (res.created || res.upgraded) totalImported += 1;
            } catch (err) {
              console.warn('[SEFAZ] Skipping docZip NSU', docNsu, err.message);
            }
          }
        }
      }

      await query(
        `UPDATE companies SET last_nsu = $1, max_nsu = $2, last_sync_at = NOW(), updated_at = NOW() WHERE id = $3`,
        [ultNSU, maxNSU, company.id]
      );

      if (cStat !== '138' || BigInt(ultNSU) >= BigInt(maxNSU) || ultNSU === currentNsu) {
        break;
      }
      currentNsu = ultNSU;
    }

    const status = ['137', '138'].includes(cStat) ? 'success' : 'sefaz_notice';
    let extraHint = '';
    if (cStat === '656') {
      extraHint = ' (Consumo Indevido: aguarde 1 hora para consultar novamente quando ultNSU == maxNSU).';
    } else if (cStat === '137' && company.sefaz_env === 'homologacao') {
      extraHint = ' (Atenção: empresa está em Homologação; para buscar notas reais emitidas por fornecedores, clique em Editar e altere o Ambiente SEFAZ para Produção).';
    }
    const message = `SEFAZ (${company.sefaz_env}) cStat ${cStat}: ${xMotivo}${extraHint} Lotes: ${batches}, Documentos: ${totalDocsFound}, NF-es importadas/atualizadas: ${totalImported}.`;

    await query(
      `INSERT INTO sefaz_sync_logs (company_id, triggered_by, status, nsu_start, nsu_end, docs_found, invoices_imported, message)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [company.id, actor ? actor.id : null, status, nsuStart, ultNSU, totalDocsFound, totalImported, message]
    );

    return {
      ok: true,
      cStat,
      xMotivo,
      ultNSU,
      maxNSU,
      docsFound: totalDocsFound,
      importedCount: totalImported,
      batches,
      message,
    };
  } catch (err) {
    const message = `Falha na consulta SEFAZ (${company.sefaz_env}): ${err.message}`;
    await query(
      `INSERT INTO sefaz_sync_logs (company_id, triggered_by, status, nsu_start, nsu_end, docs_found, invoices_imported, message)
       VALUES ($1, $2, 'error', $3, $3, 0, 0, $4)`,
      [company.id, actor ? actor.id : null, nsuStart, message]
    );
    return {
      ok: false,
      status: 'error',
      message,
    };
  }
}

function makeAccessKey(supplierCnpj, nfeNum) {
  const uf = '35';
  const aamm = '2612';
  const cnpj = cleanDigits(supplierCnpj).padStart(14, '0');
  const mod = '55';
  const ser = '001';
  const nnf = String(nfeNum).padStart(9, '0');
  const tpEmis = '1';
  const cnf = String(crypto.randomInt(10000000, 99999999));
  const base = `${uf}${aamm}${cnpj}${mod}${ser}${nnf}${tpEmis}${cnf}`;
  let weight = 2;
  let sum = 0;
  for (let i = base.length - 1; i >= 0; i -= 1) {
    sum += Number(base[i]) * weight;
    weight = weight === 9 ? 2 : weight + 1;
  }
  const rem = sum % 11;
  const dv = rem === 0 || rem === 1 ? 0 : 11 - rem;
  return `${base}${dv}`;
}

async function simulateCompanyInvoices({ company, mode = 'mixed', actor }) {
  const suppliers = [
    { cnpj: '11222333000181', name: 'Distribuidora Paulista de Suprimentos Ltda', uf: 'SP', ie: '110220330440' },
    { cnpj: '22333444000195', name: 'TechParts Componentes Eletrônicos S/A', uf: 'MG', ie: '0623344550012' },
    { cnpj: '33444555000107', name: 'LogiPack Embalagens Industriais Ltda', uf: 'PR', ie: '9012345678' },
  ];

  const templates = [
    {
      clean: true,
      supplier: suppliers[0],
      items: [
        {
          product_code: 'MON-24FHD',
          ean_gtin: '7891234567895',
          description: 'Monitor LED 24 Full HD Corporativo',
          ncm: '85285220',
          cfop: '5102',
          cst_csosn: '00',
          unit: 'UN',
          quantity: 5,
          unit_value: 780,
          total_value: 3900,
          icms_value: 702,
          pis_value: 64.35,
          cofins_value: 296.4,
        },
        {
          product_code: 'CAB-HDMI2',
          ean_gtin: '7891000100103',
          description: 'Cabo HDMI 2.0 Blindado 2m',
          ncm: '85444200',
          cfop: '5102',
          cst_csosn: '00',
          unit: 'UN',
          quantity: 10,
          unit_value: 35,
          total_value: 350,
          icms_value: 63,
          pis_value: 5.78,
          cofins_value: 26.6,
        },
      ],
    },
    {
      clean: false, // triggers CFOP/GTIN/NCM divergence depending on company rules
      supplier: suppliers[1],
      items: [
        {
          product_code: 'SRV-RACK99',
          ean_gtin: 'SEM GTIN',
          description: 'Servidor Rack 2U Xeon Corporativo (CFOP Interestadual p/ Revisão)',
          ncm: '84715010',
          cfop: '6949',
          cst_csosn: '60',
          unit: 'UN',
          quantity: 1,
          unit_value: 18500,
          total_value: 18500,
          icms_value: 2220,
          pis_value: 305.25,
          cofins_value: 1406,
        },
      ],
    },
    {
      clean: mode === 'clean',
      supplier: suppliers[2],
      items: [
        {
          product_code: 'CX-PAPELAO',
          ean_gtin: '7894900011517',
          description: 'Caixa Papelão Ondulado Reforçada 40x30x25',
          ncm: '48191000',
          cfop: mode === 'clean' ? '6102' : '5910',
          cst_csosn: '00',
          unit: 'CX',
          quantity: 120,
          unit_value: 14.5,
          total_value: 1740,
          icms_value: 208.8,
          pis_value: 28.71,
          cofins_value: 132.24,
        },
      ],
    },
  ];

  const selected = mode === 'clean'
    ? [templates[0]]
    : mode === 'divergence'
      ? [templates[1]]
      : templates;

  const created = [];
  for (const tpl of selected) {
    const nfeNumber = String(crypto.randomInt(10000, 99999));
    const accessKey = makeAccessKey(tpl.supplier.cnpj, nfeNumber);
    const xml = buildSimulatedNFeXml({
      accessKey,
      nfeNumber,
      series: '1',
      issuedAt: new Date().toISOString(),
      supplier: tpl.supplier,
      recipient: company,
      items: tpl.items,
    });
    const parsedNFe = parseNFeXml(xml);
    const res = await ingestParsedNFe({
      company,
      parsedNFe,
      source: 'simulator',
      importOrigin: 'Simulador de Homologação',
      actor,
    });
    if (res.created) created.push(res.invoice);
  }

  await query(
    `INSERT INTO sefaz_sync_logs (company_id, triggered_by, status, nsu_start, nsu_end, docs_found, invoices_imported, message)
     VALUES ($1, $2, 'simulated', $3, $3, $4, $4, $5)`,
    [
      company.id,
      actor ? actor.id : null,
      company.last_nsu || '000000000000000',
      created.length,
      `Simulador FiscoTotal gerou ${created.length} NF-e(s) para validação das regras de negócio.`,
    ]
  );

  return created;
}

async function fetchInvoiceByAccessKey({ company, accessKey, actor }) {
  const cleanKey = cleanDigits(accessKey);
  if (cleanKey.length !== 44) {
    throw Object.assign(new Error('Chave de acesso deve conter exatamente 44 dígitos.'), { statusCode: 400 });
  }
  if (!company.cert_pfx_enc || !company.cert_password_enc) {
    return {
      ok: false,
      message: 'Certificado Digital A1 (.pfx) não configurado para esta empresa.',
    };
  }

  const { pfxBuffer, passphrase } = decryptCompanyCertificate(company);
  const tpAmb = company.sefaz_env === 'producao' ? '1' : '2';
  const cUFAutor = UF_CODE_MAP[(company.uf || 'SP').toUpperCase()] || '35';
  const host = company.sefaz_env === 'producao'
    ? 'www1.nfe.fazenda.gov.br'
    : 'hom1.nfe.fazenda.gov.br';
  const path = '/NFeDistribuicaoDFe/NFeDistribuicaoDFe.asmx';

  const soapBody = buildConsChNFeSoap({ cUFAutor, tpAmb, cnpj: company.cnpj, accessKey: cleanKey });
  const response = await sendSoapRequest({ host, path, soapBody, pfxBuffer, passphrase });
  const parsed = parseXml(response.body);
  const env = parsed.Envelope || parsed;
  const body = env.Body || env;
  const resp = body.nfeDistDFeInteresseResponse || body;
  const result = resp.nfeDistDFeInteresseResult || resp;
  const ret = result.retDistDFeInt;

  if (!ret) {
    throw new Error(`Resposta inesperada da SEFAZ (HTTP ${response.statusCode}).`);
  }

  const cStat = String(ret.cStat || '');
  const xMotivo = String(ret.xMotivo || '');
  let importedCount = 0;
  let docsFound = 0;

  if (ret.loteDistDFeInt && ret.loteDistDFeInt.docZip) {
    const docZips = Array.isArray(ret.loteDistDFeInt.docZip)
      ? ret.loteDistDFeInt.docZip
      : [ret.loteDistDFeInt.docZip];
    docsFound = docZips.length;

    for (const dz of docZips) {
      const schema = String(dz['@schema'] || '');
      const docNsu = String(dz['@NSU'] || '');
      const b64 = typeof dz === 'string' ? dz : dz['#text'];
      if (!b64) continue;
      const xmlStr = zlib.gunzipSync(Buffer.from(b64, 'base64')).toString('utf8');
      if (schema.startsWith('procNFe') || schema.startsWith('resNFe')) {
        const parsedNFe = parseNFeXml(xmlStr);
        const res = await ingestParsedNFe({
          company,
          parsedNFe,
          source: 'sefaz',
          importOrigin: docNsu ? `SEFAZ Consulta por Chave (NSU ${docNsu})` : 'SEFAZ Consulta por Chave',
          nsu: docNsu || null,
          actor,
        });
        if (res.created || res.upgraded) importedCount += 1;
      }
    }
  }

  const message = `Consulta por Chave SEFAZ cStat ${cStat}: ${xMotivo}. Documentos: ${docsFound}, NF-es importadas: ${importedCount}.`;
  await query(
    `INSERT INTO sefaz_sync_logs (company_id, triggered_by, status, nsu_start, nsu_end, docs_found, invoices_imported, message)
     VALUES ($1, $2, $3, $4, $4, $5, $6, $7)`,
    [
      company.id,
      actor ? actor.id : null,
      ['137', '138'].includes(cStat) ? 'success' : 'sefaz_notice',
      company.last_nsu || '000000000000000',
      docsFound,
      importedCount,
      message,
    ]
  );

  return { ok: true, cStat, xMotivo, docsFound, importedCount, message };
}

function extractLeafCertBase64(certPem, keyPem) {
  const blocks = String(certPem || '').match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g) || [];
  let chosen = blocks[0] || '';
  if (blocks.length > 1 && keyPem && typeof crypto.X509Certificate === 'function') {
    try {
      const priv = crypto.createPrivateKey(keyPem);
      const match = blocks.find((pem) => {
        try {
          return new crypto.X509Certificate(pem).checkPrivateKey(priv);
        } catch {
          return false;
        }
      });
      if (match) chosen = match;
    } catch {
      // keep first certificate
    }
  }
  return chosen.replace(/-----BEGIN CERTIFICATE-----/g, '').replace(/-----END CERTIFICATE-----/g, '').replace(/\s+/g, '');
}

function buildSignedEventoSignature({ canonicalInfXml, refUri, certPem, keyPem }) {
  const digest = crypto.createHash('sha1').update(canonicalInfXml, 'utf8').digest('base64');
  const signedInfoBody =
    '<CanonicalizationMethod Algorithm="http://www.w3.org/TR/2001/REC-xml-c14n-20010315"></CanonicalizationMethod>' +
    '<SignatureMethod Algorithm="http://www.w3.org/2000/09/xmldsig#rsa-sha1"></SignatureMethod>' +
    `<Reference URI="#${refUri}">` +
    '<Transforms>' +
    '<Transform Algorithm="http://www.w3.org/2000/09/xmldsig#enveloped-signature"></Transform>' +
    '<Transform Algorithm="http://www.w3.org/TR/2001/REC-xml-c14n-20010315"></Transform>' +
    '</Transforms>' +
    '<DigestMethod Algorithm="http://www.w3.org/2000/09/xmldsig#sha1"></DigestMethod>' +
    `<DigestValue>${digest}</DigestValue>` +
    '</Reference>';

  const canonicalSignedInfo = `<SignedInfo xmlns="http://www.w3.org/2000/09/xmldsig#">${signedInfoBody}</SignedInfo>`;
  const signer = crypto.createSign('RSA-SHA1');
  signer.update(canonicalSignedInfo, 'utf8');
  const signatureValue = signer.sign(keyPem, 'base64');
  const x509Base64 = extractLeafCertBase64(certPem, keyPem);

  return (
    '<Signature xmlns="http://www.w3.org/2000/09/xmldsig#">' +
    `<SignedInfo>${signedInfoBody}</SignedInfo>` +
    `<SignatureValue>${signatureValue}</SignatureValue>` +
    `<KeyInfo><X509Data><X509Certificate>${x509Base64}</X509Certificate></X509Data></KeyInfo>` +
    '</Signature>'
  );
}

function formatSefazDhEvento(date = new Date()) {
  const brMs = date.getTime() - 3 * 60 * 60 * 1000;
  return `${new Date(brMs).toISOString().slice(0, 19)}-03:00`;
}

function buildCienciaEnvEventoXml({ tpAmb, cnpj, accessKey, certPem, keyPem, dhEvento }) {
  const cleanKey = cleanDigits(accessKey);
  const cleanCnpj = cleanDigits(cnpj);
  const eventId = `ID210210${cleanKey}01`;
  const ts = dhEvento || formatSefazDhEvento();
  const idLote = String(Date.now()).slice(-15);

  const infContent =
    '<cOrgao>91</cOrgao>' +
    `<tpAmb>${tpAmb}</tpAmb>` +
    `<CNPJ>${cleanCnpj}</CNPJ>` +
    `<chNFe>${cleanKey}</chNFe>` +
    `<dhEvento>${ts}</dhEvento>` +
    '<tpEvento>210210</tpEvento>' +
    '<nSeqEvento>1</nSeqEvento>' +
    '<verEvento>1.00</verEvento>' +
    '<detEvento versao="1.00"><descEvento>Ciencia da Operacao</descEvento></detEvento>';

  // C14N herda xmlns do elemento <evento> com namespace antes de Id
  const canonicalInfXml = `<infEvento xmlns="http://www.portalfiscal.inf.br/nfe" Id="${eventId}">${infContent}</infEvento>`;
  const signatureXml = buildSignedEventoSignature({
    canonicalInfXml,
    refUri: eventId,
    certPem,
    keyPem,
  });

  return (
    `<envEvento xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.00">` +
    `<idLote>${idLote}</idLote>` +
    `<evento xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.00">` +
    `<infEvento Id="${eventId}">${infContent}</infEvento>` +
    signatureXml +
    '</evento>' +
    '</envEvento>'
  );
}

async function manifestCiencia({ company, accessKey, invoiceId, actor }) {
  const cleanKey = cleanDigits(accessKey);
  if (cleanKey.length !== 44) {
    throw Object.assign(new Error('Chave de acesso deve conter exatamente 44 dígitos.'), { statusCode: 400 });
  }
  if (!company.cert_pfx_enc || !company.cert_password_enc) {
    return {
      ok: false,
      requires_certificate: true,
      message: 'Certificado Digital A1 (.pfx) não configurado para esta empresa.',
    };
  }

  const { pfxBuffer, passphrase } = decryptCompanyCertificate(company);
  const parsedCert = parsePfxBuffer(pfxBuffer, passphrase);
  if (parsedCert.fallbackPfx || !parsedCert.certPem || !parsedCert.keyPem) {
    throw Object.assign(
      new Error('OpenSSL não conseguiu extrair chave privada e certificado para assinar o evento XML.'),
      { statusCode: 500 }
    );
  }

  const tpAmb = company.sefaz_env === 'producao' ? '1' : '2';
  const envEventoXml = buildCienciaEnvEventoXml({
    tpAmb,
    cnpj: company.cnpj,
    accessKey: cleanKey,
    certPem: parsedCert.certPem,
    keyPem: parsedCert.keyPem,
  });

  const soapBody =
    '<?xml version="1.0" encoding="utf-8"?>' +
    '<soap12:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:soap12="http://www.w3.org/2003/05/soap-envelope">' +
    '<soap12:Body>' +
    '<nfeDadosMsg xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/NFeRecepcaoEvento4">' +
    envEventoXml +
    '</nfeDadosMsg>' +
    '</soap12:Body>' +
    '</soap12:Envelope>';

  const host = company.sefaz_env === 'producao'
    ? 'www.nfe.fazenda.gov.br'
    : 'hom1.nfe.fazenda.gov.br';
  const path = '/NFeRecepcaoEvento4/NFeRecepcaoEvento4.asmx';

  const response = await sendSoapRequest({
    host,
    path,
    soapBody,
    pfxBuffer,
    passphrase,
    soapAction: 'http://www.portalfiscal.inf.br/nfe/wsdl/NFeRecepcaoEvento4/nfeRecepcaoEvento',
  });

  const parsed = parseXml(response.body);
  const env = parsed.Envelope || parsed;
  const body = env.Body || env;
  const resp = body.nfeResultMsg || body.nfeRecepcaoEventoNFResult || body.nfeRecepcaoEventoResult || body;
  const retEnv = resp.retEnvEvento || resp;
  const retEvento = Array.isArray(retEnv.retEvento) ? retEnv.retEvento[0] : retEnv.retEvento;
  const infEvento = (retEvento && retEvento.infEvento) || retEnv;

  const cStat = String((infEvento && infEvento.cStat) || retEnv.cStat || '');
  const xMotivo = String((infEvento && infEvento.xMotivo) || retEnv.xMotivo || '');
  const nProt = String((infEvento && infEvento.nProt) || '');

  if (!cStat) {
    throw new Error(`Resposta inesperada da SEFAZ Recepção Evento (HTTP ${response.statusCode}).`);
  }

  const successCodes = ['135', '136', '573'];
  const eventOk = successCodes.includes(cStat);

  if (invoiceId) {
    await query(
      `INSERT INTO invoice_history (
        invoice_id, company_id, actor_id, actor_name, actor_role, action, notes
      ) VALUES ($1, $2, $3, $4, $5, 'SEFAZ_CIENCIA', $6)`,
      [
        invoiceId,
        company.id,
        actor ? actor.id : null,
        actor ? actor.name : 'Sistema FiscoTotal',
        actor ? actor.role : 'system',
        `Manifestação Ciência da Operação (210210) — cStat ${cStat}: ${xMotivo}${nProt ? ` (Protocolo: ${nProt})` : ''}.`,
      ]
    );
  }

  let fetchResult = null;
  if (eventOk) {
    try {
      fetchResult = await fetchInvoiceByAccessKey({ company, accessKey: cleanKey, actor });
    } catch (fetchErr) {
      fetchResult = { ok: false, importedCount: 0, message: fetchErr.message };
    }
  }

  return {
    ok: eventOk,
    cStat,
    xMotivo,
    nProt,
    upgraded: Boolean(fetchResult && fetchResult.importedCount > 0),
    fetchResult,
    message: eventOk
      ? `Ciência da Operação registrada na SEFAZ (cStat ${cStat}: ${xMotivo})${fetchResult && fetchResult.importedCount > 0 ? ' e XML completo (procNFe) baixado automaticamente!' : '. O XML completo ficará disponível pela SEFAZ na próxima sincronização ou consulta por chave.'}`
      : `SEFAZ recusou a Manifestação (cStat ${cStat}: ${xMotivo}).`,
  };
}

module.exports = {
  syncCompanyWithSefaz,
  fetchInvoiceByAccessKey,
  manifestCiencia,
  decryptCompanyCertificate,
  buildCienciaEnvEventoXml,
  simulateCompanyInvoices,
  makeAccessKey,
};
