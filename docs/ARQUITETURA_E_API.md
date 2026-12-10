# Arquitetura Técnica e Referência da API — FiscoTotal

## 1. Estrutura do Projeto

```text
FiscoTotal/
├── db/
│   └── init.sql                  # Schema PostgreSQL completo
├── docs/
│   ├── ARQUITETURA_E_API.md
│   ├── MANUAL_ADMINISTRADOR.md
│   ├── MANUAL_CONTADOR.md
│   ├── MANUAL_OPERACAO_E_UTILIZACAO.md
│   └── MANUAL_USUARIO.md
├── public/
│   ├── index.html                # SPA HTML5 pura
│   ├── styles.css                # CSS3 puro (estilo SaaS fiscal)
│   └── app.js                    # Vanilla JS (zero dependências externas)
├── src/
│   ├── config.js                 # Configurações e chaves derivadas
│   ├── server.js                 # Servidor HTTP nativo + agendador SEFAZ
│   ├── db/
│   │   ├── pool.js               # Pool PostgreSQL (driver oficial pg)
│   │   ├── migrate.js            # Executor idempotente do schema
│   │   └── seed.js               # Seed inicial de demonstração
│   ├── routes/
│   │   └── api.js                # Roteador REST + RBAC + Escopo de CNPJs
│   ├── services/
│   │   ├── invoiceService.js     # Ingestão, Snapshot, Diffs, Entrada ERP
│   │   ├── reportService.js      # Consultas analíticas e Rankings SQL
│   │   ├── ruleEngine.js         # Motor de regras de negócio por empresa
│   │   └── sefazService.js       # Cliente SOAP NFeDistribuicaoDFe + Simulador
│   └── utils/
│       ├── crypto.js             # Scrypt, HMAC, AES-256-GCM, CNPJ/GTIN
│       ├── http.js               # Helpers HTTP/JSON/Estáticos
│       ├── pdfGenerator.js       # Gerador nativo de PDF 1.4 (DANFE)
│       └── xmlParser.js          # Parser XML nativo + Construtor XML NF-e
├── tests/
│   └── core.test.js              # Testes automatizados (node --test)
├── Dockerfile
├── docker-compose.yml
└── package.json                  # Apenas dependência oficial "pg"
```

---

## 2. Modelo de Dados PostgreSQL

- `users`: Contas de acesso (`admin`, `accountant`, `company_user`).
- `companies`: Empresas (CNPJs), UF, ambiente SEFAZ, certificado A1 criptografado (`cert_pfx_enc`, `cert_password_enc`), `last_nsu`, `max_nsu` e `erp_webhook_url`.
- `user_company_access`: Tabela de vínculo N:N entre usuários e CNPJs (`granted_by`, `access_level`). Garante que usuários de empresa acessem apenas CNPJs autorizados pelo contador.
- `business_rules`: Regras de validação automática cadastradas por empresa.
- `invoices`: Notas fiscais recebidas, `original_snapshot` (JSONB imutável), `current_data` (JSONB atual), `raw_xml`, `divergences` e status (`divergencia`, `em_analise`, `pronta_entrada`, `entrada_realizada`).
- `invoice_items`: Itens normalizados da NF-e com preservação de `original_ncm`, `original_cfop`, `original_cst_csosn`, `original_ean_gtin` e flag `fiscal_adjusted`.
- `invoice_history`: Trilha completa de auditoria com `changes_diff` (`[{ field, before, after }]`).
- `sefaz_sync_logs`: Histórico de consultas `NFeDistribuicaoDFe` por empresa.
- `system_audit_logs`: Auditoria global administrativa.

---

## 3. Endpoints REST Principais

### Autenticação
- `GET /api/health` — Verificação de saúde da API e do PostgreSQL.
- `POST /api/auth/login` — Autentica usuário e emite cookie HttpOnly + Bearer token.
- `POST /api/auth/logout` — Encerra sessão.
- `GET /api/auth/me` — Retorna perfil autenticado e empresas permitidas.

