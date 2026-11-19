<div align="center">

# J.A.R.V.I.S. — Stark Industries OS
### Assistente de Voz IA & Controlo Nativo para Windows

<p>
  <img src="https://img.shields.io/badge/VERS%C3%83O-v2.5.0-00c8ff?style=for-the-badge" alt="Versão v2.5.0" />
  <img src="https://img.shields.io/badge/REACT-19-61DAFB?style=for-the-badge&logo=react&logoColor=white" alt="React 19" />
  <img src="https://img.shields.io/badge/TYPESCRIPT-5.8-3178C6?style=for-the-badge&logo=typescript&logoColor=white" alt="TypeScript 5.8" />
  <img src="https://img.shields.io/badge/EXPRESS-LOCAL%20SERVER-10B981?style=for-the-badge&logo=nodedotjs&logoColor=white" alt="Express Local Server" />
  <img src="https://img.shields.io/badge/GOOGLE%20GENAI-GEMINI-F59E0B?style=for-the-badge&logo=google&logoColor=white" alt="Google GenAI Gemini" />
</p>
<p>
  <img src="https://img.shields.io/badge/TAILWIND%20CSS-v4-06B6D4?style=for-the-badge&logo=tailwindcss&logoColor=white" alt="Tailwind CSS v4" />
  <img src="https://img.shields.io/badge/WINDOWS-10%20%2F%2011%20NATIVE-0078D6?style=for-the-badge&logo=windows11&logoColor=white" alt="Windows 10/11 Native" />
  <img src="https://img.shields.io/badge/IDIOMA-PT--PT%20%26%20PT--BR-059669?style=for-the-badge" alt="PT-PT e PT-BR" />
  <img src="https://img.shields.io/badge/F1%2025-UDP%20TELEMETRY-E10600?style=for-the-badge&logo=f1&logoColor=white" alt="F1 25 UDP Telemetry" />
  <img src="https://img.shields.io/badge/DESENVOLVIDO%20POR-JuniorDev-111827?style=for-the-badge&logo=github&logoColor=00c8ff" alt="Desenvolvido por JuniorDev" />
</p>

</div>

Assistente pessoal de voz com controlo nativo do Windows inspirado no **J.A.R.V.I.S.**, com **Modo Furtivo Minimalista** (apenas a Esfera Holográfica reativa ao áudio em tempo real), **Push-to-Talk Global no Windows** (teclado e botões laterais do rato, mesmo dentro de jogos em ecrã inteiro), **Voz Neural Gratuita**, **Telemetria UDP ao vivo para EA Sports F1 25** e inteligência **Google Gemini** com fallback automático Multi-IA.

---

## Ficha Técnica & Linguagens

| Componente | Tecnologia / Linguagem |
| :--- | :--- |
| **Linguagem Principal** | TypeScript (Frontend & Backend unificados) |
| **Interface (HUD & Esfera)** | React 19, Vite 8, Tailwind CSS v4, HTML5 Canvas 2D (60 FPS FFT Audio Reactor), Lucide Icons |
| **Servidor Local** | Node.js (LTS), Express, `tsx` |
| **Automação Nativa Windows** | PowerShell oculto + Win32 API (`user32.dll` / `GetAsyncKeyState` / `keybd_event` / `shutdown.exe`) |
| **Inteligência Artificial** | `@google/genai` (chaves `AIza...` e Vertex AI Express `AQ....`) + camada de fallback Multi-IA gratuita |
| **Voz (STT & TTS)** | Web Speech API (`pt-PT` / `pt-BR`), Voz Neural Gratuita (`pt-PT-DuarteNeural` / `pt-BR-AntonioNeural`) e ElevenLabs (opcional) |
| **Telemetria F1 25** | Recetor UDP nativo em Node.js (`dgram`, porta `20777`) |

---

## Principais Funcionalidades

