'use strict';

const fs = require('fs');
const http = require('http');
const path = require('path');
const { discoverDatabaseTables } = require('./adapters/erpAdapter');

function buildUiHtml() {
  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>FiscoTotal Agent</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: #131826;
      color: #e2e8f0;
      min-height: 100vh;
      display: flex;
      flex-direction: column;
    }
    .topbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 14px 18px;
      border-bottom: 1px solid #232c43;
    }
    .brand { display: flex; align-items: center; gap: 10px; font-weight: 700; font-size: 15px; }
    .brand-icon {
      width: 28px; height: 28px; border-radius: 7px;
      background: linear-gradient(135deg, #2563eb, #1d4ed8);
      display: grid; place-items: center; font-size: 12px; font-weight: 800; color: #fff;
    }
    .icon-btn {
      background: #1d2438; border: 1px solid #2e3957; color: #cbd5e1;
      border-radius: 8px; padding: 6px 10px; cursor: pointer; font-size: 12px;
    }
    .icon-btn:hover { background: #26304a; }
    .container {
      flex: 1;
      max-width: 440px;
      width: 100%;
      margin: 0 auto;
      padding: 22px 18px;
      display: flex;
      flex-direction: column;
      gap: 16px;
    }
    .status-banner {
      text-align: center;
      font-size: 17px;
      font-weight: 600;
      color: #cbd5e1;
      margin-top: 4px;
    }
    .status-banner.online { color: #34d399; }
    .status-banner.error { color: #f87171; }
    .status-banner.paused { color: #94a3b8; }
    .profile-card {
      background: #1b2235;
      border: 1px solid #2a3552;
      border-radius: 16px;
      padding: 18px;
      display: flex;
      flex-direction: column;
      gap: 16px;
      box-shadow: 0 12px 30px rgba(0, 0, 0, 0.35);
    }
    .profile-head { display: flex; align-items: center; gap: 14px; }
    .srv-badge {
      position: relative;
      width: 46px; height: 46px;
      border-radius: 12px;
      background: #28324d;
      display: grid; place-items: center;
      font-size: 20px;
      flex-shrink: 0;
    }
    .dot {
      position: absolute;
      right: -3px; bottom: -3px;
      width: 13px; height: 13px;
      border-radius: 50%;
      border: 2px solid #1b2235;
      background: #f59e0b;
    }
    .dot.online { background: #10b981; }
    .dot.error { background: #ef4444; }
    .dot.paused { background: #64748b; }
    .prof-title { font-weight: 700; font-size: 15px; color: #f8fafc; word-break: break-word; }
    .prof-sub { font-size: 12px; color: #94a3b8; margin-top: 2px; word-break: break-all; }
    .btn-connect {
      width: 100%;
      padding: 12px;
      border: none;
      border-radius: 10px;
      font-size: 15px;
      font-weight: 700;
      cursor: pointer;
      background: #1d64f2;
      color: #fff;
      transition: background .15s;
    }
    .btn-connect:hover { background: #1a56db; }
    .btn-connect.disconnect { background: #dc2626; }
    .btn-connect.disconnect:hover { background: #b91c1c; }
    .stats-grid {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 8px;
    }
    .stat-box {
      background: #151b2b;
      border: 1px solid #26304a;
      border-radius: 10px;
      padding: 8px;
      text-align: center;
    }
    .stat-lbl { font-size: 10.5px; color: #94a3b8; }
    .stat-val { font-size: 13px; font-weight: 700; margin-top: 2px; color: #f1f5f9; }
    .actions-row {
      display: flex;
      justify-content: center;
      gap: 10px;
      flex-wrap: wrap;
    }
    .pill-btn {
      background: transparent;
      border: 1px solid #334155;
      color: #cbd5e1;
      border-radius: 999px;
      padding: 8px 16px;
      font-size: 12.5px;
      font-weight: 600;
      cursor: pointer;
    }
    .pill-btn:hover { background: #1e293b; border-color: #475569; }
    .panel {
      background: #1b2235;
      border: 1px solid #2a3552;
      border-radius: 12px;
      padding: 14px;
      font-size: 12.5px;
    }
    .hidden { display: none !important; }
    .field { display: flex; flex-direction: column; gap: 4px; margin-bottom: 10px; }
    .field label { font-size: 11px; color: #94a3b8; }
    .field input, .field select, .field textarea {
      background: #131826; border: 1px solid #334155; color: #f8fafc;
      border-radius: 8px; padding: 8px 10px; font-size: 12.5px;
    }
    .log-list {
      max-height: 170px;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 6px;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 11px;
    }
    .log-item {
      padding: 6px 8px;
      border-radius: 6px;
      background: #131826;
      border-left: 3px solid #3b82f6;
    }
    .log-item.error { border-left-color: #ef4444; color: #fca5a5; }
    .log-item.info { border-left-color: #10b981; }
    .profile-opt {
      display: flex; justify-content: space-between; align-items: center;
      padding: 10px; border-radius: 8px; background: #131826; border: 1px solid #2a3552;
      margin-bottom: 8px; cursor: pointer;
    }
    .profile-opt.active { border-color: #3b82f6; background: #172554; }
  </style>
</head>
<body>
  <div class="topbar">
    <div class="brand">
      <div class="brand-icon">FT</div>
      <span>FiscoTotal Agent</span>
    </div>
    <div style="display:flex;gap:6px">
      <button class="icon-btn" id="btn-sync-now">Sincronizar</button>
      <button class="icon-btn" id="btn-toggle-logs">Logs</button>
    </div>
  </div>

  <div class="container">
    <div id="status-banner" class="status-banner">Conectando...</div>

    <div class="profile-card">
      <div class="profile-head">
        <div class="srv-badge">
          <span>&#128421;</span>
          <span id="status-dot" class="dot"></span>
        </div>
        <div>
          <div id="prof-title" class="prof-title">-</div>
          <div id="prof-sub" class="prof-sub">-</div>
        </div>
      </div>

      <button id="btn-main-action" class="btn-connect">Conectar</button>

      <div class="stats-grid">
        <div class="stat-box">
          <div class="stat-lbl">Fila SQLite</div>
          <div id="stat-queue" class="stat-val">0</div>
        </div>
        <div class="stat-box">
          <div class="stat-lbl">Último Sync</div>
          <div id="stat-sync" class="stat-val">-</div>
        </div>
        <div class="stat-box">
          <div class="stat-lbl">Ciclo</div>
          <div id="stat-interval" class="stat-val">15s</div>
        </div>
      </div>
    </div>

    <div class="actions-row">
      <button id="btn-switch-profile" class="pill-btn">&#8644; Trocar Perfil (<span id="prof-count">0</span>)</button>
      <button id="btn-add-profile" class="pill-btn">&#43; Adicionar Token</button>
      <button id="btn-edit-erp" class="pill-btn">&#9881; Configurar ERP</button>
    </div>

    <div id="panel-add-profile" class="panel hidden">
      <div style="font-weight:700;margin-bottom:10px">Conectar Novo Agente (Cole o Token do FiscoTotal)</div>
      <form id="add-profile-form">
        <div class="field">
          <label>URL do Servidor FiscoTotal</label>
          <input id="add-url" required value="https://fiscototal.zmateriais.com.br" placeholder="https://seu-fiscototal.com.br" />
        </div>
        <div class="field">
          <label>Token do Conector (copiado do FiscoTotal)</label>
          <input id="add-token" required placeholder="ftc_..." />
        </div>
        <div class="field">
          <label>Sistema / Banco ERP</label>
          <select id="add-erp">
            <option value="ecocentauro_firebird">EcoCentauro (Firebird)</option>
            <option value="eptus_mysql">Eptus (MySQL)</option>
            <option value="xml_folder">Pasta XML Local</option>
            <option value="custom_sql">SQL Customizado</option>
          </select>
        </div>
        <div class="field">
          <label>Pasta de XMLs (opcional)</label>
          <input id="add-xml" value="C:\\XML\\Autorizados" />
        </div>
        <button type="submit" class="btn-connect" style="padding:10px;font-size:13.5px">Salvar e Conectar</button>
      </form>
    </div>

    <div id="panel-profiles" class="panel hidden">
      <div style="font-weight:700;margin-bottom:10px">Conectores Instalados Nesta Máquina</div>
      <div id="profiles-list"></div>
    </div>

    <div id="panel-erp" class="panel hidden">
      <div style="font-weight:700;margin-bottom:10px">Configuração Local (ERP / Banco / Pasta XML)</div>
      <form id="erp-cfg-form">
        <div class="field">
          <label>Sistema / Banco ERP</label>
          <select id="cfg-erp-type">
            <option value="ecocentauro_firebird">EcoCentauro (Firebird)</option>
            <option value="eptus_mysql">Eptus (MySQL)</option>
            <option value="xml_folder">Pasta XML Local</option>
            <option value="custom_sql">SQL Customizado</option>
          </select>
        </div>
        <div class="field">
          <label>Pasta de XMLs Autorizados (EcoCentauro / Eptus / NFe)</label>
          <input id="cfg-xml-path" placeholder="C:\\EcoCentauro\\XML\\Autorizados" />
        </div>
        <div style="display:grid;grid-template-columns:2fr 1fr;gap:8px">
          <div class="field">
            <label>Host / IP do Banco</label>
            <input id="cfg-db-host" placeholder="127.0.0.1" />
          </div>
          <div class="field">
            <label>Porta</label>
            <input id="cfg-db-port" type="number" placeholder="3050" />
          </div>
        </div>
        <div class="field">
          <label>Caminho do .fdb (Firebird) ou Nome do Banco (MySQL)</label>
          <input id="cfg-db-target" placeholder="C:\\EcoCentauro\\Dados\\ECOCENTAURO.FDB" />
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
          <div class="field">
            <label>Usuário do Banco</label>
            <input id="cfg-db-user" placeholder="SYSDBA" />
          </div>
          <div class="field">
            <label>Senha do Banco</label>
            <input id="cfg-db-pass" type="password" placeholder="(manter atual se vazio)" />
          </div>
        </div>
        <div style="display:flex;gap:8px;margin-bottom:10px">
          <button type="button" id="btn-discover-tables" class="pill-btn" style="flex:1">Testar &amp; Listar Tabelas do Banco</button>
        </div>
        <div id="tables-result" class="hidden" style="background:#131826;border:1px solid #334155;border-radius:8px;padding:8px;margin-bottom:10px;max-height:110px;overflow:auto;font-size:11px"></div>
        <div class="field">
          <label>Query de Produtos (SELECT ... AS erp_code, description, ncm, cst_csosn...)</label>
          <textarea id="cfg-prod-query" rows="2"></textarea>
        </div>
        <div class="field">
          <label>Query de Notas Fiscais (opcional — SELECT ... AS access_key, raw_xml...)</label>
          <textarea id="cfg-inv-query" rows="2"></textarea>
        </div>
        <button type="submit" class="btn-connect" style="padding:9px;font-size:13px">Salvar Configuração</button>
      </form>
    </div>

    <div id="panel-logs" class="panel hidden">
      <div style="font-weight:700;margin-bottom:8px">Logs Locais do Agente</div>
      <div id="logs-list" class="log-list"></div>
    </div>
  </div>

  <script>
    let activeId = null;
    let lastState = null;

    async function api(url, opts = {}) {
      const r = await fetch(url, { headers: { 'Content-Type': 'application/json' }, ...opts });
      return r.json();
    }

    function fmtTime(iso) {
      if (!iso) return '-';
      const d = new Date(iso);
      return d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    }

    async function refresh() {
      const data = await api('/api/state');
      lastState = data;
      const instances = data.instances || [];
      document.getElementById('prof-count').textContent = instances.length;

      if (!activeId && instances.length > 0) activeId = instances[0].id;
      const cur = instances.find((x) => x.id === activeId) || instances[0];
      const banner = document.getElementById('status-banner');
      const dot = document.getElementById('status-dot');
      const btn = document.getElementById('btn-main-action');

      if (!cur) {
        banner.className = 'status-banner paused';
        banner.textContent = 'Nenhum conector configurado';
        dot.className = 'dot paused';
        document.getElementById('prof-title').textContent = 'Informe o Token abaixo para iniciar';
        document.getElementById('prof-sub').textContent = 'Copie o token em Empresas & SEFAZ → Conectores / Logs';
        btn.textContent = 'Informar Token';
        btn.className = 'btn-connect';
        document.getElementById('panel-add-profile').classList.remove('hidden');
        return;
      }
      activeId = cur.id;

      banner.className = 'status-banner';
      dot.className = 'dot';

      if (cur.paused) {
        banner.textContent = 'Pausado (Pronto para conectar)';
        banner.classList.add('paused');
        dot.classList.add('paused');
        btn.textContent = 'Conectar';
        btn.className = 'btn-connect';
      } else if (cur.connected) {
        banner.textContent = 'Conectado ao FiscoTotal';
        banner.classList.add('online');
        dot.classList.add('online');
        btn.textContent = 'Desconectar';
        btn.className = 'btn-connect disconnect';
      } else {
        banner.textContent = cur.lastError ? 'Reconectando (Fila Offline)' : 'Aguardando conexão...';
        banner.classList.add('error');
        dot.classList.add('error');
        btn.textContent = 'Desconectar';
        btn.className = 'btn-connect disconnect';
      }

      document.getElementById('prof-title').textContent = cur.companyName || cur.id;
      document.getElementById('prof-sub').textContent = cur.serverUrl + ' • ' + cur.erpType;
      document.getElementById('stat-queue').textContent = cur.queuePending;
      document.getElementById('stat-sync').textContent = fmtTime(cur.lastSuccessAt);
      document.getElementById('stat-interval').textContent = Math.round((cur.syncIntervalMs || 15000) / 1000) + 's';

      // Profiles list
      document.getElementById('profiles-list').innerHTML = instances.map((inst) => \`
        <div class="profile-opt \${inst.id === cur.id ? 'active' : ''}" data-pick="\${inst.id}">
          <div>
            <div style="font-weight:700">\${inst.companyName || inst.id}</div>
            <div style="font-size:11px;color:#94a3b8">\${inst.erpType} • Fila: \${inst.queuePending}</div>
          </div>
          <span style="font-size:11px;color:\${inst.connected ? '#34d399' : '#f87171'}">\${inst.paused ? 'Pausado' : inst.connected ? 'Online' : 'Offline'}</span>
        </div>
      \`).join('');
      document.querySelectorAll('[data-pick]').forEach((el) => {
        el.addEventListener('click', () => {
          activeId = el.dataset.pick;
          document.getElementById('panel-profiles').classList.add('hidden');
          refresh();
        });
      });

      // Logs
      const logs = cur.logs || [];
      document.getElementById('logs-list').innerHTML = logs.length === 0
        ? '<div style="color:#64748b">Sem logs recentes.</div>'
        : logs.map((l) => \`<div class="log-item \${l.level}">[\${fmtTime(l.created_at)}] \${l.message}</div>\`).join('');
    }

    document.getElementById('btn-main-action').addEventListener('click', async () => {
      if (!activeId) {
        document.getElementById('panel-add-profile').classList.remove('hidden');
        document.getElementById('add-token').focus();
        return;
      }
      await api('/api/toggle', { method: 'POST', body: JSON.stringify({ id: activeId }) });
      await refresh();
    });

    document.getElementById('btn-add-profile').addEventListener('click', () => {
      document.getElementById('panel-add-profile').classList.toggle('hidden');
    });

    document.getElementById('add-profile-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const res = await api('/api/add-profile', {
        method: 'POST',
        body: JSON.stringify({
          serverUrl: document.getElementById('add-url').value,
          connectorToken: document.getElementById('add-token').value,
          erpType: document.getElementById('add-erp').value,
          xmlPath: document.getElementById('add-xml').value,
        }),
      });
      if (res.error) {
        alert(res.error);
        return;
      }
      activeId = res.id;
      document.getElementById('add-token').value = '';
      document.getElementById('panel-add-profile').classList.add('hidden');
      await refresh();
    });

    document.getElementById('btn-sync-now').addEventListener('click', async () => {
      if (!activeId) return;
      await api('/api/sync-now', { method: 'POST', body: JSON.stringify({ id: activeId }) });
      await refresh();
    });

    document.getElementById('btn-toggle-logs').addEventListener('click', () => {
      document.getElementById('panel-logs').classList.toggle('hidden');
    });

    document.getElementById('btn-switch-profile').addEventListener('click', () => {
      document.getElementById('panel-profiles').classList.toggle('hidden');
    });

    document.getElementById('btn-edit-erp').addEventListener('click', () => {
      const p = document.getElementById('panel-erp');
      p.classList.toggle('hidden');
      if (!p.classList.contains('hidden') && lastState) {
        const cur = (lastState.instances || []).find((x) => x.id === activeId);
        if (cur) {
          document.getElementById('cfg-erp-type').value = cur.erpType || 'ecocentauro_firebird';
          document.getElementById('cfg-xml-path').value = cur.xmlPath || '';
          document.getElementById('cfg-db-host').value = cur.dbHost || '127.0.0.1';
          document.getElementById('cfg-db-port').value = cur.dbPort || (cur.erpType === 'eptus_mysql' ? 3306 : 3050);
          document.getElementById('cfg-db-target').value = cur.dbDatabase || '';
          document.getElementById('cfg-db-user').value = cur.dbUser || '';
          document.getElementById('cfg-db-pass').value = '';
          document.getElementById('cfg-prod-query').value = cur.productsQuery || '';
          document.getElementById('cfg-inv-query').value = cur.invoicesQuery || '';
        }
      }
    });

    function getErpPayload() {
      return {
        id: activeId,
        erpType: document.getElementById('cfg-erp-type').value,
        xmlPath: document.getElementById('cfg-xml-path').value,
        dbHost: document.getElementById('cfg-db-host').value,
        dbPort: Number(document.getElementById('cfg-db-port').value || 3050),
        dbDatabase: document.getElementById('cfg-db-target').value,
        dbUser: document.getElementById('cfg-db-user').value,
        dbPassword: document.getElementById('cfg-db-pass').value,
        productsQuery: document.getElementById('cfg-prod-query').value,
        invoicesQuery: document.getElementById('cfg-inv-query').value,
      };
    }

    document.getElementById('btn-discover-tables').addEventListener('click', async () => {
      const box = document.getElementById('tables-result');
      box.classList.remove('hidden');
      box.textContent = 'Conectando ao banco e listando tabelas...';
      await api('/api/config', { method: 'POST', body: JSON.stringify(getErpPayload()) });
      const res = await api('/api/discover-tables', { method: 'POST', body: JSON.stringify({ id: activeId }) });
      if (res.error) {
        box.innerHTML = '<span style="color:#f87171">' + res.error + '</span>';
        return;
      }
      const tables = res.tables || [];
      box.innerHTML = tables.length === 0
        ? 'Nenhuma tabela encontrada.'
        : '<strong>Tabelas (' + tables.length + '):</strong> ' + tables.join(', ');
    });

    document.getElementById('erp-cfg-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      await api('/api/config', {
        method: 'POST',
        body: JSON.stringify(getErpPayload()),
      });
      document.getElementById('panel-erp').classList.add('hidden');
      await refresh();
    });

    refresh();
    setInterval(refresh, 3000);
  </script>
</body>
</html>`;
}

function startAgentUiServer({ runners, onSyncNow, onConfigUpdated, onAddProfile, preferredPort = 13303 }) {
  const html = buildUiHtml();

  const server = http.createServer((req, res) => {
    const urlPath = (req.url || '/').split('?')[0];

    if (urlPath === '/' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(html);
    }

    if (urlPath === '/api/state' && req.method === 'GET') {
      const instances = runners.map((r) => ({
        id: r.id,
        serverUrl: r.config.serverUrl,
        erpType: r.config.erpType,
        syncIntervalMs: r.config.syncIntervalMs,
        companyName: r.status.companyName || '',
        connected: r.status.connected,
        paused: r.status.paused,
        lastSuccessAt: r.status.lastSuccessAt,
        lastError: r.status.lastError,
        queuePending: r.store.getPendingCount(),
        xmlPath: r.config.xmlFolder ? r.config.xmlFolder.path : '',
        dbHost:
          r.config.erpType === 'ecocentauro_firebird'
            ? r.config.firebird?.host || '127.0.0.1'
            : r.config.mysql?.host || '127.0.0.1',
        dbPort:
          r.config.erpType === 'ecocentauro_firebird'
            ? r.config.firebird?.port || 3050
            : r.config.mysql?.port || 3306,
        dbDatabase:
          r.config.erpType === 'ecocentauro_firebird'
            ? r.config.firebird?.database || ''
            : r.config.mysql?.database || '',
        dbUser:
          r.config.erpType === 'ecocentauro_firebird'
            ? r.config.firebird?.user || 'SYSDBA'
            : r.config.mysql?.user || '',
        productsQuery:
          r.config.erpType === 'ecocentauro_firebird'
            ? r.config.firebird?.productsQuery || ''
            : r.config.mysql?.productsQuery || '',
        invoicesQuery:
          r.config.erpType === 'ecocentauro_firebird'
            ? r.config.firebird?.invoicesQuery || ''
            : r.config.mysql?.invoicesQuery || '',
        logs: r.store.getRecentLogs ? r.store.getRecentLogs(25) : [],
      }));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ instances }));
    }

    let body = '';
    req.on('data', (c) => {
      body += c.toString('utf8');
    });
    req.on('end', async () => {
      let parsed = {};
      try {
        parsed = body ? JSON.parse(body) : {};
      } catch {
        // ignore
      }

      if (urlPath === '/api/add-profile' && req.method === 'POST') {
        try {
          if (!onAddProfile) throw new Error('Adição de perfil não suportada.');
          const created = await onAddProfile(parsed);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ ok: true, id: created.id }));
        } catch (err) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ error: err.message }));
        }
      }

      const target = runners.find((r) => r.id === parsed.id) || runners[0];
      if (!target) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'Instância não encontrada' }));
      }

      if (urlPath === '/api/toggle' && req.method === 'POST') {
        target.status.paused = !target.status.paused;
        if (!target.status.paused && onSyncNow) onSyncNow(target);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: true, paused: target.status.paused }));
      }

      if (urlPath === '/api/sync-now' && req.method === 'POST') {
        if (onSyncNow) await onSyncNow(target);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: true }));
      }

      if (urlPath === '/api/discover-tables' && req.method === 'POST') {
        try {
          const tables = await discoverDatabaseTables(target.config);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ ok: true, tables }));
        } catch (err) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ error: err.message }));
        }
      }

      if (urlPath === '/api/config' && req.method === 'POST') {
        if (parsed.erpType) target.config.erpType = parsed.erpType;
        if (parsed.xmlPath !== undefined) {
          target.config.xmlFolder = target.config.xmlFolder || { enabled: true };
          target.config.xmlFolder.path = parsed.xmlPath;
          target.config.xmlFolder.enabled = Boolean(parsed.xmlPath);
        }
        if (target.config.erpType === 'ecocentauro_firebird') {
          target.config.firebird = target.config.firebird || {};
          if (parsed.dbHost !== undefined) target.config.firebird.host = parsed.dbHost;
          if (parsed.dbPort !== undefined) target.config.firebird.port = Number(parsed.dbPort);
          if (parsed.dbDatabase !== undefined) target.config.firebird.database = parsed.dbDatabase;
          if (parsed.dbUser !== undefined) target.config.firebird.user = parsed.dbUser;
          if (parsed.dbPassword) target.config.firebird.password = parsed.dbPassword;
          if (parsed.productsQuery !== undefined) target.config.firebird.productsQuery = parsed.productsQuery;
          if (parsed.invoicesQuery !== undefined) target.config.firebird.invoicesQuery = parsed.invoicesQuery;
        } else if (target.config.erpType === 'eptus_mysql') {
          target.config.mysql = target.config.mysql || {};
          if (parsed.dbHost !== undefined) target.config.mysql.host = parsed.dbHost;
          if (parsed.dbPort !== undefined) target.config.mysql.port = Number(parsed.dbPort);
          if (parsed.dbDatabase !== undefined) target.config.mysql.database = parsed.dbDatabase;
          if (parsed.dbUser !== undefined) target.config.mysql.user = parsed.dbUser;
          if (parsed.dbPassword) target.config.mysql.password = parsed.dbPassword;
          if (parsed.productsQuery !== undefined) target.config.mysql.productsQuery = parsed.productsQuery;
          if (parsed.invoicesQuery !== undefined) target.config.mysql.invoicesQuery = parsed.invoicesQuery;
        }
        if (target.configPath && fs.existsSync(path.dirname(target.configPath))) {
          fs.writeFileSync(target.configPath, JSON.stringify(target.config, null, 2), 'utf8');
        }
        if (onConfigUpdated) onConfigUpdated(target);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: true }));
      }

      res.writeHead(404);
      res.end();
    });
  });

  return new Promise((resolve) => {
    server.on('error', () => {
      server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
    });
    server.listen(preferredPort, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

module.exports = {
  startAgentUiServer,
};
