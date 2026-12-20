import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { createIsolatedTempDir } from '../helpers/tempDir.ts';
import { validateDiagnosticTapOutput } from '../ci/validateDiagnosticTap.mjs';
import {
  MANDATORY_SUITE_INVENTORY,
  validateAndDiscoverSuites,
  validatePerCategoryRegressionResults,
  validateRegressionTapOutput,
} from '../run-tests.mjs';

function buildDiagnosticLeafBlock(params: {
  index: number;
  title: string;
  yamlBody: string;
}): string {
  return [
    `    # Subtest: ${params.title}`,
    `    not ok ${params.index} - ${params.title}`,
    '      ---',
    ...params.yamlBody.split('\n').map((l) => `      ${l}`),
    '      ...',
  ].join('\n');
}

function buildAuthenticDiagnosticTapFixture(): string {
  return [
    'TAP version 13',
    '# Subtest: STARK DIAGNOSTICS — Confirmed Known Issues (Honest Reproduction, Zero Fake PASS)',
    buildDiagnosticLeafBlock({
      index: 1,
      title:
        '[P1-01 | KNOWN ISSUE — REPRODUCED] GET /api/jarvis/f1-overlay/status should not hit HTTP 429 control-ai bucket (60 req/min) under live HUD polling',
      yamlBody: [
        'duration_ms: 12.5',
        "type: 'test'",
        "failureType: 'testCodeFailure'",
        'error: |-',
        '  KNOWN ISSUE P1-01 REPRODUCED: GET /api/jarvis/f1-overlay/status hit HTTP 429 at request #61 because securityMiddleware.ts routes it into the 60 req/min control-ai bucket instead of high-freq.',
        "code: 'ERR_ASSERTION'",
        "name: 'AssertionError'",
        'expected: -1',
        'actual: 61',
        "operator: 'strictEqual'",
        'stack: |-',
        '  TestContext.<anonymous> (tests/diagnostics/known-issues.diagnostic.test.ts:107:14)',
      ].join('\n'),
    }),
    buildDiagnosticLeafBlock({
      index: 2,
      title:
        '[P1-02 | KNOWN ISSUE — REPRODUCED] Packet 2 LapData during grid/pit/box transition with carPosition === 0 should not be rejected as layout_unverified',
      yamlBody: [
        'duration_ms: 4.1',
        "type: 'test'",
        "failureType: 'testCodeFailure'",
        'error: |-',
        '  KNOWN ISSUE P1-02 REPRODUCED: Valid Packet 2 LapData with carPosition=0 was rejected (reason=layout_unverified) at f1TelemetryEngine.ts carPos < 1 guard.',
        "code: 'ERR_ASSERTION'",
        "name: 'AssertionError'",
        'expected: true',
        'actual: false',
        "operator: 'strictEqual'",
        'stack: |-',
        '  TestContext.<anonymous> (tests/diagnostics/known-issues.diagnostic.test.ts:141:12)',
      ].join('\n'),
    }),
    buildDiagnosticLeafBlock({
      index: 3,
      title:
        '[P2-01 | KNOWN ISSUE — REPRODUCED] Authentic 42-byte F1 24 (format 2024) CarDamage packet should read front-left wing damage at offset +24',
      yamlBody: [
        'duration_ms: 1.9',
        "type: 'test'",
        "failureType: 'testCodeFailure'",
        'error: |-',
        '  KNOWN ISSUE P2-01 REPRODUCED: Authentic 42B F1 24 CarDamage packet (953B) had flWing=45 at +24, but f1TelemetryEngine.ts read frontLeftWingDamage=0 because SUPPORTED_F1_UDP_FORMAT_SPECS[2024].carDamagePacket.wingDamageOffset is 28 instead of 24.',
        "code: 'ERR_ASSERTION'",
        "name: 'AssertionError'",
        'expected: 45',
        'actual: 0',
        "operator: 'strictEqual'",
        'stack: |-',
        '  TestContext.<anonymous> (tests/diagnostics/known-issues.diagnostic.test.ts:173:12)',
      ].join('\n'),
    }),
    buildDiagnosticLeafBlock({
      index: 4,
      title:
        '[P2-02 | KNOWN ISSUE — REPRODUCED] Authentic 45-byte/car F1 24 (1020B) Packet 8 FinalClassification should be accepted without payload_truncated rejection',
      yamlBody: [
        'duration_ms: 1.2',
        "type: 'test'",
        "failureType: 'testCodeFailure'",
        'error: |-',
        '  KNOWN ISSUE P2-02 REPRODUCED: Authentic official EA F1 24 Packet 8 FinalClassification (1020B, 45B/car) was rejected (reason=payload_truncated) because f1TelemetryEngine.ts hardcodes F1_FINAL_CLASSIFICATION_STRIDE_BYTES=46 (1042B) for all formats.',
        "code: 'ERR_ASSERTION'",
        "name: 'AssertionError'",
        'expected: true',
        'actual: false',
        "operator: 'strictEqual'",
        'stack: |-',
        '  TestContext.<anonymous> (tests/diagnostics/known-issues.diagnostic.test.ts:197:12)',
      ].join('\n'),
    }),
    buildDiagnosticLeafBlock({
      index: 5,
      title:
        '[F-03 | KNOWN ISSUE — REPRODUCED] redactSensitiveText should redact the secret token in "Authorization: Bearer <token>" headers',
      yamlBody: [
        'duration_ms: 0.9',
        "type: 'test'",
        "failureType: 'testCodeFailure'",
        'error: |-',
        '  KNOWN ISSUE F-03 REPRODUCED: aiEngine.ts redactSensitiveText() left the Bearer token exposed when preceded by "Authorization: Bearer " because regex /authorization\\s*[:=]\\s*[^\\s]+/ consumes "Authorization: Bearer" before the Bearer token rule runs.',
        "code: 'ERR_ASSERTION'",
        "name: 'AssertionError'",
        'expected: false',
        'actual: true',
        "operator: 'strictEqual'",
        'stack: |-',
        '  TestContext.<anonymous> (tests/diagnostics/known-issues.diagnostic.test.ts:210:12)',
      ].join('\n'),
    }),
    '    # Subtest: [KNOWN ISSUE — NOT YET REPRODUCED] Live F1 25 pit/SC anomaly (recv=22, valid=0, dots=0) requires real controlled Windows UDP capture replay',
    '    ok 6 - [KNOWN ISSUE — NOT YET REPRODUCED] Live F1 25 pit/SC anomaly (recv=22, valid=0, dots=0) requires real controlled Windows UDP capture replay # TODO KNOWN ISSUE — NOT YET REPRODUCED offline',
    '      ---',
    '      duration_ms: 0.2',
    "      type: 'test'",
    '      ...',
    '    # Subtest: [KNOWN ISSUE — NOT YET REPRODUCED] UDP 2026 CarStatusData 59-byte internal layout requires official EA 2026 specification or real capture',
    '    ok 7 - [KNOWN ISSUE — NOT YET REPRODUCED] UDP 2026 CarStatusData 59-byte internal layout requires official EA 2026 specification or real capture # TODO KNOWN ISSUE — NOT YET REPRODUCED offline',
    '      ---',
    '      duration_ms: 0.2',
    "      type: 'test'",
    '      ...',
    '    1..7',
    'not ok 1 - STARK DIAGNOSTICS — Confirmed Known Issues (Honest Reproduction, Zero Fake PASS)',
    '  ---',
    '  duration_ms: 25.0',
    "  type: 'suite'",
    "  failureType: 'subtestsFailed'",
    "  error: '5 subtests failed'",
    '  ...',
    '1..1',
    '# tests 7',
    '# suites 1',
    '# pass 0',
    '# fail 5',
    '# cancelled 0',
    '# skipped 0',
    '# todo 2',
    '# duration_ms 40.0',
  ].join('\n');
}

