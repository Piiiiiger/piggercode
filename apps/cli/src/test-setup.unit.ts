import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { TestProject } from 'vitest/node'

import { setup } from './test-setup'

declare module 'vitest' {
  export interface ProvidedContext {
    testHomesDir: string
  }
}

export default async function globalSetup(project: TestProject) {
  await setup({ buildMode: 'shared-only' })
  // Holds the home folder of every test process (`vitestSetup.ts`) and is removed with the run.
  const testHomesDir = await mkdtemp(join(tmpdir(), 'hcli-'))
  project.provide('testHomesDir', testHomesDir)
  return () => rm(testHomesDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
}
