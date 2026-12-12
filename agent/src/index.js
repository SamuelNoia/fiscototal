'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawn } = require('child_process');
const { LocalQueueStore } = require('./localStore');
const { collectFromErp } = require('./adapters/erpAdapter');
const pkg = require('../package.json');

function isPackagedExe() {
  try {
    const sea = require('node:sea');
    if (sea && typeof sea.isSea === 'function' && sea.isSea()) return true;
  } catch {
    // ignore
  }
  const exe = path.basename(process.execPath || '').toLowerCase();
  return exe !== 'node' && exe !== 'node.exe';
}

function getBaseDir() {
  if (isPackagedExe()) {
    return path.dirname(process.execPath);
  }
  return path.resolve(__dirname, '..');
}

function parseCliArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        args[key] = true;
      } else {
        args[key] = next;
        i += 1;
      }
    } else {
      args._.push(a);
    }
  }
  return args;
}

function discoverInstances(baseDir) {
  const found = [];
  const instancesDir = path.join(baseDir, 'instances');
  if (fs.existsSync(instancesDir)) {
    for (const entry of fs.readdirSync(instancesDir)) {
      const cfgPath = path.join(instancesDir, entry, 'config.json');
      if (fs.existsSync(cfgPath)) {
        try {
          const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
          found.push({ id: entry, configPath: cfgPath, config: cfg });
        } catch {
          // ignore malformed
        }
      }
    }
  }
  const legacyCfg = path.join(baseDir, 'config.json');
  if (fs.existsSync(legacyCfg)) {
    try {
      const cfg = JSON.parse(fs.readFileSync(legacyCfg, 'utf8'));
      found.push({ id: 'default', configPath: legacyCfg, config: cfg });
    } catch {
      // ignore
    }
  }
  return found;
}

function normalizeConfig(cfg, instanceDir) {
  if (!cfg.serverUrl || !cfg.connectorToken) {
    throw new Error('Configure "serverUrl" e "connectorToken" no config.json.');
  }
  const copy = { ...cfg };
  copy.serverUrl = String(copy.serverUrl).replace(/\/+$/, '');
  copy.syncIntervalMs = Number(copy.syncIntervalMs || 15000);
  if (!copy.sqlitePath) {
    copy.sqlitePath = path.join(instanceDir, 'data', 'fiscototal-agent.db');
  } else if (!path.isAbsolute(copy.sqlitePath)) {
    copy.sqlitePath = path.resolve(instanceDir, copy.sqlitePath);
  }
  return copy;
}