### 1. Push-to-Talk Global no Windows (Teclado + Botões do Rato)
- **Ativo por defeito ("Premir para Falar"):** Enquanto segura a tecla ou botão escolhido, o J.A.R.V.I.S. ouve imediatamente (sem precisar de dizer *"Jarvis"*); mal larga o botão, o microfone desliga-se no mesmo instante e envia o comando — **zero ruído de fundo da TV ou da sala**.
- **Funciona fora da janela do J.A.R.V.I.S.:** O motor nativo no servidor (`user32.dll` `GetAsyncKeyState`) deteta a tecla ou botão mesmo quando está noutro programa ou num jogo em ecrã inteiro (ex.: *F1 25*).
- **Suporte a Botões do Rato e Teclado:** Tecla predefinida **`ESPAÇO`**, totalmente personalizável no menu **✨** com suporte a qualquer tecla ou **Rato Lateral 4 (`MouseBack`)**, **Rato Lateral 5 (`MouseForward`)** e **Roda do Rato (`MouseMiddle`)**.
- **Modo Mãos-Livres Opcional:** Pode alternar para escuta contínua por palavra de ativação (`"Jarvis"`) com filtro fonético adaptado a sotaque PT-PT e proteção Anti-TV.
- **Seletor de Microfone Físico:** Escolha diretamente no menu qual o microfone de entrada do seu PC.

### 2. Modo Furtivo (HUD 100% Limpo) & HUD Tático Sob Demanda
- **Modo Furtivo (Padrão):** Ecrã limpo com fundo escuro exibindo apenas a **Esfera Holográfica Central**, que pulsa em tempo real com a voz do utilizador e a resposta do J.A.R.V.I.S.
- **HUD Completo (`Alt + H` ou *"Jarvis, mostrar HUD"*):** Expande os painéis laterais com telemetria real de CPU/RAM, catálogo de jogos/apps/pastas detetados automaticamente no PC, rotinas, tarefas, temporizadores, memória evolutiva e terminal.
- **Modo Eco GPU:** Baixíssimo consumo de CPU/GPU para não afetar FPS em jogos ou transmissões.

### 3. Controlo Nativo Completo do Windows
- **Scanner Automático do PC:** Deteta jogos da **Steam** (lançamento direto via `steam://rungameid/...`), **Epic Games**, atalhos do Menu Iniciar e pastas do utilizador.
- **Energia e Sessão:** Desligar o PC (`shutdown /s /t 5` com margem de cancelamento), reiniciar, cancelar desligamento, suspender, hibernar e bloquear o ecrã.
- **Mídia, Volume e Janelas:** Pausar/retomar, faixa seguinte/anterior, aumentar/diminuir/mutar ou definir percentagem de volume, minimizar tudo, alternar/maximizar/dividir janelas e atalhos **NVIDIA Overlay** (FPS, gravação, repetição instantânea).
- **Produtividade:** Abrir o último ficheiro descarregado, organizar a pasta *Transferências* por categoria, criar ficheiros no Ambiente de Trabalho, escrever texto na janela ativa e fechar programas/janelas de forma inteligente.

### 4. Voz Neural Gratuita + ElevenLabs (Opcional)
- **Voz Neural Gratuita incluída:** Síntese neural realista em Português de Portugal (`pt-PT-DuarteNeural`) e Português do Brasil (`pt-BR-AntonioNeural`) sem custos e com cache local.
- **Integração ElevenLabs (Opcional):** Caso tenha chave `sk_...`, pode configurar vozes personalizadas no menu **✨** com sincronização FFT em tempo real na esfera.

### 5. Telemetria EA Sports F1 25 (Engenheiro de Corrida ao Vivo)
- Escuta pacotes UDP na porta **`20777`** diretamente do jogo *F1 23 / F1 24 / F1 25*.
- Responde instantaneamente por voz sobre desgaste/temperatura dos pneus, combustível, bateria ERS, DRS, danos nas asas e posição na corrida, além de exibir um painel holográfico de telemetria.

### 6. Memória Evolutiva Permanente & Roteador Instantâneo
- Comandos diretos (horas, abrir/fechar apps, pastas, timers, rádio F1) respondem em milissegundos sem depender da nuvem.
- Preferências ensinadas (*"Jarvis, lembra-te que..."*) ficam guardadas localmente em `jarvis-memory.json`.

---

## Pré-requisitos

Antes de instalar, confirme que tem no seu PC Windows:

1. **Windows 10 ou Windows 11** (64-bit).
2. **[Node.js (versão LTS — 20 ou superior)](https://nodejs.org/)** instalado.
   - Durante a instalação do Node.js, deixe a opção *"Add to PATH"* marcada.
3. **Microsoft Edge** ou **Google Chrome** (o iniciador usa o Microsoft Edge em modo ecrã inteiro sem abas).
4. **Chave API do Google Gemini** (gratuita):
   - Obtenha a sua chave em **[Google AI Studio](https://aistudio.google.com/apikey)** (chaves `AIza...`) ou **Vertex AI Express** (chaves `AQ....`).

---

## Passo a Passo de Instalação (Windows)

### Opção A — Instalação Rápida em 1 Clique (Recomendado)

1. **Baixe o projeto:**
   - Clique no botão verde **`Code`** $\rightarrow$ **`Download ZIP`** aqui no GitHub e extraia a pasta para o seu PC (ex.: `C:\Jarvis`), **ou** clone via Git:
     ```bash
     git clone https://github.com/SEU-USUARIO/SEU-REPOSITORIO.git
     cd SEU-REPOSITORIO
     ```

2. **Execute o iniciador automático:**
   - Dê **2 cliques** no ficheiro **`Iniciar-Jarvis.bat`**.

3. **Instalação automática das dependências:**
   - Na primeira vez, o script instala automaticamente todos os pacotes necessários (`npm install`). Aguarde até concluir.

4. **Introduza a sua chave da API Gemini:**
   - O console vai pedir a sua chave uma única vez:
     ```text
     Cole sua chave GEMINI_API_KEY aqui e aperte ENTER:
     ```
   - Cole a sua chave (`AIza...` ou `AQ....`) e prima **`ENTER`**.
   - O ficheiro **`.env`** será criado **apenas no seu PC** (está bloqueado no `.gitignore` para nunca ser enviado para o GitHub).

5. **Conceda permissão ao Microfone:**
   - O J.A.R.V.I.S. abrirá automaticamente em ecrã inteiro no endereço `http://localhost:3000`.
   - Quando o navegador pedir acesso ao microfone, clique em **Permitir**.

> **Dica:** Clique com o botão direito em `Iniciar-Jarvis.bat` $\rightarrow$ **Enviar para** $\rightarrow$ **Ambiente de Trabalho (criar atalho)** para abrir o J.A.R.V.I.S. com um clique sempre que ligar o PC.

---

### Opção B — Instalação Manual pelo Terminal (PowerShell / CMD)

Se preferir iniciar manualmente sem usar o `.bat`:

```bash
# 1. Instalar dependências
npm install

# 2. Criar o ficheiro .env a partir do exemplo
copy .env.example .env
```

Edite o ficheiro `.env` e coloque a sua chave:
```env
GEMINI_API_KEY=COLE_A_SUA_CHAVE_AQUI
APP_URL=http://localhost:3000
```

Inicie o servidor unificado (Frontend + Backend na porta `3000`):
```bash
npm run dev
```

Depois abra no navegador:
```text
http://localhost:3000
```

---

## Configuração Inicial Recomendada (Menu ✨)

No ecrã principal (Modo Furtivo), passe o rato no **canto inferior direito** e clique no ícone **✨** (ou abra o HUD com `Alt + H` e clique em **`TECLA [ESPAÇO], MIC & VOZ`**):

1. **Escolher a Tecla ou Botão do Rato (Push-to-Talk):**
   - Por defeito está configurada a tecla **`ESPAÇO`**.
   - Para usar o J.A.R.V.I.S. enquanto joga ou escreve noutros programas, clique nos atalhos rápidos **`RATO LATERAL 4`** ou **`RATO LATERAL 5`** (ou clique em **`ALTERAR TECLA`** e prima qualquer tecla/botão do rato).
   - No Windows local, o selo verde **`● GLOBAL NO WINDOWS ATIVO`** confirma que o botão funciona mesmo fora da janela do J.A.R.V.I.S.
2. **Escolher o seu Microfone:**
   - Selecione o seu microfone na lista **Dispositivo de Entrada** (e certifique-se de que o mesmo microfone está definido como predefinido no Windows para o reconhecimento de voz do navegador).
3. **Voz (Gratuita ou ElevenLabs):**
   - A voz neural gratuita (`PT-PT` / `PT-BR`) já funciona de imediato.
   - Opcionalmente, adicione a sua chave da ElevenLabs (`sk_...`) neste mesmo menu.

---

## Ativar Telemetria Ao Vivo no EA Sports F1 25 (Opcional)

Dentro do jogo **F1 25**, vá a **Definições** $\rightarrow$ **Definições de Telemetria**:
- **Telemetria UDP:** `Ligado`
- **Endereço IP UDP:** `127.0.0.1`
- **Porta UDP:** `20777`
- **Frequência de envio:** `20 Hz` ou `30 Hz`
- **Formato UDP:** `2025` (compatível também com `2023` e `2024`)

---

## Exemplos de Comandos de Voz & Atalhos

| Categoria | Exemplos de Comandos |
| :--- | :--- |
| **HUD & Interface** | *"Mostrar HUD"*, *"Ocultar HUD"*, *"Modo furtivo"*, *"Tela cheia"* |
| **Jogos & Programas** | *"Abre o F1 25"*, *"Abre o Discord"*, *"Fecha o Spotify"*, *"Abre a pasta de Transferências"* |
| **Energia & Sistema** | *"Desligar o PC"*, *"Cancelar desligamento"*, *"Reiniciar o PC"*, *"Bloquear o ecrã"*, *"Relatório do sistema"* |
| **Som & Mídia** | *"Aumenta o volume"*, *"Volume a 40 por cento"*, *"Pausa a música"*, *"Próxima música"* |
| **Janelas & NVIDIA** | *"Minimiza tudo"*, *"Dividir ecrã à esquerda"*, *"Mostra os FPS da NVIDIA"* |
| **Telemetria F1 25** | *"Como estão os meus pneus?"*, *"Quanto combustível tenho?"*, *"Ativa o engenheiro de pista"* |
| **Alarme & Memória** | *"Avisa-me daqui a 10 minutos"*, *"Cria um alarme às 18:30"*, *"Lembra-te que o meu clube é o Porto"* |

### Atalhos de Teclado
- **`ESPAÇO`** *(ou tecla/botão do rato configurado)*: Segurar para falar, soltar para parar o microfone e enviar a ordem.
- **`Alt + H`**: Alternar entre Modo Furtivo (só esfera) e HUD Completo.
- **`Ctrl + Shift + J`**: Ativar/pausar microfone (no modo Mãos-Livres).
- **`ESC`**: Fechar painéis/modais abertos ou cancelar captura ativa.

---

## Segurança e Privacidade

- O ficheiro `.gitignore` impede o envio automático de **`.env`**, **`.env.txt`** e **`jarvis-memory.json`** para o GitHub.
- Nenhuma chave API é armazenada no código-fonte.
- Todas as chamadas à API Gemini passam pelo servidor local (`server.ts`) no seu próprio computador.

---

## Resolução Rápida de Problemas

- **`node` não encontrado:** Instale o [Node.js LTS](https://nodejs.org/) e reinicie o PC.
- **Porta `3000` ocupada:** Execute o `Iniciar-Jarvis.bat`, que limpa automaticamente processos antigos na porta `3000` antes de arrancar.
- **Microfone não capta voz:** Confirme se deu permissão ao microfone no ícone do cadeado da barra de endereço do Edge/Chrome e se o microfone correto está selecionado como predefinido no Windows.
- **Alterar a chave Gemini mais tarde:** Abra o ficheiro `.env` na pasta do projeto com o Bloco de Notas, substitua o valor de `GEMINI_API_KEY=` e reinicie o `Iniciar-Jarvis.bat`.

---

## Scripts Disponíveis

```bash
npm run dev     # Inicia servidor local + interface em http://localhost:3000
npm run lint    # Verifica tipagem TypeScript (tsc --noEmit)
npm run build   # Gera build de produção otimizado em /dist
```

---

<div align="center">

**Sistema desenvolvido por JuniorDev**

</div>
