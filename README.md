# Controle de Gastos — autenticação e sincronização

Esta versão adiciona cadastro e login com sessão no servidor, armazenamento PostgreSQL e isolamento dos dados financeiros por usuário. A interface original continua sendo servida pelo Express.

## O que foi adicionado

- Cadastro com e-mail e senha (mínimo de 12 caracteres).
- Senhas armazenadas com Argon2id; a senha original nunca é salva.
- Sessões no PostgreSQL, com cookie `HttpOnly`, `SameSite=Lax` e `Secure` em produção.
- Rotação do identificador da sessão após login/cadastro.
- Proteção CSRF por token de sessão e verificação de origem.
- Limite de tentativas nos endpoints de autenticação.
- Dados financeiros em `user_finance_data`, separados por `user_id` e protegidos por chave estrangeira.
- Sincronização automática do navegador para o servidor.
- Cache local separado por usuário, sem reutilizar a mesma chave de dados entre contas.
- Service Worker atualizado para **não armazenar respostas da API** em cache.
- Opção de importar dados da antiga chave `gastos_v1` quando a conta ainda estiver vazia.

A implementação usa sessões por cookie, e não JWT. Para este aplicativo web servido pelo mesmo domínio da API, a sessão opaca no servidor evita expor access/refresh tokens ao JavaScript e facilita revogar o acesso no logout.

## Requisitos

- Node.js 24 ou superior (linha LTS mantida).
- PostgreSQL 14 ou superior (PostgreSQL 16 recomendado).
- HTTPS em produção.

## Instalação local

1. Entre na pasta do projeto e instale as dependências:

   ```bash
   npm install
   ```

2. Inicie o PostgreSQL local com Docker:

   ```bash
   docker compose up -d db
   ```

3. Crie o arquivo de ambiente:

   ```bash
   cp .env.example .env
   ```

   No Windows PowerShell, use `Copy-Item .env.example .env`.

4. Gere um segredo de sessão e coloque o resultado em `SESSION_SECRET` no `.env`:

   ```bash
   openssl rand -base64 48
   ```

   Para desenvolvimento local, o `DATABASE_URL` do `.env.example` já corresponde ao `docker-compose.yml`.

5. Crie as tabelas:

   ```bash
   npm run db:migrate
   ```

6. Inicie o servidor:

   ```bash
   npm run dev
   ```

7. Abra <http://localhost:3000>, escolha **Criar conta** e registre seu e-mail e senha.

A tabela de sessões `user_sessions` é criada automaticamente pelo `connect-pg-simple` quando o servidor inicia. A migração SQL cria `app_users` e `user_finance_data`.

## Integração obrigatória com o `index.html` existente

O arquivo original é uma página única com JavaScript inline. Para que a tela de login apareça antes de o aplicativo financeiro ser exibido, inclua esta linha dentro do `<head>`, logo depois da meta viewport e **antes do script inline principal**:

```html
<script src="./auth-client.js"></script>
```

O `auth-client.js` precisa carregar antes do JavaScript original porque adapta o acesso à chave `gastos_v1` para uma chave local por usuário e oculta o painel até o servidor confirmar a sessão.

Substitua o `sw.js` original pelo `sw.js` desta entrega. A nova versão incrementa a chave de cache e exclui todas as rotas `/api/` do cache do Service Worker. Isso é importante: respostas financeiras não podem ser compartilhadas pelo cache entre usuários diferentes.

O `server.js` entrega somente `index.html`, `manifest.webmanifest`, `sw.js`, `auth-client.js` e os dois ícones. Ele **não** publica a raiz do repositório com `express.static`, para não expor `.env`, código do servidor ou arquivos de migração.

## Variáveis de ambiente

