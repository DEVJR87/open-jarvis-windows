import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const REGRESSION_CATEGORIES = [
  'smoke',
  'ai',
  'memory',
  'voice',
  'automation',
  'security',
  'tasks',
  'f1',
];

export const MANDATORY_SUITE_INVENTORY = {
  smoke: {
    dir: 'smoke',
    requiredFiles: [
      'smoke/baseline-exports.test.ts',
      'smoke/validation-hardening.test.ts',
    ],
    minTests: 17,
  },
  ai: {
    dir: 'ai',
    requiredFiles: ['ai/aiEngine.regression.test.ts'],
    minTests: 26,
  },
  memory: {
    dir: 'memory',
    requiredFiles: ['memory/memoryAndState.test.ts'],
    minTests: 6,
  },
  voice: {
    dir: 'voice',
    requiredFiles: ['voice/neuralVoiceAndRecognition.test.ts'],
    minTests: 6,
  },
  automation: {
    dir: 'automation',
    requiredFiles: ['automation/windowsAutomation.test.ts'],
    minTests: 6,
  },
  security: {
    dir: 'security',
    requiredFiles: ['security/securityMiddleware.test.ts'],
    minTests: 9,
  },
  tasks: {
    dir: 'tasks',
    requiredFiles: ['tasks/timersAndVision.test.ts'],
    minTests: 3,
  },
  f1: {
    dir: 'f1',
    requiredFiles: [
      'f1/motorsAndContracts.test.ts',
      'f1/replayAndTrackMap.test.ts',
      'f1/udpFormatsAndScenarios.test.ts',
      'f1/lapDataZeroPosition.test.ts',
      'f1/redFlagSessionPacket.test.ts',
      'f1/trackMapPitRetention.test.ts',
      'f1/lapInvalidationContext.test.ts',
      'f1/carPacketStructuralValidation.test.ts',
      'f1/carDamage2024Accuracy.test.ts',
      'f1/carStatusDataIntegrity.test.ts',
      'f1/carStatusEndToEndIntegrity.test.ts',
      'f1/trackMapPitExitRetention.test.ts',
      'f1/raceControlRecovery.test.ts',
    ],
    minTests: 169,
  },
  diagnostics: {
    dir: 'diagnostics',
    requiredFiles: ['diagnostics/known-issues.diagnostic.test.ts'],
    minTests: 3,
  },
};

export const SUITE_MAP = {
  smoke: ['smoke'],
  ai: ['ai'],
  memory: ['memory'],
  voice: ['voice'],
  automation: ['automation'],
  security: ['security'],
  tasks: ['tasks'],
  f1: ['f1'],
  regression: [...REGRESSION_CATEGORIES],
  diagnostics: ['diagnostics'],
};

function toPosixRelative(testsRoot, targetPath) {
  return path.relative(testsRoot, targetPath).split(path.sep).join('/');
}

export function discoverTestFiles(dirPath) {
  if (!fs.existsSync(dirPath)) return [];
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  const results = [];
  for (const entry of entries) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      results.push(...discoverTestFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.test.ts')) {
      results.push(full);
    }
  }
  return results.sort((a, b) => a.localeCompare(b));
}

/**
 * @param {{
 *   testsRoot: string;
 *   requestedSuites: string[];
 *   inventory?: Record<string, { dir: string; requiredFiles: string[]; minTests: number }>;
 *   suiteMap?: Record<string, string[]>;
 * }} params
 */
