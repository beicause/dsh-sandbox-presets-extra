#!/usr/bin/env bun
/** Run the Bun suite and fail if it skips any DSH contract test. */

import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const reportDir = mkdtempSync(join(tmpdir(), 'dsh-test-report-'))
try {
  const reportPath = join(reportDir, 'results.xml')
  const result = Bun.spawnSync([process.execPath, 'test', '--reporter=junit', '--reporter-outfile=' + reportPath], {
    cwd: join(import.meta.dir, '..'),
    stdout: 'inherit',
    stderr: 'inherit',
  })
  const report = existsSync(reportPath) ? readFileSync(reportPath, 'utf8') : ''
  const summary = report.match(/^<testsuites [^>]*>/m)?.[0]
  const tests = Number(summary?.match(/ tests="([0-9]+)"/)?.[1])
  const skipped = Number(summary?.match(/ skipped="([0-9]+)"/)?.[1])
  if (!Number.isFinite(tests) || tests === 0 || !Number.isFinite(skipped)) {
    console.error('Bun did not report a non-empty test suite with a skip count')
    process.exitCode = 1
  } else if (skipped > 0) {
    console.error(
      `${skipped} of ${tests} tests skipped. Install the pinned DSH packages with bun install --frozen-lockfile.`,
    )
    process.exitCode = 1
  } else {
    process.exitCode = result.exitCode
  }
} finally {
  rmSync(reportDir, { recursive: true, force: true })
}
