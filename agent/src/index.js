'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawn } = require('child_process');
const { LocalQueueStore } = require('./localStore');
const { collectFromErp, discoverDatabaseTables, executeReadOnlySql } = require('./adapters/erpAdapter');
const { startAgentUiServer } = require('./uiServer');
const pkg = require('../package.json');

function applyRemoteConfig(config, rc, configPath) {
  if (!rc || typeof rc !== 'object') return;
  let changed = false;
  if (rc.erp_type && rc.erp_type !== config.erpType) {
    config.erpType = rc.erp_type;
    changed = true;
  }
  if (rc.xml_path !== undefined && rc.xml_path !== '') {
    config.xmlFolder = config.xmlFolder || { enabled: true };
    if (config.xmlFolder.path !== rc.xml_path) {
      config.xmlFolder.path = rc.xml_path;
      config.xmlFolder.enabled = true;
      changed = true;
    }
  }
  if (rc.pdf_path !== undefined) {
    config.pdfFolder = config.pdfFolder || { enabled: Boolean(rc.pdf_path) };
    const nextPdfEnabled = Boolean(rc.pdf_path);
    if (config.pdfFolder.path !== rc.pdf_path || config.pdfFolder.enabled !== nextPdfEnabled) {
      config.pdfFolder.path = rc.pdf_path;
      config.pdfFolder.enabled = nextPdfEnabled;
      changed = true;
    }
  }
  if (rc.db_database || rc.db_host || rc.db_user || rc.db_password || rc.products_query || rc.invoices_query) {
    const targetKey = config.erpType === 'eptus_mysql' ? 'mysql' : 'firebird';
    config[targetKey] = config[targetKey] || {};
    const t = config[targetKey];
    const next = {
      host: rc.db_host || t.host || '127.0.0.1',
      port: Number(rc.db_port || t.port || (targetKey === 'mysql' ? 3306 : 3050)),
      database: rc.db_database || t.database || '',
      user: rc.db_user || t.user || (targetKey === 'firebird' ? 'SYSDBA' : ''),
      password: rc.db_password || t.password || '',
      productsQuery: rc.products_query !== undefined ? rc.products_query : t.productsQuery || '',
      invoicesQuery: rc.invoices_query !== undefined ? rc.invoices_query : t.invoicesQuery || '',
    };
    if (JSON.stringify(next) !== JSON.stringify(t)) {
      config[targetKey] = next;
      changed = true;
    }
  }
  if (changed && configPath && fs.existsSync(path.dirname(configPath))) {
    fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf8');
  }
}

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

function compareSemver(a, b) {
  const pa = String(a || '0.0.0').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '0.0.0').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i += 1) {
    if ((pa[i] || 0) > (pb[i] || 0)) return 1;
    if ((pa[i] || 0) < (pb[i] || 0)) return -1;
  }
  return 0;
}

let selfUpdateInProgress = false;
let lastAutoUpdateAttemptMs = 0;