export function validateAndDiscoverSuites({
  testsRoot,
  requestedSuites,
  inventory = MANDATORY_SUITE_INVENTORY,
  suiteMap = SUITE_MAP,
}) {
  const errors = [];
  const targetFiles = [];
  const categoryPlans = [];
  const seenCategories = new Set();
  let minRequiredTests = 0;

  if (!Array.isArray(requestedSuites) || requestedSuites.length === 0) {
    errors.push('No suite specified.');
    return {
      ok: false,
      errors,
      targetFiles: [],
      uniqueFiles: [],
      categoryPlans: [],
      minRequiredTests: 0,
      hasDiagnostics: false,
    };
  }

  for (const suiteKey of requestedSuites) {
    const categories = suiteMap[suiteKey];
    if (!categories || categories.length === 0) {
      errors.push(
        `Unknown suite "${suiteKey}". Valid suites: ${Object.keys(suiteMap).join(', ')}`
      );
      continue;
    }

    for (const category of categories) {
      if (seenCategories.has(category)) continue;
      seenCategories.add(category);

      const spec = inventory[category];
      if (!spec) {
        errors.push(`Missing inventory specification for category "${category}".`);
        continue;
      }

      const categoryDir = path.join(testsRoot, spec.dir);
      if (!fs.existsSync(categoryDir)) {
        errors.push(`Missing mandatory category directory: ${spec.dir}`);
        continue;
      }
      const stat = fs.statSync(categoryDir);
      if (!stat.isDirectory()) {
        errors.push(`Mandatory category path is not a directory: ${spec.dir}`);
        continue;
      }

      const discovered = discoverTestFiles(categoryDir);
      if (discovered.length === 0) {
        errors.push(`Empty mandatory test category: ${spec.dir} (0 *.test.ts files found)`);
      }

      const discoveredRelSet = new Set(
        discovered.map((f) => toPosixRelative(testsRoot, f))
      );

      for (const reqRel of spec.requiredFiles) {
        const fullReq = path.join(testsRoot, ...reqRel.split('/'));
        if (!fs.existsSync(fullReq) || !fs.statSync(fullReq).isFile()) {
          errors.push(`Missing mandatory test file: ${reqRel}`);
        } else if (!discoveredRelSet.has(reqRel)) {
          errors.push(`Mandatory test file not discovered in ${spec.dir}: ${reqRel}`);
        }
      }

      minRequiredTests += spec.minTests;
      targetFiles.push(...discovered);
      categoryPlans.push({
        category,
        dir: spec.dir,
        files: [...discovered],
        minTests: spec.minTests,
      });
    }
  }

  const uniqueFiles = Array.from(new Set(targetFiles)).sort((a, b) =>
    a.localeCompare(b)
  );
  if (errors.length === 0 && uniqueFiles.length === 0) {
    errors.push(`No test files resolved for suite(s): ${requestedSuites.join(', ')}`);
  }

  return {
    ok: errors.length === 0,
    errors,
    targetFiles,
    uniqueFiles,
    categoryPlans,
    minRequiredTests,
    hasDiagnostics: seenCategories.has('diagnostics'),
  };
}

/**
 * @param {{
 *   stdout?: string;
 *   stderr?: string;
 *   status?: number | null;
 *   signal?: NodeJS.Signals | null;
 *   error?: (Error & { code?: string }) | null;
 *   expectedMinTests?: number;
 *   expectedMinRootSuites?: number;
 *   allowedSkippedPatterns?: RegExp[];
 *   categoryLabel?: string;
 * }} params
 */
