import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const EXPECTED_DIAGNOSTIC_CONTRACTS = [
  {
    id: 'P1-01',
    titlePattern: /^\[P1-01 \| KNOWN ISSUE — REPRODUCED\]/,
    failureType: 'testCodeFailure',
    name: 'AssertionError',
    code: 'ERR_ASSERTION',
    operator: 'strictEqual',
    expected: -1,
    actual: 61,
    stackIncludes: ['known-issues.diagnostic.test.ts'],
    errorPatterns: [
      /KNOWN ISSUE P1-01 REPRODUCED/,
      /HTTP 429/,
      /request #61/,
      /control-ai/,
    ],
  },
  {
    id: 'P1-02',
    titlePattern: /^\[P1-02 \| KNOWN ISSUE — REPRODUCED\]/,
    failureType: 'testCodeFailure',
    name: 'AssertionError',
    code: 'ERR_ASSERTION',
    operator: 'strictEqual',
    expected: true,
    actual: false,
    stackIncludes: ['known-issues.diagnostic.test.ts'],
    errorPatterns: [
      /KNOWN ISSUE P1-02 REPRODUCED/,
      /carPosition=0/,
      /reason=layout_unverified/,
    ],
  },
  {
    id: 'P2-01',
    titlePattern: /^\[P2-01 \| KNOWN ISSUE — REPRODUCED\]/,
    failureType: 'testCodeFailure',
    name: 'AssertionError',
    code: 'ERR_ASSERTION',
    operator: 'strictEqual',
    expected: 45,
    actual: 0,
    stackIncludes: ['known-issues.diagnostic.test.ts'],
    errorPatterns: [
      /KNOWN ISSUE P2-01 REPRODUCED/,
      /F1 24 CarDamage/,
      /frontLeftWingDamage=0/,
      /wingDamageOffset is 28 instead of 24/,
    ],
  },
  {
    id: 'P2-02',
    titlePattern: /^\[P2-02 \| KNOWN ISSUE — REPRODUCED\]/,
    failureType: 'testCodeFailure',
    name: 'AssertionError',
    code: 'ERR_ASSERTION',
    operator: 'strictEqual',
    expected: true,
    actual: false,
    stackIncludes: ['known-issues.diagnostic.test.ts'],
    errorPatterns: [
      /KNOWN ISSUE P2-02 REPRODUCED/,
      /FinalClassification/,
      /1020B/,
      /reason=payload_truncated/,
    ],
  },
  {
    id: 'F-03',
    titlePattern: /^\[F-03 \| KNOWN ISSUE — REPRODUCED\]/,
    failureType: 'testCodeFailure',
    name: 'AssertionError',
    code: 'ERR_ASSERTION',
    operator: 'strictEqual',
    expected: false,
    actual: true,
    stackIncludes: ['known-issues.diagnostic.test.ts'],
    errorPatterns: [
      /KNOWN ISSUE F-03 REPRODUCED/,
      /redactSensitiveText/,
      /Authorization: Bearer/,
    ],
  },
];

export const EXPECTED_DIAGNOSTIC_TODOS = [
  {
    id: 'TODO-LIVE-F1-25-ANOMALY',
    pattern:
      /\[KNOWN ISSUE — NOT YET REPRODUCED\] Live F1 25 pit\/SC anomaly \(recv=22, valid=0, dots=0\)/,
  },
  {
    id: 'TODO-UDP-2026-CARSTATUS',
    pattern:
      /\[KNOWN ISSUE — NOT YET REPRODUCED\] UDP 2026 CarStatusData 59-byte internal layout/,
  },
];

function parseYamlScalar(raw) {
  const trimmed = raw.trim();
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  if (trimmed === 'null') return null;
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) return Number(trimmed);
  if (
    (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
    (trimmed.startsWith('"') && trimmed.endsWith('"'))
  ) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  return trimmed;
}

/**
 * Parses an indented TAP YAML diagnostic block starting right after a test/suite line.
 * Returns { parsed, endIndex } or null if no YAML block follows at `lineIndex + 1`.
 */
