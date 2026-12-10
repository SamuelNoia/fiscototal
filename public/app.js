'use strict';

const state = {
  user: null,
  companies: [],
  selectedCompanyId: 'all',
  activeTab: 'dashboard',
  reportSubTab: 'ncm',
  reportFrom: '',
  reportTo: '',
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

function openModal(title, html) {
  document.getElementById('modal-title').textContent = title;
  document.getElementById('modal-body').innerHTML = html;
  document.getElementById('modal-backdrop').classList.remove('hidden');
}

function closeModal() {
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
  ];
  if (role === 'accountant' || role === 'admin') {
    items.push({ id: 'kanban', label: 'Kanban Fiscal' });
    items.push({ id: 'rules', label: 'Regras de Negócio' });
    items.push({ id: 'companies', label: 'Empresas & SEFAZ' });
    items.push({ id: 'users', label: 'Usuários & CNPJs' });
  }
  items.push({ id: 'reports', label: 'Relatórios & Rankings' });
  if (role === 'admin') {
    items.push({ id: 'admin_audit', label: 'Auditoria Global' });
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
    else if (tab === 'kanban') await renderKanban();
    else if (tab === 'rules') await renderRulesView();
    else if (tab === 'companies') await renderCompaniesView();
    else if (tab === 'users') await renderUsersView();
    else if (tab === 'reports') await renderReportsView();
    else if (tab === 'admin_audit') await renderAdminAuditView();
    else if (tab === 'manuals') await renderManualsView();
  } catch (err) {
    main.innerHTML = `<div class="alert alert-danger">${esc(err.message)}</div>`;
  }
}

