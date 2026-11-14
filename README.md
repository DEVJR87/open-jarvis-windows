# 🤖 J.A.R.V.I.S. — Stark Industries OS (Assistente de Voz & Controle Nativo para Windows)

Assistente pessoal inteligente 100% em **Português do Brasil (PT-BR)** inspirado no **J.A.R.V.I.S.** dos filmes, projetado com **Modo Furtivo Minimalista** (Esfera Holográfica Reativa em tempo real), **HUD Tático Completo sob demanda**, execução nativa de programas/jogos/pastas no **Windows** e integração com a **API Google Gemini**.

---

## ✨ Principais Funcionalidades

### 1. 🎙️ Voz Neural Ultra-Realista (ElevenLabs TTS + Sincronização Real FFT)
* **Integração Direta ElevenLabs (`eleven_flash_v2_5` / `eleven_multilingual_v2`):** Substitui a voz robótica do navegador por timbres masculinos profundos e realistas em Português do Brasil (com *fallback* automático para `speechSynthesis` caso sem chave ou sem créditos).
* **Sincronização Real com a Esfera Central:** O fluxo de áudio MP3 da ElevenLabs é decodificado via `Web Audio API` (`decodeAudioData`) e conectado diretamente ao `AnalyserNode` da Esfera Central, fazendo os anéis e barras de frequência pulsarem exatamente no ritmo real das ondas sonoras da voz do J.A.R.V.I.S.
* **Cache Inteligente de Frases (`Map` + `IndexedDB`):** Frases recorrentes do sistema ficam salvas localmente para reprodução em **0ms** e **zero gasto de créditos** na ElevenLabs.

### 2. 🔵 Modo Puro J.A.R.V.I.S. (Furtivo / Minimalista) & HUD Tático
* **Modo Furtivo (Padrão ao iniciar):** Tela 100% limpa com fundo escuro profundo (`#02060d`) exibindo apenas a **Esfera Holográfica Central** (Reator de Áudio HTML5 Canvas 60 FPS) que pulsa em tempo real com a frequência da sua voz (FFT) e com a voz do J.A.R.V.I.S., acompanhada de uma legenda holográfica sutil que desaparece automaticamente em silêncio.
* **Modo Tático Completo:** Ao dizer *"Jarvis, mostrar HUD"* (ou pressionar `Alt + H`), a interface expande os painéis laterais de telemetria real de CPU/RAM, catálogo de jogos/apps/pastas, memória evolutiva, cronômetros e terminal de comando.
* **Abertura Inteligente Sob Demanda:** Se você estiver no Modo Furtivo e pedir algo visual (ex: *"Jarvis, cria um roteiro..."* ou *"Jarvis, mostra minhas rotinas"*), apenas o painel flutuante específico é aberto, mantendo o restante da tela limpo.

### 3. ⚡ Roteador Local Instantâneo (0ms de Latência & Economia de Cota)
* Comandos diretos do sistema são interceptados e executados **localmente em 0ms**, sem gastar requisições da API Gemini:
  * Controle visual do HUD (*"mostrar HUD"*, *"ocultar HUD"*, *"modo furtivo"*, *"fechar painel"*).
  * Abertura de Jogos, Aplicativos, Sites e Pastas do Windows Explorer.
  * Disparo de Rotinas Compostas (*"Modo Live"*, *"Modo Trabalho"*, *"Modo Gameplay"*).
  * Controle de volume do Windows (*"aumentar volume"*, *"diminuir volume"*, *"mutar"*).
  * Consultas imediatas de horário, data e uso real de CPU/RAM.
  * Criação rápida de cronômetros/timers e gravação na Memória Evolutiva.

### 3. 🖥️ Controle Real do PC Windows (Nativo)
* **Abertura de Jogos (Steam / Epic / Executáveis):** Inicia jogos via `steam://rungameid/...` ou caminho `.exe` (ex: *Counter-Strike 2*, *Cyberpunk 2077*).
* **Abertura de Programas e Sites:** Abre aplicativos locais (*OBS Studio*, *Discord*, *VS Code*, *Bloco de Notas*, *Calculadora*) e sites diretamente no *Microsoft Edge* (*YouTube*, *Google*, *GitHub*, *Twitch*).
* **Explorador de Pastas:** Abre pastas específicas direto no *Windows Explorer*.
* **Rotinas Multi-Ação:** Com um único comando de voz (ex: *"Jarvis, prepara o PC para a live"*), abre múltiplos programas e pastas simultaneamente.
* **Controle de Sistema:** Ajusta o volume do Windows, encerra processos (`taskkill`) e cria arquivos `.txt` ou `.md` diretamente na sua Área de Trabalho (*Desktop*).

### 4. 🧠 Memória Evolutiva Permanente & Inteligência Gemini
* **Aprendizado Contínuo:** Sempre que você diz *"Jarvis, lembra que..."*, o assistente grava sua preferência, hábito ou regra de forma permanente (no navegador e no arquivo local `jarvis-memory.json`).
* **Geração de Conteúdo & Pesquisa Web:** Cria roteiros de vídeo estruturados, códigos de programação, cálculos, traduções e realiza pesquisas em tempo real com fontes verificadas do Google Search.
* **Visão Computacional (Analisar Tela):** Captura a tela do seu PC sob demanda para explicar erros de código, configurações do OBS Studio ou informações visuais.

