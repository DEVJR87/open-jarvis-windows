# J.A.R.V.I.S. — STARK OS | Protocolo de Fixtures UDP F1, Replay Offline e Captura Futura

**Fase:** STARK VALIDATION FOUNDATION — HF01 MASTER  
**Módulo alvo:** `src/server/f1TelemetryEngine.ts` (estritamente **read-only**)  
**Infraestrutura:**
- `tests/f1/fixtures/officialUdpLayouts.ts` (especificações EA independentes, **0 imports de `src/`**)
- `tests/f1/fixtures/udpPacketBuilder.ts` (construtor binário independente, **0 imports de `src/`**)
- `tests/f1/replay/udpReplayHarness.ts` (motor de replay offline JSONL)
- `tests/f1/replay/fixtures/f1_25_full_race_lifecycle.jsonl` (fixture permanente sintética, 30 pacotes)
- `tests/f1/replay/fixtures/f1_26_inferred_multilap_trackmap_flashback.jsonl` (fixture permanente sintética, 307 pacotes)
- `tests/f1/udpFormatsAndScenarios.test.ts`, `tests/f1/replayAndTrackMap.test.ts`, `tests/diagnostics/known-issues.diagnostic.test.ts`

---

## 1. Separação Estrita: Especificações Oficiais EA Sports (2023–2025) vs Layout Inferido 2026

Todos os pacotes UDP F1 suportados partilham um cabeçalho little-endian de **29 bytes** (`m_packetFormat` em offset `0` `uint16`, `m_packetId` em `6` `uint8`, `m_sessionUID` em `7` `uint64`, `m_sessionTime` em `15` `float32`, `m_frameIdentifier` em `19` `uint32`, `m_overallFrameIdentifier` em `23` `uint32`, `m_playerCarIndex` em `27` `uint8`, `m_secondaryPlayerCarIndex` em `28` `uint8`).

> **Garantia Anti-Circularidade (HF01 / F-01):** `officialUdpLayouts.ts` e `udpPacketBuilder.ts` **não importam nada** de `src/server/f1TelemetryEngine.ts`. As constantes de 2023, 2024 e 2025 são transcritas diretamente das especificações oficiais publicadas pela EA Sports nos fóruns oficiais EA Sports F1 23 / F1 24 / F1 25 UDP Specification.

| Formato UDP | Carros (`maxCars`) | Estatuto | Motion | Session | LapData | Event | Participants | CarTelemetry | CarStatus | FinalClassification (ID 8) | CarDamage (ID 10) |
| :---: | :---: | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **2023** | 22 | **Oficial** (`OFFICIAL_EA_SPEC`) | `60B` (`1349B`) | `644B` | `50B` (`1131B`) | `45B` | `58B` (`1306B`) | `60B` (`1352B`, `uint16` engTemp) | `55B` (`1239B`) | **`45B` (`1020B`)**, sem `m_resultReason` | **`42B` (`953B`)**, `flWing` em **`+24`** |
| **2024** | 22 | **Oficial** (`OFFICIAL_EA_SPEC`) | `60B` (`1349B`) | `753B` | `57B` (`1285B`) | `45B` | `60B` (`1350B`) | `60B` (`1352B`, `uint16` engTemp) | `55B` (`1239B`) | **`45B` (`1020B`)**, sem `m_resultReason` (**P2-02**) | **`42B` (`953B`)**, `flWing` em **`+24`** (**P2-01**) |
| **2025** | 22 | **Oficial** (`OFFICIAL_EA_SPEC`) | `60B` (`1349B`) | `753B` | `57B` (`1285B`) | `45B` | `57B` (`1284B`, nome 32B) | `60B` (`1352B`, `uint16` engTemp) | `55B` (`1239B`) | **`46B` (`1042B`)**, adiciona `m_resultReason` em `+6` | **`46B` (`1041B`)**, adiciona `m_tyresBlisters[4]` em `+24..+27`, `flWing` em **`+28`** |
| **2026** | 24 | **Inferido / Não Confirmado** (`INFERRED_UNVERIFIED`) | **`54B` (`1325B`)**, gForce `int16/1000` | `753B` | `57B` (`1399B`) | `45B` | **`60B` (`1470B`)**, IDs `uint16` | **`59B` (`1448B`)**, `uint8` engTemp | **`59B` (`1445B`)** *(hipótese não confirmada)* | `46B` (`1134B`) | `46B` (`1133B`), `flWing` em `+28` |

### Estruturas de Eventos Críticos (Packet ID 3 — 45 bytes)
- **Código de evento:** bytes `29..32` (`4` caracteres ASCII: `SSTA`, `SEND`, `CHQF`, `FLBK`, `RDFL`, `SCAR`, `PENA`).
- **`PENA` (Penalty):** bytes `33..39` — `penaltyType` (`33`), `infringementType` (`34`), `vehicleIdx` (`35`), `otherVehicleIdx` (`36`), `time` (`37`), `lapNum` (`38`), `placesGained` (`39`).
- **`SCAR` (Safety Car):** bytes `33..34` — `safetyCarType` (`33`: `0=None`, `1=Full SC`, `2=VSC`, `3=Formation`), `eventType` (`34`: `0=Deployed`, `1=Returning`, `2=Returned`, `3=Resume`).
- **`FLBK` (Flashback):** bytes `33..40` — `flashbackFrameIdentifier` (`uint32 LE` em `33`), `flashbackSessionTime` (`float32 LE` em `37`).

