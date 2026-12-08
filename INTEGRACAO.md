# Integração com a página atual

1. Copie `auth-client.js`, `server.js`, `package.json`, `scripts/`, `migrations/`, `.env.example`, `.gitignore`, `docker-compose.yml` e `sw.js` para a raiz do repositório.
2. Aplique `patches/index.html.patch` à `index.html`, ou adicione manualmente `<script src="./auth-client.js"></script>` dentro de `<head>`, imediatamente depois da meta viewport e antes de qualquer script inline do aplicativo.
3. Substitua o `sw.js` existente pela versão desta entrega.
4. Substitua o README antigo pelo `README.md` desta entrega.
5. Siga a seção **Instalação local** do README.

O script de autenticação precisa estar no `<head>` antes do script inline atual. Não o adicione depois do JavaScript principal.