export function validateRegressionTapOutput({
  stdout = '',
  stderr = '',
  status = null,
  signal = null,
  error = null,
  expectedMinTests = 1,
  expectedMinRootSuites = 1,
  allowedSkippedPatterns = [],
  categoryLabel = '',
}) {
  const errors = [];
  const prefix = categoryLabel ? `[${categoryLabel}] ` : '';

  if (error) {
    errors.push(`${prefix}Test runner process error: ${error.code || error.message}`);
  }
  if (signal) {
    errors.push(`${prefix}Test runner terminated by signal: ${signal}`);
  }
  if (status !== 0) {
    errors.push(`${prefix}Expected exit status 0, got ${String(status)}`);
  }

  const lines = String(stdout).split(/\r?\n/);

  if (!lines.some((l) => /^TAP version 13\s*$/.test(l))) {
    errors.push(`${prefix}Incomplete TAP output: missing 'TAP version 13' header.`);
  }
  if (lines.some((l) => /^\s*Bail out!/i.test(l))) {
    errors.push(`${prefix}TAP stream emitted 'Bail out!' (aborted execution).`);
  }

  for (let i = 0; i < lines.length; i++) {
    if (/^\s+1\.\.0\s*$/.test(lines[i])) {
      errors.push(`${prefix}Empty subtest plan (1..0) detected at TAP line ${i + 1}.`);
    }
  }

  let inYamlBlock = false;
  let yamlStartLine = -1;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!inYamlBlock && /^\s+---\s*$/.test(line)) {
      inYamlBlock = true;
      yamlStartLine = i + 1;
    } else if (inYamlBlock && /^\s+\.\.\.\s*$/.test(line)) {
      inYamlBlock = false;
      yamlStartLine = -1;
    }
  }
  if (inYamlBlock) {
    errors.push(
      `${prefix}Incomplete TAP output: unclosed YAML block started at line ${yamlStartLine}.`
    );
  }

  const rootPlanLine = lines.find((l) => /^1\.\.(\d+)\s*$/.test(l));
  if (!rootPlanLine) {
    errors.push(`${prefix}Incomplete TAP output: missing root plan '1..N'.`);
  } else {
    const plannedRoot = Number(rootPlanLine.match(/^1\.\.(\d+)/)[1]);
    if (plannedRoot < expectedMinRootSuites) {
      errors.push(
        `${prefix}Incomplete execution: expected at least ${expectedMinRootSuites} root suites in TAP plan, got 1..${plannedRoot}.`
      );
    }
    const rootResults = lines.filter((l) => /^(ok|not ok)\s+\d+\s+-\s+/.test(l));
    if (rootResults.length !== plannedRoot) {
      errors.push(
        `${prefix}Incomplete execution: TAP root plan declared 1..${plannedRoot} but only ${rootResults.length} top-level results finished.`
      );
    }
    for (const rLine of rootResults) {
      if (rLine.startsWith('not ok ')) {
        errors.push(`${prefix}Top-level suite failure: ${rLine}`);
      }
    }
  }

  const leafRegex = /^\s+(not ok|ok)\s+(\d+)\s+-\s+(.*)$/;
  for (const line of lines) {
    const m = line.match(leafRegex);
    if (!m) continue;
    const leafStatus = m[1];
    const body = m[3];
    if (leafStatus === 'not ok') {
      errors.push(`${prefix}Test failure or cancellation: ${line.trim()}`);
      continue;
    }
    if (/#\s*SKIP\b/i.test(body)) {
      const authorized = allowedSkippedPatterns.some((pat) => pat.test(body));
      if (!authorized) {
        errors.push(`${prefix}Unauthorized skipped test: ${body}`);
      }
    }
    if (/#\s*TODO\b/i.test(body)) {
      errors.push(`${prefix}Unauthorized TODO directive inside regression suite: ${body}`);
    }
  }

  if (/failureType:\s*['"]?(cancelledByParent|testTimeoutFailure|hookFailed)['"]?/.test(stdout)) {
    errors.push(`${prefix}Cancelled, timed-out, or hook-failed test detected in TAP diagnostics.`);
  }

  const readMetric = (name) => {
    const matchLine = lines.find((l) =>
      new RegExp(`^# ${name} (\\d+)\\s*$`).test(l)
    );
    return matchLine ? Number(matchLine.match(/(\d+)\s*$/)[1]) : null;
  };

  const testsCount = readMetric('tests');
  const suitesCount = readMetric('suites');
  const passCount = readMetric('pass');
  const failCount = readMetric('fail');
  const cancelledCount = readMetric('cancelled');
  const skippedCount = readMetric('skipped');
  const todoCount = readMetric('todo');

  for (const [k, v] of [
    ['tests', testsCount],
    ['suites', suitesCount],
    ['pass', passCount],
    ['fail', failCount],
    ['cancelled', cancelledCount],
    ['skipped', skippedCount],
    ['todo', todoCount],
  ]) {
    if (v === null) {
      errors.push(`${prefix}Incomplete TAP summary: missing '# ${k}' metric.`);
    }
  }

  if (testsCount !== null && testsCount < expectedMinTests) {
    if (categoryLabel) {
      errors.push(
        `Category "${categoryLabel}" regression coverage drop: executed ${testsCount} tests, minimum mandatory is ${expectedMinTests}.`
      );
    } else {
      errors.push(
        `Unexpected regression coverage drop: executed ${testsCount} tests, minimum mandatory is ${expectedMinTests}.`
      );
    }
  }
  if (suitesCount !== null && suitesCount < expectedMinRootSuites) {
    errors.push(
      `${prefix}Unexpected suite count drop: executed ${suitesCount} suites, minimum expected is ${expectedMinRootSuites}.`
    );
  }
  if (failCount !== null && failCount > 0) {
    errors.push(`${prefix}Regression reported ${failCount} failing test(s).`);
  }
  if (cancelledCount !== null && cancelledCount > 0) {
    errors.push(`${prefix}Cancelled test(s) detected: # cancelled ${cancelledCount}.`);
  }
  if (skippedCount !== null && skippedCount > 0 && allowedSkippedPatterns.length === 0) {
    errors.push(`${prefix}Unauthorized skipped test(s) detected: # skipped ${skippedCount}.`);
  }
  if (todoCount !== null && todoCount > 0) {
    errors.push(`${prefix}Unauthorized TODO test(s) detected in regression: # todo ${todoCount}.`);
  }
  if (testsCount !== null && passCount !== null && passCount !== testsCount) {
    errors.push(
      `${prefix}Incomplete or non-passing execution: passed ${passCount} of ${testsCount} tests.`
    );
  }

  if (/\b(UnhandledPromiseRejection|Uncaught Error|ERR_UNHANDLED_REJECTION)\b/i.test(stderr)) {
    errors.push(`${prefix}Unhandled error detected on test runner stderr.`);
  }

  return {
    ok: errors.length === 0,
    errors,
    metrics: {
      tests: testsCount,
      suites: suitesCount,
      pass: passCount,
      fail: failCount,
      cancelled: cancelledCount,
      skipped: skippedCount,
      todo: todoCount,
    },
  };
}