---

## 2. Defeitos Conhecidos Documentados na Suite de Diagnóstico (`npm run test:diagnostics`)

1. **`P1-01` (`KNOWN ISSUE — REPRODUCED`):** `GET /api/jarvis/f1-overlay/status` cai no bucket `control-ai` (`60 req/min`) em `src/server/securityMiddleware.ts`, devolvendo HTTP `429` sob polling contínuo do HUD.
2. **`P1-02` (`KNOWN ISSUE — REPRODUCED`):** `processF1UdpPacketBuffer` rejeita `Packet 2 LapData` com `carPosition === 0` (transições legítimas de grelha/box/pit) como `layout_unverified`.
3. **`P2-01` (`KNOWN ISSUE — REPRODUCED`):** Em pacotes oficiais EA **F1 24** (`CarDamageData` 42B/carro = `953B`), `flWing` está em `+24`, mas `f1TelemetryEngine.ts` configura `wingDamageOffset = 28` para `2024`, lendo `0` em vez do dano real (`45`).
4. **`P2-02` (`KNOWN ISSUE — REPRODUCED` — descoberto pela independência HF01):** Em pacotes oficiais EA **F1 24** (e F1 23), `PacketFinalClassificationData` (ID `8`) tem **45 bytes/carro (`1020B` total)** porque `m_resultReason` só foi introduzido em F1 25 (`46B/carro` = `1042B`). O motor de produção impõe `F1_FINAL_CLASSIFICATION_STRIDE_BYTES = 46` para todos os formatos, rejeitando pacotes oficiais F1 24 como `payload_truncated`.
5. **`F-03` (`KNOWN ISSUE — REPRODUCED`):** Em `src/server/aiEngine.ts` (`redactSensitiveText`), `"Authorization: Bearer <token>"` deixa o `<token>` exposto porque a regex `authorization\s*[:=]\s*[^\s]+` consome `"Authorization: Bearer"` antes da regra `Bearer`.
6. **Sintoma Windows `recv=22, valid=0, dots=0` (`KNOWN ISSUE — NOT YET REPRODUCED`):** `t.todo` — requer captura UDP real controlada em Windows (secção 4).
7. **Layout real UDP 2026 `CarStatusData` 59B (`KNOWN ISSUE — NOT YET REPRODUCED`):** `t.todo` — aguarda especificação oficial EA Sports ou captura binária real.

---

## 3. Fixtures Permanentes de Replay Offline (JSONL)

Armazenadas em `tests/f1/replay/fixtures/` e executadas em cada corrida de `npm run test:f1` / `npm run test:regression` por `tests/f1/replayAndTrackMap.test.ts`:

1. **`f1_25_full_race_lifecycle.jsonl`** (`30` registos, `source: "synthetic"`):
   - Sequência completa de corrida F1 25: Formation Lap (nunca Red Flag) → Participants → Green Race → Yellow Flag → VSC → Full Safety Car → Pit Entry → In Pit → `carPosition=0` (rejeição P1-02 controlada sem quebrar recuperação) → Pit Exit → Duplicate & Out-of-Order frames → Interrupção de `5500ms` com recuperação → `PENA` → `RDFL` → `FLBK` → Packet 8 `FinalClassification` (1042B) → Troca de sessão com reset limpo.
2. **`f1_26_inferred_multilap_trackmap_flashback.jsonl`** (`307` registos, `source: "synthetic"`):
   - Sessão UDP 2026 inferida (24 carros) num circuito fechado de `503m` (`101` buckets de `5m`): Volta 1 limpa completa → cruzamento da meta para Volta 2 (confirmando `closed === true`, `source === 'player_confirmed'`, `coverage >= 0.95`, `confirmedLaps >= 1`) → progressão parcial na Volta 2 → `FLBK` (verificando preservação da geometria confirmada e poda estrita de `pendingLapBuckets`) → recuperação pós-Flashback com coerência entre `f1TelemetryState`, API HUD e Snapshot Read-Only do Overlay.

---

## 4. Protocolo Futuro de Captura UDP Real Controlada no Windows

> **AVISO EXPLÍCITO:** Este protocolo **NÃO FOI EXECUTADO** em ambiente offline e serve exclusivamente de referência operacional para uma captura futura autorizada pelo proprietário no PC Windows.

1. Executar apenas localmente no PC Windows do proprietário, em modo passivo (`read-only` face ao jogo, sem injeção no processo do F1).
2. Limitar a captura a uma janela curta (ex.: 15–30 segundos ou 1.000 pacotes máximo) em `127.0.0.1:20777` com o Jarvis parado.
3. **Anonimização obrigatória antes de commit ou partilha:** substituir nomes/IDs online em `Participants` (ID `4`) e remover quaisquer IPs externos, caminhos locais ou credenciais dos metadados.
4. Gravar no esquema `F1UdpReplayRecord` JSONL com `meta.source = "controlled_windows_capture"` e registar versão exata do jogo, formato UDP, pista, sessão e taxa Hz.
5. Validar offline com `parseReplayFromJsonl` + `replayUdpPacketsOffline`, analisando `reason` e tamanho de cada pacote rejeitado (`valid=0`) para diagnosticar `recv=22, valid=0, dots=0` e validar o layout 2026 real.
