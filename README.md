<p align="left">
  <img src="public/logo.svg" width="56" alt="FiscoTotal Logo" />
</p>

# FiscoTotal (v1.1.0)

Plataforma corporativa de captura automática de NF-e emitidas contra seus CNPJs (estilo **Qive**), motor configurável de regras de negócio fiscais, **Kanban contábil de divergências**, painel de operação interna da empresa, histórico imutável de alterações (antes x depois), rankings gerenciais e integração com ERP via XML, PDF (DANFE completo com Reforma Tributária IBS/CBS/IS) e Webhook.

---

## Visão Geral do Fluxo

```mermaid
flowchart LR
  S["SEFAZ NFeDistribuicaoDFe (Auto 2h) / Upload XML"] --> I["Captura no FiscoTotal"]
  I --> R["Motor de Regras de Negócio (por CNPJ)"]
  R -->|Regra Violada| K["Kanban Contador: Divergência"]
  K -.-> U1["Painel Empresa: Em Análise no Fiscal (XML/PDF bloqueados)"]
  K --> A["Contador ajusta NCM/CFOP/CST e libera"]
  R -->|Sem Divergências| P["Pronta para Entrada"]
  A --> P
  P --> D["Usuário baixa XML e PDF (DANFE)"]
  D --> E["Entrada Realizada no ERP + Webhook"]
```

---

## Principais Funcionalidades

- **Captura de NF-e emitidas para os CNPJs**:
  - Integração nativa **SEFAZ `NFeDistribuicaoDFe`** (SOAP 1.2 + mTLS com Certificado Digital A1 `.pfx`, controle automático de `ultNSU` / `maxNSU` e descompactação `docZip`).
  - Importação manual/em lote de arquivos `.xml` de NF-e.
  - Simulador embutido de NF-e para homologação e treinamento.
- **Separação clara entre Painel do Contador e Painel de Operação Interna**:
  - **Contador**: cadastra empresas (CNPJs), configura regras de negócio por empresa, cadastra usuários da empresa e libera estritamente os CNPJs aos quais o próprio contador tem acesso, analisa e corrige notas no **Kanban Fiscal**.
  - **Usuário da Empresa**: acessa apenas os CNPJs atribuídos pelo contador; enxerga notas divergentes como **"Em Análise no Fiscal"** (download bloqueado até liberação); após liberação (**"Pronta para Entrada"**), baixa **XML** e **PDF (DANFE)** e registra a entrada no sistema interno.
  - **Administrador**: gestão global da plataforma, criação de contadores, atribuição global de CNPJs e auditoria do sistema.
- **Motor Automático de Regras de Negócio**:
  - `cfop_allowed` (CFOPs permitidos)
  - `ncm_blocked` / `ncm_allowed` (restrição ou lista autorizada de NCM)
  - `cst_csosn_allowed` (CST/CSOSN permitidos)
  - `max_invoice_value` (alçada máxima automática)
  - `require_gtin` (obrigatoriedade e validação de dígito verificador EAN/GTIN)
  - `supplier_whitelist` / `supplier_blacklist`
  - `uf_allowed`
  - `tax_consistency` (conferência matemática dos totais)
  - `max_item_discount_pct`
- **Histórico Imutável & Relatórios / Rankings**:
  - Snapshot original intacto (`original_snapshot`) de como a NF-e chegou + log completo campo a campo (`before -> after`) de todas as alterações feitas pelo fiscal.
  - **Ranking de NCM**
  - **Ranking de Código de Barras (EAN/GTIN)**
  - **Ranking por Valores** (maiores notas e faixas)
  - **Ranking por Fornecedor** (volume, ticket médio e % de divergências)
  - **Relatório Chegada vs Alterações Fiscais** + exportação CSV.
- **Stack Enxuta (Sem Dependências Externas no Frontend)**:
  - Backend: **Node.js** puro utilizando apenas o driver oficial **`pg`** (PostgreSQL). Parser XML, cliente SOAP SEFAZ, criptografia AES-256-GCM e gerador de PDF/DANFE 100% nativos em JavaScript.
  - Frontend: **HTML5, CSS3 e JavaScript puro** (zero frameworks ou CDNs externos).
  - Banco de Dados: **PostgreSQL 16**.

---

## Executando com Docker

### 1. Subindo via Docker Compose (Aplicação + PostgreSQL)

```bash
cp .env.example .env
docker compose up -d --build
```

Acesse: **http://localhost:3000**

### 2. Usando a Imagem Publicada no GitHub Container Registry (GHCR)

```bash
docker pull ghcr.io/samuelnoia/fiscototal:latest
```

---

## Credenciais Iniciais de Demonstração

Na primeira inicialização com banco vazio, o FiscoTotal cria automaticamente usuários e empresas de demonstração:

| Perfil | E-mail | Senha | Acesso |
| :--- | :--- | :--- | :--- |
| **Administrador** | `admin@fiscototal.com.br` | `Admin@123` | Visão global e auditoria |
| **Contador** | `contador@fiscototal.com.br` | `Contador@123` | Gestão fiscal, regras, empresas e usuários |
| **Usuário Empresa (Multi-CNPJ)** | `operador@empresa.com.br` | `Usuario@123` | 2 empresas atribuídas pelo contador |
| **Usuário Empresa (1 CNPJ)** | `almoxarife@alpha.com.br` | `Usuario@123` | Apenas Alpha Distribuidora |

> **Importante:** Altere as senhas e as chaves `SESSION_SECRET` / `CERT_ENCRYPTION_KEY` antes de publicar em produção.

---

## Documentação e Manuais

- [Arquitetura e Referência da API](docs/ARQUITETURA_E_API.md)
- [Manual de Operação e Utilização](docs/MANUAL_OPERACAO_E_UTILIZACAO.md)
- [Manual do Usuário (Operação Interna)](docs/MANUAL_USUARIO.md)
- [Manual do Contador](docs/MANUAL_CONTADOR.md)
- [Manual do Administrador](docs/MANUAL_ADMINISTRADOR.md)

---

## Variáveis de Ambiente

| Variável | Descrição | Padrão |
| :--- | :--- | :--- |
| `PORT` | Porta HTTP do servidor | `3000` |
| `DATABASE_URL` | String de conexão PostgreSQL | `postgres://fiscototal:fiscototal_secret@postgres:5432/fiscototal` |
| `SESSION_SECRET` | Segredo HMAC-SHA256 dos tokens de sessão | *(alterar em produção)* |
| `CERT_ENCRYPTION_KEY` | Chave AES-256-GCM para certificados A1 `.pfx` | *(alterar em produção)* |
| `SEFAZ_AUTO_SYNC_MINUTES` | Intervalo de busca automática na SEFAZ para todas as empresas (0 desativa) | `120` |