/**
 * Validates every category individually against its mandatory minimum in MANDATORY_SUITE_INVENTORY
 * so that extra tests in one category (e.g. AI 20/19) can NEVER mask a drop in another (e.g. F1 19/20).
 *
 * @param {{
 *   categoryPlans: Array<{ category: string; dir?: string; files: string[]; minTests: number }>;
 *   categoryRuns: Array<{
 *     category: string;
 *     files?: string[];
 *     stdout?: string;
 *     stderr?: string;
 *     status?: number | null;
 *     signal?: NodeJS.Signals | null;
 *     error?: (Error & { code?: string }) | null;
 *   }>;
 *   allowedSkippedPatterns?: RegExp[];
 * }} params
 */
export function validatePerCategoryRegressionResults({
  categoryPlans,
  categoryRuns,
  allowedSkippedPatterns = [],
}) {
  const errors = [];
  /** @type {Record<string, { ok: boolean; minTests: number; metrics: { tests: number | null; suites: number | null; pass: number | null; fail: number | null; cancelled: number | null; skipped: number | null; todo: number | null } | null; errors: string[] }>} */
  const byCategory = {};
  const runsByCategory = new Map();

  for (const run of categoryRuns) {
    if (!run || !run.category) {
      errors.push('Invalid category run entry without category identifier.');
      continue;
    }
    if (runsByCategory.has(run.category)) {
      errors.push(`Duplicate execution result for category "${run.category}".`);
      continue;
    }
    runsByCategory.set(run.category, run);
  }

  const plannedCategorySet = new Set(categoryPlans.map((p) => p.category));
  for (const cat of runsByCategory.keys()) {
    if (!plannedCategorySet.has(cat)) {
      errors.push(`Unexpected execution result for unplanned category "${cat}".`);
    }
  }

  let totalTests = 0;
  let totalSuites = 0;
  let totalPass = 0;
  let totalFail = 0;
  let totalCancelled = 0;
  let totalSkipped = 0;
  let totalTodo = 0;
  let expectedTotalMinTests = 0;

  for (const plan of categoryPlans) {
    expectedTotalMinTests += plan.minTests;
    const run = runsByCategory.get(plan.category);
    if (!run) {
      const msg = `Missing execution result for mandatory category "${plan.category}" (minTests=${plan.minTests}).`;
      errors.push(msg);
      byCategory[plan.category] = {
        ok: false,
        minTests: plan.minTests,
        metrics: null,
        errors: [msg],
      };
      continue;
    }

    const catErrors = [];
    if (Array.isArray(run.files)) {
      const expectedFilesSorted = [...plan.files].sort((a, b) => a.localeCompare(b));
      const actualFilesSorted = [...run.files].sort((a, b) => a.localeCompare(b));
      if (
        expectedFilesSorted.length !== actualFilesSorted.length ||
        expectedFilesSorted.some((f, idx) => f !== actualFilesSorted[idx])
      ) {
        catErrors.push(
          `[${plan.category}] Executed file set mismatch against discovered category inventory.`
        );
      }
    }

    const verdict = validateRegressionTapOutput({
      stdout: run.stdout,
      stderr: run.stderr,
      status: run.status,
      signal: run.signal,
      error: run.error,
      expectedMinTests: plan.minTests,
      expectedMinRootSuites: plan.files.length,
      allowedSkippedPatterns,
      categoryLabel: plan.category,
    });

    catErrors.push(...verdict.errors);
    errors.push(...catErrors);

    byCategory[plan.category] = {
      ok: catErrors.length === 0,
      minTests: plan.minTests,
      metrics: verdict.metrics,
      errors: catErrors,
    };

    if (typeof verdict.metrics.tests === 'number') totalTests += verdict.metrics.tests;
    if (typeof verdict.metrics.suites === 'number') totalSuites += verdict.metrics.suites;
    if (typeof verdict.metrics.pass === 'number') totalPass += verdict.metrics.pass;
    if (typeof verdict.metrics.fail === 'number') totalFail += verdict.metrics.fail;
    if (typeof verdict.metrics.cancelled === 'number') {
      totalCancelled += verdict.metrics.cancelled;
    }
    if (typeof verdict.metrics.skipped === 'number') totalSkipped += verdict.metrics.skipped;
    if (typeof verdict.metrics.todo === 'number') totalTodo += verdict.metrics.todo;
  }

  if (totalTests < expectedTotalMinTests) {
    errors.push(
      `Total regression coverage drop: executed ${totalTests} tests across categories, minimum mandatory sum is ${expectedTotalMinTests}.`
    );
  }

  return {
    ok: errors.length === 0,
    errors,
    byCategory,
    totals: {
      tests: totalTests,
      suites: totalSuites,
      pass: totalPass,
      fail: totalFail,
      cancelled: totalCancelled,
      skipped: totalSkipped,
      todo: totalTodo,
      minRequiredTests: expectedTotalMinTests,
    },
  };
}

