# Manual do Usuário (Operação Interna da Empresa) — FiscoTotal

## 1. Público-Alvo

Este manual destina-se aos colaboradores internos da empresa (recebimento, almoxarifado, compras, faturamento/entrada de notas) cadastrados pelo contador para consultar notas liberadas, baixar XML/PDF e registrar a entrada no ERP interno.

---

## 2. Acesso e Seleção de Empresas (Multi-CNPJ)

1. Acesse o FiscoTotal no navegador e entre com seu e-mail e senha fornecidos pelo contador.
2. Caso você tenha acesso a mais de uma filial/CNPJ, utilize o seletor **Empresa (CNPJ)** no topo direito da tela para alternar entre **Todas as empresas liberadas** ou uma empresa específica.
3. Você visualizará **exclusivamente** os CNPJs liberados para o seu usuário pelo contador.

---

## 3. Entendendo os Status das Notas Fiscais

Na tela **Operação NF-e**, cada nota recebida exibe um dos três status abaixo:

- **Em Análise no Fiscal** (Amarelo):
  - A nota foi emitida pelo fornecedor contra o seu CNPJ, mas violou alguma regra de negócio configurada pelo contador (ex.: CFOP incorreto, produto sem código de barras GTIN, NCM restrito ou valor acima da alçada).
  - Os botões de download de **XML** e **PDF** ficam bloqueados até que o contador resolva a divergência.
- **Pronta para Entrada** (Verde):
  - A nota passou nas regras automáticas ou já foi corrigida e liberada pelo contador.
  - Os botões **XML**, **PDF** e **Dar Entrada** ficam habilitados.
- **Entrada Realizada** (Azul):
  - A nota já teve o lançamento confirmado no sistema interno da empresa, exibindo o número do protocolo ERP.

---

## 4. Como Baixar XML, PDF (DANFE) e Dar Entrada

1. Localize a nota desejada usando o campo de busca (por número da NF-e, chave de acesso ou nome do fornecedor) ou o filtro de status **Pronta para Entrada**.
2. Clique em **Detalhes** se desejar conferir os itens, eventuais ajustes feitos pelo fiscal e o parecer contábil.
3. Clique em **XML** para baixar o arquivo oficial da NF-e e em **PDF** para baixar o DANFE gerado pelo FiscoTotal.
4. Após importar ou lançar a nota no sistema interno da empresa (ERP), clique em **Dar Entrada**, informe o número do protocolo/lançamento do ERP (ou deixe em branco para gerar protocolo automático) e confirme.

---

## 5. Consulta de Histórico e Relatórios

- Em **Detalhes** de qualquer nota, a seção **Histórico Completo e Auditoria da Nota** mostra quando a nota chegou, se houve divergência, o que foi alterado pelo contador e quem efetuou os downloads e a entrada.
- Na aba **Relatórios & Rankings**, você pode consultar rankings de **NCM**, **Código de Barras (EAN/GTIN)**, **Valores**, **Fornecedores** e exportar os dados em **CSV**.
