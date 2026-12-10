# Manual do Administrador — FiscoTotal

## 1. Papel do Administrador Global

O perfil **Administrador Global** possui visibilidade total sobre a plataforma FiscoTotal para fins de governança, criação de contas de contadores, gestão global de empresas, segurança e auditoria de eventos.

---

## 2. Gestão de Contadores e Usuários

1. Acesse **Usuários & CNPJs**.
2. Diferente do contador (que cria apenas usuários operacionais), o Administrador pode selecionar o **Perfil**:
   - `Administrador` (`admin`)
   - `Contador / Fiscal` (`accountant`)
   - `Usuário da Empresa` (`company_user`)
3. Ao cadastrar um **Contador**, marque os CNPJs iniciais que ficarão sob a responsabilidade daquele escritório/contador.
4. Quando o próprio contador cadastrar novas empresas posteriormente, o vínculo de acesso é concedido automaticamente a ele.

---

## 3. Auditoria Global do Sistema

Acesse **Auditoria Global** no menu lateral para inspecionar os últimos eventos administrativos registrados na tabela `system_audit_logs`, incluindo:
- `LOGIN` (autenticações)
- `COMPANY_CREATED` / `COMPANY_UPDATED`
- `CERT_A1_UPLOADED`
- `USER_CREATED` / `USER_COMPANIES_UPDATED` / `USER_TOGGLED`
- `RULE_CREATED`

---

## 4. Segurança, Criptografia e Variáveis Críticas

- **Senhas**: armazenadas com `scrypt` + salt aleatório individual (`src/utils/crypto.js`).
- **Sessões**: cookies `HttpOnly` assinados com `HMAC-SHA256` utilizando `SESSION_SECRET`.
- **Certificados A1 (`.pfx`)**: criptografados em repouso no PostgreSQL com `AES-256-GCM` derivado de `CERT_ENCRYPTION_KEY`.
- **Recomendação de Produção**:
  - Defina valores fortes e únicos para `SESSION_SECRET` e `CERT_ENCRYPTION_KEY` no arquivo `.env` ou nas variáveis do container.
  - Utilize proxy reverso com TLS/HTTPS (Nginx, Traefik ou Caddy) na frente da porta `3000`.
  - Não altere `CERT_ENCRYPTION_KEY` após cadastrar certificados A1 sem antes reenviar os arquivos `.pfx`.

---

## 5. Administração de Banco e Imagem Docker

- **Imagem oficial no GHCR**: `ghcr.io/samuelnoia/fiscototal:latest`
- **Banco de Dados**: PostgreSQL 16 com volume persistente `fiscototal_pgdata` definido em `docker-compose.yml`.
- **Healthcheck**: endpoint `GET /api/health` retorna `200 OK` somente quando o servidor HTTP e a conexão com o PostgreSQL estão saudáveis.
