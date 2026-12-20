# Open J.A.R.V.I.S. Windows — Suite Permanente de Validação (STARK VALIDATION FOUNDATION — HF01)

Infraestrutura permanente, determinística e **100% offline** para validação de regressões críticas, contratos de telemetria F1 UDP com fixtures independentes, replay JSONL permanente e diagnóstico transparente de defeitos conhecidos.

## Princípios de Isolamento

1. **Zero tráfego de rede externo:** `tests/helpers/networkGuard.ts` bloqueia `fetch` (`string`, `URL` e `Request`), `http.request/get`, `https.request/get`, `net.Socket.prototype.connect`, `tls.connect`, `WebSocket` e `dgram` (`bind` porta `20777`, `connect` e `send` não autorizados) antes de qualquer pacote sair do processo.
2. **Zero chamadas pagas:** Nenhum teste acede a Google Vertex AI, Gemini Developer API, ElevenLabs ou Microsoft Edge TTS real.
3. **Zero automação Windows real:** Todos os testes de automação PC e áudio utilizam os ganchos de mock oficiais (`setWindowsAutomationTestMock`, `setWindowsAudioSessionEngineTestMock`).
4. **Zero escrita na memória ou `.env` reais:** Nenhum teste escreve ou altera `jarvis-memory.json` nem `.env` do utilizador; todos os testes de disco usam diretórios temporários em `os.tmpdir()` ou interceção em memória com verificação SHA-256.
5. **Fixtures UDP F1 independentes:** `tests/f1/fixtures/officialUdpLayouts.ts` e `tests/f1/fixtures/udpPacketBuilder.ts` têm **zero imports** de `src/server/f1TelemetryEngine.ts`, separando explicitamente especificações oficiais EA Sports (2023–2025) do layout 2026 inferido (`INFERRED_UNVERIFIED`).
6. **Separação estrita entre Regressão Obrigatória e Diagnóstico:**
   - `npm run test:regression` (e `npm test`) executa apenas suites obrigatórias e deve terminar com **exit code 0**.
   - `npm run test:diagnostics` executa `tests/diagnostics/known-issues.diagnostic.test.ts`, que reproduz honestamente os 5 defeitos confirmados (`P1-01`, `P1-02`, `P2-01`, `P2-02`, `F-03`) + 2 `t.todo` **sem os disfarçar como PASS**.

## Comandos Disponíveis (Windows e Linux)

| Comando | Âmbito |
| :--- | :--- |
| `npm test` / `npm run test:regression` | Suite completa obrigatória de regressão (todos os blocos exceto `diagnostics`) |
| `npm run test:smoke` | Smoke de exports, controlos negativos (`fetch`, `https`, `net`, `tls`, `dgram`, `WebSocket`) e isolamento |
| `npm run test:ai` | Escudo de regressão `STARK CORE HF03` (Vertex, Developer API, `.env` isolado, `stickyWorkingModel`) |
| `npm run test:memory` | Vault de memória em tempDir, backups, corrupção e reconciliação 3-way (B03 & B17) |
| `npm run test:voice` | Voz neural PT-PT (Duarte), cache, ElevenLabs HF02, wake word e PTT (B04 & B05) |
| `npm run test:automation` | Automação Windows, segurança de caminhos, confirmações e áudio mockado (B06 & B07) |
| `npm run test:security` | Middleware de segurança, Host/Origin, bootstrap, sessões e rate limiting (B10) |
| `npm run test:tasks` | Parsing de alarmes/temporizadores, Vision Gate e bloqueio de combate sob SC (B08 & B09) |
| `npm run test:f1` | Layouts EA independentes 2023–2026, Packet 8, PENA, SCAR, replays JSONL permanentes, Track Map e Overlay (B11–B16, B18) |
| `npm run test:diagnostics` | Reprodução transparente de defeitos conhecidos (`P1-01`, `P1-02`, `P2-01`, `P2-02`, `F-03` + 2 `t.todo`) |

## Estrutura de Diretórios

```text
tests/
├── run-tests.mjs                 # Runner multiplataforma (Windows/Linux sem globs de shell)
├── helpers/                      # networkGuard (+tls/dgram.connect), tempDir, mockClock
├── smoke/                        # Verificações de sanidade e controlos negativos de isolamento
├── ai/                           # Regressão STARK CORE HF03 (Vertex & Developer API)
├── memory/                       # Persistência isolada e reconciliação de estado
├── voice/                        # Neural TTS, ElevenLabs HF02, wake word e PTT
├── automation/                   # Automação Windows e áudio com mocks
├── security/                     # Auth, Host/Origin, sessão e loopback Express
├── tasks/                        # Temporizadores, alarmes, visão e bloqueio de combate
├── f1/
│   ├── fixtures/
│   │   ├── officialUdpLayouts.ts # Especificações EA 2023–2025 independentes + 2026 inferido
│   │   └── udpPacketBuilder.ts   # Construtor binário independente (0 imports de src/)
│   ├── replay/
│   │   ├── udpReplayHarness.ts   # Harness de replay offline determinístico
│   │   └── fixtures/             # Replays sintéticos permanentes (.jsonl)
│   ├── udpFormatsAndScenarios.test.ts
│   ├── replayAndTrackMap.test.ts
│   └── motorsAndContracts.test.ts
└── diagnostics/                  # Defeitos conhecidos reproduzidos sem mascarar falhas
```
