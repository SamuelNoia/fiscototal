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

---

## 7. Instalação e Atualização do Agente Local no Cliente (ERP & Pasta de XMLs)

O **FiscoTotal Agent (`fiscototal-agent.exe`)** roda em segundo plano no servidor Windows do cliente e sincroniza o banco do ERP (**EcoCentauro / Firebird**, **Eptus / MySQL**) e pastas de XML via **HTTPS de saída (porta 443)**, sem abrir portas no roteador e sem VPN.

### 7.1. Primeira Instalação no Servidor do Cliente
1. No FiscoTotal, acesse **Empresas & SEFAZ** e clique em **Conectores / Logs** na linha da empresa.
2. Informe o **Nome do Agente** (ex.: `Servidor EcoCentauro Matriz`), selecione o **Sistema / Banco ERP** e clique em **Adicionar Agente / Gerar Token**.
3. Clique em **Copiar Token** (ele aparece uma única vez por segurança).
4. Clique em **Copiar Instalador PowerShell (.exe)**, abra o **PowerShell como Administrador** no servidor Windows do cliente, cole o comando e pressione **Enter**:
   - Baixa `fiscototal-agent.exe` em `C:\FiscoTotal-Agent\`.
   - Registra a tarefa de inicialização automática `FiscoTotal-Agent-Service` (roda oculto junto com o Windows).
   - Cria o atalho **FiscoTotal Agent** na Área de Trabalho e abre a tela local do agente.
5. Na janelinha do agente, cole a **URL do FiscoTotal** e o **Token** copiado, e clique em **Salvar e Conectar**.

### 7.2. Como Atualizar o Agente no Cliente (Sem Ir ao Servidor)
A partir da versão **`v1.1.0`** do agente, você **não precisa mais acessar o servidor do cliente** para futuras atualizações:

1. **Atualização 100% Automática pelo Servidor (Recomendado — Ativo por Padrão)**:
   - Em **Conectores / Logs → Banco & SQLs**, mantenha marcada a opção **Atualização Automática pelo Servidor**.
   - Sempre que uma nova versão do agente for publicada no servidor FiscoTotal, o agente do cliente detecta automaticamente no ciclo de *heartbeat*, baixa o novo `.exe` via HTTPS, valida a integridade binária do executável Windows, substitui o arquivo preservando **Token**, **configurações** e **fila SQLite**, e reinicia o serviço sozinho.
2. **Atualização Remota com 1 Clique pelo Portal**:
   - Em **Empresas & SEFAZ → Conectores / Logs**, verifique a coluna **Status / Versão** (quando houver nova versão, aparecerá a etiqueta `Nova vX.Y.Z`).
   - Com o agente **Online**, clique no botão verde **Atualizar Agente**. O portal acompanha o download remoto e confirma assim que o serviço reiniciar no cliente.
3. **Atualização Manual via PowerShell (Apenas para migrar agentes antigos `v1.0.0` → `v1.1.0`)**:
   - Caso algum cliente ainda esteja com o primeiro agente `v1.0.0` instalado (anterior ao auto-update remoto), clique em **Copiar Atualizador PowerShell** no topo da tela **Conectores / Logs** e execute **uma única vez** no PowerShell como Administrador no cliente:
     ```powershell
     Stop-Process -Name "fiscototal-agent" -Force -ErrorAction SilentlyContinue; $dir="C:\FiscoTotal-Agent"; New-Item -ItemType Directory -Force -Path $dir | Out-Null; $exe="$dir\fiscototal-agent.exe"; Invoke-WebRequest -Uri "https://github.com/SamuelNoia/fiscototal/releases/download/agent-latest/fiscototal-agent.exe" -OutFile $exe; & $exe --install-service; Start-Process -FilePath $exe -ArgumentList "--bg-daemon" -WindowStyle Hidden
     ```
   - Esse comando atualiza apenas o `.exe` e **preserva o Token e todos os dados já configurados**. A partir daí (`v1.1.0+`), todas as próximas atualizações passam a ocorrer 100% pelo servidor do FiscoTotal.

### 7.3. Pasta de XMLs por Ano/Mês/Série e SQLs Predefinidos (PT-BR / R$)
No botão **Banco & SQLs** do conector:
- **Pasta de XMLs Autorizados (Varredura Recursiva)**: basta informar a pasta raiz da empresa/filial (ex. no EcoCentauro: `C:\ecosis\nfe\Arquivos\04\NFe\Processos-Exportar`). O agente percorre automaticamente todas as subpastas de **Ano, Mês e Série** (`2026\12\Serie_002\0000`, `2025\...`, etc.), priorizando os meses mais recentes, ignorando XMLs auxiliares de recibo/status e separando **NF-e (Fiscal)** de **NFC-e (Cupom)**.
- **SQLs Predefinidos**: cadastre consultas `SELECT` ou `WITH` para **Produtos**, **Estoque Atual**, **Compra/Venda Fiscal** e **Cupom** com nomes de colunas em **Português do Brasil** e valores em **Real Brasileiro (`R$ 1.234,56`)** — o sincronizador converte e alimenta automaticamente o banco analítico e o Assistente Contábil IA.
