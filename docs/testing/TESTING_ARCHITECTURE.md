# J.A.R.V.I.S. — STARK OS | Arquitetura de Validação Automatizada

**Fase:** STARK VALIDATION FOUNDATION — HF01 MASTER (Hardening Pós-Auditoria Phase C)  
**Baseline Protegida:** `DEVJR87/open-jarvis-windows` (`main` @ `6e886cb`, release `vSTARK-CORE-HF03`, PR #6)  
**Runtime:** Node.js 22 (`node:test` + `tsx` já instalado no projeto; **0 dependências novas**, **0 alterações em código de produção**)

---

## 1. Princípios Arquiteturais

1. **Custo Zero e Execução 100% Offline:**
   - Nenhuma suite executa chamadas reais a Google Vertex AI Express, Google Gemini Developer API, ElevenLabs, Microsoft Edge TTS ou GitHub.
   - Nenhuma suite envia comandos reais ao Windows (PowerShell/COM/processos) nem abre/envia tráfego UDP na porta real `20777`.
2. **Isolamento Multi-Camada (`tests/helpers/`):**
   - `tests/helpers/networkGuard.ts`: bloqueia simultaneamente `globalThis.fetch` (`string`, `URL` e `Request` via `extractFetchUrl`), `http.request`/`http.get`, `https.request`/`https.get`, `net.Socket.prototype.connect`, `tls.connect`, `dgram` (`bind` porta `20777`, `connect` e `send` não autorizados) e `WebSocket`. Permite apenas loopback efémero explicitamente autorizado via `allowLoopbackPort(port)` e interceções determinísticas via `withMockedFetch(...)`.
   - `tests/helpers/tempDir.ts`: gera diretórios temporários isolados sob `os.tmpdir()`, isola `process.env` (`withIsolatedEnv`) e verifica integridade SHA-256 de ficheiros protegidos (`captureFileDigestSnapshot` / `assertFileUntouched`), garantindo que `jarvis-memory.json` e `.env` reais nunca são alterados.
   - `tests/helpers/mockClock.ts`: relógio determinístico para backoff, cooldowns, `stickyWorkingModel` e janelas temporais sem `sleep` real.
   - Mocks oficiais de automação Windows expostos pelo código de produção: `setWindowsAutomationTestMock` e `setWindowsAudioSessionEngineTestMock`.
3. **Independência das Fixtures UDP F1 (`tests/f1/fixtures/officialUdpLayouts.ts`):**
   - Zero imports de `src/server/f1TelemetryEngine.ts` nas definições de layout e no construtor de pacotes (`udpPacketBuilder.ts`).
   - Separação explícita entre especificações oficiais EA Sports (`OFFICIAL_EA_UDP_LAYOUTS`: 2023, 2024, 2025) e layout 2026 inferido (`INFERRED_UDP_2026_LAYOUT`, marcado `INFERRED_UNVERIFIED`).
4. **Separação Estrita entre Regressão Obrigatória e Diagnóstico de Defeitos Conhecidos:**
   - **Suite Obrigatória (`npm run test:regression` / `npm test`):** deve passar a **100%** (`exit 0`). Protege integralmente a baseline `vSTARK-CORE-HF03`.
   - **Suite de Diagnóstico (`npm run test:diagnostics`):** reproduz honestamente os 5 defeitos confirmados no código de produção atual (**P1-01**, **P1-02**, **P2-01**, **P2-02**, **F-03**) falhando explicitamente (`exit 1`) com o rótulo `KNOWN ISSUE — REPRODUCED`, e mantém 2 itens `KNOWN ISSUE — NOT YET REPRODUCED` via `t.todo(...)`. Nunca mascara falhas como `PASS`.
5. **Portabilidade Windows + Linux:**
   - O executor central `tests/run-tests.mjs` descobre explicitamente os ficheiros por domínio sem depender de shell globs Unix, funcionando de igual forma em PowerShell, CMD e Bash.

---

## 2. Comandos Disponíveis (`package.json`)

| Script | Escopo | Resultado Esperado |
| :--- | :--- | :--- |
| `npm test` | Alias de `npm run test:regression` | `exit 0` (100% PASS) |
| `npm run test:regression` | Todas as suites obrigatórias (`smoke`, `ai`, `memory`, `voice`, `automation`, `security`, `tasks`, `f1`) | `exit 0` (100% PASS) |
| `npm run test:smoke` | Exportações críticas e controlos negativos de isolamento (`fetch`, `https`, `net`, `tls`, `dgram`, `WebSocket`) | `exit 0` |
| `npm run test:ai` | Escudo de regressão completo `STARK CORE HF03` (incluindo `readKeyFromLocalEnvFiles` isolado e `stickyWorkingModel`) | `exit 0` |
| `npm run test:memory` | Persistência atómica, backups, rotação, HMAC e reconciliação 3-way (conflitos 409) | `exit 0` |
| `npm run test:voice` | Voz neural PT-PT, cache, HF02 `style: undefined`, reconhecimento vocal e anti-eco | `exit 0` |
| `npm run test:automation` | Automação Windows e áudio por aplicação (100% mockados) | `exit 0` |
| `npm run test:security` | Middleware HTTP, CSRF, DNS rebinding, sessão, refresh/revoke | `exit 0` |
| `npm run test:tasks` | Timers, alarmes, cálculo/calendário determinístico, F1 Vision Gate e combate bloqueado | `exit 0` |
| `npm run test:f1` | Layouts EA independentes 2023–2026, Packet 8, PENA, SCAR contraditório, replays JSONL permanentes, Track Map, motores e Overlay | `exit 0` |
| `npm run test:diagnostics` | Reprodução honesta de defeitos conhecidos (`P1-01`, `P1-02`, `P2-01`, `P2-02`, `F-03`) + 2 `t.todo` | `exit 1` (enquanto os bugs permanecerem abertos) |

---

## 3. Matriz de Rastreabilidade Funcional — Numeração Original Phase A (B01–B18)

A tabela seguinte reconcilia 1-para-1 a numeração original da Auditoria Master Phase A com os cabeçalhos `describe(...)` de cada ficheiro de teste:

| ID | Domínio Funcional (Phase A) | Ficheiro(s) de Validação | Estado de Cobertura |
| :---: | :--- | :--- | :--- |
| **B01** | Arranque, TypeScript (`tsc`), Build Vite, Exportações Críticas e Barreira Offline | `tests/smoke/baseline-exports.test.ts` + CI (`lint`, `build`) | **Coberto** |
| **B02** | Motor de IA Gemini / Vertex Express (`STARK CORE HF03`: cadeias, timeouts, M11–M14, D1–D9, `.env` isolado, `stickyWorkingModel`) | `tests/ai/aiEngine.regression.test.ts` + `F-03` em `tests/diagnostics/known-issues.diagnostic.test.ts` | **Coberto** |
| **B03** | Memória Persistente Atómica (`jarvis-memory.json`), Backups, Rotação e Quarentena de Corrupção | `tests/memory/memoryAndState.test.ts` (`Block 3 — B03 & B17`) | **Coberto** |
| **B04** | Voz Neural PT-PT (Duarte canónico, anti-António, cache, ElevenLabs HF02 `style: undefined`) | `tests/voice/neuralVoiceAndRecognition.test.ts` (`Block 3 — B04 & B05`) | **Coberto** |
| **B05** | Reconhecimento Vocal (wake words fonéticas, anti-eco, fragmentos, VK PTT Windows) | `tests/voice/neuralVoiceAndRecognition.test.ts` (`Block 3 — B04 & B05`) | **Coberto** |
| **B06** | Automação Windows (segurança de caminhos/URLs, anáfora, confirmações, proteção HUD — 100% mockado) | `tests/automation/windowsAutomation.test.ts` (`Block 3 — B06 & B07`) | **Parcial** (contratos/lógica offline; execução real requer Windows físico) |
| **B07** | Áudio por Aplicação Windows (allowlist, clamping volume/mute — 100% mockado) | `tests/automation/windowsAutomation.test.ts` (`Block 3 — B06 & B07`) | **Parcial** (contratos/lógica offline; COM WASAPI requer Windows físico) |
| **B08** | Temporizadores, Alarmes PT, Cancelamento e Utilitários Determinísticos (matemática/calendário) | `tests/tasks/timersAndVision.test.ts` (`Block 3 — B08 & B09`) | **Coberto** |
| **B09** | Visão Windows, F1 Vision Tool Gate (fresco vs obsoleto) e Interceção de Combate Bloqueado (SC vs Verde) | `tests/tasks/timersAndVision.test.ts` (`Block 3 — B08 & B09`) | **Parcial** (gate/orquestração cobertos; captura real de ecrã requer Windows físico) |
| **B10** | Middleware de Segurança HTTP Local (`Host`, `Origin`, `CSRF`, Bootstrap, Sessões, Rate Limiter) | `tests/security/securityMiddleware.test.ts` (`Block 3 — B10`) + `P1-01` em `known-issues.diagnostic.test.ts` | **Coberto** |
| **B11** | Telemetria F1 UDP 2023–2026 (fixtures EA independentes, Packet 8, PENA, SCAR contraditório, rejeições) | `tests/f1/udpFormatsAndScenarios.test.ts` + `P1-02`/`P2-01`/`P2-02` em `known-issues.diagnostic.test.ts` | **Coberto** (2023–2025 oficial; 2026 inferido pendente de spec/captura real) |
| **B12** | Replay Offline Determinístico JSONL & Cenários Longos Multi-Fase | `tests/f1/replay/udpReplayHarness.ts`, `tests/f1/replay/fixtures/*.jsonl`, `tests/f1/replayAndTrackMap.test.ts` | **Coberto** (sintético; captura real Windows pendente) |
| **B13** | Race Control Intelligence & Setores Marshal Zone (Amarela, SC, VSC, Red Flag) | `tests/f1/motorsAndContracts.test.ts` | **Coberto** |
| **B14** | Radio Arbiter (prioridades, smart silence, fila e ACK Modelo B por cliente) | `tests/f1/motorsAndContracts.test.ts` + `tests/f1/replayAndTrackMap.test.ts` | **Coberto** |
| **B15** | Segurança Mecânica, Stint Advisor (classificação exata PT), Virtual Strategy & Opponent Watch | `tests/f1/motorsAndContracts.test.ts` | **Coberto** |
| **B16** | Track Map 2D Real (fecho multi-volta `player_confirmed`, cobertura `>=95%`, pruning pós-Flashback e recuperação) | `tests/f1/motorsAndContracts.test.ts` + `tests/f1/replayAndTrackMap.test.ts` | **Coberto** |
| **B17** | Reconciliação de Estado 3-Way, Integridade HMAC e Conflitos HTTP 409 | `tests/memory/memoryAndState.test.ts` (`Block 3 — B03 & B17`) | **Coberto** |
| **B18** | Contratos WPF F1 Overlay (clamping, JSON persistido, args `-File`, voz, snapshot read-only) & Launcher `Iniciar-Jarvis.bat` | `tests/f1/motorsAndContracts.test.ts`, `tests/f1/replayAndTrackMap.test.ts`, CI `windows-compat-smoke` | **Parcial** (contratos/coerência cobertos; renderização WPF requer Windows físico) |

---

## 4. Integração Contínua (`.github/workflows/stark-validation-ci.yml`)

- **Permissões mínimas:** `contents: read`.
- **Gatilhos seguros:** `pull_request` (alvo `main`) e `workflow_dispatch`. Zero `pull_request_target`, zero credenciais de API pagas.
- **Jobs:**
  1. `static-security-and-build` (`ubuntu-latest`): scanner anti-fuga de segredos abrangendo **PEM private keys**, **Gemini Developer (`AIzaSy...`)**, **Vertex AI Express (`AQ.Ab8RN6...`)**, **ElevenLabs (`sk_...`)** e **GitHub PATs (`ghp_...` / `github_pat_...`)** sem ecoar valores nos logs (apenas `ficheiro:linha`), seguido de `npm run lint` e `npm run build`.
  2. `deterministic-regression-ubuntu` (`ubuntu-latest`): `npm run test:regression` (obrigatório).
  3. `diagnostics-known-issues` (`ubuntu-latest`): executa `tests/diagnostics/known-issues.diagnostic.test.ts` sob um **validador estruturado de veredito TAP** (sem `continue-on-error: true` cego). Passa apenas quando todas as falhas correspondem aos IDs rastreados (`P1-01`, `P1-02`, `P2-01`, `P2-02`, `F-03`) com zero crashes ou timeouts; **falha o job** se ocorrer qualquer crash, timeout ou falha inesperada.
  4. `windows-compat-smoke` (`windows-latest`): valida `Iniciar-Jarvis.bat`, executa `npm run lint` e corre `npm run test:regression` nativamente em Windows.
- **Nota de Lockfile:** enquanto não existir `package-lock.json` sincronizado e persistir a divergência conhecida de `bun.lock` entre o Studio e o GitHub, o workflow utiliza `npm install --no-audit --no-fund` sem mutar lockfiles. A migração para `npm ci` fica preparada assim que o proprietário consolidar `package-lock.json`.