| Variável | Finalidade |
|---|---|
| `DATABASE_URL` | String de conexão PostgreSQL |
| `SESSION_SECRET` | Segredo aleatório com pelo menos 32 caracteres |
| `NODE_ENV` | Use `production` no ambiente publicado |
| `PORT` | Porta HTTP (padrão: `3000`) |
| `PGSSL` | `true` quando o PostgreSQL gerenciado exigir TLS |
| `TRUST_PROXY` | `true` somente atrás de proxy reverso confiável |

Nunca publique o arquivo `.env`, `SESSION_SECRET` ou a senha do banco no GitHub.

## Publicação

Netlify Drop e GitHub Pages, usados pela versão estática anterior, não executam este backend Node.js. Publique a aplicação em uma plataforma que execute Node.js (por exemplo, Render, Railway ou Fly.io) e configure um PostgreSQL persistente.

No ambiente de produção:

1. Configure `DATABASE_URL` e `SESSION_SECRET` como variáveis secretas da plataforma.
2. Defina `NODE_ENV=production`.
3. Defina `PGSSL=true` se o provedor PostgreSQL exigir TLS.
4. Defina `TRUST_PROXY=true` apenas quando a plataforma estiver atrás de proxy reverso confiável e documentar esse ajuste.
5. Execute `npm run db:migrate` antes de iniciar a nova versão.
6. Use `npm start` como comando de inicialização e habilite HTTPS.

Não use o banco de dados efêmero de um container. O PostgreSQL deve ter volume persistente e backups regulares.

## Endpoints

| Método | Rota | Acesso | Descrição |
|---|---|---|---|
| `GET` | `/api/health` | Público | Verifica API e banco |
| `GET` | `/api/csrf` | Público | Cria/retorna token CSRF da sessão pré-login |
| `POST` | `/api/auth/register` | CSRF | Cria conta e inicia sessão |
| `POST` | `/api/auth/login` | CSRF | Valida credenciais e inicia sessão |
| `GET` | `/api/auth/me` | Sessão | Retorna a conta autenticada |
| `POST` | `/api/auth/logout` | Sessão + CSRF | Revoga a sessão |
| `GET` | `/api/data` | Sessão | Retorna somente os dados do usuário atual |
| `PUT` | `/api/data` | Sessão + CSRF | Salva os dados do usuário atual |

Todas as consultas financeiras usam o `user_id` obtido da sessão do servidor. O cliente não envia um `user_id` para escolher de quem são os dados.

## Migração de dados existentes

Na tela de login existe a opção **Importar os dados antigos deste navegador**. Ela só importa a chave antiga `gastos_v1` se a conta autenticada ainda estiver vazia. Se a conta já tiver dados no PostgreSQL, a importação não substitui nem mescla esses dados.

A seção Backup que já existe no aplicativo continua disponível para importar um backup JSON manualmente depois de entrar.

## Limitações e cuidados

- O cache local por usuário continua no `localStorage`, pois a aplicação antiga usa essa API. Ele não é criptografado e deve ser considerado acessível a quem controla o perfil do navegador. O PostgreSQL é a fonte oficial e a sincronização ocorre após as alterações. Alterações que não sincronizaram ficam marcadas localmente e são reenviadas na próxima abertura com sessão válida.
- O backup exportado continua sendo JSON em texto simples. Guarde-o em local privado.
- Esta entrega não inclui verificação de e-mail, recuperação de senha ou autenticação multifator. Esses fluxos devem ser adicionados antes de oferecer o serviço publicamente.
- A limitação de tentativas usa memória do processo Node. Em produção com múltiplas instâncias, substitua o armazenamento do rate limiter por Redis ou outro armazenamento compartilhado.
- Duas sessões do mesmo usuário editando ao mesmo tempo usam a política de última gravação recebida; não há resolução automática de conflitos entre dispositivos.
- A aplicação não faz criptografia de campo dos dados JSONB. Proteja o PostgreSQL com TLS, controles de acesso, criptografia em repouso do provedor e backups protegidos.
- Faça backup do PostgreSQL e teste a restauração antes de armazenar dados financeiros reais.