// ==================== DASHBOARD / OPERATIONAL PANEL ====================
async function renderDashboard() {
  const isAccountant = state.user.role === 'accountant' || state.user.role === 'admin';
  setHeader(
    isAccountant ? 'Painel Geral de Notas Recebidas' : 'Painel de Operação Interna (NF-e)',
    isAccountant
      ? 'Visão consolidada das NF-es capturadas e status do fluxo contábil'
      : 'Acompanhe notas liberadas pelo fiscal, baixe XML/PDF e registre a entrada no sistema'
  );

  const cid = state.selectedCompanyId;
  const [dash, invList] = await Promise.all([
    api(`/api/dashboard?company_id=${encodeURIComponent(cid)}`),
    api(`/api/invoices?company_id=${encodeURIComponent(cid)}`),
  ]);

  const k = dash.kpis;
  const fiscalPendingCount = Number(k.divergencia || 0) + Number(k.em_analise || 0);

  const main = document.getElementById('main-content');
  main.innerHTML = `
    <div class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-label">NF-es Reconhecidas</div>
        <div class="kpi-value">${k.total_invoices}</div>
        <div class="kpi-sub">Total monitorado: ${fmtMoney(k.total_value)}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">${isAccountant ? 'Divergências / Análise' : 'Em Análise no Fiscal'}</div>
        <div class="kpi-value" style="color: var(--warning)">${fiscalPendingCount}</div>
        <div class="kpi-sub">Aguardando conferência contábil</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Prontas para Entrada</div>
        <div class="kpi-value" style="color: var(--success)">${k.pronta_entrada}</div>
        <div class="kpi-sub">XML e PDF liberados para download</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Entradas Realizadas</div>
        <div class="kpi-value" style="color: var(--info)">${k.entrada_realizada}</div>
        <div class="kpi-sub">Lançadas no sistema interno</div>
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <h3>Notas Fiscais Emitidas para os CNPJs</h3>
        <div class="row-gap">
          <input id="inv-search" type="search" placeholder="Buscar nº NF, chave, fornecedor..." style="min-width:240px" />
          <select id="inv-status-filter">
            <option value="all">Todos os status</option>
            <option value="fiscal_pending">Em Análise no Fiscal / Divergência</option>
            <option value="pronta_entrada">Pronta para Entrada</option>
            <option value="entrada_realizada">Entrada Realizada</option>
          </select>
        </div>
      </div>
      <div id="invoices-table-wrap" class="table-wrap"></div>
    </div>
  `;

  let allInvoices = invList.invoices;

  const paintTable = () => {
    const q = document.getElementById('inv-search').value.trim().toLowerCase();
    const st = document.getElementById('inv-status-filter').value;
    const filtered = allInvoices.filter((inv) => {
      if (st === 'fiscal_pending' && !['divergencia', 'em_analise'].includes(inv.status)) return false;
      if (st !== 'all' && st !== 'fiscal_pending' && inv.status !== st) return false;
      if (q) {
        const hay = `${inv.nfe_number} ${inv.access_key} ${inv.supplier_name} ${inv.supplier_cnpj} ${inv.company_name}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const wrap = document.getElementById('invoices-table-wrap');
    if (filtered.length === 0) {
      wrap.innerHTML = '<p class="muted-sm">Nenhuma nota fiscal encontrada para os filtros selecionados.</p>';
      return;
    }

    wrap.innerHTML = `
      <table>
        <thead>
          <tr>
            <th>NF-e / Série</th>
            <th>Emissão</th>
            <th>Destinatário (CNPJ)</th>
            <th>Fornecedor</th>
            <th>Valor Total</th>
            <th>Status</th>
            <th>Ações</th>
          </tr>
        </thead>
        <tbody>
          ${filtered
            .map((inv) => {
              const canDownload = isAccountant || ['pronta_entrada', 'entrada_realizada'].includes(inv.status);
              const canEnter = inv.status === 'pronta_entrada';
              return `
                <tr>
                  <td>
                    <strong>#${esc(inv.nfe_number)}</strong> <span class="muted-sm">S.${esc(inv.series)}</span>
                    <div class="mono muted-sm" title="${esc(inv.access_key)}">${esc(inv.access_key.slice(0, 12))}...${esc(inv.access_key.slice(-6))}</div>
                  </td>
                  <td>${fmtDate(inv.issued_at)}</td>
                  <td>
                    <div>${esc(inv.company_name)}</div>
                    <div class="mono muted-sm">${esc(fmtCnpj(inv.company_cnpj))}</div>
                  </td>
                  <td>
                    <div>${esc(inv.supplier_name)}</div>
                    <div class="mono muted-sm">${esc(fmtCnpj(inv.supplier_cnpj))} (${esc(inv.supplier_uf || '-')})</div>
                  </td>
                  <td><strong>${fmtMoney(inv.total_value)}</strong></td>
                  <td>
                    ${statusBadgeHtml(inv)}
                    ${inv.erp_protocol ? `<div class="mono muted-sm">${esc(inv.erp_protocol)}</div>` : ''}
                  </td>
                  <td>
                    <div class="row-gap">
                      <button class="btn btn-outline btn-sm" data-open-inv="${inv.id}">Detalhes</button>
                      ${
                        canDownload
                          ? `<a class="btn btn-outline btn-sm" href="/api/invoices/${inv.id}/xml" target="_blank">XML</a>
                             <a class="btn btn-outline btn-sm" href="/api/invoices/${inv.id}/pdf" target="_blank">PDF</a>`
                          : `<span class="muted-sm" title="Aguardando liberação do fiscal">Bloqueado (Fiscal)</span>`
                      }
                      ${
                        canEnter
                          ? `<button class="btn btn-success btn-sm" data-enter-inv="${inv.id}">Dar Entrada</button>`
                          : ''
                      }
                    </div>
                  </td>
                </tr>
              `;
            })
            .join('')}
        </tbody>
      </table>
    `;

    wrap.querySelectorAll('[data-open-inv]').forEach((b) => {
      b.addEventListener('click', () => openInvoiceModal(Number(b.dataset.openInv)));
    });
    wrap.querySelectorAll('[data-enter-inv]').forEach((b) => {
      b.addEventListener('click', () => handleEnterErp(Number(b.dataset.enterInv)));
    });
  };

  document.getElementById('inv-search').addEventListener('input', paintTable);
  document.getElementById('inv-status-filter').addEventListener('change', paintTable);
  paintTable();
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

// ==================== KANBAN FISCAL (ACCOUNTANT / ADMIN) ====================
async function renderKanban() {
  setHeader(
    'Kanban Fiscal do Contador',
    'Notas com divergência de regra caem automaticamente aqui enquanto o usuário vê como Em Análise no Fiscal'
  );
  const { invoices } = await api(`/api/invoices?company_id=${encodeURIComponent(state.selectedCompanyId)}`);

  const columns = [
    { key: 'divergencia', title: 'Divergência (Regra Violada)', cls: 'col-divergencia' },
    { key: 'em_analise', title: 'Em Análise Contábil', cls: 'col-em_analise' },
    { key: 'pronta_entrada', title: 'Pronta para Entrada', cls: 'col-pronta_entrada' },
    { key: 'entrada_realizada', title: 'Entrada Realizada', cls: 'col-entrada_realizada' },
  ];

  const main = document.getElementById('main-content');
  main.innerHTML = `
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
                            <strong>NF #${esc(inv.nfe_number)}</strong>
                            <strong>${fmtMoney(inv.total_value)}</strong>
                          </div>
                          <div style="font-size:12.5px;font-weight:600">${esc(inv.supplier_name)}</div>
                          <div class="muted-sm">Dest.: ${esc(inv.company_name)}</div>
                          <div class="muted-sm">Emissão: ${fmtDate(inv.issued_at)}</div>
                          ${
                            inv.divergence_count > 0
                              ? `<span class="badge badge-danger">${inv.divergence_count} divergência(s)</span>`
                              : `<span class="badge badge-pronta_entrada">Sem divergências</span>`
                          }
                          <div class="row-gap" style="margin-top:6px">
                            <button class="btn btn-primary btn-sm" data-kanban-open="${inv.id}">Inspecionar / Ajustar</button>
                            ${
                              inv.status === 'divergencia'
                                ? `<button class="btn btn-outline btn-sm" data-kanban-move="${inv.id}" data-to="em_analise">Analisar</button>`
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

  main.querySelectorAll('[data-kanban-open]').forEach((b) => {
    b.addEventListener('click', () => openInvoiceModal(Number(b.dataset.kanbanOpen)));
  });
  main.querySelectorAll('[data-kanban-move]').forEach((b) => {
    b.addEventListener('click', async () => {
      try {
        await api(`/api/invoices/${b.dataset.kanbanMove}/fiscal`, {
          method: 'PATCH',
          body: JSON.stringify({ target_status: b.dataset.to, fiscal_notes: 'Assumida para análise fiscal no Kanban.' }),
        });
        toast('Nota movida para Em Análise.', 'success');
        await renderKanban();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  });
}

// ==================== INVOICE INSPECTOR MODAL ====================
async function openInvoiceModal(invoiceId) {
  try {
    const data = await api(`/api/invoices/${invoiceId}`);
    const { invoice, items, history } = data;
    const isAccountant = state.user.role === 'accountant' || state.user.role === 'admin';
    const canDownload = isAccountant || ['pronta_entrada', 'entrada_realizada'].includes(invoice.status);
    const divergences = Array.isArray(invoice.divergences) ? invoice.divergences : [];

    const html = `
      <div class="row-gap" style="justify-content:space-between;background:var(--surface-alt);padding:12px;border-radius:8px;border:1px solid var(--border)">
        <div>
          <div style="font-size:15px;font-weight:700">NF-e #${esc(invoice.nfe_number)} (Série ${esc(invoice.series)}) — ${esc(invoice.supplier_name)}</div>
          <div class="mono muted-sm">Chave: ${esc(invoice.access_key)}</div>
          <div class="muted-sm">Destinatário: ${esc(invoice.company_name)} (${esc(fmtCnpj(invoice.company_cnpj))})</div>
        </div>
        <div class="stack-sm" style="align-items:flex-end">
          ${statusBadgeHtml(invoice)}
          <strong style="font-size:16px">${fmtMoney(invoice.total_value)}</strong>
        </div>
      </div>

      ${
        divergences.length > 0
          ? `<div class="alert alert-danger">
              <strong>Divergências detectadas pelas regras de negócio (${divergences.length}):</strong>
              <ul style="margin:6px 0 0 18px;padding:0">
                ${divergences
                  .map(
                    (d) =>
                      `<li><strong>${esc(d.rule_name)}:</strong> ${esc(d.message)} <span class="mono">(Esperado: ${esc(d.expected)} | Recebido: ${esc(d.actual)})</span></li>`
                  )
                  .join('')}
              </ul>
            </div>`
          : `<div class="alert alert-success">Nenhuma divergência ativa nas regras de negócio desta empresa.</div>`
      }

      <div>
        <h4>Itens da Nota Fiscal (Como Chegou vs Ajuste Fiscal)</h4>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>#</th>
                <th>Descrição / EAN</th>
                <th>NCM (Original → Atual)</th>
                <th>CFOP (Original → Atual)</th>
                <th>CST/CSOSN</th>
                <th>Qtd / Unit.</th>
                <th>Total</th>
              </tr>
            </thead>
            <tbody>
              ${items
                .map(
                  (it) => `
                  <tr>
                    <td>${it.item_number}</td>
                    <td>
                      <strong>${esc(it.description)}</strong>
                      <div class="mono muted-sm">EAN: ${esc(it.ean_gtin || 'SEM GTIN')} ${it.fiscal_adjusted ? '<span class="badge badge-divergencia">Ajustado pelo Fiscal</span>' : ''}</div>
                    </td>
                    <td>
                      <div class="mono muted-sm">Orig: ${esc(it.original_ncm || '-')}</div>
                      ${
                        isAccountant
                          ? `<input class="mono" style="width:95px" data-adj-item="${it.item_number}" data-field="ncm" value="${esc(it.ncm || '')}" />`
                          : `<strong class="mono">${esc(it.ncm || '-')}</strong>`
                      }
                    </td>
                    <td>
                      <div class="mono muted-sm">Orig: ${esc(it.original_cfop || '-')}</div>
                      ${
                        isAccountant
                          ? `<input class="mono" style="width:70px" data-adj-item="${it.item_number}" data-field="cfop" value="${esc(it.cfop || '')}" />`
                          : `<strong class="mono">${esc(it.cfop || '-')}</strong>`
                      }
                    </td>
                    <td>
                      <div class="mono muted-sm">Orig: ${esc(it.original_cst_csosn || '-')}</div>
                      ${
                        isAccountant
                          ? `<input class="mono" style="width:65px" data-adj-item="${it.item_number}" data-field="cst_csosn" value="${esc(it.cst_csosn || '')}" />`
                          : `<strong class="mono">${esc(it.cst_csosn || '-')}</strong>`
                      }
                    </td>
                    <td>${Number(it.quantity).toFixed(2)} ${esc(it.unit)}<div class="muted-sm">${fmtMoney(it.unit_value)}</div></td>
                    <td><strong>${fmtMoney(it.total_value)}</strong></td>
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
              ? `<a class="btn btn-outline btn-sm" href="/api/invoices/${invoice.id}/xml" target="_blank">Baixar XML</a>
                 <a class="btn btn-outline btn-sm" href="/api/invoices/${invoice.id}/pdf" target="_blank">Baixar PDF (DANFE)</a>`
              : `<span class="badge badge-divergencia">XML/PDF bloqueados enquanto Em Análise no Fiscal</span>`
          }
          ${
            invoice.status === 'pronta_entrada'
              ? `<button class="btn btn-success btn-sm" id="modal-enter-erp">Registrar Entrada no Sistema</button>`
              : ''
          }
        </div>
        ${
          isAccountant
            ? `<div class="row-gap">
                <button class="btn btn-outline btn-sm" id="modal-save-fiscal">Salvar Ajustes e Revalidar</button>
                ${
                  invoice.status !== 'pronta_entrada' && invoice.status !== 'entrada_realizada'
                    ? `<button class="btn btn-primary btn-sm" id="modal-approve-fiscal">Liberar para Entrada (Pronta)</button>`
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

    openModal(`Auditoria NF-e #${invoice.nfe_number}`, html);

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
  } catch (err) {
    toast(err.message, 'error');
  }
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
            <label>Descrição / Orientação ao Fiscal</label>
            <input id="rule-desc" placeholder="Motivo ou instrução de tratamento" />
          </div>
          <button type="submit" class="btn btn-primary">Cadastrar Regra</button>
        </form>
      </div>

      <div class="card">
        <div class="card-header"><h3>Regras Cadastradas (${rules.length})</h3></div>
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
                      <div class="muted-sm">${esc(RULE_TYPE_LABELS[r.rule_type] || r.rule_type)}</div>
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
    } else {
      paramLbl.textContent = 'Códigos (separados por vírgula)';
      paramInp.placeholder = '5102, 6102, 5405';
      paramInp.disabled = false;
    }
  };
  typeSel.addEventListener('change', syncParamUi);
  syncParamUi();

  document.getElementById('rule-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const t = typeSel.value;
    const raw = paramInp.value.trim();
    let cfg = {};
    if (t === 'max_invoice_value') cfg = { max_value: Number(raw || 30000) };
    else if (t === 'max_item_discount_pct') cfg = { max_pct: Number(raw || 20) };
    else if (t === 'tax_consistency') cfg = { tolerance: Number(raw || 0.5) };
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
}

// ==================== COMPANIES, SEFAZ SYNC & XML IMPORT ====================
async function renderCompaniesView() {
  setHeader(
    'Empresas (CNPJs), Certificado A1 e Captura SEFAZ',
    'Cadastre empresas, configure Certificado A1, sincronize NFeDistribuicaoDFe, importe XMLs ou simule notas'
  );
  const { companies } = await api('/api/companies');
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
                <option value="homologacao">Homologação</option>
                <option value="producao">Produção</option>
              </select>
            </div>
          </div>
          <div class="field">
            <label>Webhook ERP (opcional — notificado na entrada)</label>
            <input id="comp-webhook" placeholder="https://erp.empresa.com.br/webhook/fiscototal" />
          </div>
          <button type="submit" class="btn btn-primary">Cadastrar Empresa</button>
        </form>
      </div>

      <div class="card">
        <div class="card-header"><h3>Importar XML de NF-e</h3></div>
        <form id="xml-import-form" class="stack-md">
          <div class="field">
            <label>Empresa Destinatária</label>
            <select id="xml-company">
              ${companies.map((c) => `<option value="${c.id}">${esc(fmtCnpj(c.cnpj))} — ${esc(c.razao_social)}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label>Selecione um ou mais arquivos .xml de NF-e</label>
            <input id="xml-files" type="file" accept=".xml" multiple />
          </div>
          <label class="checkbox-item">
            <input id="xml-ignore-dest" type="checkbox" />
            Permitir importar mesmo se CNPJ destinatário do XML for diferente (testes)
          </label>
          <button type="submit" class="btn btn-success">Importar e Validar Regras</button>
        </form>
      </div>
    </div>

    <div class="card">
      <div class="card-header"><h3>Empresas Gerenciadas (${companies.length})</h3></div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>CNPJ / Razão Social</th>
              <th>UF / Ambiente</th>
              <th>Certificado A1</th>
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
                    <div class="mono muted-sm">${esc(fmtCnpj(c.cnpj))} | IE: ${esc(c.ie || '-')}</div>
                  </td>
                  <td>${esc(c.uf)} / <span class="badge badge-neutral">${esc(c.sefaz_env)}</span></td>
                  <td>
                    ${
                      c.has_certificate
                        ? `<span class="badge badge-pronta_entrada">A1 Configurado</span>`
                        : `<span class="badge badge-divergencia">Sem Certificado A1</span>`
                    }
                    <div style="margin-top:4px">
                      <button class="btn btn-outline btn-sm" data-upload-cert="${c.id}" data-cname="${esc(c.razao_social)}">Configurar A1 (.pfx)</button>
                    </div>
                  </td>
                  <td>
                    <div class="mono">NSU: ${esc(c.last_nsu)}</div>
                    <div class="muted-sm">${c.last_sync_at ? fmtDate(c.last_sync_at) : 'Nunca sincronizada'}</div>
                  </td>
                  <td>
                    <div class="row-gap">
                      <button class="btn btn-primary btn-sm" data-sync-sefaz="${c.id}">Buscar na SEFAZ</button>
                      <button class="btn btn-outline btn-sm" data-sim-nfe="${c.id}">Simular NF-es</button>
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
      toast('Selecione ao menos um arquivo XML.', 'error');
      return;
    }
    try {
      const xmls = await Promise.all(files.map((f) => f.text()));
      const res = await api('/api/invoices/import-xml', {
        method: 'POST',
        body: JSON.stringify({
          company_id: Number(document.getElementById('xml-company').value),
          xmls,
          ignore_dest_mismatch: document.getElementById('xml-ignore-dest').checked,
        }),
      });
      const okCount = res.results.filter((r) => r.ok && r.created).length;
      const errCount = res.results.filter((r) => !r.ok).length;
      toast(`Importação concluída: ${okCount} criada(s), ${errCount} erro(s).`, okCount > 0 ? 'success' : 'info');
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

  main.querySelectorAll('[data-sim-nfe]').forEach((b) => {
    b.addEventListener('click', async () => {
      try {
        const res = await api(`/api/companies/${b.dataset.simNfe}/simulate-nfe`, {
          method: 'POST',
          body: JSON.stringify({ mode: 'mixed' }),
        });
        toast(`${res.created_count} NF-e(s) simuladas e avaliadas pelas regras!`, 'success');
      } catch (err) {
        toast(err.message, 'error');
      }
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
                        ${
                          u.role !== 'admin'
                            ? `<button class="btn btn-outline btn-sm" data-edit-access="${u.id}">Gerenciar CNPJs</button>`
                            : ''
                        }
                        <button class="btn btn-outline btn-sm" data-toggle-user="${u.id}">${u.active ? 'Desativar' : 'Ativar'}</button>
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

// ==================== REPORTS & RANKINGS ====================
async function renderReportsView() {
  setHeader(
    'Relatórios, Rankings e Auditoria Fiscal',
    'Rankings de NCM, Código de Barras (EAN/GTIN), Valores, Fornecedores e Comparativo Chegada vs Fiscal'
  );

  const qs = new URLSearchParams({
    company_id: state.selectedCompanyId,
    ...(state.reportFrom ? { from: state.reportFrom } : {}),
    ...(state.reportTo ? { to: state.reportTo } : {}),
  });
  const data = await api(`/api/reports?${qs.toString()}`);
  state.lastReportData = data;

  const main = document.getElementById('main-content');
  main.innerHTML = `
    <div class="card">
      <div class="card-header">
        <div class="row-gap">
          <div class="field">
            <label>De</label>
            <input id="rep-from" type="date" value="${esc(state.reportFrom)}" />
          </div>
          <div class="field">
            <label>Até</label>
            <input id="rep-to" type="date" value="${esc(state.reportTo)}" />
          </div>
          <button id="rep-apply" class="btn btn-primary btn-sm" style="align-self:flex-end">Filtrar</button>
        </div>
        <button id="rep-csv" class="btn btn-outline btn-sm">Exportar CSV</button>
      </div>

      <div class="tabs">
        <button class="tab-btn ${state.reportSubTab === 'ncm' ? 'active' : ''}" data-rtab="ncm">Ranking NCM</button>
        <button class="tab-btn ${state.reportSubTab === 'barcode' ? 'active' : ''}" data-rtab="barcode">Ranking Código de Barras</button>
        <button class="tab-btn ${state.reportSubTab === 'values' ? 'active' : ''}" data-rtab="values">Ranking por Valores</button>
        <button class="tab-btn ${state.reportSubTab === 'suppliers' ? 'active' : ''}" data-rtab="suppliers">Ranking por Fornecedor</button>
        <button class="tab-btn ${state.reportSubTab === 'audit' ? 'active' : ''}" data-rtab="audit">Chegada vs Alterações Fiscais</button>
      </div>

      <div id="report-panel" style="margin-top:16px"></div>
    </div>
  `;

  document.getElementById('rep-apply').addEventListener('click', () => {
    state.reportFrom = document.getElementById('rep-from').value;
    state.reportTo = document.getElementById('rep-to').value;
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

  if (state.reportSubTab === 'ncm') {
    const rows = data.ncmRanking;
    const peak = maxVal(rows, 'total_value');
    panel.innerHTML = renderRankingTable(
      ['NCM', 'Ocorrências', 'NF-es', 'Qtd Total', 'Ajustados pelo Fiscal', 'Valor Total', 'Participação'],
      rows.map((r) => [
        `<strong class="mono">${esc(r.ncm)}</strong>`,
        r.item_occurrences,
        r.invoice_count,
        Number(r.total_quantity).toFixed(2),
        r.adjusted_items,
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
  if (tab === 'ncm') rows = data.ncmRanking;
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

// ==================== ADMIN AUDIT VIEW ====================
async function renderAdminAuditView() {
  setHeader('Auditoria Global do Sistema', 'Registro administrativo de autenticações, cadastros e permissões');
  const { logs } = await api('/api/admin/audit-logs');
  const main = document.getElementById('main-content');
  main.innerHTML = `
    <div class="card">
      <div class="card-header"><h3>Últimos Eventos (${logs.length})</h3></div>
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
  try {
    const me = await api('/api/auth/me');
    state.user = me.user;
    state.companies = me.companies;
    showApp();
  } catch {
    showLogin();
  }
})();
