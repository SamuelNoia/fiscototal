'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const tls = require('tls');
const http = require('http');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

function runOpenSslPkcs12(tmpPfx, passphrase, useLegacy) {
  const args = ['pkcs12', '-in', tmpPfx, '-passin', 'env:PFX_PASS', '-nodes'];
  if (useLegacy) args.push('-legacy');
  return execFileSync('openssl', args, {
    encoding: 'utf8',
    env: { ...process.env, PFX_PASS: String(passphrase || '') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function splitPemBlocks(pemOutput) {
  const certs = pemOutput.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g) || [];
  const keyMatch = pemOutput.match(/-----BEGIN (?:ENCRYPTED |RSA |EC )?PRIVATE KEY-----[\s\S]*?-----END (?:ENCRYPTED |RSA |EC )?PRIVATE KEY-----/);
  return {
    certPem: certs.join('\n'),
    leafCertPem: certs[0] || '',
    keyPem: keyMatch ? keyMatch[0] : '',
  };
}

function parseCertMetadata(leafCertPem) {
  if (!leafCertPem) return { subject: null, validUntil: null };
  try {
    if (typeof crypto.X509Certificate === 'function') {
      const x509 = new crypto.X509Certificate(leafCertPem);
      return {
        subject: x509.subject ? x509.subject.replace(/\n/g, ', ') : null,
        validUntil: x509.validTo ? new Date(x509.validTo) : null,
      };
    }
  } catch {
    // Fallback to openssl x509 below
  }
  try {
    const out = execFileSync('openssl', ['x509', '-noout', '-subject', '-enddate'], {
      input: leafCertPem,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const subjMatch = out.match(/subject=(.+)/);
    const endMatch = out.match(/notAfter=(.+)/);
    return {
      subject: subjMatch ? subjMatch[1].trim() : null,
      validUntil: endMatch ? new Date(endMatch[1].trim()) : null,
    };
  } catch {
    return { subject: null, validUntil: null };
  }
}

/**
 * Extracts PEM cert/key and metadata from a PKCS#12 (.pfx/.p12) buffer,
 * automatically supporting legacy ICP-Brasil ciphers (RC2-40 / 3DES) via OpenSSL -legacy.
 */
function parsePfxBuffer(pfxBuffer, passphrase) {
  const tmpFile = path.join(os.tmpdir(), `fiscototal-${crypto.randomBytes(8).toString('hex')}.pfx`);
  try {
    fs.writeFileSync(tmpFile, pfxBuffer, { mode: 0o600 });
    let pemOut;
    try {
      pemOut = runOpenSslPkcs12(tmpFile, passphrase, false);
    } catch (firstErr) {
      const stderr = String(firstErr.stderr || firstErr.message || '');
      if (firstErr.code === 'ENOENT') {
        return { fallbackPfx: true, certPem: null, keyPem: null, subject: null, validUntil: null };
      }
      if (/mac verify error|invalid password/i.test(stderr)) {
        throw new Error('Senha do certificado digital A1 incorreta ou arquivo .pfx corrompido.');
      }
      try {
        pemOut = runOpenSslPkcs12(tmpFile, passphrase, true);
      } catch (legacyErr) {
        const legStderr = String(legacyErr.stderr || legacyErr.message || '');
        if (/mac verify error|invalid password/i.test(legStderr)) {
          throw new Error('Senha do certificado digital A1 incorreta.');
        }
        throw new Error(`Não foi possível ler o certificado A1 (.pfx): ${legStderr || legacyErr.message}`);
      }
    }

    const { certPem, leafCertPem, keyPem } = splitPemBlocks(pemOut);
    if (!certPem || !keyPem) {
      throw new Error('O arquivo .pfx não contém certificado e chave privada válidos.');
    }
    const meta = parseCertMetadata(leafCertPem);
    return {
      fallbackPfx: false,
      certPem,
      keyPem,
      subject: meta.subject,
      validUntil: meta.validUntil,
    };
  } finally {
    try {
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    } catch {
      // ignore cleanup error
    }
  }
}

let cachedSefazCa = null;

function derToPem(derBuf) {
  const b64 = derBuf.toString('base64').match(/.{1,64}/g).join('\n');
  return `-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----`;
}

function fetchHttpBuffer(urlStr) {
  return new Promise((resolve, reject) => {
    const req = http.get(urlStr, { timeout: 6000 }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`HTTP ${res.statusCode}`));
        return;
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks)));
    });
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('timeout'));
    });
  });
}

function fetchPeerIntermediatePem(host) {
  return new Promise((resolve) => {
    const socket = tls.connect(
      443,
      host,
      { servername: host, rejectUnauthorized: false, timeout: 6000 },
      async () => {
        try {
          const peer = socket.getPeerCertificate(true);
          socket.end();
          if (peer && peer.issuerCertificate && peer.issuerCertificate.raw) {
            resolve(derToPem(peer.issuerCertificate.raw));
            return;
          }
          const aia = peer && peer.infoAccess && peer.infoAccess['CA Issuers - URI'];
          if (Array.isArray(aia) && aia[0] && aia[0].startsWith('http://')) {
            const der = await fetchHttpBuffer(aia[0]);
            resolve(derToPem(der));
            return;
          }
          resolve(null);
        } catch {
          resolve(null);
        }
      }
    );
    socket.on('error', () => resolve(null));
    socket.on('timeout', () => {
      socket.destroy();
      resolve(null);
    });
  });
}

/**
 * Returns Node root certificates supplemented with SEFAZ intermediate CA
 * (needed because hom1.nfe.fazenda.gov.br omits its SERPRO intermediate in TLS handshake).
 */
async function getSefazCaList(host) {
  if (cachedSefazCa) return cachedSefazCa;
  const extras = [];
  const candidates = [host, 'www1.nfe.fazenda.gov.br'];
  for (const h of candidates) {
    const pem = await fetchPeerIntermediatePem(h);
    if (pem && !extras.includes(pem)) {
      extras.push(pem);
      break;
    }
  }
  cachedSefazCa = [...tls.rootCertificates, ...extras];
  return cachedSefazCa;
}

module.exports = {
  parsePfxBuffer,
  getSefazCaList,
};