export function parseTapYamlBlock(lines, lineIndex, baseIndent) {
  const startIdx = lineIndex + 1;
  if (startIdx >= lines.length) return null;

  const expectedIndent = ' '.repeat(baseIndent + 2);
  if (lines[startIdx] !== `${expectedIndent}---`) {
    return null;
  }

  const parsed = {};
  let i = startIdx + 1;
  let closed = false;

  while (i < lines.length) {
    const line = lines[i];
    if (line === `${expectedIndent}...`) {
      closed = true;
      break;
    }

    if (line.startsWith(expectedIndent)) {
      const rest = line.slice(expectedIndent.length);
      const kvMatch = rest.match(/^([A-Za-z0-9_.-]+):(.*)$/);
      if (kvMatch) {
        const key = kvMatch[1];
        const valPart = kvMatch[2].trim();
        if (valPart === '|-' || valPart === '|') {
          const blockIndent = `${expectedIndent}  `;
          const blockLines = [];
          let j = i + 1;
          while (j < lines.length) {
            const bl = lines[j];
            if (bl === `${expectedIndent}...`) break;
            if (bl === '' || bl.startsWith(blockIndent)) {
              blockLines.push(bl.startsWith(blockIndent) ? bl.slice(blockIndent.length) : '');
              j += 1;
              continue;
            }
            break;
          }
          parsed[key] = blockLines.join('\n').trim();
          i = j;
          continue;
        }
        parsed[key] = parseYamlScalar(valPart);
      }
    }
    i += 1;
  }

  return { parsed, closed, endIndex: i };
}

/**
 * @param {{
 *   stdout?: string;
 *   stderr?: string;
 *   status?: number | null;
 *   signal?: NodeJS.Signals | null;
 *   error?: (Error & { code?: string }) | null;
 * }} params
 */
