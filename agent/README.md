# FiscoTotal Agente Conector Local

Agente leve para conectar **EcoCentauro (Firebird)**, **Eptus (MySQL)** ou **Pastas de XML** ao **FiscoTotal** via **HTTPS de saída (porta 443)** — sem abrir portas no roteador e sem VPN.

## Recursos
- **Fila Offline Persistente em SQLite** (`node:sqlite` nativo no Node 22+): se a internet cair, o agente continua lendo os dados já tratados do ERP/pasta e salva localmente.
- **Sincronização a cada 15 segundos** (`syncIntervalMs: 15000`).
- **Redundância**: você pode cadastrar 2 ou mais agentes na mesma empresa (ex.: Servidor Principal + Caixa Backup); o FiscoTotal deduplica automaticamente pela chave de acesso da NF-e.

## Como usar
1. No painel do FiscoTotal, vá em **Empresas & SEFAZ → Conectores / Logs** e clique em **Adicionar Agente / Gerar Token**.
2. Copie `config.example.json` para `config.json` e preencha `serverUrl`, `connectorToken` e os dados do seu ERP.
3. (Opcional para Firebird/MySQL) Instale o driver correspondente:
   ```bash
   npm install node-firebird   # para EcoCentauro (Firebird)
   npm install mysql2          # para Eptus (MySQL)
   ```
4. Execute:
   ```bash
   npm start
   ```