async function performSelfUpdate({ downloadUrl, targetVersion, store, config, force = false, onBeforeExit = null }) {
  if (selfUpdateInProgress) {
    return { started: false, reason: 'Atualização já em andamento.' };
  }
  if (process.platform !== 'win32' || !isPackagedExe()) {
    throw new Error('Auto-atualização disponível apenas no executável Windows (.exe) instalado no cliente.');
  }
  if (!force) {
    if (compareSemver(targetVersion, pkg.version) <= 0) {
      return { started: false, reason: 'Agente já está na versão mais recente.' };
    }
    if (Date.now() - lastAutoUpdateAttemptMs < 10 * 60 * 1000) {
      return { started: false, reason: 'Aguardando intervalo de segurança entre tentativas automáticas.' };
    }
    lastAutoUpdateAttemptMs = Date.now();
  }

  const url =
    String(downloadUrl || '').trim() ||
    'https://github.com/SamuelNoia/fiscototal/releases/download/agent-latest/fiscototal-agent.exe';

  selfUpdateInProgress = true;
  try {
    const exePath = process.execPath;
    const baseDir = path.dirname(exePath);
    const newExePath = path.join(baseDir, 'fiscototal-agent.new.exe');
    const updaterBatPath = path.join(baseDir, 'Atualizar-FiscoTotal-Agent.bat');

    store.log('info', `Baixando atualização do agente (v${pkg.version} -> v${targetVersion || 'latest'})...`);
    const res = await fetch(url, {
      redirect: 'follow',
      signal: AbortSignal.timeout(180000),
    });
    if (!res.ok) {
      throw new Error(`Falha no download do novo agente (HTTP ${res.status}).`);
    }
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 5 * 1024 * 1024 || buf[0] !== 0x4d || buf[1] !== 0x5a) {
      throw new Error('Arquivo baixado inválido ou incompleto (cabeçalho Windows PE ausente).');
    }

    fs.writeFileSync(newExePath, buf);

    const batContent = [
      '@echo off',
      'timeout /t 2 /nobreak >nul',
      'taskkill /F /IM fiscototal-agent.exe >nul 2>&1',
      'timeout /t 2 /nobreak >nul',
      `move /Y "${newExePath}" "${exePath}" >nul 2>&1`,
      'if errorlevel 1 (',
      '  timeout /t 3 /nobreak >nul',
      `  copy /Y "${newExePath}" "${exePath}" >nul 2>&1`,
      `  del /F /Q "${newExePath}" >nul 2>&1`,
      ')',
      'schtasks /Run /TN "FiscoTotal-Agent-Service" >nul 2>&1',
      'if errorlevel 1 (',
      `  start "" /B "${exePath}" --bg-daemon`,
      ')',
      '',
    ].join('\r\n');
    fs.writeFileSync(updaterBatPath, batContent, 'utf8');

    store.log('info', `Download concluído (${(buf.length / (1024 * 1024)).toFixed(1)} MB). Reiniciando serviço com nova versão...`);
    await postJson(config, '/api/connector/heartbeat', {
      agent_version: pkg.version,
      hostname: os.hostname(),
      local_ip: getLocalIp(),
      queue_pending: store.getPendingCount(),
      level: 'info',
      message: `Agente baixou nova versão (v${targetVersion || 'latest'}) e está reiniciando automaticamente.`,
    }).catch(() => {});

    if (typeof onBeforeExit === 'function') {
      await onBeforeExit();
    }

    const child = spawn('cmd.exe', ['/c', updaterBatPath], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();
    setTimeout(() => process.exit(0), 600);

    return {
      started: true,
      previous_version: pkg.version,
      target_version: targetVersion || 'latest',
      bytes: buf.length,
    };
  } catch (err) {
    selfUpdateInProgress = false;
    throw err;
  }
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

async function runSyncCycle(config, store, status = {}, configPath = null) {
  if (status.paused) return;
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
    const hbRes = await postJson(config, '/api/connector/heartbeat', {
      agent_version: pkg.version,
      hostname: os.hostname(),
      local_ip: getLocalIp(),
      queue_pending: pendingCount,
    });
    if (hbRes && hbRes.company && hbRes.company.razao_social) {
      status.companyName = hbRes.company.razao_social;
    }
    if (hbRes && hbRes.remote_config) {
      applyRemoteConfig(config, hbRes.remote_config, configPath);
    }
    if (hbRes && Array.isArray(hbRes.scheduled_queries) && hbRes.scheduled_queries.length > 0) {
      for (const sq of hbRes.scheduled_queries) {
        try {
          const sqlRes = await executeReadOnlySql(config, sq.sql_text);
          store.enqueue('query_snapshot', `qsnap_${sq.id}_${Date.now()}`, {
            query_id: sq.id,
            columns: sqlRes.columns,
            rows: sqlRes.rows,
            error: null,
          });
          store.log('info', `SQL agendado "${sq.name}" coletou ${sqlRes.total_returned} linha(s) para envio.`);
        } catch (sqErr) {
          store.enqueue('query_snapshot', `qsnap_err_${sq.id}_${Date.now()}`, {
            query_id: sq.id,
            columns: [],
            rows: [],
            error: sqErr.message,
          });
          store.log('error', `Erro no SQL agendado "${sq.name}": ${sqErr.message}`);
        }
      }
    }

    const batch = store.getPendingBatch(20);
    if (batch.length > 0) {
      const xmlRows = batch.filter((r) => r.payload_type === 'xml');
      const pdfRows = batch.filter((r) => r.payload_type === 'pdf');
      const invRows = batch.filter((r) => r.payload_type === 'invoice');
      const prodRows = batch.filter((r) => r.payload_type === 'products');

      if (xmlRows.length > 0 || pdfRows.length > 0 || invRows.length > 0) {
        await postJson(config, '/api/connector/push-invoices', {
          xmls: xmlRows.map((r) => ({ xml: r.payload.xml, fileName: r.payload.fileName })),
          pdfs: pdfRows.map((r) => r.payload),
          invoices: invRows.map((r) => r.payload),
        });
        store.markSent([
          ...xmlRows.map((r) => r.id),
          ...pdfRows.map((r) => r.id),
          ...invRows.map((r) => r.id),
        ]);
        store.log('info', `Enviados ${xmlRows.length} XML(s), ${pdfRows.length} PDF(s) e ${invRows.length} NF-e(s) para o FiscoTotal.`);
        console.log(`[AGENTE] Enviados ${xmlRows.length} XML(s), ${pdfRows.length} PDF(s) e ${invRows.length} NF-e(s) da fila ${store.mode}.`);
      }

      for (const pr of prodRows) {
        await postJson(config, '/api/connector/push-products', {
          products: pr.payload.products || [],
        });
        store.markSent([pr.id]);
        store.log('info', `Sincronizados ${(pr.payload.products || []).length} produto(s) do ERP.`);
        console.log(`[AGENTE] Sincronizado lote de produtos ERP (${(pr.payload.products || []).length} itens).`);
      }

      const snapRows = batch.filter((r) => r.payload_type === 'query_snapshot');
      for (const sr of snapRows) {
        await postJson(config, '/api/connector/push-query-results', sr.payload);
        store.markSent([sr.id]);
        console.log(`[AGENTE] Snapshot SQL #${sr.payload.query_id} enviado (${(sr.payload.rows || []).length} linhas).`);
      }
    }

    const cmdRes = await getJson(config, '/api/connector/commands');
    for (const cmd of cmdRes.commands || []) {
      console.log(`[AGENTE] Comando recebido: ${cmd.command_type} (#${cmd.id})`);
      try {
        let result = { processed_at: new Date().toISOString(), host: os.hostname() };
        if (cmd.command_type === 'discover_tables') {
          const tables = await discoverDatabaseTables(config);
          result = { tables, count: tables.length };
          store.log('info', `Descoberta de tabelas concluída: ${tables.length} tabela(s).`);
        } else if (cmd.command_type === 'run_sql') {
          const sqlRes = await executeReadOnlySql(config, cmd.payload && cmd.payload.sql_text);
          result = sqlRes;
          store.log('info', `Consulta SQL executada: ${sqlRes.total_returned} linha(s) retornada(s).`);
        } else if (cmd.command_type === 'update_agent') {
          const payload = cmd.payload || {};
          await performSelfUpdate({
            downloadUrl: payload.download_url,
            targetVersion: payload.target_version,
            store,
            config,
            force: true,
            onBeforeExit: async () => {
              await postJson(config, `/api/connector/commands/${cmd.id}/ack`, {
                status: 'done',
                result: {
                  processed_at: new Date().toISOString(),
                  host: os.hostname(),
                  previous_version: pkg.version,
                  target_version: payload.target_version || 'latest',
                  message: 'Download validado. Agente reiniciando com a nova versão.',
                },
              });
            },
          });
          return;
        }
        await postJson(config, `/api/connector/commands/${cmd.id}/ack`, {
          status: 'done',
          result,
        });
      } catch (cmdErr) {
        store.log('error', `Erro no comando ${cmd.command_type}: ${cmdErr.message}`);
        await postJson(config, `/api/connector/commands/${cmd.id}/ack`, {
          status: 'error',
          result: { error: cmdErr.message },
        });
      }
    }

    if (
      hbRes &&
      hbRes.agent_release &&
      hbRes.agent_release.auto_update !== false &&
      isPackagedExe() &&
      process.platform === 'win32' &&
      compareSemver(hbRes.agent_release.latest_version, pkg.version) > 0
    ) {
      try {
        await performSelfUpdate({
          downloadUrl: hbRes.agent_release.download_url,
          targetVersion: hbRes.agent_release.latest_version,
          store,
          config,
          force: false,
        });
      } catch (updErr) {
        store.log('error', `Falha na auto-atualização para v${hbRes.agent_release.latest_version}: ${updErr.message}`);
      }
    }
    status.connected = true;
    status.lastError = null;
    status.lastSuccessAt = new Date().toISOString();
  } catch (err) {
    status.connected = false;
    status.lastError = err.message;
    const batchIds = store.getPendingBatch(20).map((r) => r.id);
    store.markFailed(batchIds, err.message);
    store.log('error', `Falha de conexão: ${err.message}`);
    console.warn(`[AGENTE] Sem conexão com FiscoTotal (${err.message}). ${store.getPendingCount()} item(ns) preservado(s) no ${store.mode}; nova tentativa em ${config.syncIntervalMs / 1000}s.`);
  }
}