describe('Block 1 — Validation Hardening Negative & Completeness Controls', () => {
  it('P1 positive & negative control: accepts genuine structured causes and REJECTS five unexpected TypeErrors sharing identical test names and counts', () => {
    const validTap = buildAuthenticDiagnosticTapFixture();
    const validVerdict = validateDiagnosticTapOutput({
      stdout: validTap,
      stderr: '',
      status: 1,
      signal: null,
      error: null,
    });
    assert.equal(validVerdict.ok, true, `Expected genuine TAP to pass, got: ${validVerdict.errors.join('; ')}`);

    // Reproduce exact false-positive scenario: 5 unexpected TypeErrors under identical diagnostic titles, counts, TODOs, and exitCode=1
    const fiveTypeErrorTap = [
      'TAP version 13',
      '# Subtest: STARK DIAGNOSTICS — Confirmed Known Issues (Honest Reproduction, Zero Fake PASS)',
      buildDiagnosticLeafBlock({
        index: 1,
        title: '[P1-01 | KNOWN ISSUE — REPRODUCED] GET /api/jarvis/f1-overlay/status should not hit HTTP 429 control-ai bucket (60 req/min) under live HUD polling',
        yamlBody: "type: 'test'\nfailureType: 'testCodeFailure'\nerror: 'Cannot read properties of undefined'\nname: 'TypeError'\nstack: |-\n  known-issues.diagnostic.test.ts:60:5",
      }),
      buildDiagnosticLeafBlock({
        index: 2,
        title: '[P1-02 | KNOWN ISSUE — REPRODUCED] Packet 2 LapData during grid/pit/box transition with carPosition === 0 should not be rejected as layout_unverified',
        yamlBody: "type: 'test'\nfailureType: 'testCodeFailure'\nerror: 'buildLapDataPacket is not a function'\nname: 'TypeError'\nstack: |-\n  known-issues.diagnostic.test.ts:125:5",
      }),
      buildDiagnosticLeafBlock({
        index: 3,
        title: '[P2-01 | KNOWN ISSUE — REPRODUCED] Authentic 42-byte F1 24 (format 2024) CarDamage packet should read front-left wing damage at offset +24',
        yamlBody: "type: 'test'\nfailureType: 'testCodeFailure'\nerror: 'Cannot read properties of null'\nname: 'TypeError'\nstack: |-\n  known-issues.diagnostic.test.ts:156:5",
      }),
      buildDiagnosticLeafBlock({
        index: 4,
        title: '[P2-02 | KNOWN ISSUE — REPRODUCED] Authentic 45-byte/car F1 24 (1020B) Packet 8 FinalClassification should be accepted without payload_truncated rejection',
        yamlBody: "type: 'test'\nfailureType: 'testCodeFailure'\nerror: 'Cannot convert undefined to object'\nname: 'TypeError'\nstack: |-\n  known-issues.diagnostic.test.ts:189:5",
      }),
      buildDiagnosticLeafBlock({
        index: 5,
        title: '[F-03 | KNOWN ISSUE — REPRODUCED] redactSensitiveText should redact the secret token in "Authorization: Bearer <token>" headers',
        yamlBody: "type: 'test'\nfailureType: 'testCodeFailure'\nerror: 'redactSensitiveText is not a function'\nname: 'TypeError'\nstack: |-\n  known-issues.diagnostic.test.ts:208:5",
      }),
      '    # Subtest: [KNOWN ISSUE — NOT YET REPRODUCED] Live F1 25 pit/SC anomaly (recv=22, valid=0, dots=0) requires real controlled Windows UDP capture replay',
      '    ok 6 - [KNOWN ISSUE — NOT YET REPRODUCED] Live F1 25 pit/SC anomaly (recv=22, valid=0, dots=0) requires real controlled Windows UDP capture replay # TODO',
      '      ---',
      "      type: 'test'",
      '      ...',
      '    # Subtest: [KNOWN ISSUE — NOT YET REPRODUCED] UDP 2026 CarStatusData 59-byte internal layout requires official EA 2026 specification or real capture',
      '    ok 7 - [KNOWN ISSUE — NOT YET REPRODUCED] UDP 2026 CarStatusData 59-byte internal layout requires official EA 2026 specification or real capture # TODO',
      '      ---',
      "      type: 'test'",
      '      ...',
      '    1..7',
      'not ok 1 - STARK DIAGNOSTICS — Confirmed Known Issues (Honest Reproduction, Zero Fake PASS)',
      '  ---',
      "  type: 'suite'",
      "  failureType: 'subtestsFailed'",
      "  error: '5 subtests failed'",
      '  ...',
      '1..1',
      '# tests 7',
      '# suites 1',
      '# pass 0',
      '# fail 5',
      '# cancelled 0',
      '# skipped 0',
      '# todo 2',
    ].join('\n');

    const rejectedVerdict = validateDiagnosticTapOutput({
      stdout: fiveTypeErrorTap,
      stderr: '',
      status: 1,
      signal: null,
      error: null,
    });
    assert.equal(rejectedVerdict.ok, false);
    for (const id of ['P1-01', 'P1-02', 'P2-01', 'P2-02', 'F-03']) {
      assert.ok(
        rejectedVerdict.errors.some(
          (e: string) => e.includes(id) && e.includes("TypeError")
        ),
        `Expected ${id} TypeError to be explicitly rejected; got: ${rejectedVerdict.errors.join(' | ')}`
      );
    }
  });

  it('P1 negative control: rejects wrong assertion expectations, wrong error cause, and hook/cleanup failures', () => {
    const wrongCauseTap = buildAuthenticDiagnosticTapFixture()
      .replace('actual: 61', 'actual: 1')
      .replace('reason=layout_unverified', 'reason=unexpected_setup_error')
      .replace(
        "  failureType: 'subtestsFailed'",
        "  failureType: 'hookFailed'"
      );

    const verdict = validateDiagnosticTapOutput({
      stdout: wrongCauseTap,
      stderr: '',
      status: 1,
      signal: null,
      error: null,
    });
    assert.equal(verdict.ok, false);
    assert.ok(verdict.errors.some((e: string) => e.includes('P1-01') && e.includes('actual=1')));
    assert.ok(verdict.errors.some((e: string) => e.includes('P1-02') && e.includes('layout_unverified')));
    assert.ok(verdict.errors.some((e: string) => e.includes('hookFailed') || e.includes('Hook/cleanup')));
  });

  it('P2 positive check: validates complete real regression inventory without prohibiting suite growth', () => {
    const realTestsRoot = path.resolve(process.cwd(), 'tests');
    const discovery = validateAndDiscoverSuites({
      testsRoot: realTestsRoot,
      requestedSuites: ['regression'],
    });
    assert.equal(discovery.ok, true, `Unexpected inventory errors: ${discovery.errors.join('; ')}`);
    assert.ok(discovery.uniqueFiles.length >= 11);
    assert.ok(discovery.minRequiredTests >= 77);
  });

  it('P2 negative control: rejects missing mandatory directory, missing mandatory file, and empty category directory', () => {
    const tmpTests = createIsolatedTempDir('stark-p2-inv-');
    try {
      const miniInventory = {
        smoke: {
          dir: 'smoke',
          requiredFiles: ['smoke/baseline-exports.test.ts'],
          minTests: 8,
        },
        f1: {
          dir: 'f1',
          requiredFiles: ['f1/motorsAndContracts.test.ts'],
          minTests: 9,
        },
      };
      const miniSuiteMap = { regression: ['smoke', 'f1'] };

      // 1. Missing directory ('f1')
      fs.mkdirSync(tmpTests.filePath('smoke'), { recursive: true });
      fs.writeFileSync(tmpTests.filePath('smoke/baseline-exports.test.ts'), '// dummy\n');
      const missingDirRes = validateAndDiscoverSuites({
        testsRoot: tmpTests.dir,
        requestedSuites: ['regression'],
        inventory: miniInventory,
        suiteMap: miniSuiteMap,
      });
      assert.equal(missingDirRes.ok, false);
      assert.ok(
        missingDirRes.errors.some((e: string) =>
          e.includes('Missing mandatory category directory: f1')
        )
      );

      // 2. Empty category directory ('f1') + missing required file
      fs.mkdirSync(tmpTests.filePath('f1'), { recursive: true });
      const emptyCatRes = validateAndDiscoverSuites({
        testsRoot: tmpTests.dir,
        requestedSuites: ['regression'],
        inventory: miniInventory,
        suiteMap: miniSuiteMap,
      });
      assert.equal(emptyCatRes.ok, false);
      assert.ok(
        emptyCatRes.errors.some((e: string) =>
          e.includes('Empty mandatory test category: f1')
        )
      );
      assert.ok(
        emptyCatRes.errors.some((e: string) =>
          e.includes('Missing mandatory test file: f1/motorsAndContracts.test.ts')
        )
      );
    } finally {
      tmpTests.cleanup();
    }
  });

  it('P2 positive check: discovers new test files automatically and permits suite growth above minimum baseline', () => {
    const tmpTests = createIsolatedTempDir('stark-p2-growth-');
    try {
      const smokeDir = tmpTests.filePath('smoke');
      fs.mkdirSync(smokeDir, { recursive: true });
      fs.writeFileSync(tmpTests.filePath('smoke/baseline-exports.test.ts'), '// base\n');
      fs.writeFileSync(tmpTests.filePath('smoke/extra-new-feature.test.ts'), '// new growth\n');

      const growthInv = {
        smoke: {
          dir: 'smoke',
          requiredFiles: ['smoke/baseline-exports.test.ts'],
          minTests: 8,
        },
      };
      const growthMap = { regression: ['smoke'] };

      const discovery = validateAndDiscoverSuites({
        testsRoot: tmpTests.dir,
        requestedSuites: ['regression'],
        inventory: growthInv,
        suiteMap: growthMap,
      });
      assert.equal(discovery.ok, true);
      assert.equal(discovery.uniqueFiles.length, 2);

      // 12 tests executed (> min 8), 2 suites (> min 1) -> must PASS without locking at old count
      const grownTap = [
        'TAP version 13',
        'ok 1 - Suite A',
        'ok 2 - Suite B',
        '1..2',
        '# tests 12',
        '# suites 2',
        '# pass 12',
        '# fail 0',
        '# cancelled 0',
        '# skipped 0',
        '# todo 0',
      ].join('\n');

      const verdict = validateRegressionTapOutput({
        stdout: grownTap,
        stderr: '',
        status: 0,
        expectedMinTests: discovery.minRequiredTests,
        expectedMinRootSuites: discovery.uniqueFiles.length,
      });
      assert.equal(verdict.ok, true);
    } finally {
      tmpTests.cleanup();
    }
  });

  it('P2 negative control: rejects cancelled tests, unauthorized SKIP/TODO, shrunk coverage, empty suite plans, and incomplete TAP streams', () => {
    const badCases = [
      {
        name: 'cancelled test',
        stdout: [
          'TAP version 13',
          'ok 1 - Suite A',
          '1..1',
          '# tests 10',
          '# suites 1',
          '# pass 9',
          '# fail 0',
          '# cancelled 1',
          '# skipped 0',
          '# todo 0',
        ].join('\n'),
        expectedErr: /Cancelled test/i,
      },
      {
        name: 'unauthorized SKIP',
        stdout: [
          'TAP version 13',
          '    ok 1 - skipped test # SKIP',
          'ok 1 - Suite A',
          '1..1',
          '# tests 10',
          '# suites 1',
          '# pass 9',
          '# fail 0',
          '# cancelled 0',
          '# skipped 1',
          '# todo 0',
        ].join('\n'),
        expectedErr: /Unauthorized skipped/i,
      },
      {
        name: 'unauthorized TODO in regression',
        stdout: [
          'TAP version 13',
          '    ok 1 - deferred test # TODO',
          'ok 1 - Suite A',
          '1..1',
          '# tests 10',
          '# suites 1',
          '# pass 9',
          '# fail 0',
          '# cancelled 0',
          '# skipped 0',
          '# todo 1',
        ].join('\n'),
        expectedErr: /Unauthorized TODO/i,
      },
      {
        name: 'coverage drop below mandatory floor',
        stdout: [
          'TAP version 13',
          'ok 1 - Suite A',
          '1..1',
          '# tests 5',
          '# suites 1',
          '# pass 5',
          '# fail 0',
          '# cancelled 0',
          '# skipped 0',
          '# todo 0',
        ].join('\n'),
        expectedErr: /coverage drop/i,
      },
      {
        name: 'empty subtest plan 1..0',
        stdout: [
          'TAP version 13',
          '    1..0',
          'ok 1 - Empty Suite',
          '1..1',
          '# tests 10',
          '# suites 1',
          '# pass 10',
          '# fail 0',
          '# cancelled 0',
          '# skipped 0',
          '# todo 0',
        ].join('\n'),
        expectedErr: /Empty subtest plan/i,
      },
      {
        name: 'truncated TAP stream missing root plan',
        stdout: 'TAP version 13\n# Subtest: Partial Suite\n',
        expectedErr: /missing root plan/i,
      },
    ];

    for (const tc of badCases) {
      const verdict = validateRegressionTapOutput({
        stdout: tc.stdout,
        stderr: '',
        status: 0,
        expectedMinTests: 10,
        expectedMinRootSuites: 1,
      });
      assert.equal(verdict.ok, false, `Expected '${tc.name}' to be rejected`);
      assert.ok(
        verdict.errors.some((e: string) => tc.expectedErr.test(e)),
        `Expected '${tc.name}' error matching ${String(tc.expectedErr)}, got: ${verdict.errors.join(' | ')}`
      );
    }
  });

  it('P2 parity invariant: every category directory declared in MANDATORY_SUITE_INVENTORY has positive minTests and non-empty requiredFiles', () => {
    for (const [cat, spec] of Object.entries(MANDATORY_SUITE_INVENTORY)) {
      assert.ok(spec.dir.length > 0, `${cat} must declare dir`);
      assert.ok(spec.requiredFiles.length > 0, `${cat} must declare requiredFiles`);
      assert.ok(spec.minTests > 0, `${cat} must declare positive minTests`);
    }
  });

  it('P2 negative control (HF04.1): REJECTS false-positive total=78 when AI has 20/19 tests and F1 drops to 19/20', () => {
    const buildPassingCategoryTap = (name: string, testCount: number, suiteCount: number): string => {
      const suiteLines = Array.from({ length: suiteCount }, (_, i) => `ok ${i + 1} - ${name} Suite ${i + 1}`);
      return [
        'TAP version 13',
        ...suiteLines,
        `1..${suiteCount}`,
        `# tests ${testCount}`,
        `# suites ${suiteCount}`,
        `# pass ${testCount}`,
        '# fail 0',
        '# cancelled 0',
        '# skipped 0',
        '# todo 0',
      ].join('\n');
    };

    // Exact audit scenario: smoke=15, ai=19, memory=6, voice=6, automation=6, security=3, tasks=3, f1=20 (sum = 78)
    const auditPlans = [
      { category: 'smoke', dir: 'smoke', files: ['smoke/a.test.ts', 'smoke/b.test.ts'], minTests: 15 },
      { category: 'ai', dir: 'ai', files: ['ai/a.test.ts'], minTests: 19 },
      { category: 'memory', dir: 'memory', files: ['memory/a.test.ts'], minTests: 6 },
      { category: 'voice', dir: 'voice', files: ['voice/a.test.ts'], minTests: 6 },
      { category: 'automation', dir: 'automation', files: ['automation/a.test.ts'], minTests: 6 },
      { category: 'security', dir: 'security', files: ['security/a.test.ts'], minTests: 3 },
      { category: 'tasks', dir: 'tasks', files: ['tasks/a.test.ts'], minTests: 3 },
      { category: 'f1', dir: 'f1', files: ['f1/a.test.ts', 'f1/b.test.ts', 'f1/c.test.ts'], minTests: 20 },
    ];

    // AI grows +1 (20 vs min 19), F1 shrinks -1 (19 vs min 20) -> total stays 78
    const compensatedCounts: Record<string, number> = {
      smoke: 15,
      ai: 20,
      memory: 6,
      voice: 6,
      automation: 6,
      security: 3,
      tasks: 3,
      f1: 19,
    };

    const compensatedRuns = auditPlans.map((plan) => ({
      category: plan.category,
      files: plan.files,
      stdout: buildPassingCategoryTap(plan.category, compensatedCounts[plan.category], plan.files.length),
      stderr: '',
      status: 0,
      signal: null,
      error: null,
    }));

    const verdict = validatePerCategoryRegressionResults({
      categoryPlans: auditPlans,
      categoryRuns: compensatedRuns,
    });

    assert.equal(verdict.totals.tests, 78);
    assert.equal(verdict.totals.minRequiredTests, 78);
    assert.equal(verdict.ok, false, 'Expected AI=20/19 + F1=19/20 (total 78) to be REJECTED');
    assert.equal(verdict.byCategory.ai.ok, true);
    assert.equal(verdict.byCategory.f1.ok, false);
    assert.ok(
      verdict.errors.some(
        (e: string) => e.includes('"f1"') && e.includes('19') && e.includes('20')
      ),
      `Expected explicit F1 minimum drop rejection; got: ${verdict.errors.join(' | ')}`
    );

    // Also ensure missing category execution is rejected
    const missingF1Verdict = validatePerCategoryRegressionResults({
      categoryPlans: auditPlans,
      categoryRuns: compensatedRuns.filter((r) => r.category !== 'f1'),
    });
    assert.equal(missingF1Verdict.ok, false);
    assert.ok(
      missingF1Verdict.errors.some((e: string) => e.includes('Missing execution result') && e.includes('f1'))
    );
  });

  it('P2 positive check (HF04.1): accepts full regression when every category meets its individual minimum and permits multi-category growth', () => {
    const buildPassingCategoryTap = (name: string, testCount: number, suiteCount: number): string => {
      const suiteLines = Array.from({ length: suiteCount }, (_, i) => `ok ${i + 1} - ${name} Suite ${i + 1}`);
      return [
        'TAP version 13',
        ...suiteLines,
        `1..${suiteCount}`,
        `# tests ${testCount}`,
        `# suites ${suiteCount}`,
        `# pass ${testCount}`,
        '# fail 0',
        '# cancelled 0',
        '# skipped 0',
        '# todo 0',
      ].join('\n');
    };

    const discovery = validateAndDiscoverSuites({
      testsRoot: path.resolve(process.cwd(), 'tests'),
      requestedSuites: ['regression'],
    });
    assert.equal(discovery.ok, true);

    const grownRuns = discovery.categoryPlans.map((plan) => {
      const count =
        plan.category === 'ai'
          ? plan.minTests + 1
          : plan.category === 'f1'
            ? plan.minTests + 2
            : plan.minTests;
      return {
        category: plan.category,
        files: plan.files,
        stdout: buildPassingCategoryTap(plan.category, count, plan.files.length),
        stderr: '',
        status: 0,
        signal: null,
        error: null,
      };
    });

    const verdict = validatePerCategoryRegressionResults({
      categoryPlans: discovery.categoryPlans,
      categoryRuns: grownRuns,
    });
    assert.equal(verdict.ok, true, `Expected per-category growth to pass: ${verdict.errors.join('; ')}`);
    assert.equal(verdict.totals.tests, discovery.minRequiredTests + 3);
  });
});