export function validateDiagnosticTapOutput({
  stdout = '',
  stderr = '',
  status = null,
  signal = null,
  error = null,
}) {
  const errors = [];
  const expectedTotal =
    EXPECTED_DIAGNOSTIC_CONTRACTS.length + EXPECTED_DIAGNOSTIC_TODOS.length;
  const expectedExitCode = 1;

  if (error) {
    errors.push(`Runner process error/timeout: ${error.code || error.message}`);
  }
  if (signal) {
    errors.push(`Runner terminated by signal: ${signal}`);
  }
  if (status !== expectedExitCode) {
    errors.push(`Expected exit code ${expectedExitCode}, got ${String(status)}`);
  }

  const lines = String(stdout).split(/\r?\n/);

  if (!lines.some((l) => /^TAP version 13\s*$/.test(l))) {
    errors.push("Invalid or truncated TAP output: missing 'TAP version 13' header.");
  }
  if (lines.some((l) => /^\s*Bail out!/i.test(l))) {
    errors.push("TAP stream reported 'Bail out!' (runner crash or infrastructure abort).");
  }

  const subtestPlanLine = lines.find((l) => /^\s+1\.\.(\d+)\s*$/.test(l));
  if (!subtestPlanLine) {
    errors.push('Incomplete or truncated TAP output: missing subtest plan (1..N).');
  } else {
    const plannedCount = Number(subtestPlanLine.match(/1\.\.(\d+)/)[1]);
    if (plannedCount !== expectedTotal) {
      errors.push(
        `Subtest TAP plan mismatch: expected 1..${expectedTotal}, got 1..${plannedCount}.`
      );
    }
  }

  const rootSuiteIndex = lines.findIndex((l) =>
    /^not ok 1 - STARK DIAGNOSTICS — Confirmed Known Issues\b/.test(l)
  );
  if (rootSuiteIndex === -1) {
    errors.push('Missing top-level failing diagnostic suite summary line.');
  } else {
    const rootYaml = parseTapYamlBlock(lines, rootSuiteIndex, 0);
    if (!rootYaml || !rootYaml.closed) {
      errors.push('Missing or unclosed YAML block on root diagnostic suite.');
    } else {
      if (rootYaml.parsed.failureType !== 'subtestsFailed') {
        errors.push(
          `Root suite failureType must be 'subtestsFailed', got '${String(
            rootYaml.parsed.failureType
          )}' (error='${String(rootYaml.parsed.error ?? '')}').`
        );
      }
      if (rootYaml.parsed.name && rootYaml.parsed.name !== 'AssertionError') {
        errors.push(`Unexpected root suite error name '${String(rootYaml.parsed.name)}'.`);
      }
    }
  }

  if (!lines.some((l) => /^1\.\.1\s*$/.test(l))) {
    errors.push("Incomplete or truncated TAP output: missing root plan '1..1'.");
  }

  const readMetric = (name) => {
    const matchLine = lines.find((l) =>
      new RegExp(`^# ${name} (\\d+)\\s*$`).test(l)
    );
    return matchLine ? Number(matchLine.match(/(\d+)\s*$/)[1]) : null;
  };

  const expectedMetrics = {
    tests: expectedTotal,
    suites: 1,
    pass: 0,
    fail: EXPECTED_DIAGNOSTIC_CONTRACTS.length,
    cancelled: 0,
    skipped: 0,
    todo: EXPECTED_DIAGNOSTIC_TODOS.length,
  };

  for (const [metric, expectedVal] of Object.entries(expectedMetrics)) {
    const actualVal = readMetric(metric);
    if (actualVal !== expectedVal) {
      errors.push(
        `TAP summary mismatch for '# ${metric}': expected ${expectedVal}, got ${String(
          actualVal
        )}.`
      );
    }
  }

  // Scan ALL indented YAML blocks globally to reject any hook failure or non-assertion exception
  // anywhere in the TAP stream (e.g. before()/after() crash or unhandled error).
  for (let i = 0; i < lines.length; i++) {
    const testOrSuiteLine = lines[i].match(/^(\s*)(not ok|ok)\s+\d+\s+-\s+(.*)$/);
    if (!testOrSuiteLine) continue;
    const indentLen = testOrSuiteLine[1].length;
    const yamlBlock = parseTapYamlBlock(lines, i, indentLen);
    if (yamlBlock && !yamlBlock.closed) {
      errors.push(`Truncated YAML diagnostic block after line ${i + 1}.`);
    }
    if (yamlBlock?.parsed?.failureType === 'hookFailed') {
      errors.push(
        `Hook/cleanup failure detected at line ${i + 1}: ${String(
          yamlBlock.parsed.error || yamlBlock.parsed.name || 'hookFailed'
        )}`
      );
    }
  }

  const leafRegex = /^(\s+)(not ok|ok)\s+(\d+)\s+-\s+(.*)$/;
  const leafTests = [];
  const knownIdCounts = new Map(
    EXPECTED_DIAGNOSTIC_CONTRACTS.map((c) => [c.id, 0])
  );
  const todoIdCounts = new Map(EXPECTED_DIAGNOSTIC_TODOS.map((t) => [t.id, 0]));
  const contractsById = new Map(
    EXPECTED_DIAGNOSTIC_CONTRACTS.map((c) => [c.id, c])
  );

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const m = lines[lineIdx].match(leafRegex);
    if (!m) continue;
    const indentLen = m[1].length;
    const statusText = m[2];
    const index = Number(m[3]);
    const body = m[4];
    const yamlResult = parseTapYamlBlock(lines, lineIdx, indentLen);
    const yaml = yamlResult?.parsed ?? null;

    leafTests.push({ status: statusText, index, body, yaml });

    if (/#\s*SKIP\b/i.test(body)) {
      errors.push(`Unexpected SKIP directive in diagnostic #${index}: ${body}`);
      continue;
    }

    const isTodo = /#\s*TODO\b/i.test(body);
    if (isTodo) {
      if (statusText !== 'ok') {
        errors.push(`Invalid failing TODO directive in diagnostic #${index}: ${body}`);
        continue;
      }
      if (!yamlResult || !yamlResult.closed || !yaml) {
        errors.push(`Missing or unclosed YAML metadata on TODO diagnostic #${index}.`);
        continue;
      }
      if (yaml.failureType || yaml.name || yaml.code) {
        errors.push(
          `Unexpected error metadata inside TODO diagnostic #${index}: name=${String(
            yaml.name
          )}, failureType=${String(yaml.failureType)}`
        );
        continue;
      }
      const matchedTodos = EXPECTED_DIAGNOSTIC_TODOS.filter((t) =>
        t.pattern.test(body)
      );
      if (matchedTodos.length !== 1) {
        errors.push(`Unrecognized or ambiguous TODO diagnostic #${index}: ${body}`);
        continue;
      }
      const todoId = matchedTodos[0].id;
      todoIdCounts.set(todoId, (todoIdCounts.get(todoId) || 0) + 1);
      continue;
    }

    if (statusText === 'ok') {
      errors.push(
        `Unexpected PASS in diagnostic #${index} (if fixed, remove from EXPECTED_DIAGNOSTIC_CONTRACTS and promote to regression): ${body}`
      );
      continue;
    }

    const idMatch = body.match(/^\[([A-Z0-9-]+)\s*\|\s*KNOWN ISSUE — REPRODUCED\]/);
    if (!idMatch) {
      errors.push(
        `Unexpected failure without valid tracked KNOWN ISSUE tag at #${index}: ${body}`
      );
      continue;
    }

    const id = idMatch[1];
    const contract = contractsById.get(id);
    if (!contract) {
      errors.push(`Unknown diagnostic failure ID '${id}' at #${index}: ${body}`);
      continue;
    }
    knownIdCounts.set(id, (knownIdCounts.get(id) || 0) + 1);

    if (!contract.titlePattern.test(body)) {
      errors.push(`Diagnostic ${id} (#${index}) title mismatch: ${body}`);
    }

    // Structured failure-cause evidence verification (rejects TypeError, setup crashes, cleanup errors, wrong assertions)
    if (!yamlResult || !yamlResult.closed || !yaml) {
      errors.push(
        `Diagnostic ${id} (#${index}) missing structured TAP YAML evidence block.`
      );
      continue;
    }

    if (yaml.type !== 'test') {
      errors.push(
        `Diagnostic ${id} (#${index}) expected yaml.type='test', got '${String(
          yaml.type
        )}'.`
      );
    }
    if (yaml.failureType !== contract.failureType) {
      errors.push(
        `Diagnostic ${id} (#${index}) unexpected failureType='${String(
          yaml.failureType
        )}' (expected '${contract.failureType}').`
      );
    }
    if (yaml.name !== contract.name) {
      errors.push(
        `Diagnostic ${id} (#${index}) rejected unexpected exception name='${String(
          yaml.name
        )}' (expected '${contract.name}').`
      );
    }
    if (yaml.code !== contract.code) {
      errors.push(
        `Diagnostic ${id} (#${index}) rejected unexpected error code='${String(
          yaml.code
        )}' (expected '${contract.code}').`
      );
    }
    if (yaml.operator !== contract.operator) {
      errors.push(
        `Diagnostic ${id} (#${index}) unexpected assertion operator='${String(
          yaml.operator
        )}' (expected '${contract.operator}').`
      );
    }
    if (yaml.expected !== contract.expected) {
      errors.push(
        `Diagnostic ${id} (#${index}) unexpected assertion expected=${JSON.stringify(
          yaml.expected
        )} (required ${JSON.stringify(contract.expected)}).`
      );
    }
    if (yaml.actual !== contract.actual) {
      errors.push(
        `Diagnostic ${id} (#${index}) unexpected assertion actual=${JSON.stringify(
          yaml.actual
        )} (required ${JSON.stringify(contract.actual)}).`
      );
    }

    const stackText = String(yaml.stack || '');
    for (const reqStackSubstr of contract.stackIncludes) {
      if (!stackText.includes(reqStackSubstr)) {
        errors.push(
          `Diagnostic ${id} (#${index}) stack trace missing expected origin '${reqStackSubstr}'.`
        );
      }
    }

    const errText = String(yaml.error || '');
    for (const pat of contract.errorPatterns) {
      if (!pat.test(errText)) {
        errors.push(
          `Diagnostic ${id} (#${index}) error payload missing expected structured cause evidence ${String(
            pat
          )}.`
        );
      }
    }
  }

  if (leafTests.length !== expectedTotal) {
    errors.push(
      `Expected ${expectedTotal} leaf diagnostic results, parsed ${leafTests.length}.`
    );
  } else {
    for (let i = 0; i < leafTests.length; i++) {
      if (leafTests[i].index !== i + 1) {
        errors.push(
          `Non-sequential TAP leaf index: expected #${i + 1}, got #${leafTests[i].index}.`
        );
      }
    }
  }

  for (const [id, count] of knownIdCounts.entries()) {
    if (count === 0) {
      errors.push(
        `Missing mandatory known-issue failure '${id}' (expected 1 occurrence, got 0).`
      );
    } else if (count > 1) {
      errors.push(
        `Duplicate known-issue failure ID '${id}' detected (${count} occurrences; expected 1).`
      );
    }
  }

  for (const [todoId, count] of todoIdCounts.entries()) {
    if (count === 0) {
      errors.push(
        `Missing mandatory pending TODO diagnostic '${todoId}' (expected 1 occurrence, got 0).`
      );
    } else if (count > 1) {
      errors.push(
        `Duplicate pending TODO diagnostic '${todoId}' detected (${count} occurrences; expected 1).`
      );
    }
  }

  if (/\b(UnhandledPromiseRejection|Uncaught Error|ERR_UNHANDLED_REJECTION)\b/i.test(stderr)) {
    errors.push('Unhandled runtime error detected on diagnostic stderr.');
  }

  const matchedKnownIds = [...knownIdCounts.entries()]
    .filter(([, c]) => c === 1)
    .map(([id]) => id);
  const matchedTodos = [...todoIdCounts.entries()]
    .filter(([, c]) => c === 1)
    .map(([id]) => id);

  return {
    ok: errors.length === 0,
    errors,
    leafTests,
    matchedKnownIds,
    matchedTodos,
    expectedKnownCount: EXPECTED_DIAGNOSTIC_CONTRACTS.length,
    expectedTodoCount: EXPECTED_DIAGNOSTIC_TODOS.length,
    exitCode: status,
  };
}