function openDesktopWindow(url) {
  if (process.platform !== 'win32') return;
  const candidates = [
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft\\Edge\\Application\\msedge.exe'),
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Microsoft\\Edge\\Application\\msedge.exe'),
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Google\\Chrome\\Application\\chrome.exe'),
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Google\\Chrome\\Application\\chrome.exe'),
  ];
  const browserExe = candidates.find((p) => fs.existsSync(p));
  if (browserExe) {
    const c = spawn(browserExe, [`--app=${url}`, '--window-size=470,720'], { detached: true, stdio: 'ignore' });
    c.unref();
    return;
  }
  const c = spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true });
  c.unref();
}

function ensureTrayIcon(baseDir, uiUrl) {
  if (process.platform !== 'win32') return;
  const trayScript = path.join(baseDir, 'fiscototal-tray.ps1');
  const lockFlag = path.join(baseDir, 'tray.pid');

  // Avoid duplicate tray icons if already running
  if (fs.existsSync(lockFlag)) {
    try {
      const oldPid = Number(fs.readFileSync(lockFlag, 'utf8').trim());
      if (oldPid) {
        process.kill(oldPid, 0);
        return;
      }
    } catch {
      // stale pid
    }
  }

  const psContent = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$PID | Out-File -FilePath "${lockFlag.replace(/\\/g, '\\\\')}" -Encoding ascii -Force

$icon = New-Object System.Windows.Forms.NotifyIcon
$icon.Icon = [System.Drawing.SystemIcons]::Shield
$icon.Text = "FiscoTotal Agent - Iniciando..."
$icon.Visible = $true

$menu = New-Object System.Windows.Forms.ContextMenuStrip
$openItem = $menu.Items.Add("Abrir FiscoTotal Agent")
$syncItem = $menu.Items.Add("Sincronizar Agora")
$exitItem = $menu.Items.Add("Ocultar Icone da Bandeja")
$icon.ContextMenuStrip = $menu

$openAction = {
  $edge = @("\${env:ProgramFiles(x86)}\\Microsoft\\Edge\\Application\\msedge.exe", "\${env:ProgramFiles}\\Microsoft\\Edge\\Application\\msedge.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
  if ($edge) { Start-Process $edge -ArgumentList "--app=${uiUrl}", "--window-size=470,740" }
  else { Start-Process "${uiUrl}" }
}

$openItem.Add_Click($openAction)
$icon.Add_DoubleClick($openAction)
$syncItem.Add_Click({
  try { Invoke-RestMethod -Uri "${uiUrl}/api/sync-now" -Method POST -Body "{}" -ContentType "application/json" -TimeoutSec 3 | Out-Null } catch {}
})
$exitItem.Add_Click({
  $icon.Visible = $false
  $icon.Dispose()
  [System.Windows.Forms.Application]::Exit()
})

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 5000
$timer.Add_Tick({
  try {
    $st = Invoke-RestMethod -Uri "${uiUrl}/api/state" -TimeoutSec 2
    $cnt = ($st.instances | Measure-Object).Count
    if ($cnt -eq 0) { $icon.Text = "FiscoTotal Agent - Sem token" }
    else {
      $on = ($st.instances | Where-Object { $_.connected -eq $true } | Measure-Object).Count
      $q = ($st.instances | Measure-Object -Property queuePending -Sum).Sum
      $icon.Text = "FiscoTotal: $on/$cnt Online | Fila: $q"
    }
  } catch {
    $icon.Text = "FiscoTotal Agent - Offline"
  }
})
$timer.Start()

[System.Windows.Forms.Application]::Run()
`;
  fs.writeFileSync(trayScript, psContent, 'utf8');
  const child = spawn(
    'powershell.exe',
    ['-WindowStyle', 'Hidden', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', trayScript],
    { detached: true, stdio: 'ignore', windowsHide: true }
  );
  child.unref();
}

function writeUninstallerScript(baseDir) {
  if (process.platform !== 'win32') return;
  const batPath = path.join(baseDir, 'Desinstalar-FiscoTotal-Agent.bat');
  const cleanDir = baseDir.replace(/\\+$/, '');
  const batContent = `@echo off
title Desinstalar FiscoTotal Agent
echo ============================================
echo   Desinstalando FiscoTotal Agent...
echo ============================================
taskkill /F /IM fiscototal-agent.exe >nul 2>&1
if exist "%~dp0tray.pid" (
  for /f "usebackq delims=" %%p in ("%~dp0tray.pid") do taskkill /F /PID %%p >nul 2>&1
)
for /f "tokens=1 delims=," %%t in ('schtasks /Query /FO CSV /NH ^| findstr /I "FiscoTotal-Agent"') do (
  schtasks /Delete /TN %%t /F >nul 2>&1
)
del /F /Q "%USERPROFILE%\\Desktop\\FiscoTotal Agent.lnk" >nul 2>&1
del /F /Q "%PUBLIC%\\Desktop\\FiscoTotal Agent.lnk" >nul 2>&1
cd /d "%TEMP%"
start "" /min cmd /c "timeout /t 2 /nobreak >nul & rmdir /s /q \\"${cleanDir}\\""
echo FiscoTotal Agent e todos os arquivos foram removidos com sucesso!
timeout /t 3 >nul
`;
  fs.writeFileSync(batPath, batContent.replace(/\n/g, '\r\n'), 'utf8');
}

function registerWindowsServiceTask(exePath) {
  if (process.platform !== 'win32') return;
  try {
    execFileSync(
      'schtasks',
      [
        '/Create',
        '/TN',
        'FiscoTotal-Agent-Service',
        '/TR',
        `"${exePath}" --bg-daemon`,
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
    console.log('[AGENTE] Serviço Windows "FiscoTotal-Agent-Service" registrado (inicia oculto com o Windows).');
  } catch (err) {
    console.warn(`[AGENTE] Aviso: não foi possível registrar serviço (${err.message}). Execute como Administrador.`);
  }
}

async function isUiServerRunning(port = 13303) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/state`, { signal: AbortSignal.timeout(1200) });
    return res.ok;
  } catch {
    return false;
  }
}

