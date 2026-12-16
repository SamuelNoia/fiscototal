<p align="left">
  <img src="public/logo.svg" width="56" alt="FiscoTotal Logo" />
</p>

# FiscoTotal (v1.4.0)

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
  - Importação manual/em lote de arquivos `.xml` de NF-e e NFC-e.
  - **Conector Local Autônomo (`FiscoTotal Agent` Windows `.exe`)**:
    - Conecta **EcoCentauro (Firebird)**, **Eptus (MySQL)** e **Pastas Locais de XML** (com varredura recursiva automática de subpastas por **Ano / Mês / Série**, ex.: `Processos-Exportar\2026\12\Serie_002\0000`) via **HTTPS de saída (443)** sem abrir portas e sem VPN.
    - **Auto-Update Remoto pelo Servidor**: atualiza o executável do cliente automaticamente em segundo plano (ou com 1 clique no botão **Atualizar Agente** do portal), sem precisar acessar o servidor do cliente.
    - **SQLs Predefinidos & Sincronização Agendada**: consultas remotas para Produtos, Estoque Atual, Compra/Venda Fiscal e Cupom em **Português do Brasil** e **Real Brasileiro (`R$`)**, com exportação direta para Excel (`.csv`).
  - **Assistente Contábil IA (Ollama Local ou Cloud)**: auditoria conversacional em Português do Brasil sobre compras, vendas, estoque negativo/zerado, NCMs, ICMS-ST e Reforma Tributária (IBS/CBS), com exportação de relatórios em PDF.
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

## Instalação, Atualização e Remoção

Consulte também o guia detalhado: [Guia de Instalação e Manutenção](docs/INSTALACAO_E_MANUTENCAO.md).

### 1. Linux Puro (Sem Docker — systemd + Node 22 + PostgreSQL)

- **Instalar:**
```bash
curl -fsSL https://raw.githubusercontent.com/SamuelNoia/fiscototal/main/scripts/linux/install-native.sh | sudo bash
```
- **Atualizar** *(com backup automático do PostgreSQL)*:
```bash
curl -fsSL https://raw.githubusercontent.com/SamuelNoia/fiscototal/main/scripts/linux/update-native.sh | sudo bash
```
- **Deletar / Desinstalar** *(adicione `--purge-db` para apagar também o banco)*:
```bash
curl -fsSL https://raw.githubusercontent.com/SamuelNoia/fiscototal/main/scripts/linux/uninstall-native.sh | sudo bash
```

---

### 2. Linux com Docker

- **Instalar:**
```bash
curl -fsSL https://raw.githubusercontent.com/SamuelNoia/fiscototal/main/scripts/linux/install-docker.sh | sudo bash
```
- **Atualizar** *(backup + pull da imagem no GHCR + recriação)*:
```bash
curl -fsSL https://raw.githubusercontent.com/SamuelNoia/fiscototal/main/scripts/linux/update-docker.sh | sudo bash
```
- **Deletar / Desinstalar** *(adicione `--purge-data` para apagar também o volume do banco)*:
```bash
curl -fsSL https://raw.githubusercontent.com/SamuelNoia/fiscototal/main/scripts/linux/uninstall-docker.sh | sudo bash
```

---

### 3. ZimaOS / CasaOS / Portainer (Arquivo YAML)

Utilize o arquivo pronto sem dependência de build local: [`deploy/portainer-zimaos-stack.yml`](deploy/portainer-zimaos-stack.yml)

- **Instalar**:
  - **ZimaOS / CasaOS**: *App Store → Import / Custom Install* e cole o conteúdo de `deploy/portainer-zimaos-stack.yml`.
  - **Portainer**: *Stacks → Add stack*, cole `deploy/portainer-zimaos-stack.yml` e clique em **Deploy the stack**.
- **Atualizar**:
  - **ZimaOS / CasaOS**: menu do app → *Update* (baixa a nova `ghcr.io/samuelnoia/fiscototal:latest`).
  - **Portainer**: *Stacks → fiscototal → Editor → Update the stack* com **Re-pull image and redeploy** marcado.
- **Deletar**:
  - **ZimaOS / CasaOS**: menu do app → *Uninstall*.
  - **Portainer**: *Stacks → fiscototal → Delete this stack* (e remova o volume `fiscototal_pgdata` caso queira apagar os dados).

---

### 4. Windows com Docker (PowerShell)

Pré-requisito: **Docker Desktop** aberto e ativo.

- **Instalar:**
```powershell
irm https://raw.githubusercontent.com/SamuelNoia/fiscototal/main/scripts/windows/install-docker.ps1 | iex
```
- **Atualizar:**
```powershell
irm https://raw.githubusercontent.com/SamuelNoia/fiscototal/main/scripts/windows/update-docker.ps1 | iex
```
- **Deletar / Desinstalar** *(ou `.\scripts\windows\uninstall-docker.ps1 -PurgeData` para apagar também o banco)*:
```powershell
irm https://raw.githubusercontent.com/SamuelNoia/fiscototal/main/scripts/windows/uninstall-docker.ps1 | iex
```

---

### 5. Execução Local a partir do Código-Fonte (Docker Compose)

```bash
cp .env.example .env
docker compose up -d --build
```

Acesse: **http://localhost:3303**

---

## Credenciais Iniciais

Na primeira inicialização com banco vazio, o FiscoTotal cria apenas as duas contas iniciais de acesso (sem dados fictícios de empresas ou notas):

| Perfil | E-mail | Senha | Acesso |
| :--- | :--- | :--- | :--- |
| **Administrador** | `admin@fiscototal.com.br` | `Admin@123` | Visão global e auditoria |
| **Contador** | `contador@fiscototal.com.br` | `Contador@123` | Cadastro de empresas, regras, usuários e Kanban |

> **Importante:** Altere as senhas e as chaves `SESSION_SECRET` / `CERT_ENCRYPTION_KEY` antes de publicar em produção.

---

## Documentação e Manuais

- [Guia de Instalação, Atualização e Remoção](docs/INSTALACAO_E_MANUTENCAO.md)
- [Arquitetura e Referência da API](docs/ARQUITETURA_E_API.md)
- [Manual de Operação e Utilização](docs/MANUAL_OPERACAO_E_UTILIZACAO.md)
- [Manual do Usuário (Operação Interna)](docs/MANUAL_USUARIO.md)
- [Manual do Contador (inclui Instalação e Auto-Update do Agente)](docs/MANUAL_CONTADOR.md)
- [Manual do Conector Local (FiscoTotal Agent ERP & XML)](docs/MANUAL_CONECTOR_LOCAL.md)
- [Manual do Administrador](docs/MANUAL_ADMINISTRADOR.md)

---

## Variáveis de Ambiente

| Variável | Descrição | Padrão |
| :--- | :--- | :--- |
| `PORT` | Porta HTTP do servidor | `3303` |
| `DATABASE_URL` | String de conexão PostgreSQL | `postgres://fiscototal:fiscototal_secret@postgres:5432/fiscototal` |
| `SESSION_SECRET` | Segredo HMAC-SHA256 dos tokens de sessão | *(alterar em produção)* |
| `CERT_ENCRYPTION_KEY` | Chave AES-256-GCM para certificados A1 `.pfx` | *(alterar em produção)* |
| `SEFAZ_AUTO_SYNC_MINUTES` | Intervalo de busca automática na SEFAZ para todas as empresas (0 desativa) | `120` |
