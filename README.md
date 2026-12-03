# XReels

Extensão para Google Chrome (Manifest V3) para baixar com um clique a **capa em PNG**, o **vídeo original em MP4** e uma versão renderizada em **moldura vertical** (ideal para Instagram Reels, TikTok e Stories) diretamente dos posts do **X** (`x.com` / `twitter.com`).

---

## Funcionalidades

Ao navegar pelo X, o XReels adiciona um botão discreto na barra de ações dos posts que contêm vídeo ou GIF animado, oferecendo três ações:

- **Baixar Capa (PNG):** obtém a thumbnail do vídeo (priorizando `name=orig` em `pbs.twimg.com`) e a converte para `.png` localmente.
- **Baixar Vídeo (MP4):** baixa o arquivo `.mp4` original na maior taxa de bits (bitrate) disponível.
- **Moldura Vertical:** renderiza o vídeo localmente no navegador com fundo personalizado, vídeo centralizado e áudio preservado.

### Configurações (Popup da extensão)

Clicando no ícone do XReels na barra do navegador, você pode personalizar (as opções são salvas automaticamente via `chrome.storage.sync`):

- **Resolução da Moldura Vertical:**
  - `1080 × 1920` (9:16 — Reels / TikTok / Stories) *(padrão)*
  - `1080 × 920` (Personalizado)
  - `1080 × 1350` (4:5 — Feed Instagram)
- **Estilo do Fundo da Moldura:**
  - **Fundo Desfocado** *(padrão)* — blur e brilho ajustado do próprio vídeo
  - **Fundo Preto** (Cinema)
  - **Fundo Branco** (Minimalista)
- **Cantos arredondados** no vídeo central *(ativado por padrão)*
- **Exibir `@autor` discreto** abaixo do vídeo na moldura *(desativado por padrão)*
- **Ação rápida ao clicar no botão do X:** abrir menu completo *(padrão)* ou baixar diretamente com 1 clique (Moldura Vertical, Vídeo MP4 ou Capa PNG).

---

## Instalação (Modo Desenvolvedor)

1. Clone este repositório:
   ```bash
   git clone https://github.com/willycornelissen/XReels.git
   ```
2. No Google Chrome (ou navegador baseado em Chromium), acesse `chrome://extensions/`.
3. Ative a opção **Modo do desenvolvedor** no canto superior direito.
4. Clique em **Carregar sem compactação** e selecione a pasta `XReels`.
5. Recarregue as abas abertas do X (`x.com` ou `twitter.com`) para que o botão passe a aparecer nos posts com vídeo.

---

## Como funciona (Arquitetura)

Todo o processamento de mídia é feito **100% localmente** no navegador, sem depender de servidores externos de terceiros:

- `manifest.json` — Configuração Manifest V3 com permissões `downloads`, `storage` e `offscreen`, além de acesso aos domínios `x.com`, `twitter.com` e `*.twimg.com`.
- `src/injected.js` — Executado no contexto `MAIN` (`document_start`); intercepta respostas `fetch` e `XMLHttpRequest` das APIs do X para capturar metadados de vídeo (`video_info.variants` e `posterUrl`), com fallback por inspeção de React Fiber no DOM.
- `src/content.js` & `src/content.css` — Observa novos posts via `MutationObserver`, injeta o botão do XReels na barra de ações, exibe o menu/notificações de progresso e aciona o fallback via `background.js` quando necessário.
- `src/background.js` — Service Worker que coordena os downloads (`chrome.downloads.download`), consulta o endpoint de syndication do X como fallback (`cdn.syndication.twimg.com`) e gerencia o *Offscreen Document*.
- `src/offscreen.html`, `src/offscreen.js` & `src/mp4-muxer.js` — Documento offscreen responsável por converter capas para PNG via Canvas e renderizar a moldura vertical a 30 fps usando **WebCodecs** (`VideoEncoder` H.264 a 5 Mbps + `AudioEncoder` AAC a 128 kbps) com muxer MP4 próprio (`SimpleMp4Muxer`), utilizando `MediaRecorder` como fallback caso WebCodecs não esteja disponível.
- `src/popup.html`, `src/popup.css` & `src/popup.js` — Interface de configurações da extensão.

---

## Estrutura do Projeto

```text
XReels/
├── icons/
│   ├── icon16.png
│   ├── icon48.png
│   └── icon128.png
├── src/
│   ├── background.js
│   ├── content.css
│   ├── content.js
│   ├── injected.js
│   ├── mp4-muxer.js
│   ├── offscreen.html
│   ├── offscreen.js
│   ├── popup.css
│   ├── popup.html
│   └── popup.js
├── manifest.json
└── README.md
```
