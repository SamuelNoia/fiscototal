# Manual de Instalação do Conector Local (Agente FiscoTotal)

O **Agente Conector Local (`fiscototal-agent`)** conecta o ERP da empresa (**EcoCentauro / Firebird**, **Eptus / MySQL** ou **Pasta de XMLs**) ao servidor **FiscoTotal** usando **HTTPS de saída (porta 443)**.

- **Não precisa abrir portas** no roteador ou firewall do cliente.
- **Não precisa de VPN** (funciona atrás de CGNAT, IP dinâmico e Starlink/4G).
- **Fila Offline em SQLite**: se a internet cair, o agente continua lendo e salvando os dados tratados no SQLite local e reenvia tudo automaticamente com tentativas a cada **15 segundos**.
- **Redundância**: você pode instalar 2 ou mais agentes na mesma empresa (ex.: Servidor Principal + Caixa Backup); o FiscoTotal evita duplicidades pela chave de acesso da NF-e.

---

## 1. Requisitos

- **Node.js 22 ou superior** (recomendado para usar o SQLite nativo `node:sqlite`, sem compilação C++).
- Acesso de leitura ao banco local (**Firebird** ou **MySQL**) ou à pasta onde o ERP salva os XMLs de NF-e/NFC-e.
- Acesso de saída à internet na porta **443 (HTTPS)** para a URL do seu FiscoTotal.

---

## 2. Gerar o Token do Conector no FiscoTotal

1. Acesse o FiscoTotal como **Contador** ou **Administrador**.
2. Vá em **Empresas & SEFAZ** no menu lateral.
3. Na linha da empresa desejada, clique em **Conectores / Logs**.
4. Preencha:
   - **Nome do Agente**: ex. `Servidor Principal` (ou `Caixa Backup` para redundância).
   - **Sistema / Banco ERP**: escolha `EcoCentauro (Firebird)`, `Eptus (MySQL)`, `Pasta XML Local` ou `SQL Customizado`.
5. Clique em **Adicionar Agente / Gerar Token**.
6. **Copie o token exibido** (ex.: `ftc_...`). Ele é mostrado apenas uma vez por segurança (se perder, clique em **Novo Token**).

---

## 3. Instalar e Configurar o Agente

Copie a pasta `agent/` do repositório FiscoTotal para o servidor/PC da empresa (ou para a VPS de testes):

```bash
cd agent
cp config.example.json config.json
```

Edite o arquivo `config.json`:

```json
{
  "serverUrl": "https://seu-fiscototal.com.br",
  "connectorToken": "COLE_AQUI_O_TOKEN_GERADO",
  "erpType": "ecocentauro_firebird",
  "syncIntervalMs": 15000,
  "sqlitePath": "./data/fiscototal-agent.db",
  "xmlFolder": {
    "enabled": true,
    "path": "C:\\EcoCentauro\\XML\\Autorizados"
  }
}
```

### Drivers opcionais por banco de dados

- **EcoCentauro (Firebird `.fdb`)**:
  ```bash
  npm install node-firebird
  ```
  Configure o bloco `"firebird"` no `config.json` com `host`, `port` (`3050`), `database` (caminho do `.fdb`), `user` (`SYSDBA`) e `password`.

- **Eptus (MySQL)**:
  ```bash
  npm install mysql2
  ```
  Configure `"erpType": "eptus_mysql"` e o bloco `"mysql"` no `config.json` com `host`, `port` (`3306`), `database`, `user` e `password` (recomendado usuário somente leitura).

- **Somente Pasta de XMLs**:
  Configure `"erpType": "xml_folder"` e aponte `"xmlFolder.path"` para a pasta onde ficam os `.xml`. Não precisa instalar nenhum driver extra.

---

## 4. Executar e Deixar Rodando em Segundo Plano

### Teste rápido (terminal)
```bash
node src/index.js
```
Você verá no console:
```text
[AGENTE] FiscoTotal Agent v1.0.0 iniciado (fila: sqlite, intervalo: 15s).
[AGENTE] Servidor: https://seu-fiscototal.com.br | ERP: ecocentauro_firebird
```

### No Windows (Serviço em segundo plano com NSSM ou PM2)
Com **PM2**:
```powershell
npm install -g pm2
pm2 start src/index.js --name fiscototal-agent
pm2 save
```
Ou com **NSSM** (Non-Sucking Service Manager) apontando para `node.exe` com argumento `C:\fiscototal-agent\src\index.js`.

### No Linux / VPS (Systemd)
Crie `/etc/systemd/system/fiscototal-agent.service`:
```ini
[Unit]
Description=FiscoTotal Agente Conector Local
After=network.target

[Service]
Type=simple
WorkingDirectory=/opt/fiscototal/agent
ExecStart=/usr/bin/node /opt/fiscototal/agent/src/index.js
Restart=always
RestartSec=10

[Install]
WantedBy=multi-user.target
```
Ative e inicie:
```bash
sudo systemctl enable --now fiscototal-agent
sudo journalctl -u fiscototal-agent -f
```

---

## 5. Monitoramento, Redundância e Fila Offline

- No FiscoTotal (**Empresas & SEFAZ → Conectores / Logs**):
  - **Status Online**: aparece verde quando o agente enviou heartbeat nos últimos 60 segundos.
  - **Fila Offline**: mostra quantos lotes estão aguardando envio no SQLite local do cliente.
  - **Logs**: registra cada envio de NF-e, sincronização de produtos e eventuais erros de leitura do banco local.
- **Queda de internet**: se a conexão cair, o agente grava os registros tratados em `./data/fiscototal-agent.db` e tenta reenviar a cada **15 segundos** até normalizar.