function runSetup(args, baseDir) {
  const url = String(args.url || '').trim();
  const token = String(args.token || '').trim();
  const erpType = String(args.erp || 'ecocentauro_firebird').trim();
  const interval = Number(args.interval || 15000);
  const xmlPath = String(args['xml-path'] || 'C:\\XML\\Autorizados').trim();

  if (!url || !token) {
    throw new Error('Uso: --setup --url <URL_SERVIDOR> --token <TOKEN> [--erp ecocentauro_firebird] [--xml-path C:\\XML]');
  }

  const existing = discoverInstances(baseDir);
  const instanceId = token.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 14) || `inst_${Date.now()}`;
  const others = existing.filter((e) => e.id !== instanceId && e.config.connectorToken !== token);

  if (others.length > 0) {
    console.log(`[AGENTE] Detectado(s) ${others.length} outro(s) conector(es) ativo(s) neste computador:`);
    for (const o of others) {
      console.log(`  - ${o.id} (${o.config.erpType || 'erp'} -> ${o.config.serverUrl})`);
    }
    console.log('[AGENTE] Todos os conectores existentes serão mantidos intactos (modo multi-instância).');
  }

  const instDir = path.join(baseDir, 'instances', instanceId);
  fs.mkdirSync(path.join(instDir, 'data'), { recursive: true });
  const cfgPath = path.join(instDir, 'config.json');

  const cfgObj = {
    serverUrl: url.replace(/\/+$/, ''),
    connectorToken: token,
    erpType,
    syncIntervalMs: interval,
    sqlitePath: path.join(instDir, 'data', 'fiscototal-agent.db'),
    xmlFolder: {
      enabled: true,
      path: xmlPath,
    },
    firebird: {
      host: '127.0.0.1',
      port: 3050,
      database: 'C:\\EcoCentauro\\Dados\\ECOCENTAURO.FDB',
      user: 'SYSDBA',
      password: 'masterkey',
      productsQuery: '',
      invoicesQuery: '',
    },
    mysql: {
      host: '127.0.0.1',
      port: 3306,
      database: 'eptus',
      user: 'fiscototal_ro',
      password: '',
      productsQuery: '',
      invoicesQuery: '',
    },
  };

  fs.writeFileSync(cfgPath, JSON.stringify(cfgObj, null, 2), 'utf8');
  console.log(`[AGENTE] Conector "${instanceId}" configurado em: ${cfgPath}`);

  if (process.platform === 'win32' && isPackagedExe() && !args['no-task']) {
    const taskName = `FiscoTotal-Agent-${instanceId}`;
    try {
      execFileSync(
        'schtasks',
        [
          '/Create',
          '/TN',
          taskName,
          '/TR',
          `"${process.execPath}" --config "${cfgPath}"`,
          '/SC',
          'ONSTART',
          '/RU',
          'SYSTEM',
          '/RL',
          'HIGHEST',
          '/F',
        ],
        { stdio: 'pipe' }
      );
      console.log(`[AGENTE] Tarefa automática do Windows "${taskName}" registrada (inicia com o Windows).`);
    } catch (err) {
      console.warn(`[AGENTE] Aviso: não foi possível registrar tarefa agendada (${err.message}). Execute como Administrador para autostart.`);
    }
  }

  if (args.foreground) {
    return [normalizeConfig(cfgObj, instDir)];
  }

  if (args['no-spawn']) {
    return null;
  }

  if (isPackagedExe()) {
    const child = spawn(process.execPath, ['--config', cfgPath], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();
    console.log(`[AGENTE] Instância "${instanceId}" iniciada em segundo plano (PID ${child.pid}).`);
    return null;
  }

  return [normalizeConfig(cfgObj, instDir)];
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
  try {
    const queued = await collectFromErp(config, store);
    if (queued > 0) {
      store.log('info', `${queued} novo(s) registro(s) enfileirado(s) no armazenamento local (${store.mode}).`);
    }
  } catch (err) {
    const msg = `Erro ao ler ERP/pasta local: ${err.message}`;
    console.error(`[AGENTE] ${msg}`);
    store.log('error', msg);
    await postJson(config, '/api/connector/heartbeat', {
      agent_version: pkg.version,
      hostname: os.hostname(),
      local_ip: getLocalIp(),
      queue_pending: store.getPendingCount(),
      level: 'error',
      message: msg,
    }).catch(() => {});
  }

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

function startRunnerLoop(config) {
  const store = new LocalQueueStore(config.sqlitePath);
  const tag = config.connectorToken.slice(0, 12);
  console.log(`[AGENTE:${tag}] FiscoTotal Agent v${pkg.version} iniciado (fila: ${store.mode}, intervalo: ${config.syncIntervalMs / 1000}s).`);
  console.log(`[AGENTE:${tag}] Servidor: ${config.serverUrl} | ERP: ${config.erpType}`);

  const loop = async () => {
    await runSyncCycle(config, store);
    setTimeout(loop, config.syncIntervalMs);
  };
  loop();
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  const baseDir = getBaseDir();

  if (args.list) {
    const instances = discoverInstances(baseDir);
    if (instances.length === 0) {
      console.log('[AGENTE] Nenhum conector instalado neste computador.');
      return;
    }
    console.log(`[AGENTE] ${instances.length} conector(es) encontrado(s) em ${baseDir}:`);
    for (const inst of instances) {
      const cfg = normalizeConfig(inst.config, path.dirname(inst.configPath));
      const store = new LocalQueueStore(cfg.sqlitePath);
      console.log(`  - ${inst.id} | ERP: ${cfg.erpType} | Servidor: ${cfg.serverUrl} | Fila pendente: ${store.getPendingCount()}`);
      if (store.db) store.db.close();
    }
    return;
  }

  let configsToRun = [];
  if (args.setup) {
    const res = runSetup(args, baseDir);
    if (!res) return; // spawned in background
    configsToRun = res;
  } else if (args.config || process.env.FISCO_AGENT_CONFIG) {
    const cfgPath = path.resolve(args.config || process.env.FISCO_AGENT_CONFIG);
    if (!fs.existsSync(cfgPath)) {
      throw new Error(`Arquivo de configuração não encontrado: ${cfgPath}`);
    }
    const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    configsToRun = [normalizeConfig(raw, path.dirname(cfgPath))];
  } else {
    const instances = discoverInstances(baseDir);
    if (instances.length === 0) {
      throw new Error(`Nenhum conector configurado em ${baseDir}. Execute com --setup --url <URL> --token <TOKEN> ou crie config.json.`);
    }
    configsToRun = instances.map((i) => normalizeConfig(i.config, path.dirname(i.configPath)));
  }

  for (const cfg of configsToRun) {
    startRunnerLoop(cfg);
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error('[AGENTE] Falha fatal:', err.message);
    process.exit(1);
  });
}

module.exports = {
  runSyncCycle,
  discoverInstances,
  runSetup,
  parseCliArgs,
};
