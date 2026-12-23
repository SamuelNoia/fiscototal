'use strict';

function formatLocalDatetimeInput(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function getDefaultKanbanFilters() {
  const now = new Date();
  const prevMonthStart = new Date(now.getFullYear(), now.getMonth() - 1, 1, 0, 0, 0);
  const todayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 0);
  return {
    q: '',
    from: formatLocalDatetimeInput(prevMonthStart),
    to: formatLocalDatetimeInput(todayEnd),
    dateField: 'issued_at',
  };
}

function getDefaultDashboardFilters() {
  const now = new Date();
  const prevMonthStart = new Date(now.getFullYear(), now.getMonth() - 1, 1, 0, 0, 0);
  const todayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 0);
  return {
    q: '',
    status: 'all',
    opDoc: 'all',
    from: formatLocalDatetimeInput(prevMonthStart),
    to: formatLocalDatetimeInput(todayEnd),
    dateField: 'issued_at',
  };
}

const state = {
  user: null,
  companies: [],
  selectedCompanyId: 'all',
  activeTab: 'dashboard',
  dashboardFilters: getDefaultDashboardFilters(),
  kanbanFilters: getDefaultKanbanFilters(),
  reportSubTab: 'doc_category',
  reportFrom: '',
  reportTo: '',
  reportOpType: '',
  reportDocCat: '',
  reportNcm: '',
  reportClassTrib: '',
  reportStFilter: '',
  lastReportData: null,
  manuals: [],
  activeManualId: 'operacao',
};

const ROLE_LABELS = {
  admin: 'Administrador Global',
  accountant: 'Contador / Fiscal',
  company_user: 'Operação Interna (Empresa)',
};

const RULE_TYPE_LABELS = {
  cfop_allowed: 'CFOPs Permitidos',
  ncm_blocked: 'NCMs Bloqueados/Restritos',
  ncm_allowed: 'NCMs Autorizados',
  cst_csosn_allowed: 'CST / CSOSN Permitidos',
  max_invoice_value: 'Valor Máximo Automático (R$)',
  require_gtin: 'Exigir Código de Barras (EAN/GTIN)',
  supplier_whitelist: 'Fornecedores Homologados (CNPJ)',
  supplier_blacklist: 'Fornecedores Bloqueados (CNPJ)',
  uf_allowed: 'UFs de Emitente Permitidas',
  tax_consistency: 'Consistência Matemática dos Totais',
  max_item_discount_pct: 'Desconto Máximo por Item (%)',
  st_audit: 'Auditoria de ST (Compras/Vendas sem ST)',
  classtrib_required: 'Exigência de cClassTrib (IBS/CBS)',
  ibs_cbs_consistency: 'Consistência de Cálculo IBS/CBS',
};

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmtMoney(v) {
  return Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function fmtDate(d) {
  if (!d) return '-';
  return new Date(d).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
}

function fmtCnpj(c) {
  const d = String(c || '').replace(/\D/g, '').padStart(14, '0');
  return d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5');
}

function stripToDigits(val, maxLen) {
  const clean = String(val ?? '').replace(/\D/g, '');
  return maxLen ? clean.slice(0, maxLen) : clean;
}

function attachDigitsMask(inputEl, maxLen) {
  if (!inputEl) return;
  const apply = () => {
    const next = stripToDigits(inputEl.value, maxLen);
    if (inputEl.value !== next) {
      inputEl.value = next;
    }
  };
  apply();
  inputEl.addEventListener('input', apply);
  inputEl.addEventListener('paste', () => setTimeout(apply, 0));
}

function toast(msg, type = 'info') {
  const box = document.getElementById('toast-container');
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.textContent = msg;
  box.appendChild(el);
  setTimeout(() => el.remove(), 4200);
}

async function api(url, opts = {}) {
  const res = await fetch(url, {
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      ...(opts.headers || {}),
    },
    ...opts,
  });
  if (res.status === 401 && !url.includes('/api/auth/login')) {
    showLogin();
    throw new Error('Sessão expirada. Faça login novamente.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Erro HTTP ${res.status}`);
  }
  return data;
}

function openModal(title, html, wide = false) {
  const container = document.getElementById('modal-container');
  container.classList.toggle('modal-wide', Boolean(wide));
  document.getElementById('modal-title').textContent = title;
  document.getElementById('modal-body').innerHTML = html;
  document.getElementById('modal-backdrop').classList.remove('hidden');
}

function closeModal() {
  document.getElementById('modal-container').classList.remove('modal-wide');
  document.getElementById('modal-backdrop').classList.add('hidden');
  document.getElementById('modal-body').innerHTML = '';
}

function showLogin() {
  state.user = null;
  document.getElementById('app-shell').classList.add('hidden');
  document.getElementById('login-view').classList.remove('hidden');
}

function showApp() {
  document.getElementById('login-view').classList.add('hidden');
  document.getElementById('app-shell').classList.remove('hidden');
  renderUserMeta();
  renderCompanySelector();
  renderSidebar();
  navigate(state.activeTab);
}

function renderUserMeta() {
  document.getElementById('user-avatar').textContent = (state.user.name || 'U')[0].toUpperCase();
  document.getElementById('user-name').textContent = state.user.name;
  document.getElementById('user-role').textContent = ROLE_LABELS[state.user.role] || state.user.role;
}

function renderCompanySelector() {
  const sel = document.getElementById('company-filter');
  const opts = ['<option value="all">Todas as empresas liberadas</option>'];
  for (const c of state.companies) {
    opts.push(
      `<option value="${c.id}" ${String(state.selectedCompanyId) === String(c.id) ? 'selected' : ''}>${esc(fmtCnpj(c.cnpj))} — ${esc(c.razao_social)}</option>`
    );
  }
  sel.innerHTML = opts.join('');
}

function getNavItems() {
  const role = state.user.role;
  const items = [
    { id: 'dashboard', label: role === 'company_user' ? 'Operação NF-e' : 'Painel Geral' },
    { id: 'kanban_compras', label: 'Kanban Compras' },
    { id: 'kanban_vendas', label: 'Kanban Vendas' },
  ];
  if (role === 'company_user') {
    items.push({ id: 'import_xml', label: 'Importar XML' });
  }
  if (role === 'accountant' || role === 'admin') {
    items.push({ id: 'rules', label: 'Regras de Negócio' });
    items.push({ id: 'knowledge', label: 'Base Legal & Normas' });
    items.push({ id: 'ai_chat', label: 'Chat IA Contábil' });
    items.push({ id: 'companies', label: 'Empresas & SEFAZ' });
    items.push({ id: 'users', label: 'Usuários & CNPJs' });
  }
  items.push({ id: 'reports', label: 'Relatórios & Rankings' });
  if (role === 'admin') {
    items.push({ id: 'admin_audit', label: 'Auditoria Global' });
    items.push({ id: 'admin_backup', label: 'Backup & Restauração' });
  }
  items.push({ id: 'manuals', label: 'Manuais & Ajuda' });
  return items;
}

function renderSidebar() {
  const nav = document.getElementById('sidebar-nav');
  const items = getNavItems();
  if (!items.some((i) => i.id === state.activeTab)) {
    state.activeTab = 'dashboard';
  }
  nav.innerHTML = items
    .map(
      (it) =>
        `<button class="nav-item ${state.activeTab === it.id ? 'active' : ''}" data-tab="${it.id}">${esc(it.label)}</button>`
    )
    .join('');

  nav.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => navigate(btn.dataset.tab));
  });
}

function setHeader(title, subtitle) {
  document.getElementById('page-title').textContent = title;
  document.getElementById('page-subtitle').textContent = subtitle;
}

function statusBadgeHtml(inv) {
  const isUser = state.user.role === 'company_user';
  if (inv.status === 'divergencia' || inv.status === 'em_analise') {
    const label = isUser
      ? 'Em Análise no Fiscal'
      : inv.status === 'divergencia'
        ? 'Divergência'
        : 'Em Análise';
    return `<span class="badge ${inv.status === 'divergencia' && !isUser ? 'badge-danger' : 'badge-divergencia'}">${esc(label)}</span>`;
  }
  if (inv.status === 'pronta_entrada') {
    return `<span class="badge badge-pronta_entrada">Pronta para Entrada</span>`;
  }
  return `<span class="badge badge-entrada_realizada">Entrada Realizada</span>`;
}

async function navigate(tab) {
  state.activeTab = tab;
  renderSidebar();
  const main = document.getElementById('main-content');
  main.innerHTML = '<div class="card">Carregando...</div>';

  try {
    if (tab === 'dashboard') await renderDashboard();
    else if (tab === 'kanban' || tab === 'kanban_compras') await renderKanban('entrada');
    else if (tab === 'kanban_vendas') await renderKanban('saida');
    else if (tab === 'import_xml') await renderImportXmlView();
    else if (tab === 'rules') await renderRulesView();
    else if (tab === 'knowledge') await renderKnowledgeView();
    else if (tab === 'ai_chat') await renderAiChatView();
    else if (tab === 'companies') await renderCompaniesView();
    else if (tab === 'users') await renderUsersView();
    else if (tab === 'reports') await renderReportsView();
    else if (tab === 'admin_audit') await renderAdminAuditView();
    else if (tab === 'admin_backup') await renderBackupView();
    else if (tab === 'manuals') await renderManualsView();
  } catch (err) {
    main.innerHTML = `<div class="alert alert-danger">${esc(err.message)}</div>`;
  }
}

// ==================== DASHBOARD / OPERATIONAL PANEL ====================
async function renderDashboard() {
  const isAccountant = state.user.role === 'accountant' || state.user.role === 'admin';
  setHeader(
    isAccountant ? 'Painel Geral de Notas (Compras & Vendas)' : 'Painel de Operação Interna (NF-e)',
    isAccountant
      ? 'Visão consolidada separada por Compras e Vendas (Fiscal e Cupom), filtros por data/status e totalizadores'
      : 'Acompanhe notas liberadas pelo fiscal, baixe XML/PDF e registre a entrada no sistema'
  );

  const cid = state.selectedCompanyId;
  const df = state.dashboardFilters;
  const [opPart, docPart] = (df.opDoc || 'all').split(':');
  const qs = new URLSearchParams({ company_id: cid });
  if (df.q.trim()) qs.set('q', df.q.trim());
  if (df.status && df.status !== 'all') qs.set('status', df.status);
  if (opPart && opPart !== 'all') qs.set('operation_type', opPart);
  if (docPart && docPart !== 'all') qs.set('doc_category', docPart);
  if (df.from) qs.set('from', new Date(df.from).toISOString());
  if (df.to) {
    const toDt = new Date(df.to);
    toDt.setSeconds(59, 999);
    qs.set('to', toDt.toISOString());
  }
  qs.set('date_field', df.dateField || 'issued_at');

  const [dash, invList] = await Promise.all([
    api(`/api/dashboard?${qs.toString()}`),
    api(`/api/invoices?${qs.toString()}&limit=500`),
  ]);

  const k = dash.kpis;
  const fs = dash.filteredSummary || {};
  const fiscalPendingCount = Number(k.divergencia || 0) + Number(k.em_analise || 0);
  const allInvoices = invList.invoices || [];

  const main = document.getElementById('main-content');
  main.innerHTML = `
    <form id="dash-filter-form" class="kanban-filters" style="margin-bottom:16px">
      <div class="field field-search">
        <label for="inv-search">Pesquisar</label>
        <input id="inv-search" type="search" value="${esc(df.q)}" placeholder="Nº NF, chave, fornecedor, cliente ou CNPJ..." />
      </div>
      <div class="field">
        <label for="dash-op-doc-filter">Operação / Tipo</label>
        <select id="dash-op-doc-filter">
          <option value="all" ${df.opDoc === 'all' ? 'selected' : ''}>Todas (Compras e Vendas)</option>
          <option value="entrada:all" ${df.opDoc === 'entrada:all' ? 'selected' : ''}>Compras — Ambas (Fiscal e Cupom)</option>
          <option value="entrada:fiscal" ${df.opDoc === 'entrada:fiscal' ? 'selected' : ''}>Compras Fiscal</option>
          <option value="entrada:cupom" ${df.opDoc === 'entrada:cupom' ? 'selected' : ''}>Compras Cupom</option>
          <option value="saida:all" ${df.opDoc === 'saida:all' ? 'selected' : ''}>Vendas — Ambas (Fiscal e Cupom)</option>
          <option value="saida:fiscal" ${df.opDoc === 'saida:fiscal' ? 'selected' : ''}>Vendas Fiscal</option>
          <option value="saida:cupom" ${df.opDoc === 'saida:cupom' ? 'selected' : ''}>Vendas Cupom</option>
        </select>
      </div>
      <div class="field">
        <label for="inv-status-filter">Status</label>
        <select id="inv-status-filter">
          <option value="all" ${df.status === 'all' ? 'selected' : ''}>Todos os status</option>
          <option value="fiscal_pending" ${df.status === 'fiscal_pending' ? 'selected' : ''}>Em Análise / Divergência</option>
          <option value="divergencia" ${df.status === 'divergencia' ? 'selected' : ''}>Divergência (Regra Violada)</option>
          <option value="em_analise" ${df.status === 'em_analise' ? 'selected' : ''}>Em Análise Contábil</option>
          <option value="pronta_entrada" ${df.status === 'pronta_entrada' ? 'selected' : ''}>Pronta para Entrada / Validada</option>
          <option value="entrada_realizada" ${df.status === 'entrada_realizada' ? 'selected' : ''}>Entrada Realizada / Conferida</option>
        </select>
      </div>
      <div class="field">
        <label for="dash-date-field">Filtrar por</label>
        <select id="dash-date-field">
          <option value="issued_at" ${df.dateField === 'issued_at' ? 'selected' : ''}>Data/Hora Emissão</option>
          <option value="received_at" ${df.dateField === 'received_at' ? 'selected' : ''}>Data/Hora Captura</option>
        </select>
      </div>
      <div class="field field-dt">
        <label for="dash-date-from">De (Data e Hora)</label>
        <input id="dash-date-from" type="datetime-local" value="${esc(df.from)}" />
      </div>
      <div class="field field-dt">
        <label for="dash-date-to">Até (Data e Hora)</label>
        <input id="dash-date-to" type="datetime-local" value="${esc(df.to)}" />
      </div>
      <div class="kanban-filters-actions">
        <button type="submit" class="btn btn-primary">Aplicar Filtros</button>
        <button type="button" id="dash-filter-clear" class="btn btn-outline">Limpar</button>
      </div>
    </form>

    <div class="kpi-grid">
      <div class="kpi-card kpi-clickable" data-kpi-filter="all" title="Mostrar todas as notas do período">
        <div class="kpi-label">Notas no Período</div>
        <div class="kpi-value">${k.total_invoices}</div>
        <div class="kpi-sub">Total período: ${fmtMoney(k.total_value)}</div>
      </div>
      <div class="kpi-card kpi-clickable" data-kpi-filter="fiscal_pending" title="Filtrar notas em Divergência / Em Análise no Fiscal">
        <div class="kpi-label">${isAccountant ? 'Divergências / Análise' : 'Em Análise no Fiscal'}</div>
        <div class="kpi-value" style="color: var(--warning)">${fiscalPendingCount}</div>
        <div class="kpi-sub">Diverg.: ${k.divergencia || 0} | Análise: ${k.em_analise || 0}</div>
      </div>
      <div class="kpi-card kpi-clickable" data-kpi-filter="pronta_entrada" title="Filtrar notas Prontas para Entrada / Validadas">
        <div class="kpi-label">Prontas / Validadas</div>
        <div class="kpi-value" style="color: var(--success)">${k.pronta_entrada}</div>
        <div class="kpi-sub">XML e PDF liberados para download</div>
      </div>
      <div class="kpi-card kpi-clickable" data-kpi-filter="entrada_realizada" title="Filtrar notas com Entrada Realizada / Conferida">
        <div class="kpi-label">Entradas / Conferidas</div>
        <div class="kpi-value" style="color: var(--info)">${k.entrada_realizada}</div>
        <div class="kpi-sub">Lançadas / escrituradas</div>
      </div>
    </div>

    <div class="grid-2" style="margin-bottom:16px">
      <div class="kpi-card" style="border-left:4px solid #2563eb">
        <div class="kpi-label">Compras (Entradas no Filtro)</div>
        <div class="kpi-value" style="color:#1d4ed8">${fs.compras_total_count || 0} nota(s) — ${fmtMoney(fs.compras_total_value || 0)}</div>
        <div class="kpi-sub">
          Compra Fiscal: <strong>${fs.compras_fiscal_count || 0}</strong> (${fmtMoney(fs.compras_fiscal_value || 0)}) •
          Compra Cupom: <strong>${fs.compras_cupom_count || 0}</strong> (${fmtMoney(fs.compras_cupom_value || 0)})
        </div>
      </div>
      <div class="kpi-card" style="border-left:4px solid #16a34a">
        <div class="kpi-label">Vendas (Saídas no Filtro)</div>
        <div class="kpi-value" style="color:#15803d">${fs.vendas_total_count || 0} nota(s) — ${fmtMoney(fs.vendas_total_value || 0)}</div>
        <div class="kpi-sub">
          Venda Fiscal: <strong>${fs.vendas_fiscal_count || 0}</strong> (${fmtMoney(fs.vendas_fiscal_value || 0)}) •
          Venda Cupom: <strong>${fs.vendas_cupom_count || 0}</strong> (${fmtMoney(fs.vendas_cupom_value || 0)})
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <h3>Notas Fiscais Filtradas (Compras & Vendas)</h3>
        <span class="badge badge-neutral">${fs.total_invoices || 0} nota(s) no filtro</span>
      </div>
      <div id="invoices-table-wrap" class="table-wrap"></div>
      <div id="dashboard-filter-totals" style="margin-top:14px;padding:12px 14px;background:#f8fafc;border:1px solid var(--border);border-radius:8px;display:flex;flex-wrap:wrap;gap:16px;align-items:center;justify-content:space-between">
        <div>
          <strong>Total do Filtro:</strong>
          <span class="badge badge-neutral" style="margin-left:6px">${fs.total_invoices || 0} nota(s)</span>
          <span style="margin-left:10px;font-size:15px"><strong>${fmtMoney(fs.total_value || 0)}</strong></span>
        </div>
        <div class="muted-sm" style="display:flex;flex-wrap:wrap;gap:12px">
          <span>Produtos: <strong>${fmtMoney(fs.total_products || 0)}</strong></span>
          <span>ICMS: <strong>${fmtMoney(fs.total_icms || 0)}</strong></span>
          <span>ICMS-ST: <strong>${fmtMoney(fs.total_icms_st || 0)}</strong></span>
          <span>IBS: <strong>${fmtMoney(fs.total_ibs || 0)}</strong></span>
          <span>CBS: <strong>${fmtMoney(fs.total_cbs || 0)}</strong></span>
        </div>
      </div>
      ${
        Number(fs.total_invoices || 0) > allInvoices.length
          ? `<div class="muted-sm" style="margin-top:8px">Exibindo as ${allInvoices.length} notas mais recentes de ${fs.total_invoices} encontradas. Os totais acima consideram todas as ${fs.total_invoices} notas do filtro.</div>`
          : ''
      }
    </div>
  `;

  const paintTable = () => {
    const wrap = document.getElementById('invoices-table-wrap');
    if (allInvoices.length === 0) {
      wrap.innerHTML = '<p class="muted-sm">Nenhuma nota fiscal encontrada para os filtros selecionados.</p>';
      return;
    }

    wrap.innerHTML = `
      <table>
        <thead>
          <tr>
            <th>NF-e / Operação</th>
            <th>Emissão</th>
            <th>Emitente / Fornecedor</th>
            <th>Destinatário / Cliente</th>
            <th>Valor Total</th>
            <th>Status</th>
            <th>Ações</th>
          </tr>
        </thead>
        <tbody>
          ${allInvoices
            .map((inv) => {
              const canDownload = isAccountant || ['pronta_entrada', 'entrada_realizada'].includes(inv.status);
              const canEnter = inv.status === 'pronta_entrada';
              const isSaida = inv.operation_type === 'saida';
              const isCupom = inv.doc_category === 'cupom';
              const opBadgeLabel = isSaida
                ? isCupom ? 'VENDA CUPOM' : 'VENDA FISCAL'
                : isCupom ? 'COMPRA CUPOM' : 'COMPRA FISCAL';
              const destLabel = isSaida
                ? inv.dest_name || 'Consumidor Não Identificado'
                : inv.company_name;
              const destDoc = isSaida
                ? inv.dest_cnpj
                  ? `${fmtCnpj(inv.dest_cnpj)}${inv.dest_uf ? ` (${inv.dest_uf})` : ''}`
                  : 'Cupom / Sem CNPJ'
                : fmtCnpj(inv.company_cnpj);
              return `
                <tr>
                  <td>
                    <strong>#${esc(inv.nfe_number)}</strong> <span class="muted-sm">S.${esc(inv.series)}</span>
                    ${inv.order_number ? `<span class="mono muted-sm"> | Ped: ${esc(inv.order_number)}</span>` : ''}
                    <div class="row-gap" style="gap:4px;margin-top:2px;flex-wrap:wrap">
                      <span class="badge ${isSaida ? 'badge-em_analise' : 'badge-neutral'}" style="font-size:10px">${opBadgeLabel}</span>
                      ${renderInvoiceOriginAndFilesBadges(inv)}
                    </div>
                    <div class="mono muted-sm" title="${esc(inv.access_key)}">${esc(inv.access_key.slice(0, 12))}...${esc(inv.access_key.slice(-6))}</div>
                  </td>
                  <td>${fmtDate(inv.issued_at)}</td>
                  <td>
                    <div>${esc(inv.supplier_name)}</div>
                    <div class="mono muted-sm">${esc(fmtCnpj(inv.supplier_cnpj))} (${esc(inv.supplier_uf || '-')})</div>
                  </td>
                  <td>
                    <div>${esc(destLabel)}</div>
                    <div class="mono muted-sm">${esc(destDoc)}</div>
                  </td>
                  <td><strong>${fmtMoney(inv.total_value)}</strong></td>
                  <td>
                    ${statusBadgeHtml(inv)}
                    ${
                      getInvoiceReasonSummary(inv)
                        ? `<div class="muted-sm" style="max-width:260px">${esc(getInvoiceReasonSummary(inv))}</div>`
                        : ''
                    }
                    ${inv.erp_protocol ? `<div class="mono muted-sm">${esc(inv.erp_protocol)}</div>` : ''}
                  </td>
                  <td>
                    <div class="row-gap">
                      <button class="btn btn-outline btn-sm" data-open-inv="${inv.id}">Detalhes</button>
                      ${
                        canDownload
                          ? `${
                              inv.has_xml !== false
                                ? `<button type="button" class="btn btn-outline btn-sm" data-preview-doc="${inv.id}" data-doc-kind="xml" data-nfe-num="${esc(inv.nfe_number)}" title="Visualizar XML">Ver XML</button>
                                   <a class="btn btn-outline btn-sm" href="/api/invoices/${inv.id}/xml" target="_blank" title="Baixar XML">XML ↓</a>`
                                : `<span class="badge badge-neutral" title="XML ainda não anexado">Sem XML</span>`
                            }
                            ${
                              inv.has_pdf || (!isSaida && inv.has_xml !== false)
                                ? `<button type="button" class="btn btn-outline btn-sm" data-preview-doc="${inv.id}" data-doc-kind="pdf" data-nfe-num="${esc(inv.nfe_number)}" title="Visualizar PDF">Ver PDF</button>
                                   <a class="btn btn-outline btn-sm" href="/api/invoices/${inv.id}/pdf" target="_blank" title="Baixar PDF">PDF ↓</a>`
                                : `<span class="badge badge-neutral" title="Aguardando PDF gerado pelo ERP">Sem PDF</span>`
                            }`
                          : `<span class="muted-sm" title="Aguardando liberação do fiscal">Bloqueado (Fiscal)</span>`
                      }
                      ${
                        canEnter
                          ? `<button class="btn btn-success btn-sm" data-enter-inv="${inv.id}">Dar Entrada</button>
                             <button class="btn btn-warning btn-sm" data-send-analysis="${inv.id}">Mandar p/ Análise</button>`
                          : ''
                      }
                      ${
                        isAccountant && inv.status === 'entrada_realizada'
                          ? `<button class="btn btn-outline btn-sm" data-unmark-inv="${inv.id}">Desmarcar Entrada</button>`
                          : ''
                      }
                    </div>
                  </td>
                </tr>
              `;
            })
            .join('')}
        </tbody>
        <tfoot>
          <tr style="background:#f1f5f9;font-weight:700">
            <td colspan="4">TOTAL DO FILTRO (${fs.total_invoices || 0} nota(s) — Compras: ${fs.compras_total_count || 0} | Vendas: ${fs.vendas_total_count || 0})</td>
            <td>${fmtMoney(fs.total_value || 0)}</td>
            <td colspan="2" class="muted-sm">ICMS-ST: ${fmtMoney(fs.total_icms_st || 0)} | IBS+CBS: ${fmtMoney(Number(fs.total_ibs || 0) + Number(fs.total_cbs || 0))}</td>
          </tr>
        </tfoot>
      </table>
    `;

    wrap.querySelectorAll('[data-open-inv]').forEach((b) => {
      b.addEventListener('click', () => openInvoiceModal(Number(b.dataset.openInv)));
    });
    wrap.querySelectorAll('[data-preview-doc]').forEach((b) => {
      b.addEventListener('click', () =>
        openDocumentPreviewModal({
          invoiceId: Number(b.dataset.previewDoc),
          nfeNumber: b.dataset.nfeNum || '',
          kind: b.dataset.docKind || 'pdf',
        })
      );
    });
    wrap.querySelectorAll('[data-enter-inv]').forEach((b) => {
      b.addEventListener('click', () => handleEnterErp(Number(b.dataset.enterInv)));
    });
    wrap.querySelectorAll('[data-send-analysis]').forEach((b) => {
      b.addEventListener('click', () => handleSendToAnalysis(Number(b.dataset.sendAnalysis)));
    });
    wrap.querySelectorAll('[data-unmark-inv]').forEach((b) => {
      b.addEventListener('click', () => handleUnmarkEntry(Number(b.dataset.unmarkInv)));
    });
  };

  const syncKpiActive = () => {
    const st = document.getElementById('inv-status-filter').value;
    main.querySelectorAll('[data-kpi-filter]').forEach((card) => {
      card.classList.toggle('active', card.dataset.kpiFilter === st);
    });
  };

  const applyDashboardFilters = async () => {
    state.dashboardFilters = {
      q: document.getElementById('inv-search').value,
      opDoc: document.getElementById('dash-op-doc-filter').value,
      status: document.getElementById('inv-status-filter').value,
      dateField: document.getElementById('dash-date-field').value,
      from: document.getElementById('dash-date-from').value,
      to: document.getElementById('dash-date-to').value,
    };
    await renderDashboard();
  };

  document.getElementById('dash-filter-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    await applyDashboardFilters();
  });

  document.getElementById('dash-filter-clear').addEventListener('click', async () => {
    state.dashboardFilters = getDefaultDashboardFilters();
    await renderDashboard();
  });

  document.getElementById('dash-op-doc-filter').addEventListener('change', applyDashboardFilters);
  document.getElementById('inv-status-filter').addEventListener('change', applyDashboardFilters);

  main.querySelectorAll('[data-kpi-filter]').forEach((card) => {
    card.addEventListener('click', async () => {
      document.getElementById('inv-status-filter').value = card.dataset.kpiFilter;
      await applyDashboardFilters();
    });
  });

  syncKpiActive();
  paintTable();
}

function getInvoiceReasonSummary(inv) {
  const divs = Array.isArray(inv.divergences) ? inv.divergences : [];
  if (divs.length > 0) {
    const first = `${divs[0].rule_name || 'Divergência'}: ${divs[0].message || ''}`.trim();
    return divs.length > 1 ? `${first} (+${divs.length - 1})` : first;
  }
  if (inv.fiscal_notes) return String(inv.fiscal_notes);
  if (inv.status === 'divergencia' || inv.status === 'em_analise') {
    return 'Em análise sem justificativa registrada (clique em Revalidar).';
  }
  return '';
}

