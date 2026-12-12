'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { LocalQueueStore } = require('./localStore');
const { collectFromErp } = require('./adapters/erpAdapter');
const pkg = require('../package.json');

function loadConfig() {
  const cfgPath = process.env.FISCO_AGENT_CONFIG
    ? path.resolve(process.env.FISCO_AGENT_CONFIG)
    : path.resolve(__dirname, '..', 'config.json');

  if (!fs.existsSync(cfgPath)) {
    throw new Error(`Arquivo de configuração não encontrado: ${cfgPath}. Copie config.example.json para config.json.`);
  }
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  if (!cfg.serverUrl || !cfg.connectorToken) {
    throw new Error('Configure "serverUrl" e "connectorToken" no config.json.');
  }
  cfg.serverUrl = cfg.serverUrl.replace(/\/+$/, '');
  cfg.syncIntervalMs = Number(cfg.syncIntervalMs || 15000);
  return cfg;
}

function getLocalIp() {
  const ifaces = os.networkInterfaces();
  for (const list of Object.values(ifaces)) {
    for (const item of list || []) {
      if (item.family === 'IPv4' && !item.internal) return item.address;
    }
  }
  return '127.0.0.1';
}

async function postJson(config, endpoint, body) {
  const res = await fetch(`${config.serverUrl}${endpoint}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Connector-Token': config.connectorToken,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(12000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

async function getJson(config, endpoint) {
  const res = await fetch(`${config.serverUrl}${endpoint}`, {
    method: 'GET',
    headers: {
      'X-Connector-Token': config.connectorToken,
    },
    signal: AbortSignal.timeout(10000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

async function runSyncCycle(config, store) {
  // 1. Coleta dados locais já tratados (ERP / Pasta XML) e salva na fila SQLite
  try {
    const queued = await collectFromErp(config, store);
    if (queued > 0) {
      store.log('info', `${queued} novo(s) registro(s) enfileirado(s) no armazenamento local (${store.mode}).`);
    }
  } catch (err) {
    const msg = `Erro ao ler ERP/pasta local: ${err.message}`;
    console.error(`[AGENTE] ${msg}`);
    store.log('error', msg);
    // Tenta reportar o erro ao servidor se houver internet
    await postJson(config, '/api/connector/heartbeat', {
      agent_version: pkg.version,
      hostname: os.hostname(),
      local_ip: getLocalIp(),
      queue_pending: store.getPendingCount(),
      level: 'error',
      message: msg,
    }).catch(() => {});
  }

  // 2. Envia Heartbeat + drena fila SQLite (se internet cair, mantém tudo salvo e tenta em 15s)
  const pendingCount = store.getPendingCount();
  try {
    await postJson(config, '/api/connector/heartbeat', {
      agent_version: pkg.version,
      hostname: os.hostname(),
      local_ip: getLocalIp(),
      queue_pending: pendingCount,
    });

    const batch = store.getPendingBatch(20);
    if (batch.length > 0) {
      const xmlRows = batch.filter((r) => r.payload_type === 'xml');
      const invRows = batch.filter((r) => r.payload_type === 'invoice');
      const prodRows = batch.filter((r) => r.payload_type === 'products');

      if (xmlRows.length > 0 || invRows.length > 0) {
        await postJson(config, '/api/connector/push-invoices', {
          xmls: xmlRows.map((r) => r.payload.xml),
          invoices: invRows.map((r) => r.payload),
        });
        store.markSent([...xmlRows.map((r) => r.id), ...invRows.map((r) => r.id)]);
        console.log(`[AGENTE] Enviadas ${xmlRows.length + invRows.length} NF-e(s) da fila ${store.mode}.`);
      }

      for (const pr of prodRows) {
        await postJson(config, '/api/connector/push-products', {
          products: pr.payload.products || [],
        });
        store.markSent([pr.id]);
        console.log(`[AGENTE] Sincronizado lote de produtos ERP (${(pr.payload.products || []).length} itens).`);
      }
    }

    // 3. Verifica comandos pendentes do contador
    const cmdRes = await getJson(config, '/api/connector/commands');
    for (const cmd of cmdRes.commands || []) {
      console.log(`[AGENTE] Comando recebido: ${cmd.command_type} (#${cmd.id})`);
      await postJson(config, `/api/connector/commands/${cmd.id}/ack`, {
        status: 'done',
        result: { processed_at: new Date().toISOString(), host: os.hostname() },
      });
    }
  } catch (err) {
    const batchIds = store.getPendingBatch(20).map((r) => r.id);
    store.markFailed(batchIds, err.message);
    console.warn(`[AGENTE] Sem conexão com FiscoTotal (${err.message}). ${store.getPendingCount()} item(ns) preservado(s) no ${store.mode}; nova tentativa em ${config.syncIntervalMs / 1000}s.`);
  }
}

async function main() {
  const config = loadConfig();
  const store = new LocalQueueStore(config.sqlitePath);
  console.log(`[AGENTE] FiscoTotal Agent v${pkg.version} iniciado (fila: ${store.mode}, intervalo: ${config.syncIntervalMs / 1000}s).`);
  console.log(`[AGENTE] Servidor: ${config.serverUrl} | ERP: ${config.erpType}`);

  const loop = async () => {
    await runSyncCycle(config, store);
    setTimeout(loop, config.syncIntervalMs);
  };
  await loop();
}

if (require.main === module) {
  main().catch((err) => {
    console.error('[AGENTE] Falha fatal:', err.message);
    process.exit(1);
  });
}

module.exports = {
  runSyncCycle,
};
