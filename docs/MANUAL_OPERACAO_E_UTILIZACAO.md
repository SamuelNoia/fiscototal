# Manual de Operação e Utilização — FiscoTotal

## 1. Objetivo da Plataforma

O **FiscoTotal** automatiza o recebimento, a conferência fiscal baseada em regras de negócio e a liberação controlada de Notas Fiscais Eletrônicas (NF-e) emitidas por fornecedores contra os CNPJs da empresa, mantendo rastreabilidade total entre a contabilidade e a operação interna.

---

## 2. Ciclo Operacional Ponta a Ponta

1. **Captura da NF-e**:
   - **Automática via SEFAZ (`NFeDistribuicaoDFe`)**: utiliza o Certificado Digital A1 (`.pfx`) da empresa e o controle incremental por NSU (`ultNSU`).
   - **Importação Manual de XML**: upload individual ou em lote pela aba *Empresas & SEFAZ*.
   - **Simulador de NF-e**: geração de notas de teste para validação das regras configuradas.
2. **Avaliação Automática pelo Motor de Regras**:
   - Assim que a nota chega, o FiscoTotal grava um **Snapshot Original Imutável** (`original_snapshot`) exatamente como o fornecedor emitiu.
   - Em seguida, aplica todas as regras ativas daquela empresa (CFOPs permitidos, NCMs, CST/CSOSN, obrigatoriedade de GTIN/EAN, alçada de valor, fornecedores e consistência tributária).
3. **Roteamento de Status**:
   - **Sem divergências**: a nota recebe imediatamente o status **Pronta para Entrada**.
   - **Com divergências**: a nota entra no **Kanban Fiscal do Contador** na coluna **Divergência**, enquanto no painel da empresa aparece como **Em Análise no Fiscal** (com download de XML/PDF bloqueado para evitar entrada indevida no estoque/financeiro).
4. **Tratamento pelo Contador**:
   - O contador analisa os itens divergentes, ajusta NCM/CFOP/CST/EAN quando aplicável, registra o parecer fiscal e clica em **Liberar para Entrada (Pronta)**.
   - Todas as alterações geram diff detalhado (`antes -> depois`) no histórico da nota.
5. **Download e Entrada no Sistema Interno (ERP)**:
   - O usuário da empresa visualiza a nota como **Pronta para Entrada**, realiza o download do **XML** e do **PDF (DANFE)** e clica em **Dar Entrada**, informando o protocolo do ERP.
   - Se a empresa tiver Webhook ERP configurado, o FiscoTotal dispara automaticamente a notificação JSON para integração.

---

## 3. Operação em Infraestrutura Docker

### Subir a aplicação e o PostgreSQL
```bash
cp .env.example .env
docker compose up -d --build
```

### Verificar saúde e logs
```bash
docker compose ps
docker compose logs -f app
```

### Backup do Banco PostgreSQL
```bash
docker compose exec postgres pg_dump -U fiscototal fiscototal > backup_fiscototal_$(date +%F).sql
```

### Restauração do Banco
```bash
cat backup_fiscototal.sql | docker compose exec -T postgres psql -U fiscototal -d fiscototal
```

---

## 4. Boas Práticas de Operação Diária

- Conferir o painel **Kanban Fiscal** no início e no meio do expediente para não reter mercadorias no recebimento físico.
- Manter os Certificados A1 atualizados antes do vencimento.
- Utilizar os **Relatórios & Rankings** semanalmente para identificar fornecedores com maior índice de divergências fiscais.
