# Manual do Contador — FiscoTotal

## 1. Responsabilidades do Contador

O perfil **Contador / Fiscal** é o núcleo de governança fiscal do FiscoTotal. Ele é responsável por:
- Cadastrar empresas (CNPJs) sob sua carteira e configurar o Certificado Digital A1 / SEFAZ.
- Cadastrar os usuários operacionais de cada empresa e definir a quais CNPJs cada usuário terá acesso.
- Parametrizar as regras de negócio de auditoria automática por CNPJ.
- Tratar divergências no **Kanban Fiscal**, registrar ajustes e liberar notas para entrada.
- Consultar relatórios de chegada vs alterações fiscais e rankings gerenciais.

---

## 2. Cadastro de Empresas, Certificado A1 e Captura de Notas

1. Acesse o menu **Empresas & SEFAZ**.
2. No formulário **Cadastrar Nova Empresa (CNPJ)**, preencha CNPJ, UF, Razão Social, Inscrição Estadual, Ambiente SEFAZ (`Homologação` ou `Produção`) e, se desejar, a URL de Webhook do ERP.
3. Na tabela de empresas, clique em **Configurar A1 (.pfx)** para enviar o arquivo do certificado digital e a senha (armazenados com criptografia AES-256-GCM).
4. Para capturar notas emitidas para o CNPJ:
   - Clique em **Buscar na SEFAZ** para consultar o serviço nacional `NFeDistribuicaoDFe` a partir do último NSU.
   - Ou utilize o card **Importar XML de NF-e** para subir arquivos `.xml` manualmente.
   - Para testes e homologação, utilize **Simular NF-es**.

---

## 3. Cadastro de Usuários e Regra de Acesso a CNPJs

1. Acesse **Usuários & CNPJs**.
2. Preencha Nome, E-mail e Senha inicial do funcionário da empresa.
3. Marque os checkboxes das empresas que esse usuário poderá acessar.
   > **Regra de Segurança:** O contador só consegue visualizar e atribuir CNPJs aos quais o próprio contador possui acesso.
4. A qualquer momento, clique em **Gerenciar CNPJs** ou **Desativar/Ativar** na listagem de usuários para ajustar permissões.

---

## 4. Parametrização de Regras de Negócio

Acesse **Regras de Negócio**, escolha a empresa e cadastre regras conforme a operação:
- **CFOPs Permitidos** (`cfop_allowed`): lista de CFOPs aceitos automaticamente (ex.: `5101, 5102, 6102, 5405`).
- **NCMs Bloqueados / Autorizados** (`ncm_blocked` / `ncm_allowed`): prefixos ou códigos completos de NCM.
- **CST / CSOSN Permitidos** (`cst_csosn_allowed`): códigos tributários válidos.
- **Valor Máximo Automático** (`max_invoice_value`): valor limite em R$ para aprovação sem revisão manual.
- **Exigir Código de Barras (EAN/GTIN)** (`require_gtin`): barra itens com `SEM GTIN` ou dígito verificador inválido.
- **Fornecedores Homologados / Bloqueados** (`supplier_whitelist` / `supplier_blacklist`).
- **UFs Permitidas** (`uf_allowed`), **Consistência Matemática dos Totais** (`tax_consistency`) e **Desconto Máximo por Item** (`max_item_discount_pct`).

---

## 5. Operação do Kanban Fiscal e Resolução de Divergências

1. Acesse **Kanban Fiscal**. As colunas representam o fluxo completo:
   - **Divergência (Regra Violada)**
   - **Em Análise Contábil**
   - **Pronta para Entrada**
   - **Entrada Realizada**
2. Clique em **Analisar** para assumir uma nota em divergência ou em **Inspecionar / Ajustar**.
3. No modal de auditoria:
   - Veja as regras violadas no alerta vermelho.
   - Na tabela de itens, compare a linha **Orig:** (como a nota chegou do fornecedor) e ajuste nos campos editáveis **NCM**, **CFOP** e **CST/CSOSN** conforme necessário.
   - Preencha o **Parecer / Justificativa Fiscal**.
   - Clique em **Salvar Ajustes e Revalidar** (para conferir se as divergências foram sanadas) ou em **Liberar para Entrada (Pronta)** para disponibilizar o XML/PDF ao usuário da empresa.

---

## 6. Relatórios e Auditoria (Chegada vs Alterações)

Na aba **Relatórios & Rankings**:
- **Ranking NCM**: identifica os NCMs mais relevantes em valor e quantos itens precisaram de ajuste fiscal.
- **Ranking Código de Barras**: consolida produtos por EAN/GTIN.
- **Ranking por Valores**: maiores notas e distribuição por faixas de valor.
- **Ranking por Fornecedor**: destaca o percentual de notas com divergência por fornecedor.
- **Chegada vs Alterações Fiscais**: mostra lado a lado os dados originais de chegada e todas as alterações efetuadas pelo fiscal, com autor e motivo.