### Empresas, Certificado A1 e Captura SEFAZ
- `GET /api/companies` — Lista empresas permitidas ao usuário.
- `POST /api/companies` — *(Contador/Admin)* Cadastra nova empresa e vincula ao criador.
- `PUT /api/companies/:id` — *(Contador/Admin)* Atualiza dados fiscais e Webhook ERP.
- `POST /api/companies/:id/certificate` — *(Contador/Admin)* Salva `.pfx` + senha criptografados em AES-256-GCM.
- `POST /api/companies/:id/sync-sefaz` — *(Contador/Admin)* Executa consulta `NFeDistribuicaoDFe` na SEFAZ.
- `POST /api/companies/:id/simulate-nfe` — *(Contador/Admin)* Gera NF-es simuladas para validação do fluxo.

### Usuários e Controle de Acesso por CNPJ
- `GET /api/users` — *(Contador/Admin)* Lista usuários visíveis no escopo.
- `POST /api/users` — *(Contador/Admin)* Cria usuário e vincula CNPJs (contadores só vinculam CNPJs que eles próprios acessam).
- `PUT /api/users/:id/companies` — *(Contador/Admin)* Atualiza CNPJs permitidos ao usuário.
- `PATCH /api/users/:id/toggle` — *(Contador/Admin)* Ativa/desativa usuário.

### Regras de Negócio
- `GET /api/rules?company_id=...` — Lista regras das empresas permitidas.
- `POST /api/rules` — *(Contador/Admin)* Cria regra de negócio.
- `PUT /api/rules/:id` — *(Contador/Admin)* Edita ou ativa/desativa regra.
- `DELETE /api/rules/:id` — *(Contador/Admin)* Remove regra.

### Notas Fiscais, Kanban, XML/PDF e Entrada ERP
- `GET /api/invoices?company_id=...&status=...&q=...` — Lista notas no escopo do usuário.
- `POST /api/invoices/import-xml` — *(Contador/Admin)* Importa um ou mais XMLs de NF-e.
- `GET /api/invoices/:id` — Detalhes completos, itens (original vs atual) e histórico de auditoria.
- `PATCH /api/invoices/:id/fiscal` — *(Contador/Admin)* Aplica ajustes fiscais em itens, revalida regras e move no Kanban (`pronta_entrada`).
- `POST /api/invoices/:id/enter` — Registra entrada no ERP (`entrada_realizada`) e dispara Webhook se configurado.
- `GET /api/invoices/:id/xml` — Download do XML (bloqueado para `company_user` enquanto Em Análise no Fiscal).
- `GET /api/invoices/:id/pdf` — Download do PDF DANFE gerado dinamicamente (bloqueado para `company_user` enquanto Em Análise no Fiscal).

### Relatórios, Rankings e Manuais
- `GET /api/reports?company_id=...&from=...&to=...` — Retorna todos os rankings (`ncmRanking`, `barcodeRanking`, `valueRanking`, `supplierRanking`, `fiscalAuditReport`).
- `GET /api/admin/audit-logs` — *(Admin)* Logs globais do sistema.
- `GET /api/manuals` — Conteúdo dos 4 manuais oficiais em Markdown.

---

## 4. Contrato do Webhook de Integração ERP

Quando um usuário clica em **Dar Entrada** (ou chama `POST /api/invoices/:id/enter`), se a empresa possuir `erp_webhook_url`, o FiscoTotal envia um `POST` JSON:

```json
{
  "event": "nfe.entrada_realizada",
  "company_cnpj": "12345678000195",
  "access_key": "35261211222333000181550010000104211123456789",
  "nfe_number": "10421",
  "erp_protocol": "ERP-2026-000841",
  "current_data": {
    "items": [ ... ],
    "fiscal_notes": "..."
  }
}
```
Se `erp_api_key` estiver configurado, o cabeçalho HTTP `X-FiscoTotal-Key` é incluído automaticamente.
