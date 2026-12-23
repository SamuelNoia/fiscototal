# Histórico de Versões — FiscoTotal

Todas as alterações relevantes do FiscoTotal são versionadas com tags SemVer (`vX.Y.Z`) no GitHub e publicadas automaticamente no GitHub Container Registry (GHCR).

### Como usar uma versão específica no Docker (`docker-compose.yml`)
Por padrão, `image: ghcr.io/samuelnoia/fiscototal:latest` sempre usa a versão mais recente. Para fixar uma versão específica, altere para a tag desejada:
```yaml
services:
  app:
    image: ghcr.io/samuelnoia/fiscototal:1.6.4
```
E execute `docker compose pull && docker compose up -d`.

---

## [1.6.4] - 2026-12-23
### Adicionado & Corrigido
- **Bloqueio de CNPJ de outra empresa no Conector**: `ingestConnectorInvoices` agora valida `doesNFeBelongToCompany(parsed, company.cnpj)` antes de gravar qualquer XML/nota enviada pelo agente local; documentos em que nem Emitente nem Destinatário pertencem à empresa são ignorados com aviso `CNPJ_MISMATCH_SKIPPED` nos logs do conector.
- **Limpeza de Notas de Outro CNPJ**: adicionado o endpoint `POST /api/companies/:id/cleanup-mismatched-invoices` e o botão **Limpar Outro CNPJ** em **Empresas & SEFAZ** para remover notas importadas por engano de pastas/SQL compartilhados.

## [1.6.3] - 2026-12-22
### Corrigido
- **Conferência SQL × XML no Simples Nacional**: `compareSaleSqlWithXml` agora reconhece quando o XML autorizado é do Simples Nacional (CSOSN sem destaque de ICMS, `vICMS = 0.00`), evitando falso positivo quando o ERP (ex.: EcoCentauro) grava o ICMS interno calculado na tabela de vendas.
- **Revalidação de Vendas (`revalidateInvoice`)**: passou a recalcular `xml_comparison` a partir do `sql_snapshot` + `raw_xml` armazenados, permitindo limpar divergências antigas ao clicar em **Revalidar Notas**.

## [1.6.2] - 2026-12-22
### Adicionado & Corrigido
- **Conferência Venda SQL x XML & Coleta de PDFs**: incluídos os módulos de comparação `compareSaleSqlWithXml`, extrator de chave em PDFs (`extractAccessKeyFromPdfBuffer`, `collectPdfFolder`) e atualizações do agente/banco (`db/init.sql`, `invoiceService.js`, `connectorService.js`, `backupService.js`, `api.js`, `app.js`).

## [1.6.1] - 2026-12-22
### Corrigido
- **Mensagem clara para erro de descriptografia do Certificado A1 (SEFAZ)**: extraído o helper `decryptCompanyCertificate` em `src/services/sefazService.js` para capturar falhas de autenticação AES-256-GCM (`Unsupported state or unable to authenticate data`) e retornar erro HTTP 400 orientando sobre divergência de `CERT_ENCRYPTION_KEY` ou reenvio do `.pfx` em **Configurar A1 (.pfx)**.

## [1.6.0] - 2026-12-17
### Adicionado
- **Filtros e Totalizadores no Painel Geral**:
  - Filtros por **Data/Hora** (`Emissão` ou `Captura`), **Status**, e **Operação / Tipo de Documento** (`Todas`, `Compras — Ambas (Fiscal e Cupom)`, `Compras Fiscal`, `Compras Cupom`, `Vendas — Ambas (Fiscal e Cupom)`, `Vendas Fiscal`, `Vendas Cupom`).
  - **Separação Compras x Vendas** em cards dedicados com contagem e valores para Fiscal e Cupom.
  - **Total do Filtro** no rodapé da tabela e barra de resumo final (`filteredSummary` via PostgreSQL) exibindo quantidade total de notas, Valor Total, Produtos, ICMS, ICMS-ST, IBS e CBS.

## [1.5.0] - 2026-12-17
### Adicionado
- **Ação em Lote no Kanban (Compras e Vendas)**: barra para mover em lote todas as notas filtradas (por status de origem, pesquisa, tipo Fiscal/Cupom e período) para `Divergência`, `Em Análise`, `Pronta para Entrada / Venda Validada` ou `Entrada Realizada / Conferida` (`POST /api/invoices/bulk-status`), com registro individual no histórico de auditoria (`BULK_STATUS_CHANGE`).
- **Versionamento & Histórico (`CHANGELOG.md`)**: histórico estruturado de versões com tags `v*` no GitHub Releases e imagens Docker versionadas no GHCR.

## [1.4.0] - 2026-12-16
### Adicionado
- **Full-Text Search em Português no PostgreSQL**: índices `GIN` (`to_tsvector('portuguese', ...)`) em `company_erp_products` e `invoice_items` para buscas precisas com plural/acentos no **Chat IA Contábil**.
- **Exportação PDF + Excel no Chat IA**: PDF em modo paisagem A4 com colunas proporcionais ao conteúdo, cabeçalho, bordas e paginação (`POST /api/ai/export-pdf`).
- **Memória Conversacional & Filtros Numéricos**: suporte a perguntas de continuação (`history`) e filtros automáticos de estoque negativo/zerado/positivo com parser numérico brasileiro.
- **Gerenciador de Modelos & Provedores de IA**: suporte ao **Ollama Offline** (trocar, baixar, apagar modelos) e provedores externos (**Google Gemini**, **Anthropic Claude**, **DeepSeek**, **OpenAI / Muse**).

## [1.3.0] - 2026-12-16
### Adicionado
- **Kanban Compras & Kanban Vendas Separados** com suporte a **Compra Fiscal**, **Compra Cupom**, **Venda Fiscal** e **Venda Cupom**.
- **Regras de Negócio por Direção (`applies_to`)**: aplicação segmentada para Compras, Vendas ou Ambas.
- **SQLs Predefinidos com Carga Retroativa (6 Anos) e Snapshots**: ingestão automática de Produtos, Estoque, Compra Fiscal/Cupom e Venda Fiscal/Cupom para o PostgreSQL, permitindo que a IA funcione mesmo com o conector offline.
- **Relatórios de Cruzamento**: Resumo Fiscal x Cupom, Cruzamento NCM / Grupo NCM, Cruzamento Compra x Venda por Item (com estoque atual) e Histórico Mensal (até 72 meses).

## [1.2.0] - 2026-12-14
### Adicionado
- **Agente Conector Local (`fiscototal-agent.exe`)**: executável Windows autônomo (sem Node.js no cliente), multi-instância, fila offline em SQLite, sincronização a cada 15s, ícone na bandeja perto do relógio, serviço oculto e desinstalador `Desinstalar-FiscoTotal-Agent.bat`.
- **Administração Remota do Conector**: configuração centralizada de Firebird (EcoCentauro) / MySQL (Eptus) / Pasta XML, descoberta de tabelas, SQLs predefinidos e exportação Excel.
- **Base Legal & Normas**: upload de PDFs, CSVs e links públicos (STF/STJ/CONFAZ) com extração automática de NCM, CEST, CST, cClassTrib e ST.
- **Chat IA Contábil Offline**: container `ollama` isolado na rede `fiscototal_net`.

## [1.1.0] - 2026-12-12
### Adicionado
- Matriz Fiscal por Empresa (`company_ncm_catalog`) para auditoria de ST na compra/venda, `cClassTrib`, `IBS` e `CBS`.
- Saldos Tributários (Créditos em Compras vs Débitos em Vendas) e relatórios avançados.
