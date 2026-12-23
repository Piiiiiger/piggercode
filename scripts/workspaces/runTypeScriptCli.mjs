#!/usr/bin/env node
import { resolveTypeScriptCommandInvocation, runTypeScriptCommand } from './typescriptCommand.mjs';

const invocation = resolveTypeScriptCommandInvocation({
  cwd: process.cwd(),
  args: process.argv.slice(2),
});

const result = await runTypeScriptCommand(invocation.command, invocation.args, {
  cwd: process.cwd(),
  env: process.env,
  stdio: 'inherit',
});

if (result.error) {
  throw result.error;
}

if (result.stoppedBy) {
  // Ends the way that signal ends a command, so what runs this one sees that it was stopped.
  process.kill(process.pid, result.stoppedBy);
}

if (result.signal) {
  // It checked nothing and could not say so itself: this is how a machine without memory left ends it.
  console.error(`The compiler was ended by ${result.signal} before it finished.`);
}

process.exit(result.status ?? 1);