export function runStrictDiagnosticTapValidation(repoRoot = process.cwd()) {
  const proc = spawnSync(
    process.execPath,
    [
      '--import',
      'tsx',
      '--test',
      '--test-reporter=tap',
      'tests/diagnostics/known-issues.diagnostic.test.ts',
    ],
    {
      cwd: repoRoot,
      encoding: 'utf8',
      env: { ...process.env, NODE_ENV: 'test', STARK_VALIDATION_OFFLINE: '1' },
      timeout: 120_000,
    }
  );

  const stdout = proc.stdout || '';
  const stderr = proc.stderr || '';
  process.stdout.write(stdout);
  process.stderr.write(stderr);

  const verdict = validateDiagnosticTapOutput({
    stdout,
    stderr,
    status: proc.status,
    signal: proc.signal,
    error: proc.error,
  });

  console.log(
    `Diagnostic TAP verdict: knownFailures=[${verdict.matchedKnownIds.join(
      ', '
    )}] (${verdict.matchedKnownIds.length}/${verdict.expectedKnownCount}), expectedTodos=[${verdict.matchedTodos.join(
      ', '
    )}] (${verdict.matchedTodos.length}/${verdict.expectedTodoCount}), exitCode=${String(
      verdict.exitCode
    )}, errors=${verdict.errors.length}`
  );

  if (!verdict.ok) {
    console.error('::error::Strict diagnostic TAP validation FAILED:');
    for (const err of verdict.errors) {
      console.error(`  - ${err}`);
    }
  } else {
    console.log(
      'Strict diagnostic TAP verdict PASSED (5/5 structured known failures verified, 2/2 individual TODOs, exitCode=1, complete TAP).'
    );
  }

  return verdict;
}

const isCliEntry =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isCliEntry) {
  const verdict = runStrictDiagnosticTapValidation(process.cwd());
  process.exit(verdict.ok ? 0 : 1);
}
