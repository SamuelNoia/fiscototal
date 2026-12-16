# Manual de Instalação e Administração do Conector Local (FiscoTotal Agent)

O **FiscoTotal Agent (`fiscototal-agent.exe`)** conecta o ERP da empresa (**EcoCentauro / Firebird**, **Eptus / MySQL** ou **Pasta de XMLs**) ao servidor **FiscoTotal** usando **HTTPS de saída (porta 443)**:

- **Executável Windows autônomo (`.exe`)**: não precisa instalar Node.js nem `npm` no cliente.
- **Sem abrir portas no roteador e sem VPN**: funciona atrás de CGNAT, firewall e IP dinâmico.
- **Administração Centralizada no Portal**: no agente você informa **apenas a URL e o Token**. Toda a configuração de banco (caminho `.fdb`, host, usuário, senha, pasta de XMLs, descoberta de tabelas, SQLs predefinidos e exportação para Excel) é feita direto no portal web do FiscoTotal!
- **Serviço em Segundo Plano + Bandeja + Fila Offline SQLite**: roda oculto (sem CMD), fica na bandeja perto do relógio igual ao OpenVPN e guarda os dados tratados no SQLite local se a internet cair, sincronizando a cada **15 segundos**.
- **Atualização Automática e Remota pelo Servidor (`v1.1.0+`)**: atualiza o próprio `.exe` automaticamente via HTTPS (ou sob comando de 1 clique no portal FiscoTotal) sem precisar acessar o servidor do cliente, preservando Token e fila SQLite.
- **Varredura Recursiva de Pastas XML**: lê subpastas organizadas por **Ano / Mês / Série** (ex.: `C:\ecosis\nfe\Arquivos\04\NFe\Processos-Exportar\2026\12\Serie_002\0000`), ignorando arquivos XML auxiliares de protocolo/evento.
- **Desinstalação Limpa**: na pasta `C:\FiscoTotal-Agent\` existe o arquivo `Desinstalar-FiscoTotal-Agent.bat` que encerra tudo, remove tarefas/atalho e apaga a própria pasta.

---

## 1. Gerar o Token e Instalar no Cliente Windows

1. No portal do FiscoTotal, acesse **Empresas & SEFAZ → Conectores / Logs**.
2. Preencha o nome do agente (ex.: `Servidor Principal`) e o sistema ERP, e clique em **Adicionar Agente / Gerar Token**.
3. Clique em **Copiar Token** (guarde para colar no agente).
4. Clique em **Copiar Instalador PowerShell (.exe)** e execute no **PowerShell (como Administrador)** no servidor/PC da empresa:
   - Ele baixa `https://github.com/SamuelNoia/fiscototal/releases/download/agent-latest/fiscototal-agent.exe` em `C:\FiscoTotal-Agent\`.
   - Registra o serviço oculto `FiscoTotal-Agent-Service` (inicia com o Windows).
   - Cria o atalho **FiscoTotal Agent** na Área de Trabalho e o desinstalador `Desinstalar-FiscoTotal-Agent.bat`.
   - Abre a janela do **FiscoTotal Agent** pedindo o **Token**.
5. Cole a **URL do FiscoTotal** e o **Token**, e clique em **Salvar e Conectar**. O status ficará verde (**Conectado ao FiscoTotal**) e o ícone aparecerá na bandeja perto do relógio.

---

## 2. Configurar Banco de Dados, Tabelas e SQLs no Portal Web

No portal do FiscoTotal, em **Empresas & SEFAZ → Conectores / Logs**, clique no botão **Banco & SQLs** do conector desejado:

1. **Conexão com Banco Local & Pasta XML**:
   - Informe **Host / IP** (`127.0.0.1`), **Porta** (`3050` Firebird / `3306` MySQL), **Caminho do `.fdb` ou Nome do Banco** (ex.: `C:\ECOSIS\DADOS\ECODADOS.ECO`), **Usuário**, **Senha** e **Pasta de XMLs**.
   - Clique em **Salvar Configuração Remota** (o agente recebe a configuração automaticamente em até 15 segundos).
   - Clique em **Testar Banco & Listar Tabelas no Agente** para validar a conexão e visualizar todas as tabelas do ERP direto no portal.
2. **SQLs Predefinidos & Exportação para Excel**:
   - Cadastre suas consultas `SELECT` favoritas (ex.: *Produtos sem NCM*, *Vendas do Dia*, *Notas por CFOP*).
   - Clique em **Executar** para rodar a consulta no banco do cliente em tempo real e clique em **Exportar Resultado para Excel (.csv)** para baixar a planilha.

---

## 3. Atualização do Agente no Cliente (Automática e Remota)

1. **Automática pelo Servidor (Padrão na `v1.1.0+`)**: com a opção **Atualização Automática pelo Servidor** marcada em **Banco & SQLs**, o agente verifica a versão oficial a cada *heartbeat*, baixa o novo `.exe`, valida o cabeçalho Windows PE e reinicia o serviço automaticamente em segundo plano.
2. **Remota com 1 Clique**: em **Empresas & SEFAZ → Conectores / Logs**, clique em **Atualizar Agente** na linha do conector Online para forçar a atualização imediata sem ir ao servidor do cliente.
3. **Migração única da `v1.0.0` para `v1.1.0`**: caso o cliente ainda esteja na `v1.0.0`, clique em **Copiar Atualizador PowerShell** no portal e execute uma única vez no PowerShell (Administrador) do cliente — o Token e o banco SQLite são mantidos intactos.

---

## 4. Redundância (Múltiplos Conectores)

Você pode cadastrar 2 ou mais conectores na mesma empresa (ex.: Servidor Principal + Caixa Backup) ou adicionar vários tokens na mesma máquina pelo botão **+ Adicionar Token** do agente. O FiscoTotal deduplica automaticamente pela chave de acesso da NF-e.

---

## 5. Desinstalação Completa

Para remover completamente o agente do computador do cliente, execute como Administrador:
```text
C:\FiscoTotal-Agent\Desinstalar-FiscoTotal-Agent.bat
```
Ele encerra os processos, remove as tarefas agendadas, apaga o atalho da Área de Trabalho e remove toda a pasta `C:\FiscoTotal-Agent\`.