async function handleEnterErp(invoiceId) {
  const protocol = window.prompt('Informe o número do lançamento/protocolo no sistema interno (ERP) ou deixe em branco para gerar automático:');
  if (protocol === null) return;
  try {
    const res = await api(`/api/invoices/${invoiceId}/enter`, {
      method: 'POST',
      body: JSON.stringify({ erp_protocol: protocol.trim() || undefined }),
    });
    toast(`Entrada registrada! Protocolo: ${res.invoice.erp_protocol}`, 'success');
    await navigate(state.activeTab);
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function handleSendToAnalysis(invoiceId) {
  const reason = window.prompt('Informe obrigatoriamente o motivo para enviar esta NF-e para Análise Fiscal:');
  if (reason === null) return;
  if (!reason.trim()) {
    toast('Informe o motivo antes de enviar a nota para Análise Fiscal.', 'error');
    return;
  }
  try {
    await api(`/api/invoices/${invoiceId}/send-to-analysis`, {
      method: 'POST',
      body: JSON.stringify({ reason: reason.trim() }),
    });
    toast('Nota enviada para Em Análise no Fiscal.', 'success');
    await navigate(state.activeTab);
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function handleUnmarkEntry(invoiceId) {
  const reason = window.prompt('Informe obrigatoriamente o motivo para desmarcar o lançamento no sistema (a nota voltará para Pronta para Entrada):');
  if (reason === null) return;
  if (!reason.trim()) {
    toast('Informe o motivo antes de desmarcar o lançamento.', 'error');
    return;
  }
  try {
    await api(`/api/invoices/${invoiceId}/unmark-entry`, {
      method: 'POST',
      body: JSON.stringify({ target_status: 'pronta_entrada', reason: reason.trim() }),
    });
    toast('Lançamento no sistema desmarcado pelo fiscal.', 'success');
    await navigate(state.activeTab);
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function handleRevalidateInvoice(invoiceId, mode = 'auto', presetNotes = '') {
  let notes = String(presetNotes || '').trim();
  if ((mode === 'divergencia' || mode === 'em_analise') && !notes) {
    const promptMsg =
      mode === 'divergencia'
        ? 'Informe o motivo para retornar esta NF-e ao início do Kanban (Divergência):'
        : 'Informe o motivo para trazer esta NF-e de volta para Em Análise:';
    const input = window.prompt(promptMsg);
    if (input === null) return null;
    notes = input.trim();
    if (!notes) {
      toast('É obrigatório informar o motivo ao mover a nota para Divergência ou Análise.', 'error');
      return null;
    }
  }
  try {
    const res = await api(`/api/invoices/${invoiceId}/revalidate`, {
      method: 'POST',
      body: JSON.stringify({ mode, notes: notes || undefined }),
    });
    toast(`Revalidação concluída! Status atual: ${res.invoice.status}`, 'success');
    return res.invoice;
  } catch (err) {
    toast(err.message, 'error');
    return null;
  }
}

async function handleManifestCiencia(invoiceId) {
  try {
    const res = await api(`/api/invoices/${invoiceId}/manifest-ciencia`, {
      method: 'POST',
      body: '{}',
    });
    toast(res.message, res.ok ? 'success' : 'error');
    return res;
  } catch (err) {
    toast(err.message, 'error');
    return null;
  }
}

// ==================== KANBAN FISCAL (ACCOUNTANT / ADMIN) ====================
async function renderKanban(fixedOpType = null) {
  const isSales = fixedOpType === 'saida';
  setHeader(
    isSales ? 'Kanban de Vendas (Fiscal & Cupom)' : 'Kanban de Compras (Fiscal & Cupom)',
    isSales
      ? 'Validação fiscal de Venda Fiscal e Venda Cupom com regras tributárias dedicadas'
      : 'Validação fiscal de Compra Fiscal e Compra Cupom com regras tributárias dedicadas'
  );

  const kf = state.kanbanFilters;
  const effectiveOp = fixedOpType || kf.operationType || '';
  const qs = new URLSearchParams({ company_id: state.selectedCompanyId });
  if (kf.q.trim()) qs.set('q', kf.q.trim());
  if (effectiveOp) qs.set('operation_type', effectiveOp);
  if (kf.docCategory) qs.set('doc_category', kf.docCategory);
  if (kf.from) qs.set('from', new Date(kf.from).toISOString());
  if (kf.to) {
    const toDt = new Date(kf.to);
    toDt.setSeconds(59, 999);
    qs.set('to', toDt.toISOString());
  }
  qs.set('date_field', kf.dateField || 'issued_at');

  const { invoices } = await api(`/api/invoices?${qs.toString()}`);

  const columns = isSales
    ? [
        { key: 'divergencia', title: 'Divergência na Venda', cls: 'col-divergencia' },
        { key: 'em_analise', title: 'Em Análise Contábil', cls: 'col-em_analise' },
        { key: 'pronta_entrada', title: 'Venda Validada', cls: 'col-pronta_entrada' },
        { key: 'entrada_realizada', title: 'Conferida / Escriturada', cls: 'col-entrada_realizada' },
      ]
    : [
        { key: 'divergencia', title: 'Divergência (Regra Violada)', cls: 'col-divergencia' },
        { key: 'em_analise', title: 'Em Análise Contábil', cls: 'col-em_analise' },
        { key: 'pronta_entrada', title: 'Pronta para Entrada', cls: 'col-pronta_entrada' },
        { key: 'entrada_realizada', title: 'Entrada Realizada', cls: 'col-entrada_realizada' },
      ];

  const isAccountant = state.user.role === 'accountant' || state.user.role === 'admin';
  const main = document.getElementById('main-content');
  main.innerHTML = `
    <form id="kanban-filter-form" class="kanban-filters">
      <div class="field field-search">
        <label for="kanban-search">Pesquisar no Kanban</label>
        <input id="kanban-search" type="search" value="${esc(kf.q)}" placeholder="Nº NF-e, chave de acesso, fornecedor ou CNPJ..." />
      </div>
      <div class="field">
        <label for="kanban-doc-cat">Tipo de Documento</label>
        <select id="kanban-doc-cat">
          <option value="" ${!kf.docCategory ? 'selected' : ''}>Todos (Fiscal e Cupom)</option>
          <option value="fiscal" ${kf.docCategory === 'fiscal' ? 'selected' : ''}>${isSales ? 'Venda Fiscal' : 'Compra Fiscal'}</option>
          <option value="cupom" ${kf.docCategory === 'cupom' ? 'selected' : ''}>${isSales ? 'Venda Cupom' : 'Compra Cupom'}</option>
        </select>
      </div>
      <div class="field">
        <label for="kanban-date-field">Filtrar por</label>
        <select id="kanban-date-field">
          <option value="issued_at" ${kf.dateField === 'issued_at' ? 'selected' : ''}>Data/Hora Emissão</option>
          <option value="received_at" ${kf.dateField === 'received_at' ? 'selected' : ''}>Data/Hora Recebimento</option>
        </select>
      </div>
      <div class="field field-dt">
        <label for="kanban-from">De (Data e Hora)</label>
        <input id="kanban-from" type="datetime-local" value="${esc(kf.from)}" />
      </div>
      <div class="field field-dt">
        <label for="kanban-to">Até (Data e Hora)</label>
        <input id="kanban-to" type="datetime-local" value="${esc(kf.to)}" />
      </div>
      <div class="kanban-filters-actions">
        <button type="submit" class="btn btn-primary btn-sm">Aplicar Filtros</button>
        <button type="button" id="kanban-clear-filters" class="btn btn-outline btn-sm">Limpar</button>
        ${
          isAccountant
            ? `<button type="button" id="kanban-reval-all" class="btn btn-warning btn-sm" title="Reaplicar todas as regras ativas nas notas não lançadas">Revalidar Notas</button>`
            : ''
        }
        <span class="badge badge-neutral">${invoices.length} nota(s)</span>
      </div>
    </form>

    ${
      isAccountant
        ? `<div class="card" style="padding:10px 14px;margin-bottom:12px">
            <div class="row-gap" style="flex-wrap:wrap;gap:10px;align-items:flex-end">
              <strong style="font-size:13px">Ação em Lote (notas do filtro):</strong>
              <div class="field">
                <label>Origem (Status Atual)</label>
                <select id="bulk-from-status">
                  <option value="pending_all">Todas pendentes (Divergência + Análise + Pronta)</option>
                  <option value="divergencia">Somente Divergência</option>
                  <option value="em_analise">Somente Em Análise</option>
                  <option value="pronta_entrada">${isSales ? 'Somente Venda Validada' : 'Somente Pronta para Entrada'}</option>
                  <option value="all">Todas do filtro (${invoices.length})</option>
                </select>
              </div>
              <div class="field">
                <label>Mover para (Novo Status)</label>
                <select id="bulk-target-status">
                  <option value="entrada_realizada" selected>${isSales ? 'Conferida / Escriturada' : 'Entrada Realizada'}</option>
                  <option value="pronta_entrada">${isSales ? 'Venda Validada' : 'Pronta para Entrada'}</option>
                  <option value="em_analise">Em Análise Contábil</option>
                  <option value="divergencia">${isSales ? 'Divergência na Venda' : 'Divergência'}</option>
                </select>
              </div>
              <div class="field" style="flex:1;min-width:180px">
                <label>Justificativa / Observação (opcional)</label>
                <input id="bulk-notes" placeholder="Ex.: Conferência em lote pelo contador" />
              </div>
              <button type="button" id="kanban-bulk-apply" class="btn btn-success btn-sm">Aplicar Status em Lote</button>
            </div>
          </div>`
        : ''
    }

    <div class="kanban-board">
      ${columns
        .map((col) => {
          const cards = invoices.filter((i) => i.status === col.key);
          return `
            <div class="kanban-col">
              <div class="kanban-col-header ${col.cls}">
                <span>${esc(col.title)}</span>
                <span>${cards.length}</span>
              </div>
              ${
                cards.length === 0
                  ? '<div class="muted-sm" style="padding:12px;text-align:center;">Nenhuma nota nesta coluna</div>'
                  : cards
                      .map(
                        (inv) => `
                        <div class="kanban-card status-${inv.status}">
                          <div class="row-gap" style="justify-content:space-between">
                            <strong>#${esc(inv.nfe_number)} <span class="badge ${inv.operation_type === 'saida' ? 'badge-em_analise' : 'badge-neutral'}" style="font-size:10px">${inv.operation_type === 'saida' ? (inv.doc_category === 'cupom' ? 'VENDA CUPOM' : 'VENDA FISCAL') : (inv.doc_category === 'cupom' ? 'COMPRA CUPOM' : 'COMPRA FISCAL')}</span></strong>
                            <strong>${fmtMoney(inv.total_value)}</strong>
                          </div>
                          <div style="font-size:12.5px;font-weight:600">${
                            inv.operation_type === 'saida'
                              ? `Cliente: ${esc(inv.dest_name || 'Consumidor Não Identificado')}`
                              : esc(inv.supplier_name)
                          }</div>
                          <div class="muted-sm">${
                            inv.operation_type === 'saida'
                              ? `Emit.: ${esc(inv.company_name)}`
                              : `Dest.: ${esc(inv.company_name)}`
                          }</div>
                          <div class="muted-sm">Emissão: ${fmtDate(inv.issued_at)}</div>
                          ${
                            inv.divergence_count > 0
                              ? `<span class="badge badge-danger">${inv.divergence_count} divergência(s)</span>`
                              : inv.status === 'divergencia' || inv.status === 'em_analise'
                                ? `<span class="badge badge-divergencia">Análise / Pendência Fiscal</span>`
                                : `<span class="badge badge-pronta_entrada">Sem divergências</span>`
                          }
                          ${inv.nature_op === 'RESUMO_SEFAZ' ? `<span class="badge badge-neutral">Resumo SEFAZ (resNFe)</span>` : ''}
                          ${
                            getInvoiceReasonSummary(inv) && (inv.divergence_count > 0 || inv.status === 'divergencia' || inv.status === 'em_analise')
                              ? `<div class="muted-sm" style="color:#9a3412;margin-top:4px"><strong>Motivo:</strong> ${esc(getInvoiceReasonSummary(inv))}</div>`
                              : inv.fiscal_notes
                                ? `<div class="muted-sm" style="margin-top:4px"><strong>Obs.:</strong> ${esc(inv.fiscal_notes)}</div>`
                                : ''
                          }
                          <div class="row-gap" style="margin-top:6px">
                            <button class="btn btn-primary btn-sm" data-kanban-open="${inv.id}">${isAccountant ? 'Inspecionar / Ajustar' : 'Detalhes'}</button>
                            ${
                              isAccountant && inv.status === 'divergencia'
                                ? `<button class="btn btn-outline btn-sm" data-kanban-move="${inv.id}" data-to="em_analise">Analisar</button>`
                                : ''
                            }
                            ${
                              isAccountant && inv.status === 'em_analise'
                                ? `<button class="btn btn-outline btn-sm" data-kanban-reval="${inv.id}" data-mode="divergencia" title="Voltar para o início do Kanban">Voltar Início</button>`
                                : ''
                            }
                            ${
                              isAccountant && inv.status === 'pronta_entrada'
                                ? `<button class="btn btn-outline btn-sm" data-kanban-reval="${inv.id}" data-mode="auto">Revalidar</button>
                                   <button class="btn btn-warning btn-sm" data-kanban-reval="${inv.id}" data-mode="em_analise">P/ Análise</button>`
                                : ''
                            }
                            ${
                              isAccountant && inv.status === 'entrada_realizada'
                                ? `<button class="btn btn-outline btn-sm" data-kanban-unmark="${inv.id}">Desmarcar ERP</button>`
                                : ''
                            }
                            ${
                              !isAccountant && inv.status === 'pronta_entrada'
                                ? `<button class="btn btn-warning btn-sm" data-kanban-send-analysis="${inv.id}">Mandar p/ Análise</button>
                                   <button class="btn btn-success btn-sm" data-kanban-enter="${inv.id}">Dar Entrada</button>`
                                : ''
                            }
                            ${
                              !isAccountant && (inv.status === 'divergencia' || inv.status === 'em_analise')
                                ? `<span class="muted-sm">Aguardando Fiscal</span>`
                                : ''
                            }
                          </div>
                        </div>
                      `
                      )
                      .join('')
              }
            </div>
          `;
        })
        .join('')}
    </div>
  `;

  const fromInp = document.getElementById('kanban-from');
  const toInp = document.getElementById('kanban-to');
  let prevFromDate = fromInp.value ? fromInp.value.slice(0, 10) : '';
  let prevToDate = toInp.value ? toInp.value.slice(0, 10) : '';

  const onFromChange = () => {
    const newDate = fromInp.value ? fromInp.value.slice(0, 10) : '';
    if (!prevFromDate && newDate) {
      fromInp.value = `${newDate}T00:00`;
      if (!toInp.value) {
        toInp.value = `${newDate}T23:59`;
        prevToDate = newDate;
      }
    }
    prevFromDate = newDate;
  };

  const onToChange = () => {
    const newDate = toInp.value ? toInp.value.slice(0, 10) : '';
    if (!prevToDate && newDate) {
      toInp.value = `${newDate}T23:59`;
    }
    prevToDate = newDate;
  };

  fromInp.addEventListener('input', onFromChange);
  fromInp.addEventListener('change', onFromChange);
  toInp.addEventListener('input', onToChange);
  toInp.addEventListener('change', onToChange);

  document.getElementById('kanban-filter-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    state.kanbanFilters = {
      q: document.getElementById('kanban-search').value,
      operationType: fixedOpType || '',
      docCategory: document.getElementById('kanban-doc-cat').value,
      dateField: document.getElementById('kanban-date-field').value,
      from: document.getElementById('kanban-from').value,
      to: document.getElementById('kanban-to').value,
    };
    await renderKanban(fixedOpType);
  });

  document.getElementById('kanban-clear-filters').addEventListener('click', async () => {
    state.kanbanFilters = { q: '', docCategory: '', from: '', to: '', dateField: 'issued_at' };
    await renderKanban(fixedOpType);
  });

  const bulkBtn = document.getElementById('kanban-bulk-apply');
  if (bulkBtn) {
    bulkBtn.addEventListener('click', async () => {
      const fromStatus = document.getElementById('bulk-from-status').value;
      const targetStatus = document.getElementById('bulk-target-status').value;
      const notes = document.getElementById('bulk-notes').value;
      if (!window.confirm(`Deseja realmente mover todas as notas filtradas (${fromStatus}) para "${targetStatus}"?`)) {
        return;
      }
      bulkBtn.disabled = true;
      try {
        const res = await api('/api/invoices/bulk-status', {
          method: 'POST',
          body: JSON.stringify({
            company_id: state.selectedCompanyId,
            target_status: targetStatus,
            notes,
            filters: {
              from_status: fromStatus,
              operation_type: effectiveOp || undefined,
              doc_category: kf.docCategory || undefined,
              q: kf.q.trim() || undefined,
              date_field: kf.dateField || 'issued_at',
              from: kf.from ? new Date(kf.from).toISOString() : undefined,
              to: kf.to ? new Date(kf.to).toISOString() : undefined,
            },
          }),
        });
        toast(`${res.updated_count} nota(s) atualizada(s) em lote!`, 'success');
        await renderKanban(fixedOpType);
      } catch (err) {
        toast(err.message, 'error');
        bulkBtn.disabled = false;
      }
    });
  }

  main.querySelectorAll('[data-kanban-open]').forEach((b) => {
    b.addEventListener('click', () => openInvoiceModal(Number(b.dataset.kanbanOpen)));
  });
  main.querySelectorAll('[data-kanban-move]').forEach((b) => {
    b.addEventListener('click', async () => {
      const reason = window.prompt(
        'Informe o motivo / observação para assumir esta NF-e em Análise Fiscal:',
        'Assumida para análise fiscal detalhada no Kanban.'
      );
      if (reason === null) return;
      if (!reason.trim()) {
        toast('Informe o motivo ao mover a nota para Análise.', 'error');
        return;
      }
      try {
        await api(`/api/invoices/${b.dataset.kanbanMove}/fiscal`, {
          method: 'PATCH',
          body: JSON.stringify({ target_status: b.dataset.to, fiscal_notes: reason.trim() }),
        });
        toast('Nota movida para Em Análise.', 'success');
        await renderKanban();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  });

  main.querySelectorAll('[data-kanban-reval]').forEach((b) => {
    b.addEventListener('click', async () => {
      const updated = await handleRevalidateInvoice(Number(b.dataset.kanbanReval), b.dataset.mode || 'auto');
      if (updated) await renderKanban();
    });
  });

  main.querySelectorAll('[data-kanban-unmark]').forEach((b) => {
    b.addEventListener('click', () => handleUnmarkEntry(Number(b.dataset.kanbanUnmark)));
  });

  main.querySelectorAll('[data-kanban-send-analysis]').forEach((b) => {
    b.addEventListener('click', () => handleSendToAnalysis(Number(b.dataset.kanbanSendAnalysis)));
  });

  main.querySelectorAll('[data-kanban-enter]').forEach((b) => {
    b.addEventListener('click', () => handleEnterErp(Number(b.dataset.kanbanEnter)));
  });

  const revalAllBtn = document.getElementById('kanban-reval-all');
  if (revalAllBtn) {
    revalAllBtn.addEventListener('click', async () => {
      try {
        const res = await api('/api/invoices/revalidate-all', {
          method: 'POST',
          body: JSON.stringify({ company_id: state.selectedCompanyId, include_entered: false }),
        });
        toast(`${res.updated_count} nota(s) revalidadas com as regras atuais!`, 'success');
        await renderKanban();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  }
}

// ==================== INVOICE INSPECTOR MODAL ====================
function fmtAddrLine(addr) {
  if (!addr) return '-';
  const parts = [
    [addr.logradouro, addr.numero, addr.complemento].filter(Boolean).join(', '),
    addr.bairro,
    [addr.municipio, addr.uf].filter(Boolean).join('/'),
    addr.cep ? `CEP ${addr.cep}` : '',
    addr.fone ? `Fone ${addr.fone}` : '',
  ].filter(Boolean);
  return parts.length ? parts.join(' — ') : '-';
}

function fmtModFreteLabel(mod) {
  const m = {
    '0': '0 - Por conta do Remetente (CIF)',
    '1': '1 - Por conta do Destinatário (FOB)',
    '2': '2 - Por conta de Terceiros',
    '3': '3 - Transporte Próprio Remetente',
    '4': '4 - Transporte Próprio Destinatário',
    '9': '9 - Sem Ocorrência de Transporte',
  };
  return m[String(mod)] || String(mod || '-');
}

function readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const str = String(reader.result || '');
      resolve(str.replace(/^data:[^;]+;base64,/, ''));
    };
    reader.onerror = () => reject(new Error(`Falha ao ler arquivo ${file.name}`));
    reader.readAsDataURL(file);
  });
}

async function splitSelectedXmlAndPdfFiles(fileList) {
  const xmls = [];
  const pdfs = [];
  for (const f of Array.from(fileList || [])) {
    const lower = (f.name || '').toLowerCase();
    if (lower.endsWith('.pdf') || f.type === 'application/pdf') {
      const b64 = await readFileAsBase64(f);
      pdfs.push({ pdf_base64: b64, fileName: f.name });
    } else {
      const txt = await f.text();
      xmls.push({ xml: txt, fileName: f.name });
    }
  }
  return { xmls, pdfs };
}

function prettyFormatXml(xml) {
  const raw = String(xml || '').trim();
  if (!raw) return '';
  const reg = /(>)(<)(\/*)/g;
  const spaced = raw.replace(reg, '$1\n$2$3');
  let pad = 0;
  return spaced
    .split('\n')
    .map((line) => {
      let indent = 0;
      if (/.+<\/\w[^>]*>$/.test(line)) {
        indent = 0;
      } else if (/^<\/\w/.test(line)) {
        if (pad > 0) pad -= 1;
      } else if (/^<\w([^>]*[^/])?>.*$/.test(line) && !/^<\?/.test(line)) {
        indent = 1;
      }
      const out = `${'  '.repeat(pad)}${line}`;
      pad += indent;
      return out;
    })
    .join('\n');
}

function renderInvoiceOriginAndFilesBadges(inv) {
  const isSaida = inv.operation_type === 'saida';
  const originTxt = inv.import_origin
    || (inv.source === 'sefaz' ? (inv.nsu ? `SEFAZ (NSU ${inv.nsu})` : 'SEFAZ') : inv.source === 'erp_sql' ? 'SQL ERP' : inv.source === 'agent_folder' ? 'Agente Local' : 'Upload');
  const badges = [`<span class="badge badge-neutral" style="font-size:10px" title="Como foi importada">${esc(originTxt)}</span>`];

  if (inv.has_xml) {
    badges.push('<span class="badge badge-pronta_entrada" style="font-size:10px">XML ✔</span>');
  } else if (inv.has_xml === false) {
    badges.push('<span class="badge badge-neutral" style="font-size:10px">XML Pendente</span>');
  }

  if (inv.has_pdf) {
    const lbl = inv.pdf_source === 'erp_original' ? 'PDF ERP ✔' : 'PDF ✔';
    badges.push(`<span class="badge badge-pronta_entrada" style="font-size:10px">${lbl}</span>`);
  } else if (isSaida) {
    badges.push('<span class="badge badge-neutral" style="font-size:10px">PDF ERP Pendente</span>');
  }

  if (isSaida && inv.xml_comp_status) {
    if (inv.xml_comp_status === 'matched') {
      badges.push('<span class="badge badge-pronta_entrada" style="font-size:10px">SQL×XML 100%</span>');
    } else if (inv.xml_comp_status === 'divergent') {
      badges.push(`<span class="badge badge-divergencia" style="font-size:10px">SQL×XML (${inv.xml_comp_diffs || '!'})</span>`);
    }
  }
  return badges.join('');
}

async function openDocumentPreviewModal({ invoiceId, nfeNumber, kind = 'pdf', returnToDetail = false }) {
  if (kind === 'pdf') {
    const inlineUrl = `/api/invoices/${invoiceId}/pdf?inline=1`;
    const downloadUrl = `/api/invoices/${invoiceId}/pdf?download=1`;
    openModal(
      `Visualização de PDF (DANFE) — NF-e #${nfeNumber || invoiceId}`,
      `
      <div class="stack-sm">
        <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap">
          <div class="muted-sm">Visualizador integrado do PDF armazenado no FiscoTotal.</div>
          <div class="row-gap">
            ${returnToDetail ? `<button type="button" id="doc-back-inv" class="btn btn-outline btn-sm">← Voltar p/ Nota</button>` : ''}
            <a class="btn btn-outline btn-sm" href="${inlineUrl}" target="_blank">Abrir em Nova Aba</a>
            <a class="btn btn-primary btn-sm" href="${downloadUrl}" target="_blank">Baixar PDF</a>
          </div>
        </div>
        <iframe src="${inlineUrl}" style="width:100%;height:72vh;border:1px solid var(--border);border-radius:8px;background:#525659"></iframe>
      </div>
      `,
      true
    );
    const backBtn = document.getElementById('doc-back-inv');
    if (backBtn) backBtn.addEventListener('click', () => openInvoiceModal(invoiceId));
    return;
  }

  try {
    const inlineUrl = `/api/invoices/${invoiceId}/xml?inline=1`;
    const downloadUrl = `/api/invoices/${invoiceId}/xml?download=1`;
    const resp = await fetch(inlineUrl, { credentials: 'same-origin' });
    if (!resp.ok) {
      const errJson = await resp.json().catch(() => ({}));
      throw new Error(errJson.error || `Erro HTTP ${resp.status} ao carregar XML.`);
    }
    const rawXml = await resp.text();
    const formatted = prettyFormatXml(rawXml);
    openModal(
      `Visualização de XML — NF-e #${nfeNumber || invoiceId}`,
      `
      <div class="stack-sm">
        <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap">
          <div class="muted-sm">Conteúdo XML original armazenado no FiscoTotal (${rawXml.length.toLocaleString('pt-BR')} bytes).</div>
          <div class="row-gap">
            ${returnToDetail ? `<button type="button" id="doc-back-inv" class="btn btn-outline btn-sm">← Voltar p/ Nota</button>` : ''}
            <button type="button" id="doc-copy-xml" class="btn btn-outline btn-sm">Copiar XML</button>
            <a class="btn btn-outline btn-sm" href="${inlineUrl}" target="_blank">Abrir em Nova Aba</a>
            <a class="btn btn-primary btn-sm" href="${downloadUrl}" target="_blank">Baixar XML</a>
          </div>
        </div>
        <pre class="mono" style="max-height:70vh;overflow:auto;padding:12px;border-radius:8px;background:#0f172a;color:#e2e8f0;font-size:12px;line-height:1.45;white-space:pre-wrap;word-break:break-all">${esc(formatted)}</pre>
      </div>
      `,
      true
    );
    const backBtn = document.getElementById('doc-back-inv');
    if (backBtn) backBtn.addEventListener('click', () => openInvoiceModal(invoiceId));
    const copyBtn = document.getElementById('doc-copy-xml');
    if (copyBtn) {
      copyBtn.addEventListener('click', async () => {
        await navigator.clipboard.writeText(rawXml);
        toast('XML copiado para a área de transferência!', 'success');
      });
    }
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function openInvoiceModal(invoiceId) {
  try {
    const data = await api(`/api/invoices/${invoiceId}`);
    const { invoice, items, history, xml_details: xmlDetails } = data;
    const isAccountant = state.user.role === 'accountant' || state.user.role === 'admin';
    const canDownload = isAccountant || ['pronta_entrada', 'entrada_realizada'].includes(invoice.status);
    const divergences = Array.isArray(invoice.divergences) ? invoice.divergences : [];

    const snap = xmlDetails || invoice.current_data || invoice.original_snapshot || {};
    const totals = snap.totals || {};
    const billing = snap.billing || { fatura: null, duplicatas: [], pagamentos: [] };
    const transport = snap.transport || { mod_frete: '', transportadora: null, veiculo: null, volumes: [] };
    const addInfo = snap.additional_info || {};
    const mergedItems = items.map((it) => {
      const sIt = (snap.items || []).find((x) => Number(x.item_number) === Number(it.item_number)) || {};
      return { ...sIt, ...it };
    });

    const isSaida = invoice.operation_type === 'saida';
    const destDisplayName = snap.dest_name || (isSaida ? 'Consumidor Não Identificado' : invoice.company_name);
    const destDisplayCnpj = snap.dest_cnpj ? fmtCnpj(snap.dest_cnpj) : isSaida ? 'Sem CNPJ/CPF' : fmtCnpj(invoice.company_cnpj);
    const destDisplayIe = snap.dest_ie || (isSaida ? '-' : invoice.company_ie || '-');
    const orderNumber = snap.order_number || (invoice.sql_snapshot && invoice.sql_snapshot.order_number) || '';
    const originDisplay = invoice.import_origin
      || (invoice.source === 'sefaz'
        ? `SEFAZ DistribuicaoDFe${invoice.nsu ? ` (NSU ${invoice.nsu})` : ''}`
        : invoice.source === 'erp_sql'
          ? 'SQL ERP (EcoCentauro)'
          : invoice.source === 'agent_folder'
            ? 'Agente Local (Pasta XML/PDF)'
            : 'Upload Manual no Portal');
    const xmlComp = invoice.xml_comparison || null;

    const html = `
      <div class="row-gap" style="justify-content:space-between;background:var(--surface-alt);padding:12px;border-radius:8px;border:1px solid var(--border)">
        <div>
          <div style="font-size:15px;font-weight:700">NF-e #${esc(invoice.nfe_number)} (Série ${esc(invoice.series)})${orderNumber ? ` — Pedido #${esc(orderNumber)}` : ''} — ${isSaida ? `Cliente: ${esc(destDisplayName)}` : esc(invoice.supplier_name)}</div>
          <div class="mono muted-sm">Chave: ${esc(invoice.access_key)}</div>
          <div class="muted-sm">Natureza Op.: ${esc(snap.nature_op || '-')} | Emissão: ${fmtDate(invoice.issued_at)} ${snap.protocol ? `| Protocolo SEFAZ: ${esc(snap.protocol)}` : ''}</div>
          <div class="muted-sm">Emitente: ${esc(invoice.supplier_name)} (${esc(fmtCnpj(invoice.supplier_cnpj))}) | IE: ${esc(invoice.supplier_ie || '-')} | End.: ${esc(fmtAddrLine(snap.supplier_address))}</div>
          <div class="muted-sm">Destinatário: ${esc(destDisplayName)} (${esc(destDisplayCnpj)}) | IE: ${esc(destDisplayIe)} | End.: ${esc(fmtAddrLine(snap.dest_address))}</div>
        </div>
        <div class="stack-sm" style="align-items:flex-end">
          ${statusBadgeHtml(invoice)}
          <strong style="font-size:16px">${fmtMoney(invoice.total_value)}</strong>
          ${invoice.erp_protocol ? `<span class="mono badge badge-entrada_realizada">${esc(invoice.erp_protocol)}</span>` : ''}
        </div>
      </div>

      <div style="border:1px solid var(--border);border-radius:8px;padding:12px;background:var(--surface-alt)" class="stack-sm">
        <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap">
          <div>
            <strong>${isSaida ? 'Fluxo de Venda (Dados via SQL + XML/PDF Gerados pelo ERP)' : 'Rastreamento de Compra (SEFAZ / Origem + XML e PDF Armazenados)'}</strong>
            <div class="muted-sm" style="margin-top:2px">
              <strong>Como foi importada:</strong> ${esc(originDisplay)}
              ${invoice.nsu ? ` | <strong>NSU SEFAZ:</strong> <span class="mono">${esc(invoice.nsu)}</span>` : ''}
              | <strong>Recebida em:</strong> ${fmtDate(invoice.received_at)}
            </div>
          </div>
          <div class="row-gap" style="flex-wrap:wrap">
            <span class="badge ${invoice.has_xml ? 'badge-pronta_entrada' : 'badge-neutral'}">${invoice.has_xml ? `XML Armazenado${invoice.xml_filename ? ` (${esc(invoice.xml_filename)})` : ''}` : 'XML Pendente'}</span>
            <span class="badge ${invoice.has_pdf ? 'badge-pronta_entrada' : 'badge-neutral'}">${
              invoice.has_pdf
                ? invoice.pdf_source === 'erp_original'
                  ? `PDF Original ERP${invoice.pdf_filename ? ` (${esc(invoice.pdf_filename)})` : ''}`
                  : 'PDF DANFE Armazenado'
                : isSaida
                  ? 'PDF Original do ERP Pendente'
                  : 'PDF Pendente'
            }</span>
          </div>
        </div>

        ${
          isSaida && xmlComp
            ? `<div class="alert ${
                xmlComp.status === 'matched'
                  ? 'alert-success'
                  : xmlComp.status === 'divergent'
                    ? 'alert-danger'
                    : 'alert-info'
              }" style="margin:0">
                <strong>Conferência SQL (EcoCentauro) × XML da NF-e:</strong> ${esc(xmlComp.summary || '')}
                ${
                  Array.isArray(xmlComp.differences) && xmlComp.differences.length > 0
                    ? `<div class="table-wrap" style="margin-top:8px;max-height:180px;overflow:auto;background:#fff;border-radius:6px">
                        <table>
                          <thead><tr><th>Escopo</th><th>Campo</th><th>Valor no SQL (ERP)</th><th>Valor no XML</th></tr></thead>
                          <tbody>
                            ${xmlComp.differences
                              .map(
                                (df) => `<tr>
                                  <td>${df.item_number ? `Item #${df.item_number}` : 'Cabeçalho NF'}</td>
                                  <td><strong>${esc(df.label || df.field)}</strong></td>
                                  <td class="mono">${esc(String(df.sql_value ?? '-'))}</td>
                                  <td class="mono">${esc(String(df.xml_value ?? '-'))}</td>
                                </tr>`
                              )
                              .join('')}
                          </tbody>
                        </table>
                      </div>`
                    : ''
                }
              </div>`
            : ''
        }

        <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;padding-top:4px;border-top:1px dashed var(--border)">
          <div class="row-gap" style="flex-wrap:wrap">
            ${
              canDownload
                ? `${
                    invoice.has_xml
                      ? `<button type="button" class="btn btn-outline btn-sm" id="modal-view-xml">Visualizar XML</button>
                         <a class="btn btn-outline btn-sm" href="/api/invoices/${invoice.id}/xml?download=1" target="_blank">Baixar XML</a>`
                      : ''
                  }
                  ${
                    invoice.has_pdf || (!isSaida && invoice.has_xml)
                      ? `<button type="button" class="btn btn-primary btn-sm" id="modal-view-pdf">Visualizar PDF</button>
                         <a class="btn btn-outline btn-sm" href="/api/invoices/${invoice.id}/pdf?download=1" target="_blank">Baixar PDF</a>`
                      : ''
                  }`
                : '<span class="badge badge-divergencia">Visualização e download bloqueados enquanto Em Análise no Fiscal</span>'
            }
          </div>
          <form id="modal-attach-files-form" class="row-gap" style="flex-wrap:wrap">
            <input id="modal-attach-input" type="file" accept=".xml,.pdf" multiple style="font-size:12px;max-width:240px" />
            <button type="submit" class="btn btn-outline btn-sm">Importar / Anexar XML ou PDF</button>
          </form>
        </div>
      </div>

      ${
        divergences.length > 0
          ? `<div class="alert alert-danger">
              <strong>Divergências / Motivos registrados (${divergences.length}):</strong>
              <ul style="margin:6px 0 0 18px;padding:0">
                ${divergences
                  .map(
                    (d) =>
                      `<li><strong>${esc(d.rule_name)}:</strong> ${esc(d.message)} <span class="mono">(Esperado: ${esc(d.expected)} | Recebido: ${esc(d.actual)})</span></li>`
                  )
                  .join('')}
              </ul>
            </div>`
          : ['divergencia', 'em_analise'].includes(invoice.status)
            ? `<div class="alert alert-warning">
                <strong>Nota em ${invoice.status === 'divergencia' ? 'Divergência' : 'Análise Fiscal'} — Motivo registrado:</strong><br/>
                ${esc(invoice.fiscal_notes || (history[0] && history[0].notes) || 'Nenhum motivo explícito encontrado (registro legado). Clique em "Revalidar Regras" ou preencha o Parecer Fiscal abaixo.')}
              </div>`
            : `<div class="alert alert-success">Nenhuma divergência ativa nas regras de negócio desta empresa.</div>`
      }

      <div>
        <h4>Totais e Tributação Completa (ICMS / IPI / PIS / COFINS / IBS / CBS / IS)</h4>
        <div class="kpi-grid" style="grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:8px">
          <div class="kpi-card" style="padding:10px"><div class="kpi-label">Produtos</div><div style="font-weight:700">${fmtMoney(totals.total_products ?? invoice.total_products)}</div></div>
          <div class="kpi-card" style="padding:10px"><div class="kpi-label">Frete / Seguro / Outros</div><div style="font-weight:700">${fmtMoney((totals.total_freight ?? invoice.total_freight) + (totals.total_insurance || 0) + (totals.total_other || 0))}</div></div>
          <div class="kpi-card" style="padding:10px"><div class="kpi-label">Desconto</div><div style="font-weight:700">${fmtMoney(totals.total_discount ?? invoice.total_discount)}</div></div>
          <div class="kpi-card" style="padding:10px"><div class="kpi-label">BC ICMS / Valor ICMS</div><div style="font-weight:700">${fmtMoney(totals.total_bc_icms)} / ${fmtMoney(totals.total_icms ?? invoice.total_icms)}</div></div>
          <div class="kpi-card" style="padding:10px"><div class="kpi-label">ICMS ST / IPI</div><div style="font-weight:700">${fmtMoney(totals.total_icms_st ?? invoice.total_icms_st)} / ${fmtMoney(totals.total_ipi ?? invoice.total_ipi)}</div></div>
          <div class="kpi-card" style="padding:10px"><div class="kpi-label">PIS / COFINS</div><div style="font-weight:700">${fmtMoney(totals.total_pis ?? invoice.total_pis)} / ${fmtMoney(totals.total_cofins ?? invoice.total_cofins)}</div></div>
          <div class="kpi-card" style="padding:10px"><div class="kpi-label">IBS (UF + Mun)</div><div style="font-weight:700">${fmtMoney(totals.total_ibs)} <span class="muted-sm">(${fmtMoney(totals.total_ibs_uf)} + ${fmtMoney(totals.total_ibs_mun)})</span></div></div>
          <div class="kpi-card" style="padding:10px"><div class="kpi-label">CBS / Imposto Seletivo</div><div style="font-weight:700">${fmtMoney(totals.total_cbs)} / ${fmtMoney(totals.total_is)}</div></div>
        </div>
      </div>

      <div class="grid-2" style="gap:12px">
        <div style="border:1px solid var(--border);border-radius:8px;padding:12px;background:var(--surface-alt)">
          <h4 style="margin:0 0 8px">Faturamento / Duplicatas</h4>
          ${
            billing.fatura
              ? `<div class="muted-sm" style="margin-bottom:6px">Fatura Nº <strong>${esc(billing.fatura.numero || '-')}</strong> | Orig: ${fmtMoney(billing.fatura.valor_original)} | Desc: ${fmtMoney(billing.fatura.valor_desconto)} | Líq: <strong>${fmtMoney(billing.fatura.valor_liquido)}</strong></div>`
              : ''
          }
          ${
            Array.isArray(billing.duplicatas) && billing.duplicatas.length > 0
              ? `<table><thead><tr><th>Parcela</th><th>Vencimento</th><th>Valor</th></tr></thead><tbody>
                  ${billing.duplicatas.map((d) => `<tr><td class="mono">${esc(d.numero || '-')}</td><td>${esc(d.vencimento || '-')}</td><td><strong>${fmtMoney(d.valor)}</strong></td></tr>`).join('')}
                 </tbody></table>`
              : '<div class="muted-sm">Sem duplicatas/parcelas informadas no XML.</div>'
          }
          ${
            Array.isArray(billing.pagamentos) && billing.pagamentos.length > 0
              ? `<div class="muted-sm" style="margin-top:6px">Pagamentos: ${billing.pagamentos.map((p) => `Meio ${esc(p.meio)}: ${fmtMoney(p.valor)}`).join(' | ')}</div>`
              : ''
          }
        </div>

        <div style="border:1px solid var(--border);border-radius:8px;padding:12px;background:var(--surface-alt)">
          <h4 style="margin:0 0 8px">Transporte / Frete e Volumes</h4>
          <div class="muted-sm"><strong>Modalidade:</strong> ${esc(fmtModFreteLabel(transport.mod_frete))}</div>
          ${
            transport.transportadora
              ? `<div class="muted-sm"><strong>Transportadora:</strong> ${esc(transport.transportadora.nome || '-')} (${esc(transport.transportadora.cnpj_cpf ? fmtCnpj(transport.transportadora.cnpj_cpf) : '-')}) — ${esc(transport.transportadora.municipio || '')}/${esc(transport.transportadora.uf || '')}</div>`
              : '<div class="muted-sm">Transportadora não informada no XML.</div>'
          }
          ${
            transport.veiculo && transport.veiculo.placa
              ? `<div class="muted-sm"><strong>Veículo:</strong> Placa ${esc(transport.veiculo.placa)} (${esc(transport.veiculo.uf)}) ${transport.veiculo.rntc ? `| ANTT: ${esc(transport.veiculo.rntc)}` : ''}</div>`
              : ''
          }
          ${
            Array.isArray(transport.volumes) && transport.volumes.length > 0
              ? `<div class="muted-sm" style="margin-top:4px">${transport.volumes.map((v) => `Qtd: ${v.quantidade} ${esc(v.especie)} | Peso Bruto: ${Number(v.peso_bruto || 0).toFixed(3)} kg | Peso Líq: ${Number(v.peso_liquido || 0).toFixed(3)} kg`).join('<br/>')}</div>`
              : ''
          }
        </div>
      </div>

      ${
        addInfo.inf_cpl || addInfo.inf_ad_fisco
          ? `<div style="border:1px solid var(--border);border-radius:8px;padding:10px;background:var(--surface-alt)">
              <strong>Informações Adicionais da NF-e:</strong>
              ${addInfo.inf_cpl ? `<div class="muted-sm" style="margin-top:4px">${esc(addInfo.inf_cpl)}</div>` : ''}
              ${addInfo.inf_ad_fisco ? `<div class="muted-sm" style="margin-top:4px"><strong>Fisco:</strong> ${esc(addInfo.inf_ad_fisco)}</div>` : ''}
            </div>`
          : ''
      }

      <div>
        <h4>Itens da Nota Fiscal (Como Chegou vs Ajuste Fiscal + Tributos Completos)</h4>
        <div id="conn-edit-box" class="hidden" style="border:1px solid #3b82f6;background:#eff6ff;padding:12px;border-radius:8px">
        <form id="conn-edit-form" class="stack-sm">
          <input type="hidden" id="ce-id" />
          <div class="row-gap" style="justify-content:space-between">
            <strong>Editar Conector</strong>
            <button type="button" id="ce-cancel" class="btn btn-ghost btn-sm">Cancelar</button>
          </div>
          <div class="grid-3" style="gap:10px">
            <div class="field">
              <label>Nome do Agente</label>
              <input id="ce-name" required />
            </div>
            <div class="field">
              <label>Sistema / Banco ERP</label>
              <select id="ce-erp">
                <option value="ecocentauro_firebird">EcoCentauro (Firebird)</option>
                <option value="eptus_mysql">Eptus (MySQL)</option>
                <option value="xml_folder">Pasta XML Local</option>
                <option value="custom_sql">SQL Customizado</option>
              </select>
            </div>
            <div class="field">
              <label>Observações</label>
              <input id="ce-notes" />
            </div>
          </div>
          <button type="submit" class="btn btn-primary btn-sm">Salvar Alterações</button>
        </form>
      </div>

      <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>#</th>
                <th>Descrição / EAN / cClassTrib</th>
                <th>NCM (Orig → Atual)</th>
                <th>CFOP (Orig → Atual)</th>
                <th>CST/CSOSN</th>
                <th>Qtd / Unit / Total</th>
                <th>ICMS / IPI / PIS / COFINS</th>
                <th>IBS / CBS (Reforma)</th>
              </tr>
            </thead>
            <tbody>
              ${mergedItems
                .map(
                  (it) => `
                  <tr>
                    <td>${it.item_number}</td>
                    <td>
                      <strong>${esc(it.description)}</strong>
                      <div class="mono muted-sm">Cód: ${esc(it.product_code || '-')} | EAN: ${esc(it.ean_gtin || 'SEM GTIN')}</div>
                      ${it.c_class_trib || it.ibscbs_cst ? `<div class="mono muted-sm">CST IBS/CBS: ${esc(it.ibscbs_cst || '-')} | cClassTrib: ${esc(it.c_class_trib || '-')}</div>` : ''}
                      ${it.fiscal_adjusted ? '<span class="badge badge-divergencia">Ajustado pelo Fiscal</span>' : ''}
                    </td>
                    <td>
                      <div class="mono muted-sm">Orig: ${esc(it.original_ncm || '-')}</div>
                      ${
                        isAccountant
                          ? `<input class="mono" style="width:92px" inputmode="numeric" maxlength="8" data-adj-item="${it.item_number}" data-field="ncm" value="${esc(stripToDigits(it.ncm, 8))}" />`
                          : `<strong class="mono">${esc(it.ncm || '-')}</strong>`
                      }
                    </td>
                    <td>
                      <div class="mono muted-sm">Orig: ${esc(it.original_cfop || '-')}</div>
                      ${
                        isAccountant
                          ? `<input class="mono" style="width:68px" inputmode="numeric" maxlength="4" data-adj-item="${it.item_number}" data-field="cfop" value="${esc(stripToDigits(it.cfop, 4))}" />`
                          : `<strong class="mono">${esc(it.cfop || '-')}</strong>`
                      }
                    </td>
                    <td>
                      <div class="mono muted-sm">Orig: ${esc(it.original_cst_csosn || '-')}</div>
                      ${
                        isAccountant
                          ? `<input class="mono" style="width:62px" inputmode="numeric" maxlength="3" data-adj-item="${it.item_number}" data-field="cst_csosn" value="${esc(stripToDigits(it.cst_csosn, 3))}" />`
                          : `<strong class="mono">${esc(it.cst_csosn || '-')}</strong>`
                      }
                    </td>
                    <td>
                      <div>${Number(it.quantity).toFixed(2)} ${esc(it.unit)} × ${fmtMoney(it.unit_value)}</div>
                      <strong>${fmtMoney(it.total_value)}</strong>
                      ${Number(it.discount_value || 0) > 0 ? `<div class="muted-sm">Desc: ${fmtMoney(it.discount_value)}</div>` : ''}
                    </td>
                    <td class="mono">
                      <div class="tax-stack">
                        <div class="tax-row"><span class="tax-lbl">ICMS</span><span><strong>${fmtMoney(it.icms_value)}</strong> (${Number(it.icms_rate || 0).toFixed(2)}%)</span></div>
                        <div class="tax-row"><span class="tax-lbl">IPI</span><span>${fmtMoney(it.ipi_value)}</span></div>
                        <div class="tax-row"><span class="tax-lbl">ICMS ST</span><span>${fmtMoney(it.icms_st_value)}</span></div>
                        <div class="tax-row"><span class="tax-lbl">PIS</span><span>${fmtMoney(it.pis_value)}</span></div>
                        <div class="tax-row"><span class="tax-lbl">COFINS</span><span>${fmtMoney(it.cofins_value)}</span></div>
                      </div>
                    </td>
                    <td class="mono">
                      <div class="tax-stack">
                        <div class="tax-row"><span class="tax-lbl">IBS UF</span><span><strong>${fmtMoney(it.ibs_uf_value)}</strong> (${Number(it.ibs_uf_rate || 0).toFixed(2)}%)</span></div>
                        <div class="tax-row"><span class="tax-lbl">IBS Mun</span><span>${fmtMoney(it.ibs_mun_value)} (${Number(it.ibs_mun_rate || 0).toFixed(2)}%)</span></div>
                        <div class="tax-row"><span class="tax-lbl">CBS</span><span><strong>${fmtMoney(it.cbs_value)}</strong> (${Number(it.cbs_rate || 0).toFixed(2)}%)</span></div>
                        ${Number(it.is_value || 0) > 0 ? `<div class="tax-row"><span class="tax-lbl">IS</span><span>${fmtMoney(it.is_value)}</span></div>` : ''}
                      </div>
                    </td>
                  </tr>
                `
                )
                .join('')}
            </tbody>
          </table>
        </div>
      </div>

      ${
        isAccountant
          ? `<div class="field">
              <label for="modal-fiscal-notes">Parecer / Justificativa Fiscal</label>
              <textarea id="modal-fiscal-notes" rows="2" placeholder="Descreva a correção fiscal ou motivo de liberação...">${esc(invoice.fiscal_notes || '')}</textarea>
            </div>`
          : invoice.fiscal_notes
            ? `<div class="alert alert-info"><strong>Parecer Fiscal:</strong> ${esc(invoice.fiscal_notes)}</div>`
            : ''
      }

      <div class="row-gap" style="justify-content:space-between;border-top:1px solid var(--border);padding-top:12px">
        <div class="row-gap">
          ${
            canDownload
              ? `${
                  invoice.has_xml
                    ? `<a class="btn btn-outline btn-sm" href="/api/invoices/${invoice.id}/xml?download=1" target="_blank">Baixar XML</a>`
                    : ''
                }
                ${
                  invoice.has_pdf || (!isSaida && invoice.has_xml)
                    ? `<a class="btn btn-outline btn-sm" href="/api/invoices/${invoice.id}/pdf?download=1" target="_blank">Baixar PDF (DANFE)</a>`
                    : ''
                }`
              : `<span class="badge badge-divergencia">XML/PDF bloqueados enquanto Em Análise no Fiscal</span>`
          }
          ${
            invoice.status === 'pronta_entrada'
              ? `<button class="btn btn-success btn-sm" id="modal-enter-erp">Registrar Entrada no Sistema</button>`
              : ''
          }
          ${
            !isAccountant && invoice.status === 'pronta_entrada'
              ? `<button class="btn btn-warning btn-sm" id="modal-send-analysis">Mandar p/ Análise Fiscal</button>`
              : ''
          }
        </div>
        ${
          isAccountant
            ? `<div class="row-gap">
                ${
                  snap.nature_op === 'RESUMO_SEFAZ'
                    ? `<button class="btn btn-warning btn-sm" id="modal-manifest-ciencia">Manifestar Ciência (210210)</button>`
                    : ''
                }
                <button class="btn btn-outline btn-sm" id="modal-reval-auto">Revalidar Regras</button>
                <button class="btn btn-outline btn-sm" id="modal-reval-div">Voltar Início Kanban</button>
                <button class="btn btn-outline btn-sm" id="modal-reval-ana">Trazer p/ Análise</button>
                <button class="btn btn-outline btn-sm" id="modal-save-fiscal">Salvar Ajustes</button>
                ${
                  invoice.status !== 'pronta_entrada' && invoice.status !== 'entrada_realizada' && snap.nature_op !== 'RESUMO_SEFAZ'
                    ? `<button class="btn btn-primary btn-sm" id="modal-approve-fiscal">Liberar para Entrada (Pronta)</button>`
                    : ''
                }
                ${
                  invoice.status === 'entrada_realizada'
                    ? `<button class="btn btn-danger btn-sm" id="modal-unmark-entry">Desmarcar Lançamento</button>`
                    : ''
                }
              </div>`
            : ''
        }
      </div>

      <div>
        <h4>Histórico Completo e Auditoria da Nota</h4>
        <div class="stack-sm">
          ${history
            .map(
              (h) => `
              <div style="border:1px solid var(--border);border-radius:8px;padding:10px;background:var(--surface-alt)">
                <div class="row-gap" style="justify-content:space-between">
                  <strong>${esc(h.action)} ${h.to_status ? `(${esc(h.from_status || 'início')} → ${esc(h.to_status)})` : ''}</strong>
                  <span class="muted-sm">${fmtDate(h.created_at)} — ${esc(h.actor_name)} (${esc(h.actor_role)})</span>
                </div>
                ${h.notes ? `<div style="margin-top:4px">${esc(h.notes)}</div>` : ''}
                ${
                  Array.isArray(h.changes_diff) && h.changes_diff.length > 0
                    ? `<div class="mono muted-sm" style="margin-top:6px">
                        ${h.changes_diff
                          .map((c) => `• ${esc(c.field)}: "${esc(c.before)}" → "${esc(c.after)}"`)
                          .join('<br/>')}
                      </div>`
                    : ''
                }
              </div>
            `
            )
            .join('')}
        </div>
      </div>
    `;

    openModal(`Auditoria NF-e #${invoice.nfe_number}`, html, true);

    document.querySelectorAll('[data-adj-item]').forEach((inp) => {
      const f = inp.dataset.field;
      if (f === 'ncm') attachDigitsMask(inp, 8);
      else if (f === 'cfop') attachDigitsMask(inp, 4);
      else if (f === 'cst_csosn') attachDigitsMask(inp, 3);
    });

    const collectAdjustments = () => {
      const byItem = {};
      document.querySelectorAll('[data-adj-item]').forEach((inp) => {
        const num = Number(inp.dataset.adjItem);
        byItem[num] = byItem[num] || { item_number: num };
        byItem[num][inp.dataset.field] = inp.value.trim();
      });
      return Object.values(byItem);
    };

    const saveBtn = document.getElementById('modal-save-fiscal');
    if (saveBtn) {
      saveBtn.addEventListener('click', async () => {
        try {
          await api(`/api/invoices/${invoice.id}/fiscal`, {
            method: 'PATCH',
            body: JSON.stringify({
              item_adjustments: collectAdjustments(),
              fiscal_notes: document.getElementById('modal-fiscal-notes').value,
              revalidate_rules: true,
            }),
          });
          toast('Ajustes salvos e regras revalidadas!', 'success');
          closeModal();
          await navigate(state.activeTab);
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    }

    const approveBtn = document.getElementById('modal-approve-fiscal');
    if (approveBtn) {
      approveBtn.addEventListener('click', async () => {
        try {
          await api(`/api/invoices/${invoice.id}/fiscal`, {
            method: 'PATCH',
            body: JSON.stringify({
              item_adjustments: collectAdjustments(),
              fiscal_notes: document.getElementById('modal-fiscal-notes').value || 'Liberado pelo fiscal para entrada.',
              target_status: 'pronta_entrada',
              revalidate_rules: true,
            }),
          });
          toast('NF-e liberada para Pronta para Entrada!', 'success');
          closeModal();
          await navigate(state.activeTab);
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    }

    const enterBtn = document.getElementById('modal-enter-erp');
    if (enterBtn) {
      enterBtn.addEventListener('click', async () => {
        closeModal();
        await handleEnterErp(invoice.id);
      });
    }

    const sendAnaBtn = document.getElementById('modal-send-analysis');
    if (sendAnaBtn) {
      sendAnaBtn.addEventListener('click', async () => {
        closeModal();
        await handleSendToAnalysis(invoice.id);
      });
    }

    const unmarkBtn = document.getElementById('modal-unmark-entry');
    if (unmarkBtn) {
      unmarkBtn.addEventListener('click', async () => {
        closeModal();
        await handleUnmarkEntry(invoice.id);
      });
    }

    const cienciaBtn = document.getElementById('modal-manifest-ciencia');
    if (cienciaBtn) {
      cienciaBtn.addEventListener('click', async () => {
        cienciaBtn.disabled = true;
        cienciaBtn.textContent = 'Manifestando na SEFAZ...';
        const res = await handleManifestCiencia(invoice.id);
        if (res) {
          closeModal();
          await navigate(state.activeTab);
          await openInvoiceModal(invoice.id);
        } else {
          cienciaBtn.disabled = false;
          cienciaBtn.textContent = 'Manifestar Ciência (210210)';
        }
      });
    }

    const bindRevalBtn = (id, mode) => {
      const btn = document.getElementById(id);
      if (!btn) return;
      btn.addEventListener('click', async () => {
        const notesEl = document.getElementById('modal-fiscal-notes');
        const preset = notesEl && (mode === 'divergencia' || mode === 'em_analise') ? notesEl.value.trim() : '';
        const upd = await handleRevalidateInvoice(invoice.id, mode, preset);
        if (upd) {
          closeModal();
          await navigate(state.activeTab);
        }
      });
    };
    bindRevalBtn('modal-reval-auto', 'auto');
    bindRevalBtn('modal-reval-div', 'divergencia');
    bindRevalBtn('modal-reval-ana', 'em_analise');

    const viewXmlBtn = document.getElementById('modal-view-xml');
    if (viewXmlBtn) {
      viewXmlBtn.addEventListener('click', () =>
        openDocumentPreviewModal({ invoiceId: invoice.id, nfeNumber: invoice.nfe_number, kind: 'xml', returnToDetail: true })
      );
    }
    const viewPdfBtn = document.getElementById('modal-view-pdf');
    if (viewPdfBtn) {
      viewPdfBtn.addEventListener('click', () =>
        openDocumentPreviewModal({ invoiceId: invoice.id, nfeNumber: invoice.nfe_number, kind: 'pdf', returnToDetail: true })
      );
    }
    const attachForm = document.getElementById('modal-attach-files-form');
    if (attachForm) {
      attachForm.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const fileInp = document.getElementById('modal-attach-input');
        const files = Array.from((fileInp && fileInp.files) || []);
        if (files.length === 0) {
          toast('Selecione um arquivo .xml e/ou .pdf para anexar.', 'error');
          return;
        }
        try {
          const { xmls, pdfs } = await splitSelectedXmlAndPdfFiles(files);
          const payload = {};
          if (xmls[0]) {
            payload.xml = xmls[0].xml;
            payload.xml_filename = xmls[0].fileName;
          }
          if (pdfs[0]) {
            payload.pdf_base64 = pdfs[0].pdf_base64;
            payload.pdf_filename = pdfs[0].fileName;
          }
          await api(`/api/invoices/${invoice.id}/attachments`, {
            method: 'POST',
            body: JSON.stringify(payload),
          });
          if (xmls[0] && pdfs[0]) {
            // If xml + pdf were both sent, ensure standalone pdf attach also fired when needed
            await api(`/api/invoices/${invoice.id}/attachments`, {
              method: 'POST',
              body: JSON.stringify({ pdf_base64: pdfs[0].pdf_base64, pdf_filename: pdfs[0].fileName }),
            });
          }
          toast('Arquivo(s) importado(s) e armazenado(s) na NF-e com sucesso!', 'success');
          await openInvoiceModal(invoice.id);
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    }
  } catch (err) {
    toast(err.message, 'error');
  }
}

// ==================== COMPANY USER XML IMPORT VIEW ====================
async function renderImportXmlView() {
  setHeader(
    'Importar XML de NF-e',
    'Envie arquivos XML para validação automática pelas regras fiscais dos seus CNPJs liberados'
  );
  const { companies } = await api('/api/companies');
  state.companies = companies;
  renderCompanySelector();

  const main = document.getElementById('main-content');
  if (companies.length === 0) {
    main.innerHTML = '<div class="alert alert-warning">Nenhuma empresa (CNPJ) liberada para o seu usuário pelo contador.</div>';
    return;
  }

  main.innerHTML = `
    <div class="card" style="max-width:680px">
      <div class="card-header"><h3>Upload de XML e PDF de NF-e (Compras e Vendas)</h3></div>
      <form id="user-xml-form" class="stack-md">
        <div class="field">
          <label>Empresa (CNPJ liberado)</label>
          <select id="uxml-company">
            ${companies.map((c) => `<option value="${c.id}">${esc(fmtCnpj(c.cnpj))} — ${esc(c.razao_social)}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label>Arquivos .xml e/ou .pdf gerados pelo ERP ou fornecedor (pode selecionar vários juntos)</label>
          <input id="uxml-files" type="file" accept=".xml,.pdf" multiple required />
        </div>
        <button type="submit" class="btn btn-success">Importar, Armazenar e Conferir</button>
        <div id="uxml-results" class="stack-sm"></div>
      </form>
    </div>
  `;

  document.getElementById('user-xml-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const files = Array.from(document.getElementById('uxml-files').files || []);
    if (files.length === 0) return;
    try {
      const { xmls, pdfs } = await splitSelectedXmlAndPdfFiles(files);
      const res = await api('/api/invoices/import-xml', {
        method: 'POST',
        body: JSON.stringify({
          company_id: Number(document.getElementById('uxml-company').value),
          xmls,
          pdfs,
        }),
      });
      const okCount = res.results.filter((r) => r.ok && (r.created || r.upgraded || r.attached || r.queued_pending)).length;
      toast(`Importação concluída: ${okCount} arquivo(s) processado(s)/armazenado(s).`, okCount > 0 ? 'success' : 'info');
      document.getElementById('uxml-results').innerHTML = res.results
        .map((r, idx) => {
          const labelName = r.fileName ? ` (${r.fileName})` : '';
          if (!r.ok) return `<div class="alert alert-danger">Arquivo ${idx + 1}${esc(labelName)}: ${esc(r.error)}</div>`;
          if (r.kind === 'pdf') {
            return r.attached
              ? `<div class="alert alert-success">PDF${esc(labelName)}: armazenado e vinculado à NF-e #${esc(r.nfe_number || r.access_key)}.</div>`
              : `<div class="alert alert-info">PDF${esc(labelName)}: armazenado (${esc(r.access_key)}) aguardando sincronização da NF-e.</div>`;
          }
          const statusTxt = ['divergencia', 'em_analise'].includes(r.status) ? 'Em Análise no Fiscal' : 'Pronta para Entrada';
          const compTxt = r.xml_comparison && r.xml_comparison.summary ? ` — ${r.xml_comparison.summary}` : '';
          if (r.duplicate) return `<div class="alert alert-info">NF #${esc(r.nfe_number || r.access_key)}: já cadastrada (${esc(statusTxt)}).</div>`;
          return `<div class="alert alert-success">NF #${esc(r.nfe_number || r.access_key)}: armazenada (${esc(statusTxt)})${esc(compTxt)}</div>`;
        })
        .join('');
    } catch (err) {
      toast(err.message, 'error');
    }
  });
}

// ==================== BUSINESS RULES VIEW ====================
async function renderRulesView() {
  setHeader(
    'Regras de Negócio por Empresa',
    'Parametrize as validações automáticas que encaminham notas divergentes para o Kanban Fiscal'
  );
  const { rules } = await api(`/api/rules?company_id=${encodeURIComponent(state.selectedCompanyId)}`);

  const main = document.getElementById('main-content');
  main.innerHTML = `
    <div class="grid-2">
      <div class="card">
        <div class="card-header"><h3>Nova Regra de Negócio</h3></div>
        <form id="rule-form" class="stack-md">
          <div class="field">
            <label>Empresa (CNPJ)</label>
            <select id="rule-company" required>
              ${state.companies.map((c) => `<option value="${c.id}">${esc(fmtCnpj(c.cnpj))} — ${esc(c.razao_social)}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label>Nome da Regra</label>
            <input id="rule-name" required placeholder="Ex.: CFOPs permitidos de entrada" />
          </div>
          <div class="field">
            <label>Tipo de Validação</label>
            <select id="rule-type">
              ${Object.entries(RULE_TYPE_LABELS).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}
            </select>
          </div>
          <div class="field" id="rule-param-wrap">
            <label id="rule-param-label">Códigos (separados por vírgula)</label>
            <input id="rule-param-val" placeholder="5102, 6102, 5405" />
          </div>
          <div class="field">
            <label>Aplicar Validação em</label>
            <select id="rule-applies-to">
              <option value="all" selected>Compras e Vendas (Ambas)</option>
              <option value="entrada">Somente Compras (Entradas)</option>
              <option value="saida">Somente Vendas (Saídas)</option>
            </select>
          </div>
          <div class="field">
            <label>Descrição / Orientação ao Fiscal</label>
            <input id="rule-desc" placeholder="Motivo ou instrução de tratamento" />
          </div>
          <button type="submit" class="btn btn-primary">Cadastrar Regra</button>
        </form>
      </div>

      <div class="card">
        <div class="card-header">
          <h3>Regras Cadastradas (${rules.length})</h3>
          <button id="rules-reval-all" type="button" class="btn btn-warning btn-sm">Revalidar Notas com Regras Atuais</button>
        </div>
        <div id="conn-edit-box" class="hidden" style="border:1px solid #3b82f6;background:#eff6ff;padding:12px;border-radius:8px">
        <form id="conn-edit-form" class="stack-sm">
          <input type="hidden" id="ce-id" />
          <div class="row-gap" style="justify-content:space-between">
            <strong>Editar Conector</strong>
            <button type="button" id="ce-cancel" class="btn btn-ghost btn-sm">Cancelar</button>
          </div>
          <div class="grid-3" style="gap:10px">
            <div class="field">
              <label>Nome do Agente</label>
              <input id="ce-name" required />
            </div>
            <div class="field">
              <label>Sistema / Banco ERP</label>
              <select id="ce-erp">
                <option value="ecocentauro_firebird">EcoCentauro (Firebird)</option>
                <option value="eptus_mysql">Eptus (MySQL)</option>
                <option value="xml_folder">Pasta XML Local</option>
                <option value="custom_sql">SQL Customizado</option>
              </select>
            </div>
            <div class="field">
              <label>Observações</label>
              <input id="ce-notes" />
            </div>
          </div>
          <button type="submit" class="btn btn-primary btn-sm">Salvar Alterações</button>
        </form>
      </div>

      <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Empresa</th>
                <th>Regra</th>
                <th>Configuração</th>
                <th>Status</th>
                <th>Ações</th>
              </tr>
            </thead>
            <tbody>
              ${rules
                .map(
                  (r) => `
                  <tr>
                    <td>${esc(r.company_name)}</td>
                    <td>
                      <strong>${esc(r.name)}</strong>
                      <div class="muted-sm">${esc(RULE_TYPE_LABELS[r.rule_type] || r.rule_type)} <span class="badge badge-neutral" style="font-size:10px">${r.applies_to === 'entrada' ? 'Compras' : r.applies_to === 'saida' ? 'Vendas' : 'Ambas'}</span></div>
                    </td>
                    <td class="mono">${esc(JSON.stringify(r.config))}</td>
                    <td>
                      <span class="badge ${r.active ? 'badge-pronta_entrada' : 'badge-neutral'}">${r.active ? 'Ativa' : 'Inativa'}</span>
                    </td>
                    <td>
                      <div class="row-gap">
                        <button class="btn btn-outline btn-sm" data-toggle-rule="${r.id}" data-active="${r.active}">${r.active ? 'Desativar' : 'Ativar'}</button>
                        <button class="btn btn-danger btn-sm" data-del-rule="${r.id}">Excluir</button>
                      </div>
                    </td>
                  </tr>
                `
                )
                .join('')}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  `;

  const typeSel = document.getElementById('rule-type');
  const paramLbl = document.getElementById('rule-param-label');
  const paramInp = document.getElementById('rule-param-val');

  const syncParamUi = () => {
    const t = typeSel.value;
    if (t === 'max_invoice_value') {
      paramLbl.textContent = 'Valor Máximo (R$)';
      paramInp.placeholder = '30000';
      paramInp.disabled = false;
    } else if (t === 'max_item_discount_pct') {
      paramLbl.textContent = 'Percentual Máximo de Desconto (%)';
      paramInp.placeholder = '20';
      paramInp.disabled = false;
    } else if (t === 'tax_consistency') {
      paramLbl.textContent = 'Tolerância de Centavos (R$)';
      paramInp.placeholder = '0.50';
      paramInp.disabled = false;
    } else if (t === 'require_gtin') {
      paramLbl.textContent = 'Validação de Dígito GTIN (automática)';
      paramInp.value = 'true';
      paramInp.disabled = true;
    } else if (t === 'supplier_whitelist' || t === 'supplier_blacklist') {
      paramLbl.textContent = 'CNPJs (separados por vírgula)';
      paramInp.placeholder = '11222333000181, 22333444000195';
      paramInp.disabled = false;
    } else if (t === 'uf_allowed') {
      paramLbl.textContent = 'UFs Permitidas (ex.: SP, MG, PR)';
      paramInp.placeholder = 'SP, MG, RJ';
      paramInp.disabled = false;
    } else if (t === 'ibs_cbs_consistency') {
      paramLbl.textContent = 'Tolerância de Centavos IBS/CBS (R$)';
      paramInp.placeholder = '0.50';
      paramInp.disabled = false;
    } else if (t === 'st_audit') {
      paramLbl.textContent = 'NCMs sujeitos a ST (ou vazio para usar Matriz da Empresa)';
      paramInp.placeholder = '22021000, 24022000';
      paramInp.disabled = false;
    } else if (t === 'classtrib_required') {
      paramLbl.textContent = 'cClassTrib permitidos (ou vazio para exigir preenchimento)';
      paramInp.placeholder = '000001, 000002';
      paramInp.disabled = false;
    } else {
      paramLbl.textContent = 'Códigos (apenas números, separados por vírgula)';
      paramInp.placeholder = '5102, 6102, 5405';
      paramInp.disabled = false;
    }
  };
  typeSel.addEventListener('change', syncParamUi);
  syncParamUi();

  const applyRuleCodeMask = () => {
    const t = typeSel.value;
    if (['cfop_allowed', 'ncm_blocked', 'ncm_allowed', 'cst_csosn_allowed', 'supplier_whitelist', 'supplier_blacklist'].includes(t)) {
      const cleaned = paramInp.value.replace(/[^\d,\s;]/g, '');
      if (paramInp.value !== cleaned) paramInp.value = cleaned;
    }
  };
  paramInp.addEventListener('input', applyRuleCodeMask);
  paramInp.addEventListener('paste', () => setTimeout(applyRuleCodeMask, 0));

  document.getElementById('rule-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const t = typeSel.value;
    const raw = paramInp.value.trim();
    let cfg = {};
    if (t === 'max_invoice_value') cfg = { max_value: Number(raw || 30000) };
    else if (t === 'max_item_discount_pct') cfg = { max_pct: Number(raw || 20) };
    else if (t === 'tax_consistency' || t === 'ibs_cbs_consistency') cfg = { tolerance: Number(raw || 0.5) };
    else if (t === 'st_audit') cfg = { ncms: raw ? raw.split(/[\s,;]+/).filter(Boolean) : [], check_purchase: true, check_sale: true };
    else if (t === 'require_gtin') cfg = { validate_check_digit: true };
    else if (t === 'supplier_whitelist' || t === 'supplier_blacklist') {
      cfg = { cnpjs: raw.split(/[\s,;]+/).filter(Boolean) };
    } else if (t === 'uf_allowed') {
      cfg = { ufs: raw.split(/[\s,;]+/).map((s) => s.toUpperCase()).filter(Boolean) };
    } else {
      cfg = { codes: raw.split(/[\s,;]+/).filter(Boolean) };
    }

    try {
      await api('/api/rules', {
        method: 'POST',
        body: JSON.stringify({
          company_id: Number(document.getElementById('rule-company').value),
          name: document.getElementById('rule-name').value,
          rule_type: t,
          applies_to: document.getElementById('rule-applies-to').value,
          config: cfg,
          description: document.getElementById('rule-desc').value,
        }),
      });
      toast('Regra de negócio cadastrada!', 'success');
      await renderRulesView();
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  main.querySelectorAll('[data-toggle-rule]').forEach((b) => {
    b.addEventListener('click', async () => {
      try {
        await api(`/api/rules/${b.dataset.toggleRule}`, {
          method: 'PUT',
          body: JSON.stringify({ active: b.dataset.active !== 'true' }),
        });
        await renderRulesView();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  });

  main.querySelectorAll('[data-del-rule]').forEach((b) => {
    b.addEventListener('click', async () => {
      if (!window.confirm('Excluir esta regra de negócio?')) return;
      try {
        await api(`/api/rules/${b.dataset.delRule}`, { method: 'DELETE' });
        toast('Regra removida.', 'success');
        await renderRulesView();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  });

  const rulesRevalBtn = document.getElementById('rules-reval-all');
  if (rulesRevalBtn) {
    rulesRevalBtn.addEventListener('click', async () => {
      try {
        const res = await api('/api/invoices/revalidate-all', {
          method: 'POST',
          body: JSON.stringify({ company_id: state.selectedCompanyId, include_entered: false }),
        });
        toast(`${res.updated_count} nota(s) revalidadas! Divergentes retornaram ao Kanban.`, 'success');
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  }
}

// ==================== COMPANIES, SEFAZ SYNC & XML IMPORT ====================
async function renderCompaniesView() {
  setHeader(
    'Empresas (CNPJs), Certificado A1 e Captura SEFAZ',
    'Cadastre empresas, configure Certificado A1, sincronize NFeDistribuicaoDFe, importe XMLs ou simule notas'
  );
  const [{ companies }, dash] = await Promise.all([
    api('/api/companies'),
    api(`/api/dashboard?company_id=${encodeURIComponent(state.selectedCompanyId)}`),
  ]);
  const syncLogs = dash.syncLogs || [];
  state.companies = companies;
  renderCompanySelector();

  const main = document.getElementById('main-content');
  main.innerHTML = `
    <div class="grid-2">
      <div class="card">
        <div class="card-header"><h3>Cadastrar Nova Empresa (CNPJ)</h3></div>
        <form id="company-form" class="stack-md">
          <div class="grid-2" style="gap:10px">
            <div class="field">
              <label>CNPJ (14 dígitos)</label>
              <input id="comp-cnpj" required placeholder="00.000.000/0001-91" />
            </div>
            <div class="field">
              <label>UF</label>
              <input id="comp-uf" maxlength="2" value="SP" required />
            </div>
          </div>
          <div class="field">
            <label>Razão Social</label>
            <input id="comp-razao" required placeholder="Empresa Modelo Ltda" />
          </div>
          <div class="grid-2" style="gap:10px">
            <div class="field">
              <label>Inscrição Estadual</label>
              <input id="comp-ie" placeholder="110042490114" />
            </div>
            <div class="field">
              <label>Ambiente SEFAZ</label>
              <select id="comp-env">
                <option value="producao" selected>Produção</option>
                <option value="homologacao">Homologação</option>
              </select>
            </div>
          </div>
          <div class="grid-2" style="gap:10px">
            <div class="field">
              <label>Regime Tributário</label>
              <select id="comp-tax-regime">
                <option value="lucro_real" selected>Lucro Real</option>
                <option value="lucro_presumido">Lucro Presumido</option>
                <option value="simples_nacional">Simples Nacional</option>
                <option value="mei">MEI</option>
              </select>
            </div>
            <div class="field">
              <label>CNAE Principal</label>
              <input id="comp-cnae" placeholder="4711-3/02" />
            </div>
          </div>
          <div class="grid-2" style="gap:10px">
            <div class="field">
              <label>Papel na ST (Subst. Tributária)</label>
              <select id="comp-st-regime">
                <option value="padrao" selected>Padrão (Analisar por NCM)</option>
                <option value="substituto">Contribuinte Substituto</option>
                <option value="substituido">Contribuinte Substituído</option>
                <option value="nao_aplicavel">Não Aplicável</option>
              </select>
            </div>
            <div class="field">
              <label>Regime IBS / CBS</label>
              <select id="comp-ibs-cbs">
                <option value="transicao" selected>Transição (Reforma Tributária)</option>
                <option value="padrao">Alíquota Padrão</option>
                <option value="diferenciado">Alíquota Diferenciada / Reduzida</option>
                <option value="isento">Isento / Imune</option>
              </select>
            </div>
          </div>
          <div class="row-gap" style="flex-wrap:wrap;gap:12px">
            <label class="checkbox-item"><input id="comp-cred-icms" type="checkbox" checked /> Crédito ICMS</label>
            <label class="checkbox-item"><input id="comp-cred-pis" type="checkbox" checked /> Crédito PIS/COFINS</label>
            <label class="checkbox-item"><input id="comp-cred-ibscbs" type="checkbox" checked /> Crédito IBS/CBS</label>
          </div>
          <div class="field">
            <label>Webhook ERP (opcional — notificado na entrada)</label>
            <input id="comp-webhook" placeholder="https://erp.empresa.com.br/webhook/fiscototal" />
          </div>
          <button type="submit" class="btn btn-primary">Cadastrar Empresa</button>
        </form>
      </div>

      <div class="card">
        <div class="card-header"><h3>Importar XML e PDF de NF-e (Compras e Vendas)</h3></div>
        <form id="xml-import-form" class="stack-md">
          <div class="field">
            <label>Empresa (CNPJ)</label>
            <select id="xml-company">
              ${companies.map((c) => `<option value="${c.id}">${esc(fmtCnpj(c.cnpj))} — ${esc(c.razao_social)}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label>Selecione arquivos .xml e/ou .pdf (DANFE gerado pelo EcoCentauro ou fornecedor)</label>
            <input id="xml-files" type="file" accept=".xml,.pdf" multiple />
          </div>
          <label class="checkbox-item">
            <input id="xml-ignore-dest" type="checkbox" />
            Permitir importar mesmo se CNPJ do XML for diferente (testes)
          </label>
          <button type="submit" class="btn btn-success">Importar, Armazenar e Conferir</button>
          <div id="xml-import-results" class="stack-sm"></div>
        </form>
      </div>
    </div>

    <div class="card">
      <div class="card-header"><h3>Empresas Gerenciadas (${companies.length})</h3></div>
      <div id="conn-edit-box" class="hidden" style="border:1px solid #3b82f6;background:#eff6ff;padding:12px;border-radius:8px">
        <form id="conn-edit-form" class="stack-sm">
          <input type="hidden" id="ce-id" />
          <div class="row-gap" style="justify-content:space-between">
            <strong>Editar Conector</strong>
            <button type="button" id="ce-cancel" class="btn btn-ghost btn-sm">Cancelar</button>
          </div>
          <div class="grid-3" style="gap:10px">
            <div class="field">
              <label>Nome do Agente</label>
              <input id="ce-name" required />
            </div>
            <div class="field">
              <label>Sistema / Banco ERP</label>
              <select id="ce-erp">
                <option value="ecocentauro_firebird">EcoCentauro (Firebird)</option>
                <option value="eptus_mysql">Eptus (MySQL)</option>
                <option value="xml_folder">Pasta XML Local</option>
                <option value="custom_sql">SQL Customizado</option>
              </select>
            </div>
            <div class="field">
              <label>Observações</label>
              <input id="ce-notes" />
            </div>
          </div>
          <button type="submit" class="btn btn-primary btn-sm">Salvar Alterações</button>
        </form>
      </div>

      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>CNPJ / Razão Social</th>
              <th>UF / Ambiente</th>
              <th>Certificado A1</th>
              <th>Agentes Locais (ERP)</th>
              <th>Último NSU / Sync</th>
              <th>Operações de Captura</th>
            </tr>
          </thead>
          <tbody>
            ${companies
              .map(
                (c) => `
                <tr>
                  <td>
                    <strong>${esc(c.razao_social)}</strong>
                    <div class="mono muted-sm">${esc(fmtCnpj(c.cnpj))} | IE: ${esc(c.ie || '-')} ${c.cnae_principal ? `| CNAE: ${esc(c.cnae_principal)}` : ''}</div>
                    <div class="muted-sm">Regime: <strong>${esc(c.tax_regime || 'lucro_real')}</strong> | ST: ${esc(c.st_regime || 'padrao')} | IBS/CBS: ${esc(c.ibs_cbs_regime || 'transicao')}</div>
                  </td>
                  <td>${esc(c.uf)} / <span class="badge badge-neutral">${esc(c.sefaz_env)}</span></td>
                  <td>
                    ${
                      c.has_certificate
                        ? `<span class="badge badge-pronta_entrada">A1 Configurado</span>
                           ${c.cert_valid_until ? `<div class="muted-sm">Validade: ${new Date(c.cert_valid_until).toLocaleDateString('pt-BR')}</div>` : ''}`
                        : `<span class="badge badge-divergencia">Sem Certificado A1</span>`
                    }
                    <div style="margin-top:4px">
                      <button class="btn btn-outline btn-sm" data-upload-cert="${c.id}" data-cname="${esc(c.razao_social)}">Configurar A1 (.pfx)</button>
                    </div>
                  </td>
                  <td>
                    ${
                      (c.connectors_total || 0) === 0
                        ? '<span class="badge badge-neutral">Sem Agente</span>'
                        : c.connectors_online > 0
                          ? `<span class="badge badge-pronta_entrada">${c.connectors_online}/${c.connectors_total} Online</span>`
                          : `<span class="badge badge-divergencia">0/${c.connectors_total} Offline</span>`
                    }
                    <div style="margin-top:4px">
                      <button class="btn btn-outline btn-sm" data-connectors="${c.id}">Conectores / Logs</button>
                    </div>
                  </td>
                  <td>
                    <div class="mono">NSU: ${esc(c.last_nsu)} / ${esc(c.max_nsu || c.last_nsu)}</div>
                    <div class="muted-sm">${c.last_sync_at ? fmtDate(c.last_sync_at) : 'Nunca sincronizada'}</div>
                  </td>
                  <td>
                    <div class="row-gap">
                      <button class="btn btn-primary btn-sm" data-sync-sefaz="${c.id}">Buscar na SEFAZ</button>
                      <button class="btn btn-outline btn-sm" data-sync-key="${c.id}" data-cname="${esc(c.razao_social)}">Buscar por Chave</button>
                      <button class="btn btn-warning btn-sm" data-ncm-catalog="${c.id}">Matriz NCM/ClassTrib/ST</button>
                      <button class="btn btn-outline btn-sm" data-edit-company="${c.id}">Editar</button>
                      <button class="btn btn-outline btn-sm" style="color:#b91c1c;border-color:#fca5a5" data-cleanup-cnpj="${c.id}" data-cname="${esc(c.razao_social)}" title="Remove notas importadas por engano cujo Emitente e Destinatário são de outro CNPJ">Limpar Outro CNPJ</button>
                    </div>
                  </td>
                </tr>
              `
              )
              .join('')}
          </tbody>
        </table>
      </div>
    </div>

    <div class="card">
      <div class="card-header"><h3>Últimas Sincronizações SEFAZ</h3></div>
      <div id="conn-edit-box" class="hidden" style="border:1px solid #3b82f6;background:#eff6ff;padding:12px;border-radius:8px">
        <form id="conn-edit-form" class="stack-sm">
          <input type="hidden" id="ce-id" />
          <div class="row-gap" style="justify-content:space-between">
            <strong>Editar Conector</strong>
            <button type="button" id="ce-cancel" class="btn btn-ghost btn-sm">Cancelar</button>
          </div>
          <div class="grid-3" style="gap:10px">
            <div class="field">
              <label>Nome do Agente</label>
              <input id="ce-name" required />
            </div>
            <div class="field">
              <label>Sistema / Banco ERP</label>
              <select id="ce-erp">
                <option value="ecocentauro_firebird">EcoCentauro (Firebird)</option>
                <option value="eptus_mysql">Eptus (MySQL)</option>
                <option value="xml_folder">Pasta XML Local</option>
                <option value="custom_sql">SQL Customizado</option>
              </select>
            </div>
            <div class="field">
              <label>Observações</label>
              <input id="ce-notes" />
            </div>
          </div>
          <button type="submit" class="btn btn-primary btn-sm">Salvar Alterações</button>
        </form>
      </div>

      <div class="table-wrap">
        ${
          syncLogs.length === 0
            ? '<p class="muted-sm">Nenhuma sincronização registrada ainda.</p>'
            : `<table>
                <thead>
                  <tr><th>Data/Hora</th><th>Empresa</th><th>Status</th><th>NSU (Início → Fim)</th><th>Docs / NF-es</th><th>Retorno SEFAZ</th></tr>
                </thead>
                <tbody>
                  ${syncLogs
                    .map(
                      (l) => `
                      <tr>
                        <td>${fmtDate(l.created_at)}</td>
                        <td>${esc(l.company_name)}</td>
                        <td><span class="badge ${l.status === 'success' ? 'badge-pronta_entrada' : l.status === 'error' ? 'badge-danger' : 'badge-neutral'}">${esc(l.status)}</span></td>
                        <td class="mono">${esc(l.nsu_start || '-')} → ${esc(l.nsu_end || '-')}</td>
                        <td>${l.docs_found} / <strong>${l.invoices_imported}</strong></td>
                        <td>${esc(l.message)}</td>
                      </tr>
                    `
                    )
                    .join('')}
                </tbody>
              </table>`
        }
      </div>
    </div>
  `;

  document.getElementById('company-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/companies', {
        method: 'POST',
        body: JSON.stringify({
          cnpj: document.getElementById('comp-cnpj').value,
          uf: document.getElementById('comp-uf').value,
          razao_social: document.getElementById('comp-razao').value,
          ie: document.getElementById('comp-ie').value,
          sefaz_env: document.getElementById('comp-env').value,
          tax_regime: document.getElementById('comp-tax-regime').value,
          cnae_principal: document.getElementById('comp-cnae').value || null,
          st_regime: document.getElementById('comp-st-regime').value,
          ibs_cbs_regime: document.getElementById('comp-ibs-cbs').value,
          credit_icms_enabled: document.getElementById('comp-cred-icms').checked,
          credit_pis_cofins_enabled: document.getElementById('comp-cred-pis').checked,
          credit_ibs_cbs_enabled: document.getElementById('comp-cred-ibscbs').checked,
          erp_webhook_url: document.getElementById('comp-webhook').value || null,
        }),
      });
      toast('Empresa cadastrada e vinculada ao seu acesso!', 'success');
      await renderCompaniesView();
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  document.getElementById('xml-import-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const files = Array.from(document.getElementById('xml-files').files || []);
    if (files.length === 0) {
      toast('Selecione ao menos um arquivo XML ou PDF.', 'error');
      return;
    }
    try {
      const { xmls, pdfs } = await splitSelectedXmlAndPdfFiles(files);
      const res = await api('/api/invoices/import-xml', {
        method: 'POST',
        body: JSON.stringify({
          company_id: Number(document.getElementById('xml-company').value),
          xmls,
          pdfs,
          ignore_dest_mismatch: document.getElementById('xml-ignore-dest').checked,
        }),
      });
      const okCount = res.results.filter((r) => r.ok && (r.created || r.upgraded || r.attached || r.queued_pending)).length;
      const dupCount = res.results.filter((r) => r.ok && r.duplicate).length;
      const errCount = res.results.filter((r) => !r.ok).length;
      toast(`Importação: ${okCount} processado(s)/anexado(s), ${dupCount} já existente(s), ${errCount} erro(s).`, okCount > 0 ? 'success' : 'info');
      const box = document.getElementById('xml-import-results');
      if (box) {
        box.innerHTML = res.results
          .map((r, idx) => {
            const labelName = r.fileName ? ` (${r.fileName})` : '';
            if (!r.ok) {
              return `<div class="alert alert-danger">Arquivo ${idx + 1}${esc(labelName)}: ${esc(r.error)}</div>`;
            }
            if (r.kind === 'pdf') {
              return r.attached
                ? `<div class="alert alert-success">PDF${esc(labelName)}: armazenado na NF-e #${esc(r.nfe_number || r.access_key)}.</div>`
                : `<div class="alert alert-info">PDF${esc(labelName)}: guardado (${esc(r.access_key)}) aguardando NF-e.</div>`;
            }
            const compTxt = r.xml_comparison && r.xml_comparison.summary ? ` — ${r.xml_comparison.summary}` : '';
            if (r.duplicate) {
              return `<div class="alert alert-info">NF #${esc(r.nfe_number || r.access_key)}: já cadastrada (${esc(r.status)}).</div>`;
            }
            return `<div class="alert alert-success">NF #${esc(r.nfe_number || r.access_key)}: armazenada (${esc(r.status)})${esc(compTxt)}</div>`;
          })
          .join('');
      }
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  main.querySelectorAll('[data-sync-sefaz]').forEach((b) => {
    b.addEventListener('click', async () => {
      try {
        const res = await api(`/api/companies/${b.dataset.syncSefaz}/sync-sefaz`, { method: 'POST', body: '{}' });
        toast(res.message, res.ok ? 'success' : 'error');
        await renderCompaniesView();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  });

  main.querySelectorAll('[data-sync-key]').forEach((b) => {
    b.addEventListener('click', () => {
      const cid = b.dataset.syncKey;
      openModal(
        `Buscar NF-e por Chave na SEFAZ — ${b.dataset.cname}`,
        `
        <form id="sync-key-form" class="stack-md">
          <div class="alert alert-info">
            Útil para baixar uma NF-e específica dos últimos 90 dias (ex.: notas já lidas anteriormente pelo Qive no NSU antigo).
          </div>
          <div class="field">
            <label for="sk-key">Chave de Acesso (44 dígitos)</label>
            <input id="sk-key" class="mono" required placeholder="3526120046986000017955001000302078..." />
          </div>
          <button type="submit" class="btn btn-primary">Consultar na SEFAZ</button>
        </form>
      `
      );
      attachDigitsMask(document.getElementById('sk-key'), 44);
      document.getElementById('sync-key-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const res = await api(`/api/companies/${cid}/sync-by-key`, {
            method: 'POST',
            body: JSON.stringify({ access_key: document.getElementById('sk-key').value }),
          });
          toast(res.message, res.ok ? 'success' : 'error');
          closeModal();
          await renderCompaniesView();
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    });
  });

  main.querySelectorAll('[data-cleanup-cnpj]').forEach((b) => {
    b.addEventListener('click', async () => {
      const cid = Number(b.dataset.cleanupCnpj);
      const cname = b.dataset.cname || 'esta empresa';
      const ok = window.confirm(
        `Remover de "${cname}" apenas as notas em que nem o Emitente nem o Destinatário correspondem ao CNPJ dela?\n\nIsso limpa notas de outras empresas importadas por pasta/SQL compartilhado.`
      );
      if (!ok) return;
      try {
        const res = await api(`/api/companies/${cid}/cleanup-mismatched-invoices`, { method: 'POST', body: '{}' });
        toast(`${res.deleted_count} nota(s) de outro CNPJ removida(s) de ${cname}.`, res.deleted_count > 0 ? 'success' : 'info');
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  });

  main.querySelectorAll('[data-edit-company]').forEach((b) => {
    b.addEventListener('click', () => {
      const c = companies.find((x) => x.id === Number(b.dataset.editCompany));
      if (!c) return;
      openModal(
        `Editar Empresa — ${c.razao_social}`,
        `
        <form id="edit-comp-form" class="stack-md">
          <div class="field">
            <label>Razão Social</label>
            <input id="ec-razao" required value="${esc(c.razao_social)}" />
          </div>
          <div class="grid-2" style="gap:10px">
            <div class="field">
              <label>UF</label>
              <input id="ec-uf" maxlength="2" required value="${esc(c.uf)}" />
            </div>
            <div class="field">
              <label>Inscrição Estadual</label>
              <input id="ec-ie" value="${esc(c.ie || '')}" />
            </div>
          </div>
          <div class="field">
            <label>Ambiente SEFAZ</label>
            <select id="ec-env">
              <option value="homologacao" ${c.sefaz_env === 'homologacao' ? 'selected' : ''}>Homologação</option>
              <option value="producao" ${c.sefaz_env === 'producao' ? 'selected' : ''}>Produção</option>
            </select>
          </div>
          <div class="grid-2" style="gap:10px">
            <div class="field">
              <label>Regime Tributário</label>
              <select id="ec-tax-regime">
                <option value="lucro_real" ${(c.tax_regime || 'lucro_real') === 'lucro_real' ? 'selected' : ''}>Lucro Real</option>
                <option value="lucro_presumido" ${c.tax_regime === 'lucro_presumido' ? 'selected' : ''}>Lucro Presumido</option>
                <option value="simples_nacional" ${c.tax_regime === 'simples_nacional' ? 'selected' : ''}>Simples Nacional</option>
                <option value="mei" ${c.tax_regime === 'mei' ? 'selected' : ''}>MEI</option>
              </select>
            </div>
            <div class="field">
              <label>CNAE Principal</label>
              <input id="ec-cnae" value="${esc(c.cnae_principal || '')}" placeholder="4711-3/02" />
            </div>
          </div>
          <div class="grid-2" style="gap:10px">
            <div class="field">
              <label>Papel na ST</label>
              <select id="ec-st-regime">
                <option value="padrao" ${(c.st_regime || 'padrao') === 'padrao' ? 'selected' : ''}>Padrão (Por NCM)</option>
                <option value="substituto" ${c.st_regime === 'substituto' ? 'selected' : ''}>Contribuinte Substituto</option>
                <option value="substituido" ${c.st_regime === 'substituido' ? 'selected' : ''}>Contribuinte Substituído</option>
                <option value="nao_aplicavel" ${c.st_regime === 'nao_aplicavel' ? 'selected' : ''}>Não Aplicável</option>
              </select>
            </div>
            <div class="field">
              <label>Regime IBS / CBS</label>
              <select id="ec-ibs-cbs">
                <option value="transicao" ${(c.ibs_cbs_regime || 'transicao') === 'transicao' ? 'selected' : ''}>Transição</option>
                <option value="padrao" ${c.ibs_cbs_regime === 'padrao' ? 'selected' : ''}>Alíquota Padrão</option>
                <option value="diferenciado" ${c.ibs_cbs_regime === 'diferenciado' ? 'selected' : ''}>Diferenciado</option>
                <option value="isento" ${c.ibs_cbs_regime === 'isento' ? 'selected' : ''}>Isento</option>
              </select>
            </div>
          </div>
          <div class="row-gap" style="flex-wrap:wrap;gap:12px">
            <label class="checkbox-item"><input id="ec-cred-icms" type="checkbox" ${c.credit_icms_enabled !== false ? 'checked' : ''} /> Crédito ICMS</label>
            <label class="checkbox-item"><input id="ec-cred-pis" type="checkbox" ${c.credit_pis_cofins_enabled !== false ? 'checked' : ''} /> Crédito PIS/COFINS</label>
            <label class="checkbox-item"><input id="ec-cred-ibscbs" type="checkbox" ${c.credit_ibs_cbs_enabled !== false ? 'checked' : ''} /> Crédito IBS/CBS</label>
          </div>
          <div class="field">
            <label>Observações Fiscais da Empresa</label>
            <textarea id="ec-notes" rows="2" placeholder="Ex.: Empresa varejista com direito a crédito presumido / ST na entrada...">${esc(c.fiscal_profile_notes || '')}</textarea>
          </div>
          <div class="field">
            <label>Webhook ERP (opcional)</label>
            <input id="ec-webhook" value="${esc(c.erp_webhook_url || '')}" placeholder="https://erp.empresa.com.br/webhook/fiscototal" />
          </div>
          <button type="submit" class="btn btn-primary">Salvar Alterações</button>
        </form>
      `
      );
      document.getElementById('edit-comp-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          await api(`/api/companies/${c.id}`, {
            method: 'PUT',
            body: JSON.stringify({
              razao_social: document.getElementById('ec-razao').value,
              uf: document.getElementById('ec-uf').value,
              ie: document.getElementById('ec-ie').value,
              sefaz_env: document.getElementById('ec-env').value,
              tax_regime: document.getElementById('ec-tax-regime').value,
              cnae_principal: document.getElementById('ec-cnae').value || null,
              st_regime: document.getElementById('ec-st-regime').value,
              ibs_cbs_regime: document.getElementById('ec-ibs-cbs').value,
              credit_icms_enabled: document.getElementById('ec-cred-icms').checked,
              credit_pis_cofins_enabled: document.getElementById('ec-cred-pis').checked,
              credit_ibs_cbs_enabled: document.getElementById('ec-cred-ibscbs').checked,
              fiscal_profile_notes: document.getElementById('ec-notes').value || null,
              erp_webhook_url: document.getElementById('ec-webhook').value || null,
            }),
          });
          toast('Empresa atualizada!', 'success');
          closeModal();
          await renderCompaniesView();
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    });
  });

  main.querySelectorAll('[data-ncm-catalog]').forEach((b) => {
    b.addEventListener('click', () => {
      const c = companies.find((x) => x.id === Number(b.dataset.ncmCatalog));
      if (c) openNcmCatalogModal(c);
    });
  });

  main.querySelectorAll('[data-connectors]').forEach((b) => {
    b.addEventListener('click', () => {
      const c = companies.find((x) => x.id === Number(b.dataset.connectors));
      if (c) openConnectorsModal(c);
    });
  });

  main.querySelectorAll('[data-upload-cert]').forEach((b) => {
    b.addEventListener('click', () => {
      const cid = b.dataset.uploadCert;
      openModal(
        `Configurar Certificado A1 — ${b.dataset.cname}`,
        `
        <form id="cert-form" class="stack-md">
          <div class="field">
            <label>Arquivo Certificado A1 (.pfx / .p12)</label>
            <input id="cert-file" type="file" accept=".pfx,.p12" required />
          </div>
          <div class="field">
            <label>Senha do Certificado</label>
            <input id="cert-pass" type="password" required />
          </div>
          <div class="field">
            <label>Titular / Observação (opcional)</label>
            <input id="cert-subj" placeholder="CN=Empresa Ltda:12345678000195" />
          </div>
          <button type="submit" class="btn btn-primary">Salvar Certificado Criptografado</button>
        </form>
      `
      );
      document.getElementById('cert-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const file = document.getElementById('cert-file').files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = async () => {
          try {
            await api(`/api/companies/${cid}/certificate`, {
              method: 'POST',
              body: JSON.stringify({
                pfx_base64: reader.result,
                password: document.getElementById('cert-pass').value,
                cert_subject: document.getElementById('cert-subj').value,
              }),
            });
            toast('Certificado A1 salvo com segurança!', 'success');
            closeModal();
            await renderCompaniesView();
          } catch (err) {
            toast(err.message, 'error');
          }
        };
        reader.readAsDataURL(file);
      });
    });
  });
}

async function openNcmCatalogModal(company) {
  const res = await api(`/api/companies/${company.id}/ncm-catalog`);
  const items = res.items || [];

  openModal(
    `Matriz Fiscal NCM / ClassTrib / ST — ${company.razao_social}`,
    `
    <div class="stack-md">
      <div class="alert alert-info">
        Cadastre os NCMs parametrizados desta empresa para auditoria automática de <strong>ST na Compra</strong>, <strong>ST na Venda</strong>, <strong>cClassTrib</strong> e alíquotas de <strong>IBS / CBS</strong>.
      </div>
      <form id="ncm-cat-form" class="stack-sm" style="border:1px solid var(--border);padding:12px;border-radius:8px">
        <div class="grid-3" style="gap:10px">
          <div class="field">
            <label>NCM (ou prefixo)</label>
            <input id="cat-ncm" required placeholder="22021000" maxlength="10" />
          </div>
          <div class="field">
            <label>CEST</label>
            <input id="cat-cest" placeholder="0300700" maxlength="10" />
          </div>
          <div class="field">
            <label>cClassTrib (IBS/CBS)</label>
            <input id="cat-classtrib" placeholder="000001" maxlength="20" />
          </div>
        </div>
        <div class="field">
          <label>Descrição / Produto</label>
          <input id="cat-desc" placeholder="Ex.: Bebidas sujeitas a ST / Mercadoria revenda" />
        </div>
        <div class="grid-4" style="gap:10px">
          <div class="field">
            <label>CST/CSOSN Compra</label>
            <input id="cat-cst-in" placeholder="010 ou 060" maxlength="6" />
          </div>
          <div class="field">
            <label>CST/CSOSN Venda</label>
            <input id="cat-cst-out" placeholder="060 ou 500" maxlength="6" />
          </div>
          <div class="field">
            <label>Alíq. IBS (%)</label>
            <input id="cat-ibs" type="number" step="0.01" value="0" />
          </div>
          <div class="field">
            <label>Alíq. CBS (%)</label>
            <input id="cat-cbs" type="number" step="0.01" value="0" />
          </div>
        </div>
        <div class="row-gap" style="flex-wrap:wrap;gap:14px">
          <label class="checkbox-item"><input id="cat-st-in" type="checkbox" /> Compra com direito/exigência de ST</label>
          <label class="checkbox-item"><input id="cat-st-out" type="checkbox" /> Venda sujeita a ST</label>
        </div>
        <button type="submit" class="btn btn-primary btn-sm">Salvar NCM na Matriz</button>
      </form>

      <div id="conn-edit-box" class="hidden" style="border:1px solid #3b82f6;background:#eff6ff;padding:12px;border-radius:8px">
        <form id="conn-edit-form" class="stack-sm">
          <input type="hidden" id="ce-id" />
          <div class="row-gap" style="justify-content:space-between">
            <strong>Editar Conector</strong>
            <button type="button" id="ce-cancel" class="btn btn-ghost btn-sm">Cancelar</button>
          </div>
          <div class="grid-3" style="gap:10px">
            <div class="field">
              <label>Nome do Agente</label>
              <input id="ce-name" required />
            </div>
            <div class="field">
              <label>Sistema / Banco ERP</label>
              <select id="ce-erp">
                <option value="ecocentauro_firebird">EcoCentauro (Firebird)</option>
                <option value="eptus_mysql">Eptus (MySQL)</option>
                <option value="xml_folder">Pasta XML Local</option>
                <option value="custom_sql">SQL Customizado</option>
              </select>
            </div>
            <div class="field">
              <label>Observações</label>
              <input id="ce-notes" />
            </div>
          </div>
          <button type="submit" class="btn btn-primary btn-sm">Salvar Alterações</button>
        </form>
      </div>

      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>NCM / CEST</th>
              <th>cClassTrib</th>
              <th>ST Compra</th>
              <th>ST Venda</th>
              <th>IBS / CBS %</th>
              <th>Ação</th>
            </tr>
          </thead>
          <tbody>
            ${
              items.length === 0
                ? '<tr><td colspan="6" class="muted-sm">Nenhum NCM cadastrado na matriz desta empresa.</td></tr>'
                : items
                    .map(
                      (it) => `
                  <tr>
                    <td>
                      <strong class="mono">${esc(it.ncm)}</strong>
                      ${it.cest ? `<span class="muted-sm mono">CEST ${esc(it.cest)}</span>` : ''}
                      <div class="muted-sm">${esc(it.description || '')}</div>
                    </td>
                    <td class="mono">${esc(it.c_class_trib || '-')}</td>
                    <td>${it.st_purchase_expected ? '<span class="badge badge-pronta_entrada">Exige ST</span>' : '<span class="muted-sm">Não</span>'} ${it.expected_cst_csosn_purchase ? `<div class="mono muted-sm">CST ${esc(it.expected_cst_csosn_purchase)}</div>` : ''}</td>
                    <td>${it.st_sale_expected ? '<span class="badge badge-em_analise">Exige ST</span>' : '<span class="muted-sm">Não</span>'} ${it.expected_cst_csosn_sale ? `<div class="mono muted-sm">CST ${esc(it.expected_cst_csosn_sale)}</div>` : ''}</td>
                    <td class="mono">${Number(it.ibs_rate || 0).toFixed(2)}% / ${Number(it.cbs_rate || 0).toFixed(2)}%</td>
                    <td><button class="btn btn-danger btn-sm" data-del-ncm="${it.id}">Remover</button></td>
                  </tr>
                `
                    )
                    .join('')
            }
          </tbody>
        </table>
      </div>
    </div>
  `,
    true
  );

  attachDigitsMask(document.getElementById('cat-ncm'), 8);
  attachDigitsMask(document.getElementById('cat-cest'), 7);

  document.getElementById('ncm-cat-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api(`/api/companies/${company.id}/ncm-catalog`, {
        method: 'POST',
        body: JSON.stringify({
          ncm: document.getElementById('cat-ncm').value,
          cest: document.getElementById('cat-cest').value,
          c_class_trib: document.getElementById('cat-classtrib').value,
          description: document.getElementById('cat-desc').value,
          expected_cst_csosn_purchase: document.getElementById('cat-cst-in').value,
          expected_cst_csosn_sale: document.getElementById('cat-cst-out').value,
          ibs_rate: Number(document.getElementById('cat-ibs').value || 0),
          cbs_rate: Number(document.getElementById('cat-cbs').value || 0),
          st_purchase_expected: document.getElementById('cat-st-in').checked,
          st_sale_expected: document.getElementById('cat-st-out').checked,
        }),
      });
      toast('NCM salvo na matriz fiscal!', 'success');
      await openNcmCatalogModal(company);
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  document.querySelectorAll('[data-del-ncm]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await api(`/api/companies/${company.id}/ncm-catalog/${btn.dataset.delNcm}`, { method: 'DELETE' });
        toast('Item removido da matriz.', 'info');
        await openNcmCatalogModal(company);
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  });
}

async function copyTextToClipboard(text, label = 'Conteúdo') {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    toast(`${label} copiado para a área de transferência!`, 'success');
  } catch {
    toast('Não foi possível copiar automaticamente. Selecione e copie manualmente.', 'error');
  }
}

async function openConnectorsModal(company, revealedToken = null, revealedErpType = 'ecocentauro_firebird') {
  const data = await api(`/api/companies/${company.id}/connectors`);
  const connectors = data.connectors || [];
  const logs = data.logs || [];

  const statusBadge = (s) => {
    if (s === 'online') return '<span class="badge badge-pronta_entrada">Online</span>';
    if (s === 'offline') return '<span class="badge badge-divergencia">Offline</span>';
    if (s === 'aguardando') return '<span class="badge badge-em_analise">Aguardando 1ª Conexão</span>';
    return '<span class="badge badge-neutral">Inativo</span>';
  };

  const erpLabels = {
    ecocentauro_firebird: 'EcoCentauro (Firebird)',
    eptus_mysql: 'Eptus (MySQL)',
    xml_folder: 'Pasta XML Local',
    custom_sql: 'SQL Customizado',
  };

  const psInstallCmd = `Stop-Process -Name "fiscototal-agent" -Force -ErrorAction SilentlyContinue; $dir="C:\\FiscoTotal-Agent"; New-Item -ItemType Directory -Force -Path $dir | Out-Null; $exe="$dir\\fiscototal-agent.exe"; Invoke-WebRequest -Uri "https://github.com/SamuelNoia/fiscototal/releases/download/agent-latest/fiscototal-agent.exe" -OutFile $exe; & $exe --install-service; $ws=New-Object -ComObject WScript.Shell; $lnk=$ws.CreateShortcut(([Environment]::GetFolderPath('Desktop'))+"\\FiscoTotal Agent.lnk"); $lnk.TargetPath=$exe; $lnk.WorkingDirectory=$dir; $lnk.WindowStyle=7; $lnk.Save(); Start-Process -FilePath $exe -WindowStyle Hidden`;
  const psUpdateCmd = `Stop-Process -Name "fiscototal-agent" -Force -ErrorAction SilentlyContinue; $dir="C:\\FiscoTotal-Agent"; New-Item -ItemType Directory -Force -Path $dir | Out-Null; $exe="$dir\\fiscototal-agent.exe"; Invoke-WebRequest -Uri "https://github.com/SamuelNoia/fiscototal/releases/download/agent-latest/fiscototal-agent.exe" -OutFile $exe; & $exe --install-service; Start-Process -FilePath $exe -ArgumentList "--bg-daemon" -WindowStyle Hidden; Write-Host "FiscoTotal Agent atualizado com sucesso preservando Token e fila SQLite!" -ForegroundColor Green`;
  const latestVer = data.latest_agent_version || '1.1.0';

  openModal(
    `Conectores / Agentes Locais — ${company.razao_social}`,
    `
    <div class="stack-md">
      <div class="alert alert-info row-gap" style="justify-content:space-between;flex-wrap:wrap;gap:8px">
        <span>Conecte o ERP via <strong>HTTPS de saída</strong> (sem abrir portas e sem VPN). Versão atual do Agente: <strong>v${esc(latestVer)}</strong> (auto-update ativo a partir da v1.1.0). Produtos sincronizados: <strong>${data.erp_products_count || 0}</strong>.</span>
        <div class="row-gap">
          <button type="button" id="btn-copy-ps-always" class="btn btn-success btn-sm">Copiar Instalador PowerShell (.exe)</button>
          <button type="button" id="btn-copy-ps-update" class="btn btn-outline btn-sm" title="Atualiza o .exe mantendo Token e configurações intactos (útil para migrar da v1.0.0 para v1.1.0)">Copiar Atualizador PowerShell</button>
        </div>
      </div>

      ${
        revealedToken
          ? `<div class="alert alert-success stack-sm">
              <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;gap:8px">
                <strong>Token do Agente Gerado (copie agora, não será exibido novamente):</strong>
                <button type="button" id="btn-copy-token" class="btn btn-primary btn-sm">Copiar Token</button>
              </div>
              <div class="mono" style="padding:8px;background:#fff;border:1px solid #cbd5e1;border-radius:6px;word-break:break-all">${esc(revealedToken)}</div>

              <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;gap:8px;margin-top:6px">
                <strong>Instalação Automática no Windows (PowerShell como Administrador):</strong>
                <button type="button" id="btn-copy-ps" class="btn btn-success btn-sm">Copiar Código PowerShell</button>
              </div>
              <pre class="mono" style="margin:0;padding:8px;background:#0f172a;color:#e2e8f0;border-radius:6px;font-size:11px;white-space:pre-wrap;word-break:break-all;max-height:110px;overflow:auto">${esc(psInstallCmd)}</pre>
            </div>`
          : ''
      }

      <form id="conn-create-form" class="stack-sm" style="border:1px solid var(--border);padding:12px;border-radius:8px">
        <div class="grid-3" style="gap:10px">
          <div class="field">
            <label>Nome do Agente</label>
            <input id="conn-name" required placeholder="Ex.: Servidor Principal / Caixa Backup" />
          </div>
          <div class="field">
            <label>Sistema / Banco ERP</label>
            <select id="conn-erp">
              <option value="ecocentauro_firebird">EcoCentauro (Firebird)</option>
              <option value="eptus_mysql">Eptus (MySQL)</option>
              <option value="xml_folder">Pasta XML Local</option>
              <option value="custom_sql">SQL Customizado</option>
            </select>
          </div>
          <div class="field">
            <label>Observações</label>
            <input id="conn-notes" placeholder="Ex.: Caminho .fdb ou IP interno" />
          </div>
        </div>
        <button type="submit" class="btn btn-primary btn-sm">Adicionar Agente / Gerar Token</button>
      </form>

      <div id="conn-edit-box" class="hidden" style="border:1px solid #3b82f6;background:#eff6ff;padding:12px;border-radius:8px">
        <form id="conn-edit-form" class="stack-sm">
          <input type="hidden" id="ce-id" />
          <div class="row-gap" style="justify-content:space-between">
            <strong>Editar Conector</strong>
            <button type="button" id="ce-cancel" class="btn btn-ghost btn-sm">Cancelar</button>
          </div>
          <div class="grid-3" style="gap:10px">
            <div class="field">
              <label>Nome do Agente</label>
              <input id="ce-name" required />
            </div>
            <div class="field">
              <label>Sistema / Banco ERP</label>
              <select id="ce-erp">
                <option value="ecocentauro_firebird">EcoCentauro (Firebird)</option>
                <option value="eptus_mysql">Eptus (MySQL)</option>
                <option value="xml_folder">Pasta XML Local</option>
                <option value="custom_sql">SQL Customizado</option>
              </select>
            </div>
            <div class="field">
              <label>Observações</label>
              <input id="ce-notes" />
            </div>
          </div>
          <button type="submit" class="btn btn-primary btn-sm">Salvar Alterações</button>
        </form>
      </div>

      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Agente / ERP</th>
              <th>Status</th>
              <th>Host / Fila SQLite</th>
              <th>Último Heartbeat / Sync</th>
              <th>Ações</th>
            </tr>
          </thead>
          <tbody>
            ${
              connectors.length === 0
                ? '<tr><td colspan="5" class="muted-sm">Nenhum agente cadastrado para esta empresa.</td></tr>'
                : connectors
                    .map(
                      (c) => `
                  <tr>
                    <td>
                      <strong>${esc(c.name)}</strong>
                      <div class="muted-sm">${esc(erpLabels[c.erp_type] || c.erp_type)} | <span class="mono">${esc(c.token_prefix)}</span></div>
                    </td>
                    <td>
                      ${statusBadge(c.status)}
                      <div class="muted-sm" style="margin-top:4px">
                        Versão: <strong>${c.agent_version ? `v${esc(c.agent_version)}` : '-'}</strong>
                        ${c.update_available ? `<span class="badge badge-em_analise" style="font-size:10px">Nova v${esc(c.latest_agent_version || latestVer)}</span>` : ''}
                      </div>
                    </td>
                    <td>
                      <div class="mono muted-sm">${esc(c.hostname || '-')} ${c.local_ip ? `(${esc(c.local_ip)})` : ''}</div>
                      <div class="muted-sm">Fila offline: <strong>${c.queue_pending || 0}</strong></div>
                    </td>
                    <td>
                      <div class="muted-sm">HB: ${c.last_heartbeat_at ? fmtDate(c.last_heartbeat_at) : '-'}</div>
                      <div class="muted-sm">Sync: ${c.last_sync_at ? fmtDate(c.last_sync_at) : '-'}</div>
                    </td>
                    <td>
                      <div class="row-gap">
                        <button class="btn btn-primary btn-sm" data-conn-admin="${c.id}">Banco &amp; SQLs</button>
                        <button class="btn btn-success btn-sm" data-conn-update="${c.id}" ${c.status !== 'online' ? 'disabled title="Agente precisa estar Online (v1.1.0+)"' : 'title="Baixar nova versão e reiniciar agente remotamente no cliente"'}>Atualizar Agente</button>
                        <button class="btn btn-outline btn-sm" data-conn-edit="${c.id}">Editar</button>
                        <button class="btn btn-outline btn-sm" data-conn-toggle="${c.id}" data-active="${c.active}">${c.active ? 'Desativar' : 'Ativar'}</button>
                        <button class="btn btn-warning btn-sm" data-conn-regen="${c.id}">Novo Token</button>
                        <button class="btn btn-danger btn-sm" data-conn-del="${c.id}">Excluir</button>
                      </div>
                    </td>
                  </tr>
                `
                    )
                    .join('')
            }
          </tbody>
        </table>
      </div>

      <div>
        <h4 style="margin-bottom:8px">Logs Recentes dos Conectores (${logs.length})</h4>
        <div class="table-wrap" style="max-height:220px;overflow:auto">
          <table>
            <thead><tr><th>Data/Hora</th><th>Agente</th><th>Nível</th><th>Evento</th><th>Mensagem</th></tr></thead>
            <tbody>
              ${
                logs.length === 0
                  ? '<tr><td colspan="5" class="muted-sm">Nenhum log registrado ainda.</td></tr>'
                  : logs
                      .map(
                        (l) => `
                    <tr>
                      <td class="muted-sm">${fmtDate(l.created_at)}</td>
                      <td>${esc(l.connector_name)}</td>
                      <td><span class="badge ${l.level === 'error' ? 'badge-danger' : l.level === 'warning' ? 'badge-divergencia' : 'badge-neutral'}">${esc(l.level)}</span></td>
                      <td class="mono muted-sm">${esc(l.event_type)}</td>
                      <td>${esc(l.message)}</td>
                    </tr>
                  `
                      )
                      .join('')
              }
            </tbody>
          </table>
        </div>
      </div>
    </div>
  `,
    true
  );

  document.getElementById('btn-copy-ps-always').addEventListener('click', () => {
    copyTextToClipboard(psInstallCmd, 'Instalador PowerShell (.exe)');
  });
  const btnPsUpdate = document.getElementById('btn-copy-ps-update');
  if (btnPsUpdate) {
    btnPsUpdate.addEventListener('click', () => {
      copyTextToClipboard(psUpdateCmd, 'Atualizador PowerShell (preserva Token)');
    });
  }

  document.querySelectorAll('[data-conn-update]').forEach((b) => {
    b.addEventListener('click', async () => {
      const cid = Number(b.dataset.connUpdate);
      const origText = b.textContent;
      b.disabled = true;
      b.textContent = 'Enviando...';
      try {
        const { command } = await api(`/api/companies/${company.id}/connectors/${cid}/commands`, {
          method: 'POST',
          body: JSON.stringify({ command_type: 'update_agent', payload: {} }),
        });
        toast('Comando de atualização remota enviado! Aguardando o agente baixar e reiniciar (~20s)...', 'info');
        for (let i = 0; i < 20; i += 1) {
          await new Promise((r) => setTimeout(r, 2000));
          const { command: st } = await api(`/api/companies/${company.id}/connectors/${cid}/commands/${command.id}`);
          if (st.status === 'done') {
            toast(st.result?.message || 'Agente atualizado com sucesso! Reiniciando serviço no cliente...', 'success');
            setTimeout(() => openConnectorsModal(company), 3500);
            return;
          }
          if (st.status === 'error') {
            toast(st.result?.error || 'Falha ao atualizar agente remotamente.', 'error');
            b.disabled = false;
            b.textContent = origText;
            return;
          }
        }
        toast('Solicitação enviada (verifique se o agente já está na v1.1.0+; na v1.0.0 use o botão "Copiar Atualizador PowerShell" uma única vez).', 'info');
        await openConnectorsModal(company);
      } catch (err) {
        toast(err.message, 'error');
        b.disabled = false;
        b.textContent = origText;
      }
    });
  });

  if (revealedToken) {
    document.getElementById('btn-copy-token').addEventListener('click', () => {
      copyTextToClipboard(revealedToken, 'Token do Conector');
    });
    document.getElementById('btn-copy-ps').addEventListener('click', () => {
      copyTextToClipboard(psInstallCmd, 'Código PowerShell');
    });
  }

  document.getElementById('conn-create-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await api(`/api/companies/${company.id}/connectors`, {
        method: 'POST',
        body: JSON.stringify({
          name: document.getElementById('conn-name').value,
          erp_type: document.getElementById('conn-erp').value,
          notes: document.getElementById('conn-notes').value,
        }),
      });
      toast('Agente criado! Copie o token ou o comando PowerShell acima.', 'success');
      await openConnectorsModal(company, res.plain_token, res.connector.erp_type);
      await renderCompaniesView();
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  document.querySelectorAll('[data-conn-admin]').forEach((b) => {
    b.addEventListener('click', () => {
      const c = connectors.find((x) => x.id === Number(b.dataset.connAdmin));
      if (c) openConnectorAdminModal(company, c);
    });
  });

  document.querySelectorAll('[data-conn-edit]').forEach((b) => {
    b.addEventListener('click', () => {
      const c = connectors.find((x) => x.id === Number(b.dataset.connEdit));
      if (!c) return;
      document.getElementById('ce-id').value = c.id;
      document.getElementById('ce-name').value = c.name;
      document.getElementById('ce-erp').value = c.erp_type;
      document.getElementById('ce-notes').value = c.notes || '';
      document.getElementById('conn-edit-box').classList.remove('hidden');
    });
  });

  document.getElementById('ce-cancel').addEventListener('click', () => {
    document.getElementById('conn-edit-box').classList.add('hidden');
  });

  document.getElementById('conn-edit-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const cid = document.getElementById('ce-id').value;
      await api(`/api/companies/${company.id}/connectors/${cid}`, {
        method: 'PUT',
        body: JSON.stringify({
          name: document.getElementById('ce-name').value,
          erp_type: document.getElementById('ce-erp').value,
          notes: document.getElementById('ce-notes').value,
        }),
      });
      toast('Conector atualizado!', 'success');
      await openConnectorsModal(company);
      await renderCompaniesView();
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  document.querySelectorAll('[data-conn-toggle]').forEach((b) => {
    b.addEventListener('click', async () => {
      try {
        await api(`/api/companies/${company.id}/connectors/${b.dataset.connToggle}`, {
          method: 'PUT',
          body: JSON.stringify({ active: b.dataset.active !== 'true' }),
        });
        await openConnectorsModal(company);
        await renderCompaniesView();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  });

  document.querySelectorAll('[data-conn-regen]').forEach((b) => {
    b.addEventListener('click', async () => {
      try {
        const res = await api(`/api/companies/${company.id}/connectors/${b.dataset.connRegen}/regenerate-token`, {
          method: 'POST',
          body: '{}',
        });
        toast('Novo token gerado!', 'success');
        await openConnectorsModal(company, res.plain_token, res.connector.erp_type);
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  });

  document.querySelectorAll('[data-conn-del]').forEach((b) => {
    b.addEventListener('click', async () => {
      try {
        await api(`/api/companies/${company.id}/connectors/${b.dataset.connDel}`, { method: 'DELETE' });
        toast('Agente removido.', 'info');
        await openConnectorsModal(company);
        await renderCompaniesView();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  });
}

async function openConnectorAdminModal(company, connector) {
  const { queries } = await api(`/api/companies/${company.id}/connectors/${connector.id}/queries`);
  const cfg = connector.db_config || {};
  const tables = connector.discovered_tables || [];
  let lastQueryResult = null;

  openModal(
    `Administração Remota do Conector — ${connector.name} (${company.razao_social})`,
    `
    <div class="stack-md">
      <div class="alert alert-info">
        Configure aqui o banco de dados, senha e pasta XML. O agente local recebe essas configurações automaticamente pelo <strong>Token</strong>, sem precisar configurar o banco no servidor do cliente.
      </div>

      <form id="ca-db-form" class="stack-sm" style="border:1px solid var(--border);padding:12px;border-radius:8px">
        <div style="font-weight:700">1. Conexão com Banco Local &amp; Pasta XML</div>
        <div class="grid-3" style="gap:10px">
          <div class="field">
            <label>Sistema / ERP</label>
            <select id="ca-erp">
              <option value="ecocentauro_firebird" ${connector.erp_type === 'ecocentauro_firebird' ? 'selected' : ''}>EcoCentauro (Firebird)</option>
              <option value="eptus_mysql" ${connector.erp_type === 'eptus_mysql' ? 'selected' : ''}>Eptus (MySQL)</option>
              <option value="xml_folder" ${connector.erp_type === 'xml_folder' ? 'selected' : ''}>Pasta XML Local</option>
              <option value="custom_sql" ${connector.erp_type === 'custom_sql' ? 'selected' : ''}>SQL Customizado</option>
            </select>
          </div>
          <div class="field">
            <label>Host / IP do Banco</label>
            <input id="ca-host" value="${esc(cfg.db_host || '127.0.0.1')}" />
          </div>
          <div class="field">
            <label>Porta</label>
            <input id="ca-port" type="number" value="${esc(cfg.db_port || (connector.erp_type === 'eptus_mysql' ? 3306 : 3050))}" />
          </div>
        </div>
        <div class="grid-3" style="gap:10px">
          <div class="field">
            <label>Caminho do .fdb (Firebird) ou Banco (MySQL)</label>
            <input id="ca-db" value="${esc(cfg.db_database || '')}" placeholder="Ex.: C:\\ECOSIS\\DADOS\\ECODADOS.ECO" />
          </div>
          <div class="field">
            <label>Pasta de XMLs do ERP (Vendas/Compras)</label>
            <input id="ca-xml" value="${esc(cfg.xml_path || '')}" placeholder="Ex.: C:\\ecosis\\nfe\\Arquivos\\04\\NFe" />
          </div>
          <div class="field">
            <label>Pasta de PDFs do ERP (opcional — vazio usa a de XMLs)</label>
            <input id="ca-pdf" value="${esc(cfg.pdf_path || '')}" placeholder="Ex.: C:\\ecosis\\nfe\\Arquivos\\04\\NFe" />
          </div>
        </div>
        <div class="grid-2" style="gap:10px">
          <div class="field">
            <label>Usuário do Banco</label>
            <input id="ca-user" value="${esc(cfg.db_user || 'SYSDBA')}" />
          </div>
          <div class="field">
            <label>Senha do Banco ${cfg.has_db_password ? '(já cadastrada — deixe vazio para manter)' : ''}</label>
            <input id="ca-pass" type="password" placeholder="••••••••" />
          </div>
        </div>
        <div class="grid-2" style="gap:10px">
          <div class="field">
            <label>Query Automática de Produtos (opcional)</label>
            <textarea id="ca-prod-sql" rows="2" placeholder="SELECT FIRST 200 CODIGO AS erp_code, DESCRICAO AS description, NCM AS ncm FROM PRODUTOS">${esc(cfg.products_query || '')}</textarea>
          </div>
          <div class="field">
            <label>Query Automática de NF-es (opcional)</label>
            <textarea id="ca-inv-sql" rows="2" placeholder="SELECT ... AS access_key, ... AS raw_xml">${esc(cfg.invoices_query || '')}</textarea>
          </div>
        </div>
        <label class="row-gap" style="cursor:pointer;font-size:13px;margin:4px 0">
          <input type="checkbox" id="ca-auto-update" ${cfg.auto_update !== false ? 'checked' : ''} />
          <span><strong>Atualização Automática pelo Servidor:</strong> manter o agente do cliente sempre na última versão sem precisar acessar o servidor local</span>
        </label>
        <div class="row-gap">
          <button type="submit" class="btn btn-primary btn-sm">Salvar Configuração Remota</button>
          <button type="button" id="ca-test-db" class="btn btn-warning btn-sm">Testar Banco &amp; Listar Tabelas no Agente</button>
        </div>
        <div id="ca-tables-box" class="muted-sm" style="margin-top:6px;max-height:110px;overflow:auto">
          ${tables.length > 0 ? `<strong>Tabelas descobertas (${tables.length}):</strong> <span class="mono">${esc(tables.join(', '))}</span>` : 'Nenhuma tabela listada ainda.'}
        </div>
      </form>

      <div style="border:1px solid var(--border);padding:12px;border-radius:8px" class="stack-sm">
        <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap">
          <strong>2. SQLs Predefinidos &amp; Consulta Remota (Exportar Excel)</strong>
          <button type="button" id="ca-export-excel" class="btn btn-success btn-sm" disabled>Exportar Resultado para Excel (.csv)</button>
        </div>

        <form id="ca-save-sql-form" class="grid-4" style="gap:8px;align-items:end">
          <div class="field">
            <label>Tipo / Destino no FiscoTotal</label>
            <select id="ca-sql-role">
              <option value="produtos">Produtos</option>
              <option value="compra_fiscal">Compra Fiscal</option>
              <option value="compra_cupom">Compra Cupom</option>
              <option value="venda_fiscal">Venda Fiscal</option>
              <option value="venda_cupom">Venda Cupom</option>
              <option value="custom" selected>Consulta Personalizada</option>
            </select>
          </div>
          <div class="field">
            <label>Nome do SQL / Dataset</label>
            <input id="ca-sql-name" required placeholder="Ex.: Vendas 6 Anos / Produtos" />
          </div>
          <div class="field">
            <label>Sincronização Automática</label>
            <select id="ca-sql-interval">
              <option value="0">Manual (só sob demanda)</option>
              <option value="5">A cada 5 minutos</option>
              <option value="15" selected>A cada 15 minutos</option>
              <option value="60">A cada 1 hora</option>
              <option value="360">A cada 6 horas</option>
              <option value="1440">Diária (24 horas)</option>
            </select>
          </div>
          <div class="row-gap">
            <button type="button" id="ca-fill-template" class="btn btn-outline btn-sm" title="Preencher SQL modelo para este tipo">Modelo 6 Anos</button>
            <button type="submit" class="btn btn-primary btn-sm">Salvar SQL</button>
          </div>
        </form>
        <input type="hidden" id="ca-sql-desc" value="" />

        <div class="field">
          <label>SQL de Consulta (somente SELECT / WITH / SHOW)</label>
          <textarea id="ca-sql-text" rows="3" class="mono" placeholder="SELECT FIRST 100 * FROM PRODUTOS"></textarea>
        </div>
        <div class="row-gap">
          <button type="button" id="ca-run-sql" class="btn btn-primary btn-sm">Executar SQL no Cliente</button>
          <span id="ca-sql-status" class="muted-sm"></span>
        </div>

        <div class="table-wrap" style="max-height:170px;overflow:auto">
          <table>
            <thead><tr><th>Dataset / SQL</th><th>Sync Automático</th><th>Dados no FiscoTotal</th><th>Ações</th></tr></thead>
            <tbody>
              ${
                queries.length === 0
                  ? '<tr><td colspan="4" class="muted-sm">Nenhum SQL cadastrado ainda.</td></tr>'
                  : queries
                      .map(
                        (q) => `
                    <tr>
                      <td>
                        <strong>${esc(q.name)}</strong>
                        <div class="muted-sm"><span class="badge badge-neutral" style="font-size:10px">${esc(q.query_role || 'custom')}</span> ${esc(q.description || '')}</div>
                      </td>
                      <td>
                        ${Number(q.sync_interval_minutes || 0) > 0 ? `<span class="badge badge-pronta_entrada">A cada ${q.sync_interval_minutes} min</span>` : '<span class="badge badge-neutral">Manual</span>'}
                      </td>
                      <td class="muted-sm">
                        <strong>${q.snapshot_rows || 0}</strong> linha(s)
                        ${q.collected_at ? `<div>${fmtDate(q.collected_at)}</div>` : ''}
                        ${q.last_error ? `<div style="color:#dc2626">${esc(q.last_error)}</div>` : ''}
                      </td>
                      <td>
                        <div class="row-gap">
                          <button type="button" class="btn btn-outline btn-sm" data-sql-load="${q.id}">Editar</button>
                          <button type="button" class="btn btn-success btn-sm" data-sql-snap="${q.id}">Ver Dados</button>
                          <button type="button" class="btn btn-primary btn-sm" data-sql-exec="${q.id}">Sincronizar Agora</button>
                          <button type="button" class="btn btn-danger btn-sm" data-sql-del="${q.id}">Excluir</button>
                        </div>
                      </td>
                    </tr>
                  `
                      )
                      .join('')
              }
            </tbody>
          </table>
        </div>

        <div id="ca-sql-result" class="table-wrap" style="max-height:240px;overflow:auto"></div>
      </div>
    </div>
  `,
    true
  );

  async function pollCommand(cmdId, statusEl, onDone) {
    for (let i = 0; i < 20; i += 1) {
      await new Promise((r) => setTimeout(r, 1500));
      const { command } = await api(`/api/companies/${company.id}/connectors/${connector.id}/commands/${cmdId}`);
      if (command.status === 'done') {
        onDone(null, command.result);
        return;
      }
      if (command.status === 'error') {
        onDone(command.result?.error || 'Erro ao executar no agente.');
        return;
      }
      if (statusEl) statusEl.textContent = `Aguardando agente responder (${i + 1}/20)...`;
    }
    onDone('Tempo limite aguardando resposta do agente (verifique se o agente está Online).');
  }

  document.getElementById('ca-db-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await api(`/api/companies/${company.id}/connectors/${connector.id}/config`, {
        method: 'PUT',
        body: JSON.stringify({
          erp_type: document.getElementById('ca-erp').value,
          db_host: document.getElementById('ca-host').value,
          db_port: Number(document.getElementById('ca-port').value || 3050),
          db_database: document.getElementById('ca-db').value,
          xml_path: document.getElementById('ca-xml').value,
          pdf_path: document.getElementById('ca-pdf') ? document.getElementById('ca-pdf').value : '',
          db_user: document.getElementById('ca-user').value,
          db_password: document.getElementById('ca-pass').value || undefined,
          products_query: document.getElementById('ca-prod-sql').value,
          invoices_query: document.getElementById('ca-inv-sql').value,
          auto_update: document.getElementById('ca-auto-update') ? document.getElementById('ca-auto-update').checked : true,
        }),
      });
      connector = res.connector;
      toast('Configuração salva! O agente receberá automaticamente no próximo ciclo (até 15s).', 'success');
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  document.getElementById('ca-test-db').addEventListener('click', async () => {
    const box = document.getElementById('ca-tables-box');
    box.textContent = 'Enviando comando de teste/descoberta de tabelas para o agente...';
    try {
      const { command } = await api(`/api/companies/${company.id}/connectors/${connector.id}/commands`, {
        method: 'POST',
        body: JSON.stringify({ command_type: 'discover_tables', payload: {} }),
      });
      await pollCommand(command.id, box, (errMsg, result) => {
        if (errMsg) {
          box.innerHTML = `<span class="badge badge-danger">${esc(errMsg)}</span>`;
          return;
        }
        const tbls = result.tables || [];
        box.innerHTML = tbls.length === 0
          ? 'Conexão OK, nenhuma tabela encontrada.'
          : `<strong>Conexão OK! Tabelas (${tbls.length}):</strong> <span class="mono">${esc(tbls.join(', '))}</span>`;
      });
    } catch (err) {
      box.innerHTML = `<span class="badge badge-danger">${esc(err.message)}</span>`;
    }
  });

  document.getElementById('ca-fill-template').addEventListener('click', () => {
    const role = document.getElementById('ca-sql-role').value;
    const isMy = connector.erp_type === 'eptus_mysql';
    const d6 = new Date();
    d6.setFullYear(d6.getFullYear() - 6);
    const dt6 = d6.toISOString().slice(0, 10);
    const templates = {
      produtos: isMy
        ? 'SELECT codigo AS CODIGO, descricao AS DESCRICAO, estoque AS ESTOQUE, ean AS COD_BARRAS, ncm AS NCM, preco_venda AS PRECO_VENDA, custo AS CUSTO_FINAL FROM produtos LIMIT 5000'
        : 'SELECT FIRST 5000 P.PRODUTO AS CODIGO, PG.DESCRICAO AS DESCRICAO, P.ESTDISPONIVEL AS ESTOQUE, PG.CODIGOBARRA AS COD_BARRAS, PG.CLASSIFICACAOFISCAL AS NCM, PG.CODIGOFABRICA AS COD_FABRICA, PG.REFERENCIA AS REFERENCIA, P.CUSTOFABRICA AS CUSTO_FABRICA, P.CUSTOFINAL AS CUSTO_FINAL, P.MARGEMLUCRO AS MARGEM, P.PRPRATICADO AS PRECO_VENDA, P.ATIVO AS ATIVO FROM TESTPRODUTO P INNER JOIN TESTPRODUTOGERAL PG ON PG.CODIGO = P.PRODUTO WHERE P.ATIVO = \'S\'',
      compra_fiscal: `SELECT FIRST 5000 NF AS NUMERO_NF, CHAVE AS CHAVE_NFE, EMISSAO AS DATA_EMISSAO, FORNECEDOR AS FORNECEDOR, PRODUTO AS CODIGO, DESCRICAO AS DESCRICAO, NCM AS NCM, CFOP AS CFOP, CST AS CST, QTDE AS QUANTIDADE, VLUNIT AS VL_UNITARIO, VLTOTAL AS VL_TOTAL, VLICMS AS VL_ICMS, VLST AS VL_ICMS_ST FROM COMPRAS_ITENS WHERE EMISSAO >= '${dt6}'`,
      compra_cupom: `SELECT FIRST 5000 DOC_ID AS NUMERO_DOC, DATA AS DATA_EMISSAO, FORNECEDOR AS FORNECEDOR, PRODUTO AS CODIGO, DESCRICAO AS DESCRICAO, NCM AS NCM, QTDE AS QUANTIDADE, VLUNIT AS VL_UNITARIO, VLTOTAL AS VL_TOTAL FROM COMPRAS_CUPOM WHERE DATA >= '${dt6}'`,
      venda_fiscal: isMy
        ? `SELECT NF AS NUMERO_NF, SERIE AS SERIE, CHAVE AS CHAVE_NFE, EMISSAO AS DATA_EMISSAO, CLIENTE AS CLIENTE, PRODUTO AS CODIGO, DESCRICAO AS DESCRICAO, NCM AS NCM, CFOP AS CFOP, CST AS CST, QTDE AS QUANTIDADE, VLUNIT AS VL_UNITARIO, VLTOTAL AS VL_TOTAL, VLICMS AS VL_ICMS, VLST AS VL_ICMS_ST FROM VENDAS_ITENS WHERE EMISSAO >= '${dt6}' LIMIT 5000`
        : `SELECT FIRST 5000 LPAD(TRIM(CAST(P.NOTANFE AS VARCHAR(10))), 7, '0') AS NUMERO_NF, TRIM(CAST(P.SERIENFE AS VARCHAR(5))) AS SERIE, TRIM(P.NUMERODUNFE) AS CHAVE_NFE, P.NFDATA AS DATA_EMISSAO, P.CODIGO AS PEDIDO, P.CLIENTE AS COD_CLIENTE, COALESCE(CG.NOME, P.CLIENTENOME) AS CLIENTE, TRIM(COALESCE(CG.CPFCNPJ, P.CPFCNPJCONSUMIDOR, '')) AS CPF_CNPJ, TRIM(COALESCE(CG.RGIE, '')) AS IE_CLIENTE, TRIM(COALESCE(CID.ESTADO, '')) AS UF, P.VALORBRUTO AS VL_PRODUTOS_NF, COALESCE(P.FRETE, 0) AS VL_FRETE_NF, COALESCE(P.SEGURO, 0) AS VL_SEGURO_NF, COALESCE(P.DESPESAS, 0) AS VL_DESPESAS_NF, COALESCE(P.VALORDESCONTO, 0) AS VL_DESCONTO_NF, COALESCE(NULLIF(P.VALORTOTALNOTA, 0), P.VALORLIQUIDO) AS VL_TOTAL_NF, (SELECT COUNT(*) FROM TVENPRODUTO I2 WHERE I2.EMPRESA = I.EMPRESA AND I2.PEDIDO = I.PEDIDO AND COALESCE(I2.QTDECANCELADA, 0) = 0 AND I2.IDENTIFICADOR <= I.IDENTIFICADOR) AS NUM_ITEM, I.PRODUTO AS CODIGO, COALESCE(NULLIF(TRIM(I.DESCRICAOEDITADA), ''), PG.DESCRICAO) AS DESCRICAO, CASE WHEN TRIM(COALESCE(PG.CODIGOBARRA, '')) STARTING WITH '999' OR TRIM(COALESCE(PG.CODIGOBARRA, '')) = '' THEN 'SEM GTIN' ELSE TRIM(PG.CODIGOBARRA) END AS COD_BARRAS, COALESCE(NULLIF(TRIM(I.NCM), ''), PG.CLASSIFICACAOFISCAL) AS NCM, COALESCE(NULLIF(TRIM(I.CFOP), ''), P.CFOP) AS CFOP, CASE WHEN COALESCE(EMP.CODIGOCRT, 3) IN (1, 4) AND TRIM(COALESCE(I.CSOSN, '')) <> '' THEN TRIM(I.CSOSN) WHEN CHAR_LENGTH(TRIM(COALESCE(I.CSF, ''))) = 3 THEN SUBSTRING(TRIM(I.CSF) FROM 2 FOR 2) ELSE TRIM(COALESCE(I.CSF, '')) END AS CST, COALESCE(NULLIF(TRIM(I.EMBALAGEM), ''), PG.EMBALAGEM) AS UNIDADE, I.QTDE AS QUANTIDADE, I.PRVENDIDO AS VL_UNITARIO, ROUND(I.QTDE * I.PRVENDIDO, 2) AS VL_BRUTO_ITEM, COALESCE(I.VLRDESC, 0) AS VL_DESCONTO, COALESCE(I.FRETE, 0) AS VL_FRETE_ITEM, COALESCE(I.SEGURO, 0) AS VL_SEGURO_ITEM, COALESCE(I.DESPESAS, 0) AS VL_DESPESAS_ITEM, I.VLRLIQUIDO AS VL_TOTAL, COALESCE(I.BASETRIBUTADO, 0) AS BC_ICMS, COALESCE(I.ALIQUOTAICMS, 0) AS ALIQ_ICMS, COALESCE(I.ICMSPROPRIO, 0) AS VL_ICMS, COALESCE(I.BASESUBST, 0) AS BC_ICMS_ST, COALESCE(I.ALIQUOTAICMSSUBST, 0) AS ALIQ_ICMS_ST, COALESCE(I.ICMSDEVIDO, 0) AS VL_ICMS_ST, COALESCE(I.IPIVALOR, 0) AS VL_IPI, COALESCE(I.VALORPIS, 0) AS VL_PIS, COALESCE(I.VALORCOFINS, 0) AS VL_COFINS, TRIM(COALESCE(IB.CSTIBSCBS, '')) AS IBSCBS_CST, TRIM(COALESCE(IB.CCLASSTRIBIBSCBS, '')) AS C_CLASS_TRIB, COALESCE(IB.VBCIBSCBS, 0) AS VL_BC_IBSCBS, COALESCE(IB.VIBS, 0) AS VL_IBS, COALESCE(IB.VCBS, 0) AS VL_CBS, COALESCE(IB.VIS, 0) AS VL_IS FROM TVENPEDIDO P INNER JOIN TGEREMPRESA EMP ON EMP.CODIGO = P.EMPRESA INNER JOIN TVENPRODUTO I ON I.EMPRESA = P.EMPRESA AND I.PEDIDO = P.CODIGO LEFT JOIN TESTPRODUTOGERAL PG ON PG.CODIGO = I.PRODUTO LEFT JOIN TRECCLIENTEGERAL CG ON CG.CODIGO = P.CLIENTE LEFT JOIN TGERCIDADE CID ON CID.CODIGO = CG.CIDADE LEFT JOIN TVENPRODUTOIBSCBSIS IB ON IB.EMPRESA = I.EMPRESA AND IB.PEDIDO = I.PEDIDO AND IB.IDENTIFICADOR = I.IDENTIFICADOR WHERE P.EMPRESA = '04' AND P.NFELETRONICA = 'S' AND P.NOTANFE IS NOT NULL AND P.NOTANFE > 0 AND P.NFDATA >= '${dt6}' AND P.STATUS = 'EFE' AND COALESCE(P.NFCANCELADA, 'N') <> 'S' AND COALESCE(P.NFCANCELADAAVULSA, 'N') <> 'S' AND COALESCE(P.DENEGADA, 'N') <> 'S' AND COALESCE(P.INUTILIZADA, 'N') <> 'S' AND COALESCE(I.QTDECANCELADA, 0) = 0 ORDER BY P.NOTANFE DESC, I.IDENTIFICADOR ASC`,
      venda_cupom: `SELECT FIRST 5000 COO AS NUMERO_CUPOM, DATA AS DATA_EMISSAO, PRODUTO AS CODIGO, DESCRICAO AS DESCRICAO, NCM AS NCM, QTDE AS QUANTIDADE, VLUNIT AS VL_UNITARIO, VLTOTAL AS VL_TOTAL FROM VENDAS_CUPOM WHERE DATA >= '${dt6}'`,
      custom: 'SELECT FIRST 100 * FROM TESTPRODUTOGERAL',
    };
    document.getElementById('ca-sql-text').value = templates[role] || templates.custom;
    if (!document.getElementById('ca-sql-name').value) {
      document.getElementById('ca-sql-name').value = role;
    }
  });

  document.getElementById('ca-save-sql-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const sqlText = document.getElementById('ca-sql-text').value.trim();
    if (!sqlText) {
      toast('Digite o comando SQL antes de salvar.', 'error');
      return;
    }
    try {
      await api(`/api/companies/${company.id}/connectors/${connector.id}/queries`, {
        method: 'POST',
        body: JSON.stringify({
          name: document.getElementById('ca-sql-name').value,
          query_role: document.getElementById('ca-sql-role').value,
          sync_interval_minutes: Number(document.getElementById('ca-sql-interval').value || 0),
          description: document.getElementById('ca-sql-desc').value,
          sql_text: sqlText,
        }),
      });
      toast('SQL predefinido salvo!', 'success');
      await openConnectorAdminModal(company, connector);
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  async function runSqlRemote(sqlText, queryId = null) {
    const statusEl = document.getElementById('ca-sql-status');
    const resultEl = document.getElementById('ca-sql-result');
    const exportBtn = document.getElementById('ca-export-excel');
    exportBtn.disabled = true;
    resultEl.innerHTML = '';
    statusEl.textContent = 'Enviando SQL para o agente...';
    try {
      const { command } = await api(`/api/companies/${company.id}/connectors/${connector.id}/commands`, {
        method: 'POST',
        body: JSON.stringify({ command_type: 'run_sql', payload: { sql_text: sqlText, query_id: queryId } }),
      });
      await pollCommand(command.id, statusEl, (errMsg, result) => {
        if (errMsg) {
          statusEl.innerHTML = `<span class="badge badge-danger">${esc(errMsg)}</span>`;
          return;
        }
        lastQueryResult = result;
        const cols = result.columns || [];
        const rows = result.rows || [];
        statusEl.textContent = `${rows.length} linha(s) retornada(s)${result.truncated ? ' (limitado a 5000)' : ''}.`;
        if (queryId) {
          const snapBtn = document.querySelector(`[data-sql-snap="${queryId}"]`);
          const cell = snapBtn && snapBtn.closest('tr') ? snapBtn.closest('tr').children[2] : null;
          if (cell) cell.innerHTML = `<strong>${rows.length}</strong> linha(s)<div>${fmtDate(new Date().toISOString())}</div>`;
        }
        if (rows.length === 0) {
          resultEl.innerHTML = '<p class="muted-sm">Consulta executada sem registros.</p>';
          return;
        }
        exportBtn.disabled = false;
        resultEl.innerHTML = `
          <table>
            <thead><tr>${cols.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead>
            <tbody>
              ${rows.slice(0, 200).map((r) => `<tr>${cols.map((c) => `<td class="mono">${esc(r[c] ?? '')}</td>`).join('')}</tr>`).join('')}
            </tbody>
          </table>
        `;
      });
    } catch (err) {
      statusEl.innerHTML = `<span class="badge badge-danger">${esc(err.message)}</span>`;
    }
  }

  document.getElementById('ca-run-sql').addEventListener('click', () => {
    const sqlText = document.getElementById('ca-sql-text').value.trim();
    if (!sqlText) {
      toast('Informe a consulta SQL.', 'error');
      return;
    }
    runSqlRemote(sqlText);
  });

  document.getElementById('ca-export-excel').addEventListener('click', () => {
    if (!lastQueryResult || !lastQueryResult.rows || lastQueryResult.rows.length === 0) return;
    const cols = lastQueryResult.columns || Object.keys(lastQueryResult.rows[0]);
    const csv = [
      cols.join(';'),
      ...lastQueryResult.rows.map((r) => cols.map((c) => `"${String(r[c] ?? '').replace(/"/g, '""')}"`).join(';')),
    ].join('\n');
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `fiscototal-consulta-sql-${connector.id}.csv`;
    a.click();
  });

  document.querySelectorAll('[data-sql-load]').forEach((b) => {
    b.addEventListener('click', () => {
      const q = queries.find((x) => x.id === Number(b.dataset.sqlLoad));
      if (q) {
        document.getElementById('ca-sql-role').value = q.query_role === 'estoque' ? 'produtos' : (q.query_role || 'custom');
        document.getElementById('ca-sql-name').value = q.name;
        document.getElementById('ca-sql-interval').value = String(q.sync_interval_minutes || 0);
        document.getElementById('ca-sql-desc').value = q.description || '';
        document.getElementById('ca-sql-text').value = q.sql_text;
      }
    });
  });

  document.querySelectorAll('[data-sql-snap]').forEach((b) => {
    b.addEventListener('click', async () => {
      const statusEl = document.getElementById('ca-sql-status');
      const resultEl = document.getElementById('ca-sql-result');
      const exportBtn = document.getElementById('ca-export-excel');
      const { snapshot } = await api(`/api/companies/${company.id}/connectors/${connector.id}/queries/${b.dataset.sqlSnap}/snapshot`);
      if (!snapshot || !snapshot.rows || snapshot.rows.length === 0) {
        statusEl.textContent = 'Ainda não há dados coletados para este SQL. Clique em "Sincronizar Agora".';
        resultEl.innerHTML = '';
        exportBtn.disabled = true;
        return;
      }
      lastQueryResult = snapshot;
      const cols = snapshot.columns || Object.keys(snapshot.rows[0]);
      statusEl.textContent = `Snapshot salvo "${snapshot.dataset_name}": ${snapshot.row_count} linha(s) (coletado em ${fmtDate(snapshot.collected_at)}).`;
      exportBtn.disabled = false;
      resultEl.innerHTML = `
        <table>
          <thead><tr>${cols.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead>
          <tbody>
            ${snapshot.rows.slice(0, 200).map((r) => `<tr>${cols.map((c) => `<td class="mono">${esc(r[c] ?? '')}</td>`).join('')}</tr>`).join('')}
          </tbody>
        </table>
      `;
    });
  });

  document.querySelectorAll('[data-sql-exec]').forEach((b) => {
    b.addEventListener('click', () => {
      const q = queries.find((x) => x.id === Number(b.dataset.sqlExec));
      if (q) {
        document.getElementById('ca-sql-text').value = q.sql_text;
        runSqlRemote(q.sql_text, q.id);
      }
    });
  });

  document.querySelectorAll('[data-sql-del]').forEach((b) => {
    b.addEventListener('click', async () => {
      await api(`/api/companies/${company.id}/connectors/${connector.id}/queries/${b.dataset.sqlDel}`, { method: 'DELETE' });
      toast('SQL removido.', 'info');
      await openConnectorAdminModal(company, connector);
    });
  });
}

// ==================== USERS & CNPJ ACCESS ====================
async function renderUsersView() {
  setHeader(
    'Usuários & Vínculo de CNPJs',
    'Contadores cadastram funcionários da empresa e liberam exclusivamente os CNPJs aos quais o contador possui acesso'
  );
  const [{ users }, { companies }] = await Promise.all([api('/api/users'), api('/api/companies')]);
  const isAdmin = state.user.role === 'admin';

  const main = document.getElementById('main-content');
  main.innerHTML = `
    <div class="grid-2">
      <div class="card">
        <div class="card-header"><h3>Cadastrar Novo Usuário</h3></div>
        <form id="user-form" class="stack-md">
          <div class="field">
            <label>Nome completo</label>
            <input id="usr-name" required placeholder="Nome do funcionário ou contador" />
          </div>
          <div class="field">
            <label>E-mail de acesso</label>
            <input id="usr-email" type="email" required placeholder="usuario@empresa.com.br" />
          </div>
          <div class="field">
            <label>Senha inicial</label>
            <input id="usr-pass" type="password" required minlength="6" placeholder="Mínimo 6 caracteres" />
          </div>
          ${
            isAdmin
              ? `<div class="field">
                  <label>Perfil</label>
                  <select id="usr-role">
                    <option value="company_user">Usuário da Empresa (Operação)</option>
                    <option value="accountant">Contador / Fiscal</option>
                    <option value="admin">Administrador</option>
                  </select>
                </div>`
              : `<div class="alert alert-info">Perfil criado: <strong>Usuário da Empresa (Operação)</strong>. Você só pode vincular CNPJs aos quais você tem acesso.</div>`
          }
          <div class="field">
            <label>Empresas (CNPJs) Permitidas</label>
            <div class="checkbox-list" id="usr-companies">
              ${companies
                .map(
                  (c) => `
                  <label class="checkbox-item">
                    <input type="checkbox" value="${c.id}" />
                    <span>${esc(c.razao_social)} (${esc(fmtCnpj(c.cnpj))})</span>
                  </label>
                `
                )
                .join('')}
            </div>
          </div>
          <button type="submit" class="btn btn-primary">Criar Usuário e Aplicar Acessos</button>
        </form>
      </div>

      <div class="card">
        <div class="card-header"><h3>Usuários Cadastrados (${users.length})</h3></div>
        <div id="conn-edit-box" class="hidden" style="border:1px solid #3b82f6;background:#eff6ff;padding:12px;border-radius:8px">
        <form id="conn-edit-form" class="stack-sm">
          <input type="hidden" id="ce-id" />
          <div class="row-gap" style="justify-content:space-between">
            <strong>Editar Conector</strong>
            <button type="button" id="ce-cancel" class="btn btn-ghost btn-sm">Cancelar</button>
          </div>
          <div class="grid-3" style="gap:10px">
            <div class="field">
              <label>Nome do Agente</label>
              <input id="ce-name" required />
            </div>
            <div class="field">
              <label>Sistema / Banco ERP</label>
              <select id="ce-erp">
                <option value="ecocentauro_firebird">EcoCentauro (Firebird)</option>
                <option value="eptus_mysql">Eptus (MySQL)</option>
                <option value="xml_folder">Pasta XML Local</option>
                <option value="custom_sql">SQL Customizado</option>
              </select>
            </div>
            <div class="field">
              <label>Observações</label>
              <input id="ce-notes" />
            </div>
          </div>
          <button type="submit" class="btn btn-primary btn-sm">Salvar Alterações</button>
        </form>
      </div>

      <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Usuário</th>
                <th>Perfil</th>
                <th>CNPJs Liberados</th>
                <th>Status</th>
                <th>Ações</th>
              </tr>
            </thead>
            <tbody>
              ${users
                .map(
                  (u) => `
                  <tr>
                    <td>
                      <strong>${esc(u.name)}</strong>
                      <div class="muted-sm">${esc(u.email)}</div>
                    </td>
                    <td><span class="badge badge-neutral">${esc(ROLE_LABELS[u.role] || u.role)}</span></td>
                    <td>
                      ${
                        u.role === 'admin'
                          ? '<span class="muted-sm">Acesso Global</span>'
                          : (u.companies || []).length === 0
                            ? '<span class="muted-sm">Nenhum CNPJ</span>'
                            : (u.companies || []).map((c) => `<div class="mono" style="font-size:11.5px">• ${esc(c.razao_social)}</div>`).join('')
                      }
                    </td>
                    <td><span class="badge ${u.active ? 'badge-pronta_entrada' : 'badge-danger'}">${u.active ? 'Ativo' : 'Inativo'}</span></td>
                    <td>
                      <div class="row-gap">
                        <button class="btn btn-outline btn-sm" data-edit-user="${u.id}">Editar</button>
                        ${
                          u.role !== 'admin'
                            ? `<button class="btn btn-outline btn-sm" data-edit-access="${u.id}">Gerenciar CNPJs</button>`
                            : ''
                        }
                        ${
                          u.id !== state.user.id
                            ? `<button class="btn btn-outline btn-sm" data-toggle-user="${u.id}">${u.active ? 'Desativar' : 'Ativar'}</button>
                               <button class="btn btn-danger btn-sm" data-delete-user="${u.id}">Excluir</button>`
                            : ''
                        }
                      </div>
                    </td>
                  </tr>
                `
                )
                .join('')}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  `;

  document.getElementById('user-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const companyIds = Array.from(document.querySelectorAll('#usr-companies input:checked')).map((i) => Number(i.value));
    try {
      await api('/api/users', {
        method: 'POST',
        body: JSON.stringify({
          name: document.getElementById('usr-name').value,
          email: document.getElementById('usr-email').value,
          password: document.getElementById('usr-pass').value,
          role: isAdmin ? document.getElementById('usr-role').value : 'company_user',
          company_ids: companyIds,
        }),
      });
      toast('Usuário cadastrado com sucesso!', 'success');
      await renderUsersView();
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  main.querySelectorAll('[data-toggle-user]').forEach((b) => {
    b.addEventListener('click', async () => {
      try {
        await api(`/api/users/${b.dataset.toggleUser}/toggle`, { method: 'PATCH' });
        await renderUsersView();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  });

  main.querySelectorAll('[data-edit-user]').forEach((b) => {
    b.addEventListener('click', () => {
      const target = users.find((u) => u.id === Number(b.dataset.editUser));
      if (!target) return;
      const currentIds = new Set((target.companies || []).map((c) => c.id));
      const canEditRole = isAdmin && target.id !== state.user.id;
      openModal(
        `Editar Usuário — ${target.name}`,
        `
        <form id="edit-user-form" class="stack-md">
          <div class="field">
            <label for="eu-name">Nome completo</label>
            <input id="eu-name" required value="${esc(target.name)}" />
          </div>
          <div class="field">
            <label for="eu-email">E-mail de acesso</label>
            <input id="eu-email" type="email" required value="${esc(target.email)}" />
          </div>
          <div class="field">
            <label for="eu-pass">Nova senha (opcional — deixe em branco para manter)</label>
            <input id="eu-pass" type="password" minlength="6" placeholder="Mínimo 6 caracteres se desejar alterar" />
          </div>
          ${
            canEditRole
              ? `<div class="field">
                  <label for="eu-role">Perfil</label>
                  <select id="eu-role">
                    <option value="company_user" ${target.role === 'company_user' ? 'selected' : ''}>Usuário da Empresa (Operação)</option>
                    <option value="accountant" ${target.role === 'accountant' ? 'selected' : ''}>Contador / Fiscal</option>
                    <option value="admin" ${target.role === 'admin' ? 'selected' : ''}>Administrador</option>
                  </select>
                </div>`
              : `<div class="muted-sm">Perfil atual: <strong>${esc(ROLE_LABELS[target.role] || target.role)}</strong></div>`
          }
          <div class="field" id="eu-companies-wrap" style="${target.role === 'admin' ? 'display:none' : ''}">
            <label>Empresas (CNPJs) Permitidas</label>
            <div class="checkbox-list" id="eu-companies">
              ${companies
                .map(
                  (c) => `
                  <label class="checkbox-item">
                    <input type="checkbox" value="${c.id}" ${currentIds.has(c.id) ? 'checked' : ''} />
                    <span>${esc(c.razao_social)} (${esc(fmtCnpj(c.cnpj))})</span>
                  </label>
                `
                )
                .join('')}
            </div>
          </div>
          <button type="submit" class="btn btn-primary">Salvar Alterações</button>
        </form>
      `
      );
      const roleSel = document.getElementById('eu-role');
      const compWrap = document.getElementById('eu-companies-wrap');
      if (roleSel && compWrap) {
        roleSel.addEventListener('change', () => {
          compWrap.style.display = roleSel.value === 'admin' ? 'none' : '';
        });
      }
      document.getElementById('edit-user-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const selectedRole = roleSel ? roleSel.value : target.role;
        const passVal = document.getElementById('eu-pass').value;
        const ids = Array.from(document.querySelectorAll('#eu-companies input:checked')).map((i) => Number(i.value));
        try {
          await api(`/api/users/${target.id}`, {
            method: 'PUT',
            body: JSON.stringify({
              name: document.getElementById('eu-name').value,
              email: document.getElementById('eu-email').value,
              password: passVal ? passVal : undefined,
              role: canEditRole ? selectedRole : undefined,
              company_ids: selectedRole === 'admin' ? [] : ids,
            }),
          });
          toast('Usuário atualizado com sucesso!', 'success');
          closeModal();
          await renderUsersView();
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    });
  });

  main.querySelectorAll('[data-delete-user]').forEach((b) => {
    b.addEventListener('click', async () => {
      const target = users.find((u) => u.id === Number(b.dataset.deleteUser));
      if (!target) return;
      if (!window.confirm(`Deseja realmente excluir o usuário "${target.name}" (${target.email})? Esta ação não pode ser desfeita.`)) {
        return;
      }
      try {
        await api(`/api/users/${target.id}`, { method: 'DELETE' });
        toast('Usuário excluído com sucesso!', 'success');
        await renderUsersView();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  });

  main.querySelectorAll('[data-edit-access]').forEach((b) => {
    b.addEventListener('click', () => {
      const target = users.find((u) => u.id === Number(b.dataset.editAccess));
      if (!target) return;
      const currentIds = new Set((target.companies || []).map((c) => c.id));
      openModal(
        `Gerenciar CNPJs — ${target.name}`,
        `
        <form id="access-form" class="stack-md">
          <p class="muted-sm">Marque os CNPJs que este usuário pode acessar (restritos aos CNPJs sob sua gestão):</p>
          <div class="checkbox-list" id="modal-acc-list">
            ${companies
              .map(
                (c) => `
                <label class="checkbox-item">
                  <input type="checkbox" value="${c.id}" ${currentIds.has(c.id) ? 'checked' : ''} />
                  <span>${esc(c.razao_social)} (${esc(fmtCnpj(c.cnpj))})</span>
                </label>
              `
              )
              .join('')}
          </div>
          <button type="submit" class="btn btn-primary">Salvar Acessos</button>
        </form>
      `
      );
      document.getElementById('access-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const ids = Array.from(document.querySelectorAll('#modal-acc-list input:checked')).map((i) => Number(i.value));
        try {
          await api(`/api/users/${target.id}/companies`, {
            method: 'PUT',
            body: JSON.stringify({ company_ids: ids }),
          });
          toast('Acessos atualizados!', 'success');
          closeModal();
          await renderUsersView();
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    });
  });
}

async function openNcmCatalogModal(company) {
  const res = await api(`/api/companies/${company.id}/ncm-catalog`);
  const items = res.items || [];

  openModal(
    `Matriz Fiscal NCM / ClassTrib / ST — ${company.razao_social}`,
    `
    <div class="stack-md">
      <div class="alert alert-info">
        Cadastre os NCMs parametrizados desta empresa para auditoria automática de <strong>ST na Compra</strong>, <strong>ST na Venda</strong>, <strong>cClassTrib</strong> e alíquotas de <strong>IBS / CBS</strong>.
      </div>
      <form id="ncm-cat-form" class="stack-sm" style="border:1px solid var(--border);padding:12px;border-radius:8px">
        <div class="grid-3" style="gap:10px">
          <div class="field">
            <label>NCM (ou prefixo)</label>
            <input id="cat-ncm" required placeholder="22021000" maxlength="10" />
          </div>
          <div class="field">
            <label>CEST</label>
            <input id="cat-cest" placeholder="0300700" maxlength="10" />
          </div>
          <div class="field">
            <label>cClassTrib (IBS/CBS)</label>
            <input id="cat-classtrib" placeholder="000001" maxlength="20" />
          </div>
        </div>
        <div class="field">
          <label>Descrição / Produto</label>
          <input id="cat-desc" placeholder="Ex.: Bebidas sujeitas a ST / Mercadoria revenda" />
        </div>
        <div class="grid-4" style="gap:10px">
          <div class="field">
            <label>CST/CSOSN Compra</label>
            <input id="cat-cst-in" placeholder="010 ou 060" maxlength="6" />
          </div>
          <div class="field">
            <label>CST/CSOSN Venda</label>
            <input id="cat-cst-out" placeholder="060 ou 500" maxlength="6" />
          </div>
          <div class="field">
            <label>Alíq. IBS (%)</label>
            <input id="cat-ibs" type="number" step="0.01" value="0" />
          </div>
          <div class="field">
            <label>Alíq. CBS (%)</label>
            <input id="cat-cbs" type="number" step="0.01" value="0" />
          </div>
        </div>
        <div class="row-gap" style="flex-wrap:wrap;gap:14px">
          <label class="checkbox-item"><input id="cat-st-in" type="checkbox" /> Compra com direito/exigência de ST</label>
          <label class="checkbox-item"><input id="cat-st-out" type="checkbox" /> Venda sujeita a ST</label>
        </div>
        <button type="submit" class="btn btn-primary btn-sm">Salvar NCM na Matriz</button>
      </form>

      <div id="conn-edit-box" class="hidden" style="border:1px solid #3b82f6;background:#eff6ff;padding:12px;border-radius:8px">
        <form id="conn-edit-form" class="stack-sm">
          <input type="hidden" id="ce-id" />
          <div class="row-gap" style="justify-content:space-between">
            <strong>Editar Conector</strong>
            <button type="button" id="ce-cancel" class="btn btn-ghost btn-sm">Cancelar</button>
          </div>
          <div class="grid-3" style="gap:10px">
            <div class="field">
              <label>Nome do Agente</label>
              <input id="ce-name" required />
            </div>
            <div class="field">
              <label>Sistema / Banco ERP</label>
              <select id="ce-erp">
                <option value="ecocentauro_firebird">EcoCentauro (Firebird)</option>
                <option value="eptus_mysql">Eptus (MySQL)</option>
                <option value="xml_folder">Pasta XML Local</option>
                <option value="custom_sql">SQL Customizado</option>
              </select>
            </div>
            <div class="field">
              <label>Observações</label>
              <input id="ce-notes" />
            </div>
          </div>
          <button type="submit" class="btn btn-primary btn-sm">Salvar Alterações</button>
        </form>
      </div>

      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>NCM / CEST</th>
              <th>cClassTrib</th>
              <th>ST Compra</th>
              <th>ST Venda</th>
              <th>IBS / CBS %</th>
              <th>Ação</th>
            </tr>
          </thead>
          <tbody>
            ${
              items.length === 0
                ? '<tr><td colspan="6" class="muted-sm">Nenhum NCM cadastrado na matriz desta empresa.</td></tr>'
                : items
                    .map(
                      (it) => `
                  <tr>
                    <td>
                      <strong class="mono">${esc(it.ncm)}</strong>
                      ${it.cest ? `<span class="muted-sm mono">CEST ${esc(it.cest)}</span>` : ''}
                      <div class="muted-sm">${esc(it.description || '')}</div>
                    </td>
                    <td class="mono">${esc(it.c_class_trib || '-')}</td>
                    <td>${it.st_purchase_expected ? '<span class="badge badge-pronta_entrada">Exige ST</span>' : '<span class="muted-sm">Não</span>'} ${it.expected_cst_csosn_purchase ? `<div class="mono muted-sm">CST ${esc(it.expected_cst_csosn_purchase)}</div>` : ''}</td>
                    <td>${it.st_sale_expected ? '<span class="badge badge-em_analise">Exige ST</span>' : '<span class="muted-sm">Não</span>'} ${it.expected_cst_csosn_sale ? `<div class="mono muted-sm">CST ${esc(it.expected_cst_csosn_sale)}</div>` : ''}</td>
                    <td class="mono">${Number(it.ibs_rate || 0).toFixed(2)}% / ${Number(it.cbs_rate || 0).toFixed(2)}%</td>
                    <td><button class="btn btn-danger btn-sm" data-del-ncm="${it.id}">Remover</button></td>
                  </tr>
                `
                    )
                    .join('')
            }
          </tbody>
        </table>
      </div>
    </div>
  `,
    true
  );

  attachDigitsMask(document.getElementById('cat-ncm'), 8);
  attachDigitsMask(document.getElementById('cat-cest'), 7);

  document.getElementById('ncm-cat-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api(`/api/companies/${company.id}/ncm-catalog`, {
        method: 'POST',
        body: JSON.stringify({
          ncm: document.getElementById('cat-ncm').value,
          cest: document.getElementById('cat-cest').value,
          c_class_trib: document.getElementById('cat-classtrib').value,
          description: document.getElementById('cat-desc').value,
          expected_cst_csosn_purchase: document.getElementById('cat-cst-in').value,
          expected_cst_csosn_sale: document.getElementById('cat-cst-out').value,
          ibs_rate: Number(document.getElementById('cat-ibs').value || 0),
          cbs_rate: Number(document.getElementById('cat-cbs').value || 0),
          st_purchase_expected: document.getElementById('cat-st-in').checked,
          st_sale_expected: document.getElementById('cat-st-out').checked,
        }),
      });
      toast('NCM salvo na matriz fiscal!', 'success');
      await openNcmCatalogModal(company);
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  document.querySelectorAll('[data-del-ncm]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await api(`/api/companies/${company.id}/ncm-catalog/${btn.dataset.delNcm}`, { method: 'DELETE' });
        toast('Item removido da matriz.', 'info');
        await openNcmCatalogModal(company);
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  });
}

async function copyTextToClipboard(text, label = 'Conteúdo') {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    toast(`${label} copiado para a área de transferência!`, 'success');
  } catch {
    toast('Não foi possível copiar automaticamente. Selecione e copie manualmente.', 'error');
  }
}

async function openConnectorsModal(company, revealedToken = null, revealedErpType = 'ecocentauro_firebird') {
  const data = await api(`/api/companies/${company.id}/connectors`);
  const connectors = data.connectors || [];
  const logs = data.logs || [];

  const statusBadge = (s) => {
    if (s === 'online') return '<span class="badge badge-pronta_entrada">Online</span>';
    if (s === 'offline') return '<span class="badge badge-divergencia">Offline</span>';
    if (s === 'aguardando') return '<span class="badge badge-em_analise">Aguardando 1ª Conexão</span>';
    return '<span class="badge badge-neutral">Inativo</span>';
  };

  const erpLabels = {
    ecocentauro_firebird: 'EcoCentauro (Firebird)',
    eptus_mysql: 'Eptus (MySQL)',
    xml_folder: 'Pasta XML Local',
    custom_sql: 'SQL Customizado',
  };

  const psInstallCmd = `Stop-Process -Name "fiscototal-agent" -Force -ErrorAction SilentlyContinue; $dir="C:\\FiscoTotal-Agent"; New-Item -ItemType Directory -Force -Path $dir | Out-Null; $exe="$dir\\fiscototal-agent.exe"; Invoke-WebRequest -Uri "https://github.com/SamuelNoia/fiscototal/releases/download/agent-latest/fiscototal-agent.exe" -OutFile $exe; & $exe --install-service; $ws=New-Object -ComObject WScript.Shell; $lnk=$ws.CreateShortcut(([Environment]::GetFolderPath('Desktop'))+"\\FiscoTotal Agent.lnk"); $lnk.TargetPath=$exe; $lnk.WorkingDirectory=$dir; $lnk.WindowStyle=7; $lnk.Save(); Start-Process -FilePath $exe -WindowStyle Hidden`;
  const psUpdateCmd = `Stop-Process -Name "fiscototal-agent" -Force -ErrorAction SilentlyContinue; $dir="C:\\FiscoTotal-Agent"; New-Item -ItemType Directory -Force -Path $dir | Out-Null; $exe="$dir\\fiscototal-agent.exe"; Invoke-WebRequest -Uri "https://github.com/SamuelNoia/fiscototal/releases/download/agent-latest/fiscototal-agent.exe" -OutFile $exe; & $exe --install-service; Start-Process -FilePath $exe -ArgumentList "--bg-daemon" -WindowStyle Hidden; Write-Host "FiscoTotal Agent atualizado com sucesso preservando Token e fila SQLite!" -ForegroundColor Green`;
  const latestVer = data.latest_agent_version || '1.1.0';

  openModal(
    `Conectores / Agentes Locais — ${company.razao_social}`,
    `
    <div class="stack-md">
      <div class="alert alert-info row-gap" style="justify-content:space-between;flex-wrap:wrap;gap:8px">
        <span>Conecte o ERP via <strong>HTTPS de saída</strong> (sem abrir portas e sem VPN). Versão atual do Agente: <strong>v${esc(latestVer)}</strong> (auto-update ativo a partir da v1.1.0). Produtos sincronizados: <strong>${data.erp_products_count || 0}</strong>.</span>
        <div class="row-gap">
          <button type="button" id="btn-copy-ps-always" class="btn btn-success btn-sm">Copiar Instalador PowerShell (.exe)</button>
          <button type="button" id="btn-copy-ps-update" class="btn btn-outline btn-sm" title="Atualiza o .exe mantendo Token e configurações intactos (útil para migrar da v1.0.0 para v1.1.0)">Copiar Atualizador PowerShell</button>
        </div>
      </div>

      ${
        revealedToken
          ? `<div class="alert alert-success stack-sm">
              <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;gap:8px">
                <strong>Token do Agente Gerado (copie agora, não será exibido novamente):</strong>
                <button type="button" id="btn-copy-token" class="btn btn-primary btn-sm">Copiar Token</button>
              </div>
              <div class="mono" style="padding:8px;background:#fff;border:1px solid #cbd5e1;border-radius:6px;word-break:break-all">${esc(revealedToken)}</div>

              <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;gap:8px;margin-top:6px">
                <strong>Instalação Automática no Windows (PowerShell como Administrador):</strong>
                <button type="button" id="btn-copy-ps" class="btn btn-success btn-sm">Copiar Código PowerShell</button>
              </div>
              <pre class="mono" style="margin:0;padding:8px;background:#0f172a;color:#e2e8f0;border-radius:6px;font-size:11px;white-space:pre-wrap;word-break:break-all;max-height:110px;overflow:auto">${esc(psInstallCmd)}</pre>
            </div>`
          : ''
      }

      <form id="conn-create-form" class="stack-sm" style="border:1px solid var(--border);padding:12px;border-radius:8px">
        <div class="grid-3" style="gap:10px">
          <div class="field">
            <label>Nome do Agente</label>
            <input id="conn-name" required placeholder="Ex.: Servidor Principal / Caixa Backup" />
          </div>
          <div class="field">
            <label>Sistema / Banco ERP</label>
            <select id="conn-erp">
              <option value="ecocentauro_firebird">EcoCentauro (Firebird)</option>
              <option value="eptus_mysql">Eptus (MySQL)</option>
              <option value="xml_folder">Pasta XML Local</option>
              <option value="custom_sql">SQL Customizado</option>
            </select>
          </div>
          <div class="field">
            <label>Observações</label>
            <input id="conn-notes" placeholder="Ex.: Caminho .fdb ou IP interno" />
          </div>
        </div>
        <button type="submit" class="btn btn-primary btn-sm">Adicionar Agente / Gerar Token</button>
      </form>

      <div id="conn-edit-box" class="hidden" style="border:1px solid #3b82f6;background:#eff6ff;padding:12px;border-radius:8px">
        <form id="conn-edit-form" class="stack-sm">
          <input type="hidden" id="ce-id" />
          <div class="row-gap" style="justify-content:space-between">
            <strong>Editar Conector</strong>
            <button type="button" id="ce-cancel" class="btn btn-ghost btn-sm">Cancelar</button>
          </div>
          <div class="grid-3" style="gap:10px">
            <div class="field">
              <label>Nome do Agente</label>
              <input id="ce-name" required />
            </div>
            <div class="field">
              <label>Sistema / Banco ERP</label>
              <select id="ce-erp">
                <option value="ecocentauro_firebird">EcoCentauro (Firebird)</option>
                <option value="eptus_mysql">Eptus (MySQL)</option>
                <option value="xml_folder">Pasta XML Local</option>
                <option value="custom_sql">SQL Customizado</option>
              </select>
            </div>
            <div class="field">
              <label>Observações</label>
              <input id="ce-notes" />
            </div>
          </div>
          <button type="submit" class="btn btn-primary btn-sm">Salvar Alterações</button>
        </form>
      </div>

      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Agente / ERP</th>
              <th>Status</th>
              <th>Host / Fila SQLite</th>
              <th>Último Heartbeat / Sync</th>
              <th>Ações</th>
            </tr>
          </thead>
          <tbody>
            ${
              connectors.length === 0
                ? '<tr><td colspan="5" class="muted-sm">Nenhum agente cadastrado para esta empresa.</td></tr>'
                : connectors
                    .map(
                      (c) => `
                  <tr>
                    <td>
                      <strong>${esc(c.name)}</strong>
                      <div class="muted-sm">${esc(erpLabels[c.erp_type] || c.erp_type)} | <span class="mono">${esc(c.token_prefix)}</span></div>
                    </td>
                    <td>
                      ${statusBadge(c.status)}
                      <div class="muted-sm" style="margin-top:4px">
                        Versão: <strong>${c.agent_version ? `v${esc(c.agent_version)}` : '-'}</strong>
                        ${c.update_available ? `<span class="badge badge-em_analise" style="font-size:10px">Nova v${esc(c.latest_agent_version || latestVer)}</span>` : ''}
                      </div>
                    </td>
                    <td>
                      <div class="mono muted-sm">${esc(c.hostname || '-')} ${c.local_ip ? `(${esc(c.local_ip)})` : ''}</div>
                      <div class="muted-sm">Fila offline: <strong>${c.queue_pending || 0}</strong></div>
                    </td>
                    <td>
                      <div class="muted-sm">HB: ${c.last_heartbeat_at ? fmtDate(c.last_heartbeat_at) : '-'}</div>
                      <div class="muted-sm">Sync: ${c.last_sync_at ? fmtDate(c.last_sync_at) : '-'}</div>
                    </td>
                    <td>
                      <div class="row-gap">
                        <button class="btn btn-primary btn-sm" data-conn-admin="${c.id}">Banco &amp; SQLs</button>
                        <button class="btn btn-success btn-sm" data-conn-update="${c.id}" ${c.status !== 'online' ? 'disabled title="Agente precisa estar Online (v1.1.0+)"' : 'title="Baixar nova versão e reiniciar agente remotamente no cliente"'}>Atualizar Agente</button>
                        <button class="btn btn-outline btn-sm" data-conn-edit="${c.id}">Editar</button>
                        <button class="btn btn-outline btn-sm" data-conn-toggle="${c.id}" data-active="${c.active}">${c.active ? 'Desativar' : 'Ativar'}</button>
                        <button class="btn btn-warning btn-sm" data-conn-regen="${c.id}">Novo Token</button>
                        <button class="btn btn-danger btn-sm" data-conn-del="${c.id}">Excluir</button>
                      </div>
                    </td>
                  </tr>
                `
                    )
                    .join('')
            }
          </tbody>
        </table>
      </div>

      <div>
        <h4 style="margin-bottom:8px">Logs Recentes dos Conectores (${logs.length})</h4>
        <div class="table-wrap" style="max-height:220px;overflow:auto">
          <table>
            <thead><tr><th>Data/Hora</th><th>Agente</th><th>Nível</th><th>Evento</th><th>Mensagem</th></tr></thead>
            <tbody>
              ${
                logs.length === 0
                  ? '<tr><td colspan="5" class="muted-sm">Nenhum log registrado ainda.</td></tr>'
                  : logs
                      .map(
                        (l) => `
                    <tr>
                      <td class="muted-sm">${fmtDate(l.created_at)}</td>
                      <td>${esc(l.connector_name)}</td>
                      <td><span class="badge ${l.level === 'error' ? 'badge-danger' : l.level === 'warning' ? 'badge-divergencia' : 'badge-neutral'}">${esc(l.level)}</span></td>
                      <td class="mono muted-sm">${esc(l.event_type)}</td>
                      <td>${esc(l.message)}</td>
                    </tr>
                  `
                      )
                      .join('')
              }
            </tbody>
          </table>
        </div>
      </div>
    </div>
  `,
    true
  );

  document.getElementById('btn-copy-ps-always').addEventListener('click', () => {
    copyTextToClipboard(psInstallCmd, 'Instalador PowerShell (.exe)');
  });
  const btnPsUpdate = document.getElementById('btn-copy-ps-update');
  if (btnPsUpdate) {
    btnPsUpdate.addEventListener('click', () => {
      copyTextToClipboard(psUpdateCmd, 'Atualizador PowerShell (preserva Token)');
    });
  }

  document.querySelectorAll('[data-conn-update]').forEach((b) => {
    b.addEventListener('click', async () => {
      const cid = Number(b.dataset.connUpdate);
      const origText = b.textContent;
      b.disabled = true;
      b.textContent = 'Enviando...';
      try {
        const { command } = await api(`/api/companies/${company.id}/connectors/${cid}/commands`, {
          method: 'POST',
          body: JSON.stringify({ command_type: 'update_agent', payload: {} }),
        });
        toast('Comando de atualização remota enviado! Aguardando o agente baixar e reiniciar (~20s)...', 'info');
        for (let i = 0; i < 20; i += 1) {
          await new Promise((r) => setTimeout(r, 2000));
          const { command: st } = await api(`/api/companies/${company.id}/connectors/${cid}/commands/${command.id}`);
          if (st.status === 'done') {
            toast(st.result?.message || 'Agente atualizado com sucesso! Reiniciando serviço no cliente...', 'success');
            setTimeout(() => openConnectorsModal(company), 3500);
            return;
          }
          if (st.status === 'error') {
            toast(st.result?.error || 'Falha ao atualizar agente remotamente.', 'error');
            b.disabled = false;
            b.textContent = origText;
            return;
          }
        }
        toast('Solicitação enviada (verifique se o agente já está na v1.1.0+; na v1.0.0 use o botão "Copiar Atualizador PowerShell" uma única vez).', 'info');
        await openConnectorsModal(company);
      } catch (err) {
        toast(err.message, 'error');
        b.disabled = false;
        b.textContent = origText;
      }
    });
  });

  if (revealedToken) {
    document.getElementById('btn-copy-token').addEventListener('click', () => {
      copyTextToClipboard(revealedToken, 'Token do Conector');
    });
    document.getElementById('btn-copy-ps').addEventListener('click', () => {
      copyTextToClipboard(psInstallCmd, 'Código PowerShell');
    });
  }

  document.getElementById('conn-create-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await api(`/api/companies/${company.id}/connectors`, {
        method: 'POST',
        body: JSON.stringify({
          name: document.getElementById('conn-name').value,
          erp_type: document.getElementById('conn-erp').value,
          notes: document.getElementById('conn-notes').value,
        }),
      });
      toast('Agente criado! Copie o token ou o comando PowerShell acima.', 'success');
      await openConnectorsModal(company, res.plain_token, res.connector.erp_type);
      await renderCompaniesView();
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  document.querySelectorAll('[data-conn-admin]').forEach((b) => {
    b.addEventListener('click', () => {
      const c = connectors.find((x) => x.id === Number(b.dataset.connAdmin));
      if (c) openConnectorAdminModal(company, c);
    });
  });

  document.querySelectorAll('[data-conn-edit]').forEach((b) => {
    b.addEventListener('click', () => {
      const c = connectors.find((x) => x.id === Number(b.dataset.connEdit));
      if (!c) return;
      document.getElementById('ce-id').value = c.id;
      document.getElementById('ce-name').value = c.name;
      document.getElementById('ce-erp').value = c.erp_type;
      document.getElementById('ce-notes').value = c.notes || '';
      document.getElementById('conn-edit-box').classList.remove('hidden');
    });
  });

  document.getElementById('ce-cancel').addEventListener('click', () => {
    document.getElementById('conn-edit-box').classList.add('hidden');
  });

  document.getElementById('conn-edit-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const cid = document.getElementById('ce-id').value;
      await api(`/api/companies/${company.id}/connectors/${cid}`, {
        method: 'PUT',
        body: JSON.stringify({
          name: document.getElementById('ce-name').value,
          erp_type: document.getElementById('ce-erp').value,
          notes: document.getElementById('ce-notes').value,
        }),
      });
      toast('Conector atualizado!', 'success');
      await openConnectorsModal(company);
      await renderCompaniesView();
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  document.querySelectorAll('[data-conn-toggle]').forEach((b) => {
    b.addEventListener('click', async () => {
      try {
        await api(`/api/companies/${company.id}/connectors/${b.dataset.connToggle}`, {
          method: 'PUT',
          body: JSON.stringify({ active: b.dataset.active !== 'true' }),
        });
        await openConnectorsModal(company);
        await renderCompaniesView();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  });

  document.querySelectorAll('[data-conn-regen]').forEach((b) => {
    b.addEventListener('click', async () => {
      try {
        const res = await api(`/api/companies/${company.id}/connectors/${b.dataset.connRegen}/regenerate-token`, {
          method: 'POST',
          body: '{}',
        });
        toast('Novo token gerado!', 'success');
        await openConnectorsModal(company, res.plain_token, res.connector.erp_type);
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  });

  document.querySelectorAll('[data-conn-del]').forEach((b) => {
    b.addEventListener('click', async () => {
      try {
        await api(`/api/companies/${company.id}/connectors/${b.dataset.connDel}`, { method: 'DELETE' });
        toast('Agente removido.', 'info');
        await openConnectorsModal(company);
        await renderCompaniesView();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  });
}

async function openConnectorAdminModal(company, connector) {
  const { queries } = await api(`/api/companies/${company.id}/connectors/${connector.id}/queries`);
  const cfg = connector.db_config || {};
  const tables = connector.discovered_tables || [];
  let lastQueryResult = null;

  openModal(
    `Administração Remota do Conector — ${connector.name} (${company.razao_social})`,
    `
    <div class="stack-md">
      <div class="alert alert-info">
        Configure aqui o banco de dados, senha e pasta XML. O agente local recebe essas configurações automaticamente pelo <strong>Token</strong>, sem precisar configurar o banco no servidor do cliente.
      </div>

      <form id="ca-db-form" class="stack-sm" style="border:1px solid var(--border);padding:12px;border-radius:8px">
        <div style="font-weight:700">1. Conexão com Banco Local &amp; Pasta XML</div>
        <div class="grid-3" style="gap:10px">
          <div class="field">
            <label>Sistema / ERP</label>
            <select id="ca-erp">
              <option value="ecocentauro_firebird" ${connector.erp_type === 'ecocentauro_firebird' ? 'selected' : ''}>EcoCentauro (Firebird)</option>
              <option value="eptus_mysql" ${connector.erp_type === 'eptus_mysql' ? 'selected' : ''}>Eptus (MySQL)</option>
              <option value="xml_folder" ${connector.erp_type === 'xml_folder' ? 'selected' : ''}>Pasta XML Local</option>
              <option value="custom_sql" ${connector.erp_type === 'custom_sql' ? 'selected' : ''}>SQL Customizado</option>
            </select>
          </div>
          <div class="field">
            <label>Host / IP do Banco</label>
            <input id="ca-host" value="${esc(cfg.db_host || '127.0.0.1')}" />
          </div>
          <div class="field">
            <label>Porta</label>
            <input id="ca-port" type="number" value="${esc(cfg.db_port || (connector.erp_type === 'eptus_mysql' ? 3306 : 3050))}" />
          </div>
        </div>
        <div class="grid-3" style="gap:10px">
          <div class="field">
            <label>Caminho do .fdb (Firebird) ou Banco (MySQL)</label>
            <input id="ca-db" value="${esc(cfg.db_database || '')}" placeholder="Ex.: C:\\ECOSIS\\DADOS\\ECODADOS.ECO" />
          </div>
          <div class="field">
            <label>Pasta de XMLs do ERP (Vendas/Compras)</label>
            <input id="ca-xml" value="${esc(cfg.xml_path || '')}" placeholder="Ex.: C:\\ecosis\\nfe\\Arquivos\\04\\NFe" />
          </div>
          <div class="field">
            <label>Pasta de PDFs do ERP (opcional — vazio usa a de XMLs)</label>
            <input id="ca-pdf" value="${esc(cfg.pdf_path || '')}" placeholder="Ex.: C:\\ecosis\\nfe\\Arquivos\\04\\NFe" />
          </div>
        </div>
        <div class="grid-2" style="gap:10px">
          <div class="field">
            <label>Usuário do Banco</label>
            <input id="ca-user" value="${esc(cfg.db_user || 'SYSDBA')}" />
          </div>
          <div class="field">
            <label>Senha do Banco ${cfg.has_db_password ? '(já cadastrada — deixe vazio para manter)' : ''}</label>
            <input id="ca-pass" type="password" placeholder="••••••••" />
          </div>
        </div>
        <div class="grid-2" style="gap:10px">
          <div class="field">
            <label>Query Automática de Produtos (opcional)</label>
            <textarea id="ca-prod-sql" rows="2" placeholder="SELECT FIRST 200 CODIGO AS erp_code, DESCRICAO AS description, NCM AS ncm FROM PRODUTOS">${esc(cfg.products_query || '')}</textarea>
          </div>
          <div class="field">
            <label>Query Automática de NF-es (opcional)</label>
            <textarea id="ca-inv-sql" rows="2" placeholder="SELECT ... AS access_key, ... AS raw_xml">${esc(cfg.invoices_query || '')}</textarea>
          </div>
        </div>
        <label class="row-gap" style="cursor:pointer;font-size:13px;margin:4px 0">
          <input type="checkbox" id="ca-auto-update" ${cfg.auto_update !== false ? 'checked' : ''} />
          <span><strong>Atualização Automática pelo Servidor:</strong> manter o agente do cliente sempre na última versão sem precisar acessar o servidor local</span>
        </label>
        <div class="row-gap">
          <button type="submit" class="btn btn-primary btn-sm">Salvar Configuração Remota</button>
          <button type="button" id="ca-test-db" class="btn btn-warning btn-sm">Testar Banco &amp; Listar Tabelas no Agente</button>
        </div>
        <div id="ca-tables-box" class="muted-sm" style="margin-top:6px;max-height:110px;overflow:auto">
          ${tables.length > 0 ? `<strong>Tabelas descobertas (${tables.length}):</strong> <span class="mono">${esc(tables.join(', '))}</span>` : 'Nenhuma tabela listada ainda.'}
        </div>
      </form>

      <div style="border:1px solid var(--border);padding:12px;border-radius:8px" class="stack-sm">
        <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap">
          <strong>2. SQLs Predefinidos &amp; Consulta Remota (Exportar Excel)</strong>
          <button type="button" id="ca-export-excel" class="btn btn-success btn-sm" disabled>Exportar Resultado para Excel (.csv)</button>
        </div>

        <form id="ca-save-sql-form" class="grid-4" style="gap:8px;align-items:end">
          <div class="field">
            <label>Tipo / Destino no FiscoTotal</label>
            <select id="ca-sql-role">
              <option value="produtos">Produtos</option>
              <option value="compra_fiscal">Compra Fiscal</option>
              <option value="compra_cupom">Compra Cupom</option>
              <option value="venda_fiscal">Venda Fiscal</option>
              <option value="venda_cupom">Venda Cupom</option>
              <option value="custom" selected>Consulta Personalizada</option>
            </select>
          </div>
          <div class="field">
            <label>Nome do SQL / Dataset</label>
            <input id="ca-sql-name" required placeholder="Ex.: Vendas 6 Anos / Produtos" />
          </div>
          <div class="field">
            <label>Sincronização Automática</label>
            <select id="ca-sql-interval">
              <option value="0">Manual (só sob demanda)</option>
              <option value="5">A cada 5 minutos</option>
              <option value="15" selected>A cada 15 minutos</option>
              <option value="60">A cada 1 hora</option>
              <option value="360">A cada 6 horas</option>
              <option value="1440">Diária (24 horas)</option>
            </select>
          </div>
          <div class="row-gap">
            <button type="button" id="ca-fill-template" class="btn btn-outline btn-sm" title="Preencher SQL modelo para este tipo">Modelo 6 Anos</button>
            <button type="submit" class="btn btn-primary btn-sm">Salvar SQL</button>
          </div>
        </form>
        <input type="hidden" id="ca-sql-desc" value="" />

        <div class="field">
          <label>SQL de Consulta (somente SELECT / WITH / SHOW)</label>
          <textarea id="ca-sql-text" rows="3" class="mono" placeholder="SELECT FIRST 100 * FROM PRODUTOS"></textarea>
        </div>
        <div class="row-gap">
          <button type="button" id="ca-run-sql" class="btn btn-primary btn-sm">Executar SQL no Cliente</button>
          <span id="ca-sql-status" class="muted-sm"></span>
        </div>

        <div class="table-wrap" style="max-height:170px;overflow:auto">
          <table>
            <thead><tr><th>Dataset / SQL</th><th>Sync Automático</th><th>Dados no FiscoTotal</th><th>Ações</th></tr></thead>
            <tbody>
              ${
                queries.length === 0
                  ? '<tr><td colspan="4" class="muted-sm">Nenhum SQL cadastrado ainda.</td></tr>'
                  : queries
                      .map(
                        (q) => `
                    <tr>
                      <td>
                        <strong>${esc(q.name)}</strong>
                        <div class="muted-sm"><span class="badge badge-neutral" style="font-size:10px">${esc(q.query_role || 'custom')}</span> ${esc(q.description || '')}</div>
                      </td>
                      <td>
                        ${Number(q.sync_interval_minutes || 0) > 0 ? `<span class="badge badge-pronta_entrada">A cada ${q.sync_interval_minutes} min</span>` : '<span class="badge badge-neutral">Manual</span>'}
                      </td>
                      <td class="muted-sm">
                        <strong>${q.snapshot_rows || 0}</strong> linha(s)
                        ${q.collected_at ? `<div>${fmtDate(q.collected_at)}</div>` : ''}
                        ${q.last_error ? `<div style="color:#dc2626">${esc(q.last_error)}</div>` : ''}
                      </td>
                      <td>
                        <div class="row-gap">
                          <button type="button" class="btn btn-outline btn-sm" data-sql-load="${q.id}">Editar</button>
                          <button type="button" class="btn btn-success btn-sm" data-sql-snap="${q.id}">Ver Dados</button>
                          <button type="button" class="btn btn-primary btn-sm" data-sql-exec="${q.id}">Sincronizar Agora</button>
                          <button type="button" class="btn btn-danger btn-sm" data-sql-del="${q.id}">Excluir</button>
                        </div>
                      </td>
                    </tr>
                  `
                      )
                      .join('')
              }
            </tbody>
          </table>
        </div>

        <div id="ca-sql-result" class="table-wrap" style="max-height:240px;overflow:auto"></div>
      </div>
    </div>
  `,
    true
  );

  async function pollCommand(cmdId, statusEl, onDone) {
    for (let i = 0; i < 20; i += 1) {
      await new Promise((r) => setTimeout(r, 1500));
      const { command } = await api(`/api/companies/${company.id}/connectors/${connector.id}/commands/${cmdId}`);
      if (command.status === 'done') {
        onDone(null, command.result);
        return;
      }
      if (command.status === 'error') {
        onDone(command.result?.error || 'Erro ao executar no agente.');
        return;
      }
      if (statusEl) statusEl.textContent = `Aguardando agente responder (${i + 1}/20)...`;
    }
    onDone('Tempo limite aguardando resposta do agente (verifique se o agente está Online).');
  }

  document.getElementById('ca-db-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await api(`/api/companies/${company.id}/connectors/${connector.id}/config`, {
        method: 'PUT',
        body: JSON.stringify({
          erp_type: document.getElementById('ca-erp').value,
          db_host: document.getElementById('ca-host').value,
          db_port: Number(document.getElementById('ca-port').value || 3050),
          db_database: document.getElementById('ca-db').value,
          xml_path: document.getElementById('ca-xml').value,
          pdf_path: document.getElementById('ca-pdf') ? document.getElementById('ca-pdf').value : '',
          db_user: document.getElementById('ca-user').value,
          db_password: document.getElementById('ca-pass').value || undefined,
          products_query: document.getElementById('ca-prod-sql').value,
          invoices_query: document.getElementById('ca-inv-sql').value,
          auto_update: document.getElementById('ca-auto-update') ? document.getElementById('ca-auto-update').checked : true,
        }),
      });
      connector = res.connector;
      toast('Configuração salva! O agente receberá automaticamente no próximo ciclo (até 15s).', 'success');
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  document.getElementById('ca-test-db').addEventListener('click', async () => {
    const box = document.getElementById('ca-tables-box');
    box.textContent = 'Enviando comando de teste/descoberta de tabelas para o agente...';
    try {
      const { command } = await api(`/api/companies/${company.id}/connectors/${connector.id}/commands`, {
        method: 'POST',
        body: JSON.stringify({ command_type: 'discover_tables', payload: {} }),
      });
      await pollCommand(command.id, box, (errMsg, result) => {
        if (errMsg) {
          box.innerHTML = `<span class="badge badge-danger">${esc(errMsg)}</span>`;
          return;
        }
        const tbls = result.tables || [];
        box.innerHTML = tbls.length === 0
          ? 'Conexão OK, nenhuma tabela encontrada.'
          : `<strong>Conexão OK! Tabelas (${tbls.length}):</strong> <span class="mono">${esc(tbls.join(', '))}</span>`;
      });
    } catch (err) {
      box.innerHTML = `<span class="badge badge-danger">${esc(err.message)}</span>`;
    }
  });

  document.getElementById('ca-fill-template').addEventListener('click', () => {
    const role = document.getElementById('ca-sql-role').value;
    const isMy = connector.erp_type === 'eptus_mysql';
    const d6 = new Date();
    d6.setFullYear(d6.getFullYear() - 6);
    const dt6 = d6.toISOString().slice(0, 10);
    const templates = {
      produtos: isMy
        ? 'SELECT codigo AS CODIGO, descricao AS DESCRICAO, estoque AS ESTOQUE, ean AS COD_BARRAS, ncm AS NCM, preco_venda AS PRECO_VENDA, custo AS CUSTO_FINAL FROM produtos LIMIT 5000'
        : 'SELECT FIRST 5000 P.PRODUTO AS CODIGO, PG.DESCRICAO AS DESCRICAO, P.ESTDISPONIVEL AS ESTOQUE, PG.CODIGOBARRA AS COD_BARRAS, PG.CLASSIFICACAOFISCAL AS NCM, PG.CODIGOFABRICA AS COD_FABRICA, PG.REFERENCIA AS REFERENCIA, P.CUSTOFABRICA AS CUSTO_FABRICA, P.CUSTOFINAL AS CUSTO_FINAL, P.MARGEMLUCRO AS MARGEM, P.PRPRATICADO AS PRECO_VENDA, P.ATIVO AS ATIVO FROM TESTPRODUTO P INNER JOIN TESTPRODUTOGERAL PG ON PG.CODIGO = P.PRODUTO WHERE P.ATIVO = \'S\'',
      compra_fiscal: `SELECT FIRST 5000 NF AS NUMERO_NF, CHAVE AS CHAVE_NFE, EMISSAO AS DATA_EMISSAO, FORNECEDOR AS FORNECEDOR, PRODUTO AS CODIGO, DESCRICAO AS DESCRICAO, NCM AS NCM, CFOP AS CFOP, CST AS CST, QTDE AS QUANTIDADE, VLUNIT AS VL_UNITARIO, VLTOTAL AS VL_TOTAL, VLICMS AS VL_ICMS, VLST AS VL_ICMS_ST FROM COMPRAS_ITENS WHERE EMISSAO >= '${dt6}'`,
      compra_cupom: `SELECT FIRST 5000 DOC_ID AS NUMERO_DOC, DATA AS DATA_EMISSAO, FORNECEDOR AS FORNECEDOR, PRODUTO AS CODIGO, DESCRICAO AS DESCRICAO, NCM AS NCM, QTDE AS QUANTIDADE, VLUNIT AS VL_UNITARIO, VLTOTAL AS VL_TOTAL FROM COMPRAS_CUPOM WHERE DATA >= '${dt6}'`,
      venda_fiscal: isMy
        ? `SELECT NF AS NUMERO_NF, SERIE AS SERIE, CHAVE AS CHAVE_NFE, EMISSAO AS DATA_EMISSAO, CLIENTE AS CLIENTE, PRODUTO AS CODIGO, DESCRICAO AS DESCRICAO, NCM AS NCM, CFOP AS CFOP, CST AS CST, QTDE AS QUANTIDADE, VLUNIT AS VL_UNITARIO, VLTOTAL AS VL_TOTAL, VLICMS AS VL_ICMS, VLST AS VL_ICMS_ST FROM VENDAS_ITENS WHERE EMISSAO >= '${dt6}' LIMIT 5000`
        : `SELECT FIRST 5000 LPAD(TRIM(CAST(P.NOTANFE AS VARCHAR(10))), 7, '0') AS NUMERO_NF, TRIM(CAST(P.SERIENFE AS VARCHAR(5))) AS SERIE, TRIM(P.NUMERODUNFE) AS CHAVE_NFE, P.NFDATA AS DATA_EMISSAO, P.CODIGO AS PEDIDO, P.CLIENTE AS COD_CLIENTE, COALESCE(CG.NOME, P.CLIENTENOME) AS CLIENTE, TRIM(COALESCE(CG.CPFCNPJ, P.CPFCNPJCONSUMIDOR, '')) AS CPF_CNPJ, TRIM(COALESCE(CG.RGIE, '')) AS IE_CLIENTE, TRIM(COALESCE(CID.ESTADO, '')) AS UF, P.VALORBRUTO AS VL_PRODUTOS_NF, COALESCE(P.FRETE, 0) AS VL_FRETE_NF, COALESCE(P.SEGURO, 0) AS VL_SEGURO_NF, COALESCE(P.DESPESAS, 0) AS VL_DESPESAS_NF, COALESCE(P.VALORDESCONTO, 0) AS VL_DESCONTO_NF, COALESCE(NULLIF(P.VALORTOTALNOTA, 0), P.VALORLIQUIDO) AS VL_TOTAL_NF, (SELECT COUNT(*) FROM TVENPRODUTO I2 WHERE I2.EMPRESA = I.EMPRESA AND I2.PEDIDO = I.PEDIDO AND COALESCE(I2.QTDECANCELADA, 0) = 0 AND I2.IDENTIFICADOR <= I.IDENTIFICADOR) AS NUM_ITEM, I.PRODUTO AS CODIGO, COALESCE(NULLIF(TRIM(I.DESCRICAOEDITADA), ''), PG.DESCRICAO) AS DESCRICAO, CASE WHEN TRIM(COALESCE(PG.CODIGOBARRA, '')) STARTING WITH '999' OR TRIM(COALESCE(PG.CODIGOBARRA, '')) = '' THEN 'SEM GTIN' ELSE TRIM(PG.CODIGOBARRA) END AS COD_BARRAS, COALESCE(NULLIF(TRIM(I.NCM), ''), PG.CLASSIFICACAOFISCAL) AS NCM, COALESCE(NULLIF(TRIM(I.CFOP), ''), P.CFOP) AS CFOP, CASE WHEN COALESCE(EMP.CODIGOCRT, 3) IN (1, 4) AND TRIM(COALESCE(I.CSOSN, '')) <> '' THEN TRIM(I.CSOSN) WHEN CHAR_LENGTH(TRIM(COALESCE(I.CSF, ''))) = 3 THEN SUBSTRING(TRIM(I.CSF) FROM 2 FOR 2) ELSE TRIM(COALESCE(I.CSF, '')) END AS CST, COALESCE(NULLIF(TRIM(I.EMBALAGEM), ''), PG.EMBALAGEM) AS UNIDADE, I.QTDE AS QUANTIDADE, I.PRVENDIDO AS VL_UNITARIO, ROUND(I.QTDE * I.PRVENDIDO, 2) AS VL_BRUTO_ITEM, COALESCE(I.VLRDESC, 0) AS VL_DESCONTO, COALESCE(I.FRETE, 0) AS VL_FRETE_ITEM, COALESCE(I.SEGURO, 0) AS VL_SEGURO_ITEM, COALESCE(I.DESPESAS, 0) AS VL_DESPESAS_ITEM, I.VLRLIQUIDO AS VL_TOTAL, COALESCE(I.BASETRIBUTADO, 0) AS BC_ICMS, COALESCE(I.ALIQUOTAICMS, 0) AS ALIQ_ICMS, COALESCE(I.ICMSPROPRIO, 0) AS VL_ICMS, COALESCE(I.BASESUBST, 0) AS BC_ICMS_ST, COALESCE(I.ALIQUOTAICMSSUBST, 0) AS ALIQ_ICMS_ST, COALESCE(I.ICMSDEVIDO, 0) AS VL_ICMS_ST, COALESCE(I.IPIVALOR, 0) AS VL_IPI, COALESCE(I.VALORPIS, 0) AS VL_PIS, COALESCE(I.VALORCOFINS, 0) AS VL_COFINS, TRIM(COALESCE(IB.CSTIBSCBS, '')) AS IBSCBS_CST, TRIM(COALESCE(IB.CCLASSTRIBIBSCBS, '')) AS C_CLASS_TRIB, COALESCE(IB.VBCIBSCBS, 0) AS VL_BC_IBSCBS, COALESCE(IB.VIBS, 0) AS VL_IBS, COALESCE(IB.VCBS, 0) AS VL_CBS, COALESCE(IB.VIS, 0) AS VL_IS FROM TVENPEDIDO P INNER JOIN TGEREMPRESA EMP ON EMP.CODIGO = P.EMPRESA INNER JOIN TVENPRODUTO I ON I.EMPRESA = P.EMPRESA AND I.PEDIDO = P.CODIGO LEFT JOIN TESTPRODUTOGERAL PG ON PG.CODIGO = I.PRODUTO LEFT JOIN TRECCLIENTEGERAL CG ON CG.CODIGO = P.CLIENTE LEFT JOIN TGERCIDADE CID ON CID.CODIGO = CG.CIDADE LEFT JOIN TVENPRODUTOIBSCBSIS IB ON IB.EMPRESA = I.EMPRESA AND IB.PEDIDO = I.PEDIDO AND IB.IDENTIFICADOR = I.IDENTIFICADOR WHERE P.EMPRESA = '04' AND P.NFELETRONICA = 'S' AND P.NOTANFE IS NOT NULL AND P.NOTANFE > 0 AND P.NFDATA >= '${dt6}' AND P.STATUS = 'EFE' AND COALESCE(P.NFCANCELADA, 'N') <> 'S' AND COALESCE(P.NFCANCELADAAVULSA, 'N') <> 'S' AND COALESCE(P.DENEGADA, 'N') <> 'S' AND COALESCE(P.INUTILIZADA, 'N') <> 'S' AND COALESCE(I.QTDECANCELADA, 0) = 0 ORDER BY P.NOTANFE DESC, I.IDENTIFICADOR ASC`,
      venda_cupom: `SELECT FIRST 5000 COO AS NUMERO_CUPOM, DATA AS DATA_EMISSAO, PRODUTO AS CODIGO, DESCRICAO AS DESCRICAO, NCM AS NCM, QTDE AS QUANTIDADE, VLUNIT AS VL_UNITARIO, VLTOTAL AS VL_TOTAL FROM VENDAS_CUPOM WHERE DATA >= '${dt6}'`,
      custom: 'SELECT FIRST 100 * FROM TESTPRODUTOGERAL',
    };
    document.getElementById('ca-sql-text').value = templates[role] || templates.custom;
    if (!document.getElementById('ca-sql-name').value) {
      document.getElementById('ca-sql-name').value = role;
    }
  });

  document.getElementById('ca-save-sql-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const sqlText = document.getElementById('ca-sql-text').value.trim();
    if (!sqlText) {
      toast('Digite o comando SQL antes de salvar.', 'error');
      return;
    }
    try {
      await api(`/api/companies/${company.id}/connectors/${connector.id}/queries`, {
        method: 'POST',
        body: JSON.stringify({
          name: document.getElementById('ca-sql-name').value,
          query_role: document.getElementById('ca-sql-role').value,
          sync_interval_minutes: Number(document.getElementById('ca-sql-interval').value || 0),
          description: document.getElementById('ca-sql-desc').value,
          sql_text: sqlText,
        }),
      });
      toast('SQL predefinido salvo!', 'success');
      await openConnectorAdminModal(company, connector);
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  async function runSqlRemote(sqlText, queryId = null) {
    const statusEl = document.getElementById('ca-sql-status');
    const resultEl = document.getElementById('ca-sql-result');
    const exportBtn = document.getElementById('ca-export-excel');
    exportBtn.disabled = true;
    resultEl.innerHTML = '';
    statusEl.textContent = 'Enviando SQL para o agente...';
    try {
      const { command } = await api(`/api/companies/${company.id}/connectors/${connector.id}/commands`, {
        method: 'POST',
        body: JSON.stringify({ command_type: 'run_sql', payload: { sql_text: sqlText, query_id: queryId } }),
      });
      await pollCommand(command.id, statusEl, (errMsg, result) => {
        if (errMsg) {
          statusEl.innerHTML = `<span class="badge badge-danger">${esc(errMsg)}</span>`;
          return;
        }
        lastQueryResult = result;
        const cols = result.columns || [];
        const rows = result.rows || [];
        statusEl.textContent = `${rows.length} linha(s) retornada(s)${result.truncated ? ' (limitado a 5000)' : ''}.`;
        if (queryId) {
          const snapBtn = document.querySelector(`[data-sql-snap="${queryId}"]`);
          const cell = snapBtn && snapBtn.closest('tr') ? snapBtn.closest('tr').children[2] : null;
          if (cell) cell.innerHTML = `<strong>${rows.length}</strong> linha(s)<div>${fmtDate(new Date().toISOString())}</div>`;
        }
        if (rows.length === 0) {
          resultEl.innerHTML = '<p class="muted-sm">Consulta executada sem registros.</p>';
          return;
        }
        exportBtn.disabled = false;
        resultEl.innerHTML = `
          <table>
            <thead><tr>${cols.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead>
            <tbody>
              ${rows.slice(0, 200).map((r) => `<tr>${cols.map((c) => `<td class="mono">${esc(r[c] ?? '')}</td>`).join('')}</tr>`).join('')}
            </tbody>
          </table>
        `;
      });
    } catch (err) {
      statusEl.innerHTML = `<span class="badge badge-danger">${esc(err.message)}</span>`;
    }
  }

  document.getElementById('ca-run-sql').addEventListener('click', () => {
    const sqlText = document.getElementById('ca-sql-text').value.trim();
    if (!sqlText) {
      toast('Informe a consulta SQL.', 'error');
      return;
    }
    runSqlRemote(sqlText);
  });

  document.getElementById('ca-export-excel').addEventListener('click', () => {
    if (!lastQueryResult || !lastQueryResult.rows || lastQueryResult.rows.length === 0) return;
    const cols = lastQueryResult.columns || Object.keys(lastQueryResult.rows[0]);
    const csv = [
      cols.join(';'),
      ...lastQueryResult.rows.map((r) => cols.map((c) => `"${String(r[c] ?? '').replace(/"/g, '""')}"`).join(';')),
    ].join('\n');
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `fiscototal-consulta-sql-${connector.id}.csv`;
    a.click();
  });

  document.querySelectorAll('[data-sql-load]').forEach((b) => {
    b.addEventListener('click', () => {
      const q = queries.find((x) => x.id === Number(b.dataset.sqlLoad));
      if (q) {
        document.getElementById('ca-sql-role').value = q.query_role === 'estoque' ? 'produtos' : (q.query_role || 'custom');
        document.getElementById('ca-sql-name').value = q.name;
        document.getElementById('ca-sql-interval').value = String(q.sync_interval_minutes || 0);
        document.getElementById('ca-sql-desc').value = q.description || '';
        document.getElementById('ca-sql-text').value = q.sql_text;
      }
    });
  });

  document.querySelectorAll('[data-sql-snap]').forEach((b) => {
    b.addEventListener('click', async () => {
      const statusEl = document.getElementById('ca-sql-status');
      const resultEl = document.getElementById('ca-sql-result');
      const exportBtn = document.getElementById('ca-export-excel');
      const { snapshot } = await api(`/api/companies/${company.id}/connectors/${connector.id}/queries/${b.dataset.sqlSnap}/snapshot`);
      if (!snapshot || !snapshot.rows || snapshot.rows.length === 0) {
        statusEl.textContent = 'Ainda não há dados coletados para este SQL. Clique em "Sincronizar Agora".';
        resultEl.innerHTML = '';
        exportBtn.disabled = true;
        return;
      }
      lastQueryResult = snapshot;
      const cols = snapshot.columns || Object.keys(snapshot.rows[0]);
      statusEl.textContent = `Snapshot salvo "${snapshot.dataset_name}": ${snapshot.row_count} linha(s) (coletado em ${fmtDate(snapshot.collected_at)}).`;
      exportBtn.disabled = false;
      resultEl.innerHTML = `
        <table>
          <thead><tr>${cols.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead>
          <tbody>
            ${snapshot.rows.slice(0, 200).map((r) => `<tr>${cols.map((c) => `<td class="mono">${esc(r[c] ?? '')}</td>`).join('')}</tr>`).join('')}
          </tbody>
        </table>
      `;
    });
  });

  document.querySelectorAll('[data-sql-exec]').forEach((b) => {
    b.addEventListener('click', () => {
      const q = queries.find((x) => x.id === Number(b.dataset.sqlExec));
      if (q) {
        document.getElementById('ca-sql-text').value = q.sql_text;
        runSqlRemote(q.sql_text, q.id);
      }
    });
  });

  document.querySelectorAll('[data-sql-del]').forEach((b) => {
    b.addEventListener('click', async () => {
      await api(`/api/companies/${company.id}/connectors/${connector.id}/queries/${b.dataset.sqlDel}`, { method: 'DELETE' });
      toast('SQL removido.', 'info');
      await openConnectorAdminModal(company, connector);
    });
  });
}

// ==================== REPORTS & RANKINGS ====================
async function renderReportsView() {
  setHeader(
    'Relatórios, Saldos Tributários e Auditoria Fiscal',
    'Análise de Compras vs Vendas, Saldos de Créditos (ICMS, ST, PIS/COFINS, IBS, CBS), NCM e ClassTrib'
  );

  const qs = new URLSearchParams({
    company_id: state.selectedCompanyId,
    ...(state.reportFrom ? { from: state.reportFrom } : {}),
    ...(state.reportTo ? { to: state.reportTo } : {}),
    ...(state.reportOpType ? { operation_type: state.reportOpType } : {}),
    ...(state.reportDocCat ? { doc_category: state.reportDocCat } : {}),
    ...(state.reportNcm ? { ncm: state.reportNcm } : {}),
    ...(state.reportClassTrib ? { c_class_trib: state.reportClassTrib } : {}),
    ...(state.reportStFilter ? { st_filter: state.reportStFilter } : {}),
  });
  const data = await api(`/api/reports?${qs.toString()}`);
  state.lastReportData = data;
  const bal = data.taxBalances || { compras: {}, vendas: {}, saldo: {} };

  const fmtSaldo = (v) => {
    const num = Number(v || 0);
    const cls = num > 0 ? 'badge-pronta_entrada' : num < 0 ? 'badge-divergencia' : 'badge-neutral';
    const label = num > 0 ? 'Credor' : num < 0 ? 'Devedor' : 'Zerado';
    return `<strong class="mono">${fmtMoney(num)}</strong> <span class="badge ${cls}" style="font-size:10px">${label}</span>`;
  };

  const main = document.getElementById('main-content');
  main.innerHTML = `
    <div class="card">
      <div class="card-header">
        <h3>Saldos Tributários (Créditos em Compras vs Débitos em Vendas)</h3>
        <span class="muted-sm">Compras: ${bal.compras.invoice_count || 0} NF(s) (${fmtMoney(bal.compras.total_value)}) | Vendas: ${bal.vendas.invoice_count || 0} NF(s) (${fmtMoney(bal.vendas.total_value)})</span>
      </div>
      <div id="conn-edit-box" class="hidden" style="border:1px solid #3b82f6;background:#eff6ff;padding:12px;border-radius:8px">
        <form id="conn-edit-form" class="stack-sm">
          <input type="hidden" id="ce-id" />
          <div class="row-gap" style="justify-content:space-between">
            <strong>Editar Conector</strong>
            <button type="button" id="ce-cancel" class="btn btn-ghost btn-sm">Cancelar</button>
          </div>
          <div class="grid-3" style="gap:10px">
            <div class="field">
              <label>Nome do Agente</label>
              <input id="ce-name" required />
            </div>
            <div class="field">
              <label>Sistema / Banco ERP</label>
              <select id="ce-erp">
                <option value="ecocentauro_firebird">EcoCentauro (Firebird)</option>
                <option value="eptus_mysql">Eptus (MySQL)</option>
                <option value="xml_folder">Pasta XML Local</option>
                <option value="custom_sql">SQL Customizado</option>
              </select>
            </div>
            <div class="field">
              <label>Observações</label>
              <input id="ce-notes" />
            </div>
          </div>
          <button type="submit" class="btn btn-primary btn-sm">Salvar Alterações</button>
        </form>
      </div>

      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Tributo</th>
              <th>Créditos (Compras / Entradas)</th>
              <th>Débitos (Vendas / Saídas)</th>
              <th>Saldo Apurado (Crédito − Débito)</th>
            </tr>
          </thead>
          <tbody>
            <tr><td><strong>ICMS</strong></td><td class="mono">${fmtMoney(bal.compras.icms)}</td><td class="mono">${fmtMoney(bal.vendas.icms)}</td><td>${fmtSaldo(bal.saldo.icms)}</td></tr>
            <tr><td><strong>ICMS-ST</strong></td><td class="mono">${fmtMoney(bal.compras.icms_st)}</td><td class="mono">${fmtMoney(bal.vendas.icms_st)}</td><td>${fmtSaldo(bal.saldo.icms_st)}</td></tr>
            <tr><td><strong>IPI</strong></td><td class="mono">${fmtMoney(bal.compras.ipi)}</td><td class="mono">${fmtMoney(bal.vendas.ipi)}</td><td>${fmtSaldo(bal.saldo.ipi)}</td></tr>
            <tr><td><strong>PIS</strong></td><td class="mono">${fmtMoney(bal.compras.pis)}</td><td class="mono">${fmtMoney(bal.vendas.pis)}</td><td>${fmtSaldo(bal.saldo.pis)}</td></tr>
            <tr><td><strong>COFINS</strong></td><td class="mono">${fmtMoney(bal.compras.cofins)}</td><td class="mono">${fmtMoney(bal.vendas.cofins)}</td><td>${fmtSaldo(bal.saldo.cofins)}</td></tr>
            <tr><td><strong>IBS (Reforma)</strong></td><td class="mono">${fmtMoney(bal.compras.ibs)}</td><td class="mono">${fmtMoney(bal.vendas.ibs)}</td><td>${fmtSaldo(bal.saldo.ibs)}</td></tr>
            <tr><td><strong>CBS (Reforma)</strong></td><td class="mono">${fmtMoney(bal.compras.cbs)}</td><td class="mono">${fmtMoney(bal.vendas.cbs)}</td><td>${fmtSaldo(bal.saldo.cbs)}</td></tr>
          </tbody>
        </table>
      </div>
    </div>

    <div class="card">
      <div class="card-header" style="flex-wrap:wrap;gap:10px">
        <div class="row-gap" style="flex-wrap:wrap;gap:10px">
          <div class="field">
            <label>De</label>
            <input id="rep-from" type="date" value="${esc(state.reportFrom)}" />
          </div>
          <div class="field">
            <label>Até</label>
            <input id="rep-to" type="date" value="${esc(state.reportTo)}" />
          </div>
          <div class="field">
            <label>Operação</label>
            <select id="rep-op">
              <option value="" ${!state.reportOpType ? 'selected' : ''}>Todas</option>
              <option value="entrada" ${state.reportOpType === 'entrada' ? 'selected' : ''}>Compras (Entrada)</option>
              <option value="saida" ${state.reportOpType === 'saida' ? 'selected' : ''}>Vendas (Saída)</option>
            </select>
          </div>
          <div class="field">
            <label>Categoria</label>
            <select id="rep-doc-cat">
              <option value="" ${!state.reportDocCat ? 'selected' : ''}>Todas (Fiscal + Cupom)</option>
              <option value="fiscal" ${state.reportDocCat === 'fiscal' ? 'selected' : ''}>Somente Fiscal</option>
              <option value="cupom" ${state.reportDocCat === 'cupom' ? 'selected' : ''}>Somente Cupom</option>
            </select>
          </div>
          <div class="field">
            <label>NCM</label>
            <input id="rep-ncm" placeholder="Ex.: 2202" value="${esc(state.reportNcm)}" style="width:110px" />
          </div>
          <div class="field">
            <label>ClassTrib</label>
            <input id="rep-classtrib" placeholder="Ex.: 000001" value="${esc(state.reportClassTrib)}" style="width:110px" />
          </div>
          <div class="field">
            <label>Situação ST</label>
            <select id="rep-st">
              <option value="" ${!state.reportStFilter ? 'selected' : ''}>Todas</option>
              <option value="st_divergence" ${state.reportStFilter === 'st_divergence' ? 'selected' : ''}>Divergência de ST</option>
              <option value="with_st" ${state.reportStFilter === 'with_st' ? 'selected' : ''}>Com ST</option>
              <option value="without_st" ${state.reportStFilter === 'without_st' ? 'selected' : ''}>Sem ST</option>
            </select>
          </div>
          <button id="rep-apply" class="btn btn-primary btn-sm" style="align-self:flex-end">Filtrar</button>
        </div>
        <button id="rep-csv" class="btn btn-outline btn-sm">Exportar CSV</button>
      </div>

      <div class="tabs">
        <button class="tab-btn ${state.reportSubTab === 'doc_category' ? 'active' : ''}" data-rtab="doc_category">Resumo Fiscal x Cupom</button>
        <button class="tab-btn ${state.reportSubTab === 'ncm_cross' ? 'active' : ''}" data-rtab="ncm_cross">Cruzamento NCM / Grupo</button>
        <button class="tab-btn ${state.reportSubTab === 'item_cross' ? 'active' : ''}" data-rtab="item_cross">Cruzamento Itens</button>
        <button class="tab-btn ${state.reportSubTab === 'period_history' ? 'active' : ''}" data-rtab="period_history">Histórico 6 Anos</button>
        <button class="tab-btn ${state.reportSubTab === 'st_audit' ? 'active' : ''}" data-rtab="st_audit">Auditoria ST</button>
        <button class="tab-btn ${state.reportSubTab === 'ncm' ? 'active' : ''}" data-rtab="ncm">NCM & Créditos</button>
        <button class="tab-btn ${state.reportSubTab === 'classtrib' ? 'active' : ''}" data-rtab="classtrib">ClassTrib, IBS & CBS</button>
        <button class="tab-btn ${state.reportSubTab === 'barcode' ? 'active' : ''}" data-rtab="barcode">Código de Barras</button>
        <button class="tab-btn ${state.reportSubTab === 'values' ? 'active' : ''}" data-rtab="values">Valores</button>
        <button class="tab-btn ${state.reportSubTab === 'suppliers' ? 'active' : ''}" data-rtab="suppliers">Fornecedores</button>
        <button class="tab-btn ${state.reportSubTab === 'audit' ? 'active' : ''}" data-rtab="audit">Chegada vs Fiscal</button>
      </div>

      <div id="report-panel" style="margin-top:16px"></div>
    </div>
  `;

  document.getElementById('rep-apply').addEventListener('click', () => {
    state.reportFrom = document.getElementById('rep-from').value;
    state.reportTo = document.getElementById('rep-to').value;
    state.reportOpType = document.getElementById('rep-op').value;
    state.reportDocCat = document.getElementById('rep-doc-cat').value;
    state.reportNcm = document.getElementById('rep-ncm').value;
    state.reportClassTrib = document.getElementById('rep-classtrib').value;
    state.reportStFilter = document.getElementById('rep-st').value;
    renderReportsView();
  });

  main.querySelectorAll('[data-rtab]').forEach((b) => {
    b.addEventListener('click', () => {
      state.reportSubTab = b.dataset.rtab;
      renderReportsView();
    });
  });

  document.getElementById('rep-csv').addEventListener('click', () => exportCurrentReportCsv(data));

  const panel = document.getElementById('report-panel');
  const maxVal = (arr, field) => Math.max(1, ...arr.map((x) => Number(x[field] || 0)));

  if (state.reportSubTab === 'doc_category') {
    const rows = data.docCategorySummary || [];
    panel.innerHTML = renderRankingTable(
      ['Categoria', 'Qtd Documentos', 'Valor Total', 'ICMS', 'ICMS-ST', 'PIS + COFINS', 'IBS', 'CBS'],
      rows.map((r) => [
        `<strong>${esc(r.label)}</strong>`,
        r.doc_count,
        `<strong>${fmtMoney(r.total_value)}</strong>`,
        fmtMoney(r.total_icms),
        fmtMoney(r.total_icms_st),
        fmtMoney(r.total_pis_cofins),
        fmtMoney(r.total_ibs),
        fmtMoney(r.total_cbs),
      ])
    );
  } else if (state.reportSubTab === 'ncm_cross') {
    const rows = data.ncmCrossReport || [];
    panel.innerHTML = renderRankingTable(
      ['Grupo (4d)', 'NCM', 'Qtd Compra', 'Valor Compras', 'Qtd Venda', 'Valor Vendas', 'Diferença (V−C)', 'ST Compra / Venda', 'IBS + CBS'],
      rows.map((r) => [
        `<span class="mono">${esc(r.ncm_group)}</span>`,
        `<strong class="mono">${esc(r.ncm)}</strong>`,
        Number(r.qtd_comprada).toFixed(2),
        fmtMoney(r.valor_compras),
        Number(r.qtd_vendida).toFixed(2),
        fmtMoney(r.valor_vendas),
        `<strong class="mono">${fmtMoney(r.saldo_valor)}</strong>`,
        `<span class="mono">${fmtMoney(r.icms_st_compra)} / ${fmtMoney(r.icms_st_venda)}</span>`,
        fmtMoney(Number(r.total_ibs || 0) + Number(r.total_cbs || 0)),
      ])
    );
  } else if (state.reportSubTab === 'item_cross') {
    const rows = data.itemCrossReport || [];
    panel.innerHTML = renderRankingTable(
      ['Cód.', 'Produto / Item', 'NCM', 'Estoque Atual', 'Qtd Compra', 'Valor Compras', 'Qtd Venda', 'Valor Vendas', 'Saldo Qtd'],
      rows.map((r) => [
        `<span class="mono">${esc(r.product_code)}</span>`,
        `<strong>${esc(r.description)}</strong>`,
        `<span class="mono">${esc(r.ncm)}</span>`,
        `<strong>${Number(r.estoque_atual || 0).toFixed(2)}</strong>`,
        Number(r.qtd_comprada).toFixed(2),
        fmtMoney(r.valor_compras),
        Number(r.qtd_vendida).toFixed(2),
        fmtMoney(r.valor_vendas),
        `<strong class="mono">${Number(r.saldo_qtd).toFixed(2)}</strong>`,
      ])
    );
  } else if (state.reportSubTab === 'period_history') {
    const rows = data.periodHistory || [];
    panel.innerHTML = renderRankingTable(
      ['Período (Mês)', 'Compra Fiscal', 'Compra Cupom', 'Total Compras', 'Venda Fiscal', 'Venda Cupom', 'Total Vendas', 'Docs'],
      rows.map((r) => [
        `<strong class="mono">${esc(r.period)}</strong>`,
        fmtMoney(r.compra_fiscal),
        fmtMoney(r.compra_cupom),
        `<strong>${fmtMoney(r.total_compras)}</strong>`,
        fmtMoney(r.venda_fiscal),
        fmtMoney(r.venda_cupom),
        `<strong>${fmtMoney(r.total_vendas)}</strong>`,
        r.total_docs,
      ])
    );
  } else if (state.reportSubTab === 'st_audit') {
    const rows = data.stAuditItems || [];
    const stBadge = (s) => {
      if (s === 'COMPRA_SEM_ST_DEVIDO') return '<span class="badge badge-divergencia">Compra s/ ST (Deveria ter ST)</span>';
      if (s === 'VENDA_SEM_ST_DEVIDO') return '<span class="badge badge-divergencia">Venda s/ ST (Deveria ter ST)</span>';
      if (s === 'COM_ST') return '<span class="badge badge-pronta_entrada">Com ST</span>';
      return '<span class="badge badge-neutral">Sem ST</span>';
    };
    panel.innerHTML = renderRankingTable(
      ['NF-e / Op.', 'Emissão', 'Produto / Item', 'NCM / CST', 'ClassTrib', 'Valor Item', 'ICMS-ST', 'IBS / CBS', 'Auditoria ST', 'Ação'],
      rows.map((r) => [
        `<strong>#${esc(r.nfe_number)}</strong> <div><span class="badge ${r.operation_type === 'saida' ? 'badge-em_analise' : 'badge-neutral'}">${r.operation_type === 'saida' ? 'VENDA' : 'COMPRA'}</span></div>`,
        fmtDate(r.issued_at),
        `<strong>${esc(r.description)}</strong><div class="muted-sm">${esc(r.company_name)}</div>`,
        `<span class="mono">${esc(r.ncm || '-')}</span><div class="muted-sm mono">CST: ${esc(r.cst_csosn || '-')}</div>`,
        `<span class="mono">${esc(r.c_class_trib || '-')}</span>`,
        fmtMoney(r.total_value),
        `<strong class="mono">${fmtMoney(r.icms_st_value)}</strong>`,
        `<div class="mono muted-sm">IBS: ${fmtMoney(r.ibs_value)}<br>CBS: ${fmtMoney(r.cbs_value)}</div>`,
        stBadge(r.st_audit_status),
        `<button class="btn btn-outline btn-sm" data-open-inv="${r.invoice_id}">Abrir NF</button>`,
      ])
    );
    panel.querySelectorAll('[data-open-inv]').forEach((b) => {
      b.addEventListener('click', () => openInvoiceModal(Number(b.dataset.openInv)));
    });
  } else if (state.reportSubTab === 'classtrib') {
    const rows = data.classTribSummary || [];
    const peak = maxVal(rows, 'total_value');
    panel.innerHTML = renderRankingTable(
      ['cClassTrib', 'CST IBS/CBS', 'Itens', 'NF-es', 'Compras', 'Vendas', 'IBS Total', 'CBS Total', 'Valor Total', 'Participação'],
      rows.map((r) => [
        `<strong class="mono">${esc(r.c_class_trib)}</strong>`,
        `<span class="mono">${esc(r.ibscbs_cst)}</span>`,
        r.item_occurrences,
        r.invoice_count,
        fmtMoney(r.purchase_value),
        fmtMoney(r.sale_value),
        `<strong class="mono">${fmtMoney(r.ibs_value)}</strong>`,
        `<strong class="mono">${fmtMoney(r.cbs_value)}</strong>`,
        `<strong>${fmtMoney(r.total_value)}</strong>`,
        `<div class="bar-track"><div class="bar-fill" style="width:${(Number(r.total_value) / peak) * 100}%"></div></div>`,
      ])
    );
  } else if (state.reportSubTab === 'ncm') {
    const rows = data.ncmRanking;
    const peak = maxVal(rows, 'total_value');
    panel.innerHTML = renderRankingTable(
      ['NCM', 'Itens (c/ ST / s/ ST)', 'Compras', 'Vendas', 'ICMS', 'ICMS-ST', 'PIS+COFINS', 'IBS + CBS', 'Valor Total', 'Participação'],
      rows.map((r) => [
        `<strong class="mono">${esc(r.ncm)}</strong>`,
        `${r.item_occurrences} <span class="muted-sm">(${r.st_items_count || 0} / ${r.without_st_items_count || 0})</span>`,
        fmtMoney(r.purchase_value),
        fmtMoney(r.sale_value),
        fmtMoney(r.icms_value),
        fmtMoney(r.icms_st_value),
        fmtMoney(r.pis_cofins_value),
        fmtMoney(Number(r.ibs_value || 0) + Number(r.cbs_value || 0)),
        `<strong>${fmtMoney(r.total_value)}</strong>`,
        `<div class="bar-track"><div class="bar-fill" style="width:${(Number(r.total_value) / peak) * 100}%"></div></div>`,
      ])
    );
  } else if (state.reportSubTab === 'barcode') {
    const rows = data.barcodeRanking;
    const peak = maxVal(rows, 'total_value');
    panel.innerHTML = renderRankingTable(
      ['EAN / GTIN', 'Produto (Amostra)', 'NCM', 'NF-es', 'Qtd Total', 'Valor Total', 'Participação'],
      rows.map((r) => [
        `<strong class="mono">${esc(r.ean_gtin)}</strong>`,
        esc(r.sample_description || '-'),
        `<span class="mono">${esc(r.ncm || '-')}</span>`,
        r.invoice_count,
        Number(r.total_quantity).toFixed(2),
        `<strong>${fmtMoney(r.total_value)}</strong>`,
        `<div class="bar-track"><div class="bar-fill" style="width:${(Number(r.total_value) / peak) * 100}%"></div></div>`,
      ])
    );
  } else if (state.reportSubTab === 'values') {
    const rows = data.valueRanking;
    const brackets = data.valueBrackets;
    panel.innerHTML = `
      <div class="kpi-grid" style="margin-bottom:16px">
        ${brackets
          .map(
            (b) => `
            <div class="kpi-card">
              <div class="kpi-label">${esc(b.bracket)}</div>
              <div class="kpi-value">${b.invoice_count} NF(s)</div>
              <div class="kpi-sub">${fmtMoney(b.total_value)}</div>
            </div>
          `
          )
          .join('')}
      </div>
      ${renderRankingTable(
        ['NF-e', 'Emissão', 'Empresa', 'Fornecedor', 'Status', 'Valor Total'],
        rows.map((r) => [
          `<strong>#${esc(r.nfe_number)}</strong>`,
          fmtDate(r.issued_at),
          esc(r.company_name),
          `${esc(r.supplier_name)} <div class="mono muted-sm">${esc(fmtCnpj(r.supplier_cnpj))}</div>`,
          statusBadgeHtml(r),
          `<strong>${fmtMoney(r.total_value)}</strong>`,
        ])
      )}
    `;
  } else if (state.reportSubTab === 'suppliers') {
    const rows = data.supplierRanking;
    const peak = maxVal(rows, 'total_value');
    panel.innerHTML = renderRankingTable(
      ['Fornecedor / CNPJ', 'UF', 'Qtd NF-es', 'Com Divergência', 'Ticket Médio', 'Valor Total', 'Participação'],
      rows.map((r) => {
        const divPct = r.invoice_count ? ((r.invoices_with_divergence / r.invoice_count) * 100).toFixed(0) : 0;
        return [
          `<strong>${esc(r.supplier_name)}</strong><div class="mono muted-sm">${esc(fmtCnpj(r.supplier_cnpj))}</div>`,
          esc(r.supplier_uf || '-'),
          r.invoice_count,
          `${r.invoices_with_divergence} (${divPct}%)`,
          fmtMoney(r.avg_ticket),
          `<strong>${fmtMoney(r.total_value)}</strong>`,
          `<div class="bar-track"><div class="bar-fill" style="width:${(Number(r.total_value) / peak) * 100}%"></div></div>`,
        ];
      })
    );
  } else if (state.reportSubTab === 'audit') {
    const rows = data.fiscalAuditReport;
    if (rows.length === 0) {
      panel.innerHTML = '<p class="muted-sm">Nenhuma nota com divergências ou alterações fiscais no período.</p>';
      return;
    }
    panel.innerHTML = `<div class="stack-md">
      ${rows
        .map(
          (r) => `
          <div style="border:1px solid var(--border);border-radius:8px;padding:14px">
            <div class="row-gap" style="justify-content:space-between">
              <div>
                <strong>NF-e #${esc(r.nfe_number)} — ${esc(r.supplier_name)}</strong>
                <span class="muted-sm">(${esc(r.company_name)})</span>
              </div>
              <div class="row-gap">
                ${statusBadgeHtml(r)}
                <strong>${fmtMoney(r.total_value)}</strong>
              </div>
            </div>
            ${r.fiscal_notes ? `<div class="muted-sm" style="margin-top:6px"><strong>Parecer Fiscal:</strong> ${esc(r.fiscal_notes)}</div>` : ''}
            ${
              Array.isArray(r.adjusted_items) && r.adjusted_items.length > 0
                ? `<div class="table-wrap" style="margin-top:8px">
                    <table>
                      <thead>
                        <tr><th>Item</th><th>Como Chegou (Original)</th><th>Alterado pelo Fiscal</th><th>Motivo</th></tr>
                      </thead>
                      <tbody>
                        ${r.adjusted_items
                          .map(
                            (it) => `
                            <tr>
                              <td>#${it.item_number} ${esc(it.description)}</td>
                              <td class="mono">NCM: ${esc(it.original_ncm)} | CFOP: ${esc(it.original_cfop)} | CST: ${esc(it.original_cst_csosn)}</td>
                              <td class="mono"><strong>NCM: ${esc(it.current_ncm)} | CFOP: ${esc(it.current_cfop)} | CST: ${esc(it.current_cst_csosn)}</strong></td>
                              <td>${esc(it.adjustment_reason || '-')}</td>
                            </tr>
                          `
                          )
                          .join('')}
                      </tbody>
                    </table>
                  </div>`
                : ''
            }
          </div>
        `
        )
        .join('')}
    </div>`;
  }
}

function renderRankingTable(headers, rows) {
  if (rows.length === 0) return '<p class="muted-sm">Sem dados para exibir no período selecionado.</p>';
  return `
    <div class="table-wrap">
      <table>
        <thead><tr>${headers.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead>
        <tbody>${rows.map((cols) => `<tr>${cols.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody>
      </table>
    </div>
  `;
}

function exportCurrentReportCsv(data) {
  const tab = state.reportSubTab;
  let rows = [];
  if (tab === 'doc_category') rows = data.docCategorySummary;
  else if (tab === 'ncm_cross') rows = data.ncmCrossReport;
  else if (tab === 'item_cross') rows = data.itemCrossReport;
  else if (tab === 'period_history') rows = data.periodHistory;
  else if (tab === 'st_audit') rows = data.stAuditItems;
  else if (tab === 'classtrib') rows = data.classTribSummary;
  else if (tab === 'ncm') rows = data.ncmRanking;
  else if (tab === 'barcode') rows = data.barcodeRanking;
  else if (tab === 'values') rows = data.valueRanking;
  else if (tab === 'suppliers') rows = data.supplierRanking;
  else rows = data.fiscalAuditReport;

  if (!rows || rows.length === 0) {
    toast('Não há linhas para exportar.', 'error');
    return;
  }
  const keys = Object.keys(rows[0]).filter((k) => typeof rows[0][k] !== 'object' || rows[0][k] === null);
  const csv = [
    keys.join(';'),
    ...rows.map((r) => keys.map((k) => `"${String(r[k] ?? '').replace(/"/g, '""')}"`).join(';')),
  ].join('\n');

  const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `fiscototal-relatorio-${tab}.csv`;
  a.click();
}

// ==================== KNOWLEDGE BASE VIEW (PDFs, URLs, STF/STJ, NCM/CST) ====================
async function renderKnowledgeView() {
  setHeader(
    'Base Legal, Tabelas NCM/CST & Jurisprudência (STF/STJ)',
    'Faça upload de PDFs, CSVs ou cole links públicos de leis, convênios e decisões judiciais para alimentar automaticamente a matriz fiscal'
  );

  const [{ sources }, { companies }] = await Promise.all([
    api('/api/knowledge'),
    api('/api/companies'),
  ]);
  state.companies = companies;

  const main = document.getElementById('main-content');
  main.innerHTML = `
    <div class="grid-2">
      <div class="card">
        <div class="card-header"><h3>Upload de Lei / Tabela NCM / Decisão (PDF, CSV ou Texto)</h3></div>
        <form id="kb-upload-form" class="stack-md">
          <div class="field">
            <label>Título da Norma / Decisão</label>
            <input id="kb-up-title" required placeholder="Ex.: Tema 1093 STF / Convênio ICMS 142/2018 / Tabela NCM-ST" />
          </div>
          <div class="grid-2" style="gap:10px">
            <div class="field">
              <label>Categoria</label>
              <select id="kb-up-cat">
                <option value="stf_stj">Decisão STF / STJ / CARF</option>
                <option value="tabela_ncm_cst">Tabela NCM / CST / ClassTrib</option>
                <option value="convenio_st">Convênio ICMS / Protocolo ST</option>
                <option value="reforma_ibs_cbs">Reforma Tributária (IBS/CBS)</option>
                <option value="legislacao" selected>Legislação / Decreto / Lei</option>
              </select>
            </div>
            <div class="field">
              <label>Órgão / Tribunal</label>
              <select id="kb-up-organ">
                <option value="STF">STF</option>
                <option value="STJ">STJ</option>
                <option value="CONFAZ">CONFAZ</option>
                <option value="RFB">Receita Federal</option>
                <option value="Planalto">Planalto / Congresso</option>
                <option value="SEFAZ">SEFAZ Estadual</option>
                <option value="Outro" selected>Outro</option>
              </select>
            </div>
          </div>
          <div class="field">
            <label>Arquivo (.pdf, .csv ou .txt)</label>
            <input id="kb-up-file" type="file" accept=".pdf,.csv,.txt" />
          </div>
          <div class="field">
            <label>Ou cole o texto / ementa / lista de NCMs aqui</label>
            <textarea id="kb-up-text" rows="3" placeholder="Ex.: NCM 2202.10.00 CEST 03.007.00 CST 060 Substituição Tributária (Convênio ICMS 142/2018) cClassTrib 000001 IBS 10% CBS 5%"></textarea>
          </div>
          <div class="field">
            <label>Aplicar automaticamente na Matriz da Empresa (opcional)</label>
            <select id="kb-up-company">
              <option value="">Não aplicar agora (revisar antes)</option>
              <option value="all">Todas as Empresas Cadastradas</option>
              ${companies.map((c) => `<option value="${c.id}">${esc(fmtCnpj(c.cnpj))} — ${esc(c.razao_social)}</option>`).join('')}
            </select>
          </div>
          <button type="submit" class="btn btn-primary">Processar e Extrair Regras</button>
        </form>
      </div>

      <div class="card">
        <div class="card-header"><h3>Importar de Link Público (Site / Portal Oficial / API)</h3></div>
        <form id="kb-url-form" class="stack-md">
          <div class="alert alert-info">
            Cole links públicos do <strong>Planalto</strong>, <strong>STF</strong>, <strong>STJ</strong>, <strong>CONFAZ</strong>, <strong>Portal NF-e</strong> ou APIs públicas (ex.: <code>https://brasilapi.com.br/api/ncm/v1</code>). O sistema baixa, lê o conteúdo e extrai os NCMs/CSTs/ST/ClassTrib.
          </div>
          <div class="field">
            <label>URL Pública (HTTP/HTTPS)</label>
            <input id="kb-url-link" type="url" required placeholder="https://..." />
          </div>
          <div class="field">
            <label>Título de Identificação</label>
            <input id="kb-url-title" required placeholder="Ex.: Tabela NCM Pública / Decisão STF RE..." />
          </div>
          <div class="grid-2" style="gap:10px">
            <div class="field">
              <label>Categoria</label>
              <select id="kb-url-cat">
                <option value="stf_stj">Decisão STF / STJ / CARF</option>
                <option value="tabela_ncm_cst" selected>Tabela NCM / CST / ClassTrib</option>
                <option value="convenio_st">Convênio ICMS / Protocolo ST</option>
                <option value="reforma_ibs_cbs">Reforma Tributária (IBS/CBS)</option>
                <option value="legislacao">Legislação / Decreto / Lei</option>
              </select>
            </div>
            <div class="field">
              <label>Órgão / Tribunal</label>
              <select id="kb-url-organ">
                <option value="STF">STF</option>
                <option value="STJ">STJ</option>
                <option value="CONFAZ">CONFAZ</option>
                <option value="RFB">Receita Federal</option>
                <option value="Planalto">Planalto</option>
                <option value="SEFAZ">SEFAZ</option>
                <option value="Outro" selected>Outro</option>
              </select>
            </div>
          </div>
          <div class="field">
            <label>Aplicar automaticamente na Matriz da Empresa (opcional)</label>
            <select id="kb-url-company">
              <option value="">Não aplicar agora (revisar antes)</option>
              <option value="all">Todas as Empresas Cadastradas</option>
              ${companies.map((c) => `<option value="${c.id}">${esc(fmtCnpj(c.cnpj))} — ${esc(c.razao_social)}</option>`).join('')}
            </select>
          </div>
          <button type="submit" class="btn btn-success">Buscar Link e Extrair Regras</button>
        </form>
      </div>
    </div>

    <div class="card">
      <div class="card-header"><h3>Fontes Normativas & Decisões Cadastradas (${sources.length})</h3></div>
      <div id="conn-edit-box" class="hidden" style="border:1px solid #3b82f6;background:#eff6ff;padding:12px;border-radius:8px">
        <form id="conn-edit-form" class="stack-sm">
          <input type="hidden" id="ce-id" />
          <div class="row-gap" style="justify-content:space-between">
            <strong>Editar Conector</strong>
            <button type="button" id="ce-cancel" class="btn btn-ghost btn-sm">Cancelar</button>
          </div>
          <div class="grid-3" style="gap:10px">
            <div class="field">
              <label>Nome do Agente</label>
              <input id="ce-name" required />
            </div>
            <div class="field">
              <label>Sistema / Banco ERP</label>
              <select id="ce-erp">
                <option value="ecocentauro_firebird">EcoCentauro (Firebird)</option>
                <option value="eptus_mysql">Eptus (MySQL)</option>
                <option value="xml_folder">Pasta XML Local</option>
                <option value="custom_sql">SQL Customizado</option>
              </select>
            </div>
            <div class="field">
              <label>Observações</label>
              <input id="ce-notes" />
            </div>
          </div>
          <button type="submit" class="btn btn-primary btn-sm">Salvar Alterações</button>
        </form>
      </div>

      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Título / Resumo</th>
              <th>Origem / Órgão</th>
              <th>Regras Extraídas</th>
              <th>Última Sincronização</th>
              <th>Ações</th>
            </tr>
          </thead>
          <tbody>
            ${
              sources.length === 0
                ? '<tr><td colspan="5" class="muted-sm">Nenhuma lei, tabela ou decisão importada ainda.</td></tr>'
                : sources
                    .map(
                      (s) => `
                  <tr>
                    <td>
                      <strong>${esc(s.title)}</strong>
                      <div class="muted-sm">${esc(s.summary || '')}</div>
                      ${s.source_url ? `<div class="mono muted-sm" style="word-break:break-all">${esc(s.source_url)}</div>` : ''}
                    </td>
                    <td>
                      <span class="badge badge-neutral">${esc(s.source_type.toUpperCase())}</span>
                      <span class="badge badge-em_analise">${esc(s.organ || '-')}</span>
                    </td>
                    <td>
                      <strong>${s.extracted_count}</strong> regra(s)
                      <div class="muted-sm">${s.applied_count || 0} aplicada(s)</div>
                    </td>
                    <td>${fmtDate(s.last_synced_at || s.created_at)}</td>
                    <td>
                      <div class="row-gap">
                        <button class="btn btn-primary btn-sm" data-kb-view="${s.id}">Ver Regras & Aplicar</button>
                        ${s.source_url ? `<button class="btn btn-outline btn-sm" data-kb-sync="${s.id}">Atualizar Link</button>` : ''}
                        <button class="btn btn-danger btn-sm" data-kb-del="${s.id}">Excluir</button>
                      </div>
                    </td>
                  </tr>
                `
                    )
                    .join('')
            }
          </tbody>
        </table>
      </div>
    </div>
  `;

  document.getElementById('kb-upload-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const file = document.getElementById('kb-up-file').files[0];
    const rawText = document.getElementById('kb-up-text').value.trim();
    if (!file && !rawText) {
      toast('Envie um arquivo (.pdf, .csv, .txt) ou cole o texto da norma.', 'error');
      return;
    }

    const sendPayload = async (fileBase64, fileName) => {
      try {
        const res = await api('/api/knowledge/upload', {
          method: 'POST',
          body: JSON.stringify({
            title: document.getElementById('kb-up-title').value,
            category: document.getElementById('kb-up-cat').value,
            organ: document.getElementById('kb-up-organ').value,
            file_base64: fileBase64 || null,
            file_name: fileName || null,
            raw_text: rawText || null,
            auto_apply_company_id: document.getElementById('kb-up-company').value || null,
          }),
        });
        toast(`Processado! ${res.rules.length} regra(s) extraída(s).`, 'success');
        await renderKnowledgeView();
      } catch (err) {
        toast(err.message, 'error');
      }
    };

    if (file) {
      const reader = new FileReader();
      reader.onload = () => sendPayload(reader.result, file.name);
      reader.readAsDataURL(file);
    } else {
      await sendPayload(null, null);
    }
  });

  document.getElementById('kb-url-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await api('/api/knowledge/from-url', {
        method: 'POST',
        body: JSON.stringify({
          url: document.getElementById('kb-url-link').value,
          title: document.getElementById('kb-url-title').value,
          category: document.getElementById('kb-url-cat').value,
          organ: document.getElementById('kb-url-organ').value,
          auto_apply_company_id: document.getElementById('kb-url-company').value || null,
        }),
      });
      toast(`Link importado! ${res.rules.length} regra(s) extraída(s).`, 'success');
      await renderKnowledgeView();
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  main.querySelectorAll('[data-kb-view]').forEach((b) => {
    b.addEventListener('click', () => openKnowledgeSourceModal(Number(b.dataset.kbView)));
  });

  main.querySelectorAll('[data-kb-sync]').forEach((b) => {
    b.addEventListener('click', async () => {
      try {
        const res = await api(`/api/knowledge/${b.dataset.kbSync}/sync`, { method: 'POST', body: '{}' });
        toast(`Link atualizado! ${res.rules.length} regra(s) encontrada(s).`, 'success');
        await renderKnowledgeView();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  });

  main.querySelectorAll('[data-kb-del]').forEach((b) => {
    b.addEventListener('click', async () => {
      try {
        await api(`/api/knowledge/${b.dataset.kbDel}`, { method: 'DELETE' });
        toast('Fonte normativa removida.', 'info');
        await renderKnowledgeView();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  });
}

async function openKnowledgeSourceModal(sourceId) {
  const { source, rules } = await api(`/api/knowledge/${sourceId}`);
  const companies = state.companies || [];

  openModal(
    `Regras Extraídas — ${source.title}`,
    `
    <div class="stack-md">
      <div class="alert alert-info">
        <strong>${esc(source.organ || 'Norma')}</strong> — ${esc(source.summary || 'Sem resumo automático.')}
      </div>

      <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;gap:10px;border:1px solid var(--border);padding:10px;border-radius:8px">
        <div class="field" style="flex:1;min-width:220px">
          <label>Aplicar Regras na Matriz NCM/ClassTrib/ST da Empresa:</label>
          <select id="kb-apply-comp">
            <option value="all">Todas as Empresas Cadastradas</option>
            ${companies.map((c) => `<option value="${c.id}">${esc(fmtCnpj(c.cnpj))} — ${esc(c.razao_social)}</option>`).join('')}
          </select>
        </div>
        <button id="kb-apply-all-btn" class="btn btn-success" style="align-self:flex-end">Alimentar Matriz Fiscal (${rules.length} regras)</button>
      </div>

      <div class="table-wrap" style="max-height:360px;overflow:auto">
        <table>
          <thead>
            <tr>
              <th>NCM / CEST</th>
              <th>CST</th>
              <th>cClassTrib</th>
              <th>ST</th>
              <th>IBS / CBS %</th>
              <th>Base Legal / Trecho</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            ${
              rules.length === 0
                ? '<tr><td colspan="7" class="muted-sm">Nenhum NCM específico foi detectado automaticamente no texto.</td></tr>'
                : rules
                    .map(
                      (r) => `
                  <tr>
                    <td><strong class="mono">${esc(r.ncm || '-')}</strong>${r.cest ? `<div class="mono muted-sm">CEST ${esc(r.cest)}</div>` : ''}</td>
                    <td class="mono">${esc(r.cst_csosn || '-')}</td>
                    <td class="mono">${esc(r.c_class_trib || '-')}</td>
                    <td>${r.st_purchase_expected || r.st_sale_expected ? '<span class="badge badge-pronta_entrada">Com ST</span>' : '<span class="muted-sm">Não</span>'}</td>
                    <td class="mono">${Number(r.ibs_rate || 0).toFixed(2)}% / ${Number(r.cbs_rate || 0).toFixed(2)}%</td>
                    <td>
                      <strong>${esc(r.legal_reference || '-')}</strong>
                      <div class="muted-sm">${esc(r.excerpt || '')}</div>
                    </td>
                    <td><span class="badge ${r.status === 'aplicada' ? 'badge-pronta_entrada' : 'badge-neutral'}">${esc(r.status)}</span></td>
                  </tr>
                `
                    )
                    .join('')
            }
          </tbody>
        </table>
      </div>
    </div>
  `,
    true
  );

  document.getElementById('kb-apply-all-btn').addEventListener('click', async () => {
    try {
      const targetComp = document.getElementById('kb-apply-comp').value;
      const res = await api(`/api/knowledge/${source.id}/apply`, {
        method: 'POST',
        body: JSON.stringify({ company_id: targetComp }),
      });
      toast(`Matriz fiscal alimentada! ${res.applied_count} registro(s) aplicado(s) em ${res.companies_updated} empresa(s).`, 'success');
      await openKnowledgeSourceModal(source.id);
      await renderKnowledgeView();
    } catch (err) {
      toast(err.message, 'error');
    }
  });
}

// ==================== OFFLINE AI ACCOUNTING CHAT ====================
async function renderAiChatView() {
  setHeader(
    'Chat IA Contábil (Offline / Isolado na VPS)',
    'Consulte produtos, vendas, compras por NCM, comparativos e saldos tributários com dados reais do PostgreSQL e exporte para Excel'
  );

  if (!Array.isArray(state.aiChatHistory)) state.aiChatHistory = [];
  const status = await api('/api/ai/status');
  const isAdmin = state.user.role === 'admin';

  const formatAiText = (txt) => esc(txt || '').replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');

  const statusBadge = status.online
    ? status.modelInstalled
      ? `<span class="badge badge-pronta_entrada">${esc(status.provider === 'ollama' ? 'Ollama Offline Ativo' : `IA Ativa (${status.provider})`)} — ${esc(status.model)}</span>`
      : `<span class="badge badge-em_analise">Ollama Conectado — Modelo "${esc(status.model)}" ainda não baixado</span>`
    : `<span class="badge badge-neutral">Modo Analítico Local (${esc(status.model || status.provider || 'offline')})</span>`;

  const main = document.getElementById('main-content');
  main.innerHTML = `
    <div class="card stack-md">
      <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;gap:10px">
        <div class="row-gap">
          ${statusBadge}
          <span class="muted-sm">Leitura segura no PostgreSQL</span>
        </div>
        <div class="row-gap">
          <button id="ai-clear-btn" class="btn btn-ghost btn-sm" title="Iniciar nova conversa">Limpar Conversa</button>
          ${
            status.ollamaOnline && !status.modelInstalled && isAdmin && status.provider === 'ollama'
              ? `<button id="ai-pull-btn" class="btn btn-warning btn-sm">Baixar Modelo ${esc(status.model)} (1ª vez)</button>`
              : ''
          }
          ${isAdmin ? `<button id="ai-cfg-btn" class="btn btn-outline btn-sm">Configurar IA / Modelos</button>` : ''}
        </div>
      </div>

      <div class="row-gap" style="flex-wrap:wrap;gap:8px">
        <button class="btn btn-outline btn-sm" data-ai-prompt="Comparativo de compras e vendas por NCM">Comparativo por NCM</button>
        <button class="btn btn-outline btn-sm" data-ai-prompt="Quais os produtos mais vendidos vs comprados?">Produtos Vendidos x Comprados</button>
        <button class="btn btn-outline btn-sm" data-ai-prompt="Mostre os saldos tributários de ICMS, ST, PIS/COFINS, IBS e CBS">Saldos Tributários</button>
        <button class="btn btn-outline btn-sm" data-ai-prompt="Liste os itens de compra e venda sem ICMS-ST">Itens sem ICMS-ST</button>
      </div>

      <div id="ai-chat-feed" class="stack-md" style="max-height:460px;overflow:auto;padding:8px;border:1px solid var(--border);border-radius:8px;background:#f8fafc">
        ${
          state.aiChatHistory.length === 0
            ? '<p class="muted-sm" style="margin:8px">Faça uma pergunta abaixo (ex.: <em>"Qual o total de compra e venda do NCM 7214?"</em> ou <em>"Vendas do produto \'VERGALHAO\'"</em>).</p>'
            : state.aiChatHistory
                .map(
                  (msg, idx) => `
              <div style="padding:12px;border-radius:8px;background:${msg.role === 'user' ? '#eff6ff' : '#ffffff'};border:1px solid var(--border)">
                <div class="row-gap" style="justify-content:space-between;margin-bottom:6px">
                  <strong>${msg.role === 'user' ? 'Contador' : 'Assistente FiscoTotal (' + esc(msg.model || msg.engine || 'analitico-local') + ')'}</strong>
                  <div class="row-gap">
                    ${
                      msg.rows && msg.rows.length > 0
                        ? `<button class="btn btn-success btn-sm" data-ai-csv="${idx}">Exportar Excel (.csv)</button>`
                        : ''
                    }
                    ${
                      msg.role === 'assistant'
                        ? `<button class="btn btn-outline btn-sm" data-ai-pdf="${idx}">Exportar PDF</button>`
                        : ''
                    }
                  </div>
                </div>
                <div style="white-space:pre-wrap;font-size:13.5px;line-height:1.5">${msg.role === 'assistant' ? formatAiText(msg.text) : esc(msg.text)}</div>
                ${
                  msg.sql
                    ? `<details style="margin-top:8px"><summary class="muted-sm" style="cursor:pointer">Ver SQL executado</summary><pre class="mono" style="font-size:11px;background:#0f172a;color:#e2e8f0;padding:8px;border-radius:6px;overflow:auto">${esc(msg.sql)}</pre></details>`
                    : ''
                }
                ${
                  msg.rows && msg.rows.length > 0
                    ? `<div class="table-wrap" style="margin-top:10px;max-height:240px;overflow:auto">
                        <table>
                          <thead><tr>${msg.columns.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead>
                          <tbody>
                            ${msg.rows.slice(0, 100).map((r) => `<tr>${msg.columns.map((c) => `<td class="mono">${esc(r[c] ?? '')}</td>`).join('')}</tr>`).join('')}
                          </tbody>
                        </table>
                      </div>`
                    : ''
                }
              </div>
            `
                )
                .join('')
        }
      </div>

      <form id="ai-chat-form" class="row-gap" style="gap:10px">
        <input id="ai-chat-input" style="flex:1" required placeholder="Pergunte sobre compras, vendas, NCM, produtos, ST, IBS/CBS..." />
        <button id="ai-chat-send" type="submit" class="btn btn-primary">Consultar IA</button>
      </form>
    </div>
  `;

  const pullBtn = document.getElementById('ai-pull-btn');
  if (pullBtn) {
    pullBtn.addEventListener('click', async () => {
      pullBtn.disabled = true;
      pullBtn.textContent = 'Baixando modelo (pode levar alguns minutos)...';
      try {
        await api('/api/ai/pull-model', { method: 'POST', body: '{}' });
        toast('Modelo Ollama baixado e pronto para uso offline!', 'success');
        await renderAiChatView();
      } catch (err) {
        toast(err.message, 'error');
        pullBtn.disabled = false;
        pullBtn.textContent = `Baixar Modelo ${status.model}`;
      }
    });
  }

  document.getElementById('ai-clear-btn').addEventListener('click', () => {
    state.aiChatHistory = [];
    renderAiChatView();
  });

  const cfgBtn = document.getElementById('ai-cfg-btn');
  if (cfgBtn) {
    cfgBtn.addEventListener('click', () => openAiSettingsModal(status));
  }

  main.querySelectorAll('[data-ai-prompt]').forEach((b) => {
    b.addEventListener('click', () => {
      document.getElementById('ai-chat-input').value = b.dataset.aiPrompt;
      document.getElementById('ai-chat-form').requestSubmit();
    });
  });

  main.querySelectorAll('[data-ai-csv]').forEach((b) => {
    b.addEventListener('click', () => {
      const msg = state.aiChatHistory[Number(b.dataset.aiCsv)];
      if (!msg || !msg.rows || msg.rows.length === 0) return;
      const cols = msg.columns || Object.keys(msg.rows[0]);
      const csv = [
        cols.join(';'),
        ...msg.rows.map((r) => cols.map((c) => `"${String(r[c] ?? '').replace(/"/g, '""')}"`).join(';')),
      ].join('\n');
      const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `fiscototal-ia-relatorio.csv`;
      a.click();
    });
  });

  main.querySelectorAll('[data-ai-pdf]').forEach((b) => {
    b.addEventListener('click', async () => {
      const idx = Number(b.dataset.aiPdf);
      const msg = state.aiChatHistory[idx];
      if (!msg) return;
      const prevUser = idx > 0 && state.aiChatHistory[idx - 1]?.role === 'user' ? state.aiChatHistory[idx - 1].text : '';
      try {
        const res = await fetch('/api/ai/export-pdf', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({
            title: 'Relatorio Chat IA Contabil - FiscoTotal',
            question: prevUser,
            answer: msg.text || '',
            columns: msg.columns || [],
            rows: msg.rows || [],
          }),
        });
        if (!res.ok) throw new Error('Falha ao gerar PDF.');
        const blob = await res.blob();
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'fiscototal-ia-relatorio.pdf';
        a.click();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  });

  document.getElementById('ai-chat-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const inp = document.getElementById('ai-chat-input');
    const sendBtn = document.getElementById('ai-chat-send');
    const question = inp.value.trim();
    if (!question) return;

    state.aiChatHistory.push({ role: 'user', text: question });
    sendBtn.disabled = true;
    sendBtn.textContent = 'Analisando...';

    try {
      const historyToSend = state.aiChatHistory.slice(-6, -1).map((m) => ({
        role: m.role,
        text: m.text,
        sql: m.sql || null,
        rows: Array.isArray(m.rows) ? m.rows.slice(0, 150) : [],
      }));
      const res = await api('/api/ai/chat', {
        method: 'POST',
        body: JSON.stringify({ question, company_id: state.selectedCompanyId, history: historyToSend }),
      });
      state.aiChatHistory.push({
        role: 'assistant',
        text: res.answer,
        sql: res.sql,
        columns: res.columns || [],
        rows: res.rows || [],
        engine: res.engine,
        provider: res.provider,
        model: res.model,
      });
      await renderAiChatView();
      const feed = document.getElementById('ai-chat-feed');
      if (feed) feed.scrollTop = feed.scrollHeight;
    } catch (err) {
      toast(err.message, 'error');
      sendBtn.disabled = false;
      sendBtn.textContent = 'Consultar IA';
    }
  });
}

async function openAiSettingsModal(status) {
  const models = status.installedModels || [];
  openModal(
    'Configurar Provedor & Modelos de IA',
    `
    <div class="stack-md">
      <form id="ai-settings-form" class="stack-sm" style="border:1px solid var(--border);padding:12px;border-radius:8px">
        <div class="grid-2" style="gap:10px">
          <div class="field">
            <label>Provedor de IA</label>
            <select id="ais-provider">
              <option value="ollama" ${status.provider === 'ollama' ? 'selected' : ''}>Ollama Offline (VPS Isolada)</option>
              <option value="google" ${status.provider === 'google' ? 'selected' : ''}>Google Gemini (Pago / API)</option>
              <option value="anthropic" ${status.provider === 'anthropic' ? 'selected' : ''}>Anthropic Claude (Pago / API)</option>
              <option value="deepseek" ${status.provider === 'deepseek' ? 'selected' : ''}>DeepSeek (Pago / API)</option>
              <option value="openai" ${status.provider === 'openai' ? 'selected' : ''}>OpenAI / Muse / API Compatível</option>
            </select>
          </div>
          <div class="field">
            <label>Modelo Ativo</label>
            <input id="ais-model" required value="${esc(status.model || 'qwen2.5:3b')}" placeholder="qwen2.5:3b / gemini-2.5-flash / deepseek-chat" />
          </div>
        </div>
        <div id="ais-cloud-fields" class="${status.provider === 'ollama' ? 'hidden' : ''} stack-sm">
          <div class="field">
            <label>API Key ${status.hasApiKey ? '(já cadastrada — deixe vazio para manter)' : ''}</label>
            <input id="ais-key" type="password" placeholder="Cole sua chave API aqui..." />
          </div>
          <div class="field">
            <label>Base URL Customizada (opcional — para Muse, OpenRouter, etc.)</label>
            <input id="ais-base-url" value="${esc(status.customBaseUrl || '')}" placeholder="Ex.: https://api.openai.com/v1" />
          </div>
        </div>
        <button type="submit" class="btn btn-primary btn-sm">Salvar Configuração de IA</button>
      </form>

      <div style="border:1px solid var(--border);padding:12px;border-radius:8px" class="stack-sm">
        <strong>Modelos Ollama Instalados na VPS (${models.length})</strong>
        <div class="row-gap">
          <input id="ais-pull-name" style="flex:1" placeholder="Ex.: qwen2.5:7b, llama3.1:8b, mistral" />
          <button type="button" id="ais-pull-go" class="btn btn-warning btn-sm">Baixar Novo Modelo</button>
        </div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Modelo</th><th>Ações</th></tr></thead>
            <tbody>
              ${
                models.length === 0
                  ? '<tr><td colspan="2" class="muted-sm">Nenhum modelo Ollama baixado ainda.</td></tr>'
                  : models
                      .map(
                        (m) => `
                    <tr>
                      <td class="mono"><strong>${esc(m)}</strong> ${m === status.model && status.provider === 'ollama' ? '<span class="badge badge-pronta_entrada">Ativo</span>' : ''}</td>
                      <td>
                        <div class="row-gap">
                          <button type="button" class="btn btn-outline btn-sm" data-use-model="${esc(m)}">Usar</button>
                          <button type="button" class="btn btn-danger btn-sm" data-del-model="${esc(m)}">Apagar</button>
                        </div>
                      </td>
                    </tr>
                  `
                      )
                      .join('')
              }
            </tbody>
          </table>
        </div>
      </div>
    </div>
  `,
    true
  );

  const provSel = document.getElementById('ais-provider');
  const modelInp = document.getElementById('ais-model');
  const cloudWrap = document.getElementById('ais-cloud-fields');
  const defaultModels = {
    ollama: 'qwen2.5:3b',
    google: 'gemini-2.5-flash',
    anthropic: 'claude-sonnet-4-20250514',
    deepseek: 'deepseek-chat',
    openai: 'gpt-4o-mini',
  };
  provSel.addEventListener('change', () => {
    cloudWrap.classList.toggle('hidden', provSel.value === 'ollama');
    modelInp.value = defaultModels[provSel.value] || modelInp.value;
  });

  document.getElementById('ai-settings-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await api('/api/ai/config', {
        method: 'POST',
        body: JSON.stringify({
          provider: provSel.value,
          model: modelInp.value,
          api_key: document.getElementById('ais-key').value || undefined,
          custom_base_url: document.getElementById('ais-base-url').value,
        }),
      });
      toast('Configuração de IA salva!', 'success');
      closeModal();
      await renderAiChatView();
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  document.getElementById('ais-pull-go').addEventListener('click', async () => {
    const name = document.getElementById('ais-pull-name').value.trim();
    if (!name) return;
    const btn = document.getElementById('ais-pull-go');
    btn.disabled = true;
    btn.textContent = 'Baixando...';
    try {
      await api('/api/ai/pull-model', { method: 'POST', body: JSON.stringify({ model: name }) });
      toast(`Modelo "${name}" baixado!`, 'success');
      const fresh = await api('/api/ai/status');
      await openAiSettingsModal(fresh);
    } catch (err) {
      toast(err.message, 'error');
      btn.disabled = false;
      btn.textContent = 'Baixar Novo Modelo';
    }
  });

  document.querySelectorAll('[data-use-model]').forEach((b) => {
    b.addEventListener('click', async () => {
      await api('/api/ai/config', {
        method: 'POST',
        body: JSON.stringify({ provider: 'ollama', model: b.dataset.useModel }),
      });
      toast(`Modelo ativo alterado para ${b.dataset.useModel}`, 'success');
      closeModal();
      await renderAiChatView();
    });
  });

  document.querySelectorAll('[data-del-model]').forEach((b) => {
    b.addEventListener('click', async () => {
      try {
        await api(`/api/ai/ollama-model/${encodeURIComponent(b.dataset.delModel)}`, { method: 'DELETE' });
        toast(`Modelo "${b.dataset.delModel}" removido.`, 'info');
        const fresh = await api('/api/ai/status');
        await openAiSettingsModal(fresh);
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  });
}

// ==================== ADMIN AUDIT VIEW ====================
async function renderAdminAuditView() {
  setHeader('Auditoria Global do Sistema', 'Registro administrativo de autenticações, cadastros e permissões');
  const { logs } = await api('/api/admin/audit-logs');
  const main = document.getElementById('main-content');
  main.innerHTML = `
    <div class="card">
      <div class="card-header"><h3>Últimos Eventos (${logs.length})</h3></div>
      <div id="conn-edit-box" class="hidden" style="border:1px solid #3b82f6;background:#eff6ff;padding:12px;border-radius:8px">
        <form id="conn-edit-form" class="stack-sm">
          <input type="hidden" id="ce-id" />
          <div class="row-gap" style="justify-content:space-between">
            <strong>Editar Conector</strong>
            <button type="button" id="ce-cancel" class="btn btn-ghost btn-sm">Cancelar</button>
          </div>
          <div class="grid-3" style="gap:10px">
            <div class="field">
              <label>Nome do Agente</label>
              <input id="ce-name" required />
            </div>
            <div class="field">
              <label>Sistema / Banco ERP</label>
              <select id="ce-erp">
                <option value="ecocentauro_firebird">EcoCentauro (Firebird)</option>
                <option value="eptus_mysql">Eptus (MySQL)</option>
                <option value="xml_folder">Pasta XML Local</option>
                <option value="custom_sql">SQL Customizado</option>
              </select>
            </div>
            <div class="field">
              <label>Observações</label>
              <input id="ce-notes" />
            </div>
          </div>
          <button type="submit" class="btn btn-primary btn-sm">Salvar Alterações</button>
        </form>
      </div>

      <div class="table-wrap">
        <table>
          <thead>
            <tr><th>Data/Hora</th><th>Ator</th><th>Ação</th><th>Alvo</th><th>Detalhes</th></tr>
          </thead>
          <tbody>
            ${logs
              .map(
                (l) => `
                <tr>
                  <td>${fmtDate(l.created_at)}</td>
                  <td>${esc(l.actor_name)} <span class="muted-sm">(${esc(l.actor_role)})</span></td>
                  <td><span class="badge badge-neutral">${esc(l.action)}</span></td>
                  <td class="mono">${esc(l.target_type || '-')} #${esc(l.target_id || '-')}</td>
                  <td class="mono">${esc(JSON.stringify(l.details))}</td>
                </tr>
              `
              )
              .join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

// ==================== ADMIN BACKUP & RESTORE VIEW ====================
async function renderBackupView() {
  setHeader(
    'Backup & Restauração do Banco de Dados',
    'Exporte uma cópia completa comprimida (.json.gz) com verificação SHA-256 ou restaure um backup anterior'
  );
  const { counts } = await api('/api/admin/backup/stats');

  const main = document.getElementById('main-content');
  main.innerHTML = `
    <div class="kpi-grid">
      <div class="kpi-card"><div class="kpi-label">Empresas (CNPJs)</div><div class="kpi-value">${counts.companies || 0}</div></div>
      <div class="kpi-card"><div class="kpi-label">Usuários</div><div class="kpi-value">${counts.users || 0}</div></div>
      <div class="kpi-card"><div class="kpi-label">Regras de Negócio</div><div class="kpi-value">${counts.business_rules || 0}</div></div>
      <div class="kpi-card"><div class="kpi-label">Notas Fiscais</div><div class="kpi-value">${counts.invoices || 0}</div><div class="kpi-sub">${counts.invoice_items || 0} item(ns) | ${counts.invoice_history || 0} evento(s)</div></div>
    </div>

    <div class="grid-2">
      <div class="card stack-md">
        <div class="card-header"><h3>Exportar Backup Completo</h3></div>
        <div class="alert alert-info">
          O backup inclui <strong>empresas, certificados digitais A1 criptografados, usuários, vínculos de CNPJ, regras de negócio, notas fiscais (com XML original), itens, histórico de auditoria e logs SEFAZ</strong>, compactado em <code>.json.gz</code> com assinatura de integridade <strong>SHA-256</strong>.
        </div>
        <button id="backup-download-btn" class="btn btn-primary">Baixar Backup Completo (.json.gz)</button>
      </div>

      <div class="card stack-md">
        <div class="card-header"><h3>Restaurar Backup</h3></div>
        <div class="alert alert-warning">
          <strong>Atenção:</strong> A restauração substitui os dados atuais pelos do arquivo enviado dentro de uma transação atômica (se ocorrer qualquer erro ou arquivo corrompido, nada é alterado).
        </div>
        <div class="field">
          <label for="backup-file">Selecionar arquivo de backup (.json.gz ou .json)</label>
          <input id="backup-file" type="file" accept=".gz,.json,application/gzip,application/json" />
        </div>
        <div id="backup-preview-box"></div>
        <button id="backup-restore-btn" class="btn btn-danger" disabled>Restaurar Banco de Dados Agora</button>
      </div>
    </div>
  `;

  document.getElementById('backup-download-btn').addEventListener('click', () => {
    window.open('/api/admin/backup/export', '_blank');
    toast('Download do backup completo iniciado!', 'success');
  });

  let loadedBase64 = null;
  const fileInp = document.getElementById('backup-file');
  const previewBox = document.getElementById('backup-preview-box');
  const restoreBtn = document.getElementById('backup-restore-btn');

  fileInp.addEventListener('change', () => {
    const file = fileInp.files[0];
    loadedBase64 = null;
    restoreBtn.disabled = true;
    previewBox.innerHTML = '';
    if (!file) return;

    const reader = new FileReader();
    reader.onload = async () => {
      try {
        previewBox.innerHTML = '<div class="muted-sm">Validando integridade SHA-256 do backup...</div>';
        const res = await api('/api/admin/backup/inspect', {
          method: 'POST',
          body: JSON.stringify({ archive_base64: reader.result }),
        });
        loadedBase64 = reader.result;
        const m = res.meta;
        const rc = m.row_counts || {};
        previewBox.innerHTML = `
          <div class="alert alert-success">
            <strong>Backup íntegro e válido (SHA-256 verificado)!</strong><br/>
            Data do backup: ${fmtDate(m.created_at)} | Versão: ${esc(m.app_version || '-')}<br/>
            Empresas: <strong>${rc.companies || 0}</strong> | Usuários: <strong>${rc.users || 0}</strong> | Regras: <strong>${rc.business_rules || 0}</strong> | NF-es: <strong>${rc.invoices || 0}</strong> (${rc.invoice_items || 0} itens)
          </div>
        `;
        restoreBtn.disabled = false;
      } catch (err) {
        previewBox.innerHTML = `<div class="alert alert-danger">${esc(err.message)}</div>`;
      }
    };
    reader.readAsDataURL(file);
  });

  restoreBtn.addEventListener('click', async () => {
    if (!loadedBase64) return;
    if (!window.confirm('Tem certeza que deseja substituir os dados atuais pelos dados deste arquivo de backup?')) {
      return;
    }
    try {
      restoreBtn.disabled = true;
      restoreBtn.textContent = 'Restaurando...';
      const res = await api('/api/admin/backup/restore', {
        method: 'POST',
        body: JSON.stringify({ archive_base64: loadedBase64 }),
      });
      const rc = res.restored_counts || {};
      toast(`Restauração concluída: ${rc.companies || 0} empresa(s), ${rc.invoices || 0} NF-e(s)!`, 'success');
      const me = await api('/api/auth/me');
      state.user = me.user;
      state.companies = me.companies;
      renderCompanySelector();
      await renderBackupView();
    } catch (err) {
      toast(err.message, 'error');
      restoreBtn.disabled = false;
      restoreBtn.textContent = 'Restaurar Banco de Dados Agora';
    }
  });
}

// ==================== MANUALS VIEW ====================
function simpleMarkdownToHtml(md) {
  const lines = String(md || '').split('\n');
  let html = '';
  let inCode = false;
  let inList = false;

  for (const raw of lines) {
    if (raw.startsWith('```')) {
      if (!inCode) {
        if (inList) { html += '</ul>'; inList = false; }
        html += '<pre><code>';
        inCode = true;
      } else {
        html += '</code></pre>';
        inCode = false;
      }
      continue;
    }
    if (inCode) {
      html += esc(raw) + '\n';
      continue;
    }
    const line = raw.trimEnd();
    if (!line) {
      if (inList) { html += '</ul>'; inList = false; }
      continue;
    }
    const inline = (t) => esc(t).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');

    if (line.startsWith('### ')) {
      if (inList) { html += '</ul>'; inList = false; }
      html += `<h3>${inline(line.slice(4))}</h3>`;
    } else if (line.startsWith('## ')) {
      if (inList) { html += '</ul>'; inList = false; }
      html += `<h2>${inline(line.slice(3))}</h2>`;
    } else if (line.startsWith('# ')) {
      if (inList) { html += '</ul>'; inList = false; }
      html += `<h1>${inline(line.slice(2))}</h1>`;
    } else if (line.startsWith('- ') || line.startsWith('* ')) {
      if (!inList) { html += '<ul>'; inList = true; }
      html += `<li>${inline(line.slice(2))}</li>`;
    } else {
      if (inList) { html += '</ul>'; inList = false; }
      html += `<p>${inline(line)}</p>`;
    }
  }
  if (inList) html += '</ul>';
  if (inCode) html += '</code></pre>';
  return html;
}

async function renderManualsView() {
  setHeader('Manuais e Documentação Oficial', 'Guias completos de operação, usuário, contador e administrador');
  if (state.manuals.length === 0) {
    const res = await api('/api/manuals');
    state.manuals = res.manuals;
  }
  const active = state.manuals.find((m) => m.id === state.activeManualId) || state.manuals[0];

  const main = document.getElementById('main-content');
  main.innerHTML = `
    <div class="card">
      <div class="tabs">
        ${state.manuals
          .map(
            (m) =>
              `<button class="tab-btn ${m.id === active.id ? 'active' : ''}" data-manual="${m.id}">${esc(m.title)}</button>`
          )
          .join('')}
      </div>
      <div class="markdown-doc" style="margin-top:16px">
        ${simpleMarkdownToHtml(active.content)}
      </div>
    </div>
  `;

  main.querySelectorAll('[data-manual]').forEach((b) => {
    b.addEventListener('click', () => {
      state.activeManualId = b.dataset.manual;
      renderManualsView();
    });
  });
}

// ==================== BOOTSTRAP & EVENTS ====================
document.getElementById('modal-close').addEventListener('click', closeModal);
document.getElementById('modal-backdrop').addEventListener('click', (e) => {
  if (e.target.id === 'modal-backdrop') closeModal();
});

document.getElementById('company-filter').addEventListener('change', (e) => {
  state.selectedCompanyId = e.target.value;
  navigate(state.activeTab);
});

document.getElementById('refresh-btn').addEventListener('click', () => navigate(state.activeTab));

document.getElementById('logout-btn').addEventListener('click', async () => {
  await api('/api/auth/logout', { method: 'POST', body: '{}' }).catch(() => {});
  showLogin();
});

document.querySelectorAll('[data-demo-email]').forEach((b) => {
  b.addEventListener('click', () => {
    document.getElementById('login-email').value = b.dataset.demoEmail;
    document.getElementById('login-password').value = b.dataset.demoPass;
  });
});

document.getElementById('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = document.getElementById('login-error');
  errEl.classList.add('hidden');
  try {
    const res = await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({
        email: document.getElementById('login-email').value,
        password: document.getElementById('login-password').value,
      }),
    });
    state.user = res.user;
    state.companies = res.companies;
    state.selectedCompanyId = 'all';
    state.activeTab = 'dashboard';
    showApp();
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.remove('hidden');
  }
});

(async function init() {
  api('/api/health')
    .then((h) => {
      if (h && h.version) {
        document.querySelectorAll('.app-version').forEach((el) => {
          el.textContent = el.classList.contains('brand-version') ? `Versão ${h.version}` : `v${h.version}`;
        });
      }
    })
    .catch(() => {});

  try {
    const me = await api('/api/auth/me');
    state.user = me.user;
    state.companies = me.companies;
    showApp();
  } catch {
    showLogin();
  }
})();
