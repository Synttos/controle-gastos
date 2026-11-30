# Controle de Gastos: instalação

## Subir no ar (grátis)

**Opção mais simples: Netlify Drop**
1. Entre em https://app.netlify.com/drop (precisa de uma conta gratuita).
2. Arraste esta pasta (`gastos-site`) para a página.
3. O Netlify devolve um endereço do tipo `https://nome-aleatorio.netlify.app`. Você pode trocar o nome nas configurações do site.

**Alternativa: GitHub Pages**
1. Crie um repositório público no GitHub e envie os arquivos desta pasta.
2. Em Settings > Pages, escolha a branch principal e a pasta raiz.

## Instalar no celular
- **Android (Chrome):** abra o endereço, toque no menu (⋮) e em "Instalar app" ou "Adicionar à tela inicial".
- **iPhone (Safari):** abra o endereço, toque em Compartilhar e em "Adicionar à Tela de Início".

## Trocar do link atual para o novo
Os dados ficam separados por endereço, então eles não migram sozinhos.
1. No link atual, abra o fim da página, em Backup, e clique em "Copiar backup".
2. No endereço novo, abra o fim da página, cole o texto em Backup e clique em "Restaurar".

## Atualizar depois
Substitua os arquivos no mesmo lugar. Se a mudança for grande, troque o número em `sw.js` (`const V = "gastos-v1"`) para forçar a atualização.