### 5. 🛡️ Modo Eco GPU (Ultra-Leve para Jogos e Lives)
* Consome quase **0% de GPU/CPU**: não utiliza sombras pesadas nem *blurs* custosos e hiberna automaticamente o loop gráfico quando a janela está minimizada ou em segundo plano, garantindo zero queda de FPS nos seus jogos.

---

## 🎙️ Exemplos de Comandos de Voz

| Categoria | O que dizer para o J.A.R.V.I.S. |
| :--- | :--- |
| **Controle do HUD** | *"Jarvis, mostrar HUD"* / *"Modo tático"* / *"Jarvis, ocultar HUD"* / *"Modo furtivo"* / *"Fechar painel"* |
| **Rotinas do PC** | *"Jarvis, prepara o PC para a live"* / *"Ativar modo trabalho"* / *"Modo gameplay competitivo"* |
| **Jogos, Apps e Sites** | *"Jarvis, abrir Counter-Strike 2"* / *"Abrir OBS Studio"* / *"Abrir YouTube"* / *"Abrir Bloco de Notas"* |
| **Pastas do Windows** | *"Jarvis, abrir a pasta Vídeos do Canal"* / *"Abrir Explorador de Arquivos"* |
| **Volume e Sistema** | *"Jarvis, aumentar volume"* / *"Diminuir volume"* / *"Mutar"* / *"Que horas são?"* / *"Status do sistema"* |
| **Timers e Memória** | *"Jarvis, timer de 5 minutos"* / *"Jarvis, lembra que eu faço live às 20h"* |
| **Roteiros e IA** | *"Jarvis, cria um roteiro de vídeo sobre..."* / *"Jarvis, cria um código em Python para..."* |

### ⌨️ Atalhos de Teclado Rápidos
* **`Ctrl + Shift + J`** (ou `Ctrl + Espaço`): Ativar / Pausar o Microfone.
* **`Alt + H`**: Alternar entre o **Modo Furtivo** (só a esfera) e o **HUD Tático Completo**.
* **`ESC`**: Fechar painel flutuante aberto sob demanda ou voltar para o Modo Furtivo.

---

## 🚀 Como Instalar e Rodar no seu PC (Windows)

### Pré-requisitos
1. Ter o **[Node.js (versão LTS)](https://nodejs.org/)** instalado no seu Windows.
2. Ter uma chave gratuita da API Gemini gerada no **[Google AI Studio](https://aistudio.google.com/apikey)**.

### Passo a Passo de Instalação

1. **Clone este repositório (ou baixe o ZIP):**
   ```bash
   git clone https://github.com/SEU-USUARIO/SEU-REPOSITORIO.git
   cd SEU-REPOSITORIO
   ```

2. **Configure sua Chave da API Gemini (`.env`):**
   * Na primeira vez que você der **2 cliques** no arquivo **`Iniciar-Jarvis.bat`**, ele criará automaticamente o arquivo `.env` e o abrirá no Bloco de Notas.
   * Cole a sua chave da API Gemini logo após o sinal de `=`:
     ```env
     GEMINI_API_KEY=AIzaSySuaChaveAqui...
     ```
   * Salve (`Ctrl + S`) e feche o Bloco de Notas.

3. **Inicie com 1 Clique (`Iniciar-Jarvis.bat`):**
   * Dê **2 cliques** no arquivo **`Iniciar-Jarvis.bat`**.
   * Ele instalará as dependências automaticamente na primeira execução, iniciará o servidor nativo na porta `3000` e abrirá o **J.A.R.V.I.S.** em modo aplicativo dedicado (janela sem abas de navegador).
   * 💡 **Dica:** Clique com o botão direito no `Iniciar-Jarvis.bat` $\rightarrow$ **Enviar para** $\rightarrow$ **Área de trabalho (criar atalho)** para iniciar seu J.A.R.V.I.S. sempre que ligar o PC!

---

## 🔒 Segurança e Privacidade (Git / GitHub)

* O arquivo `.gitignore` já está configurado para **nunca enviar** o seu arquivo `.env` (sua chave secreta da API) nem o arquivo `jarvis-memory.json` (suas memórias pessoais) para o GitHub.
* Toda a comunicação com o modelo Gemini ocorre via servidor local (`server.ts`), mantendo sua chave protegida no seu próprio computador.

---

## 🛠️ Tecnologias Utilizadas

* **Frontend:** React 19, TypeScript, Tailwind CSS, HTML5 Canvas 2D (60 FPS Audio Reactor), Web Audio API (`AnalyserNode` FFT), Web Speech API (`SpeechRecognition` & `speechSynthesis` em `pt-BR`).
* **Backend & Integração Windows:** Node.js, Express, `tsx`, `child_process` (execução nativa no Windows) e SDK oficial `@google/genai`.