function createRunner(id, configPath, config) {
  const store = new LocalQueueStore(config.sqlitePath);
  const status = {
    connected: false,
    paused: false,
    companyName: '',
    lastSuccessAt: null,
    lastError: null,
  };
  const tag = config.connectorToken.slice(0, 12);
  console.log(`[AGENTE:${tag}] FiscoTotal Agent v${pkg.version} iniciado (fila: ${store.mode}, intervalo: ${config.syncIntervalMs / 1000}s).`);
  console.log(`[AGENTE:${tag}] Servidor: ${config.serverUrl} | ERP: ${config.erpType}`);

  const loop = async () => {
    await runSyncCycle(config, store, status, configPath);
    setTimeout(loop, config.syncIntervalMs);
  };
  loop();

  return { id, configPath, config, store, status };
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

  if (args['install-service']) {
    writeUninstallerScript(baseDir);
    if (isPackagedExe()) {
      registerWindowsServiceTask(process.execPath);
    }
    return;
  }

  // If double-clicked on Windows (no flags) and packaged as .exe, run daemon hidden + tray + open window, then exit console!
  const isDefaultDoubleClick =
    !args.setup && !args.config && !args.list && !args['bg-daemon'] && !args.ui && !args['no-ui'] && isPackagedExe() && process.platform === 'win32';

  if (isDefaultDoubleClick) {
    writeUninstallerScript(baseDir);
    const uiUrl = 'http://127.0.0.1:13303';
    const alreadyUp = await isUiServerRunning(13303);
    if (!alreadyUp) {
      const child = spawn(process.execPath, ['--bg-daemon'], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      child.unref();
      for (let i = 0; i < 30; i += 1) {
        await new Promise((r) => setTimeout(r, 400));
        if (await isUiServerRunning(13303)) break;
      }
    }
    ensureTrayIcon(baseDir, uiUrl);
    openDesktopWindow(uiUrl);
    return;
  }

  let entriesToRun = [];
  if (args.setup) {
    const res = runSetup(args, baseDir);
    if (!res) return; // spawned in background
    entriesToRun = res.map((cfg) => ({
      id: cfg.connectorToken.slice(0, 14),
      configPath: null,
      config: cfg,
    }));
  } else if (args.config || process.env.FISCO_AGENT_CONFIG) {
    const cfgPath = path.resolve(args.config || process.env.FISCO_AGENT_CONFIG);
    if (!fs.existsSync(cfgPath)) {
      throw new Error(`Arquivo de configuração não encontrado: ${cfgPath}`);
    }
    const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    const cfg = normalizeConfig(raw, path.dirname(cfgPath));
    entriesToRun = [{ id: path.basename(path.dirname(cfgPath)), configPath: cfgPath, config: cfg }];
  } else {
    const instances = discoverInstances(baseDir);
    entriesToRun = instances.map((i) => ({
      id: i.id,
      configPath: i.configPath,
      config: normalizeConfig(i.config, path.dirname(i.configPath)),
    }));
  }

  const runners = entriesToRun.map((e) => createRunner(e.id, e.configPath, e.config));

  const isBgDaemon = Boolean(args['bg-daemon']);
  const shouldStartUiServer = Boolean(isBgDaemon || args.ui || (!args.config && !args.setup && !args['no-ui']));
  if (shouldStartUiServer) {
    const { port } = await startAgentUiServer({
      runners,
      onSyncNow: (r) => runSyncCycle(r.config, r.store, r.status),
      onAddProfile: async (parsed) => {
        const res = runSetup(
          {
            url: parsed.serverUrl,
            token: parsed.connectorToken,
            erp: parsed.erpType || 'ecocentauro_firebird',
            'xml-path': parsed.xmlPath || 'C:\\XML\\Autorizados',
            foreground: true,
          },
          baseDir
        );
        const cfg = res[0];
        const id = cfg.connectorToken.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 14);
        const cfgPath = path.join(baseDir, 'instances', id, 'config.json');
        const existing = runners.find((r) => r.id === id);
        if (existing) {
          existing.config = cfg;
          existing.status.paused = false;
          runSyncCycle(existing.config, existing.store, existing.status);
          return existing;
        }
        const runner = createRunner(id, cfgPath, cfg);
        runners.push(runner);
        return runner;
      },
    });
    const uiUrl = `http://127.0.0.1:${port}`;
    console.log(`[AGENTE] Painel visual disponível em ${uiUrl}`);
    if (!isBgDaemon) {
      ensureTrayIcon(baseDir, uiUrl);
      openDesktopWindow(uiUrl);
    }
  } else if (runners.length === 0) {
    console.log('[AGENTE] Nenhum conector configurado. Execute sem --no-ui para abrir o painel e informar o token.');
  }
}

if (require.main === module) {
  main().catch((err) => {
    const msg = `[AGENTE] Falha fatal: ${err.stack || err.message}\n`;
    console.error(msg);
    try {
      fs.appendFileSync(path.join(getBaseDir(), 'agent-error.log'), `${new Date().toISOString()} ${msg}`, 'utf8');
    } catch {
      // ignore
    }
    process.exit(1);
  });
}

module.exports = {
  compareSemver,
  performSelfUpdate,
  runSyncCycle,
  discoverInstances,
  runSetup,
  parseCliArgs,
};