function spawnTapRunner(rootDir, files, env) {
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      ['--import', 'tsx', '--test', '--test-reporter=tap', ...files],
      {
        cwd: rootDir,
        stdio: ['inherit', 'pipe', 'pipe'],
        env,
      }
    );

    let stdout = '';
    let stderr = '';
    let procError = null;
    let settled = false;

    const finish = (status, signal) => {
      if (settled) return;
      settled = true;
      resolve({ stdout, stderr, status, signal, error: procError });
    };

    child.stdout?.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      stdout += text;
      process.stdout.write(chunk);
    });

    child.stderr?.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      stderr += text;
      process.stderr.write(chunk);
    });

    child.on('error', (err) => {
      procError = err;
      console.error('[STARK_TEST_RUNNER] Failed to launch Node test runner:', err);
      finish(1, null);
    });

    child.on('close', (code, signal) => {
      finish(code, signal);
    });
  });
}

async function runCli() {
  const rootDir = process.cwd();
  const testsRoot = path.join(rootDir, 'tests');
  const args = process.argv.slice(2);
  const requestedSuites = args.length > 0 ? args : ['regression'];

  const discovery = validateAndDiscoverSuites({
    testsRoot,
    requestedSuites,
  });

  if (!discovery.ok) {
    for (const err of discovery.errors) {
      console.error(`[STARK_TEST_RUNNER] INVENTORY ERROR: ${err}`);
    }
    process.exitCode = 2;
    return;
  }

  if (discovery.hasDiagnostics && requestedSuites.length > 1) {
    console.error(
      '[STARK_TEST_RUNNER] Cannot mix diagnostics suite with regression suites.'
    );
    process.exitCode = 2;
    return;
  }

  const env = {
    ...process.env,
    NODE_ENV: 'test',
    STARK_VALIDATION_OFFLINE: '1',
  };

  if (discovery.hasDiagnostics) {
    const diagRes = await spawnTapRunner(rootDir, discovery.uniqueFiles, env);
    process.exitCode = typeof diagRes.status === 'number' ? diagRes.status : 1;
    return;
  }

  const categoryRuns = [];
  for (const plan of discovery.categoryPlans) {
    if (discovery.categoryPlans.length > 1) {
      console.log(
        `# [STARK_TEST_RUNNER] Executing category "${plan.category}" (files=${plan.files.length}, minTests=${plan.minTests})`
      );
    }
    const runRes = await spawnTapRunner(rootDir, plan.files, env);
    categoryRuns.push({
      category: plan.category,
      files: plan.files,
      ...runRes,
    });
  }

  const verdict = validatePerCategoryRegressionResults({
    categoryPlans: discovery.categoryPlans,
    categoryRuns,
  });

  if (discovery.categoryPlans.length > 1) {
    const breakdown = discovery.categoryPlans
      .map((plan) => {
        const res = verdict.byCategory[plan.category];
        const count = res?.metrics?.tests ?? 'null';
        return `${plan.category}=${count}/${plan.minTests}`;
      })
      .join(', ');
    console.log(
      `[STARK_TEST_RUNNER] Per-category totals: [${breakdown}] | total=${verdict.totals.tests} (min=${verdict.totals.minRequiredTests}), suites=${verdict.totals.suites}, pass=${verdict.totals.pass}, fail=${verdict.totals.fail}, cancelled=${verdict.totals.cancelled}, skipped=${verdict.totals.skipped}, todo=${verdict.totals.todo}`
    );
  }

  if (!verdict.ok) {
    console.error('[STARK_TEST_RUNNER] COMPLETENESS/REGRESSION VERDICT FAILED:');
    for (const err of verdict.errors) {
      console.error(`  - ${err}`);
    }
    process.exitCode = 1;
    return;
  }

  process.exitCode = 0;
}

const isCliEntry =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isCliEntry) {
  runCli().catch((err) => {
    console.error('[STARK_TEST_RUNNER] Unexpected runner error:', err);
    process.exitCode = 1;
  });
}
