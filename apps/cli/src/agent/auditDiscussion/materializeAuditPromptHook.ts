import { writeFile } from 'node:fs/promises';

export type AuditPromptHookOutputFormat = 'agy_inject_steps' | 'claude_stdout';

const AUDIT_MODE_OFF_SYSTEM_MESSAGE =
  '[PIGGERCODE_AUDIT_MODE=off]\nAdversarial Audit Discussion is now DISABLED for this session. Handle requests directly without invoking session audit commands.';

export function shellQuoteSingle(value: string): string {
  return `'${value.replace(/'/gu, `'\\''`)}'`;
}

export function quoteCrossPlatformHookArg(value: string): string {
  if (process.platform === 'win32') {
    return `"${value.replace(/"/gu, '""')}"`;
  }
  return shellQuoteSingle(value);
}

export function buildAuditPromptHookScriptSource(params: Readonly<{
  lastStateFilePath: string;
  outputFormat: AuditPromptHookOutputFormat;
}>): string {
  if (params.outputFormat === 'agy_inject_steps') {
    return [
      "import { existsSync, readFileSync, writeFileSync } from 'node:fs';",
      'if (process.platform !== "win32") { try { process.chdir("/"); } catch {} }',
      `const lastFile = ${JSON.stringify(params.lastStateFilePath)};`,
      'const promptFile = process.env.PIGGERCODE_AUDIT_PROMPT_FILE ?? "";',
      'const current = promptFile && existsSync(promptFile) ? readFileSync(promptFile, "utf8").trim() : "";',
      'const hadPrevious = existsSync(lastFile);',
      'const previous = hadPrevious ? readFileSync(lastFile, "utf8").trim() : "";',
      'if (current === previous) {',
      '  process.stdout.write("{}\\n");',
      '  process.exit(0);',
      '}',
      'writeFileSync(lastFile, current, { encoding: "utf8", mode: 0o600 });',
      `const message = current.length > 0 ? current : ${JSON.stringify(AUDIT_MODE_OFF_SYSTEM_MESSAGE)};`,
      'process.stdout.write(JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: message } }] }) + "\\n");',
      '',
    ].join('\n');
  }

  return [
    "import { existsSync, readFileSync, writeFileSync } from 'node:fs';",
    'if (process.platform !== "win32") { try { process.chdir("/"); } catch {} }',
    `const lastFile = ${JSON.stringify(params.lastStateFilePath)};`,
    'const promptFile = process.env.PIGGERCODE_AUDIT_PROMPT_FILE ?? "";',
    'const current = promptFile && existsSync(promptFile) ? readFileSync(promptFile, "utf8").trim() : "";',
    'const previous = existsSync(lastFile) ? readFileSync(lastFile, "utf8").trim() : "off";',
    'if (current.length > 0) {',
    '  if (previous !== "on") {',
    '    writeFileSync(lastFile, "on", { encoding: "utf8", mode: 0o600 });',
    '  }',
    '  process.stdout.write(current + "\\n");',
    '  process.exit(0);',
    '}',
    'if (previous === "on") {',
    '  writeFileSync(lastFile, "off", { encoding: "utf8", mode: 0o600 });',
    `  process.stdout.write(${JSON.stringify(AUDIT_MODE_OFF_SYSTEM_MESSAGE)} + "\\n");`,
    '}',
    '',
  ].join('\n');
}

export async function materializeAuditPromptHookScript(params: Readonly<{
  scriptPath: string;
  lastStateFilePath: string;
  outputFormat: AuditPromptHookOutputFormat;
  runtimeCommand: string;
}>): Promise<string> {
  const source = buildAuditPromptHookScriptSource({
    lastStateFilePath: params.lastStateFilePath,
    outputFormat: params.outputFormat,
  });
  await writeFile(params.scriptPath, source, { encoding: 'utf8', mode: 0o600 });
  return `${quoteCrossPlatformHookArg(params.runtimeCommand)} ${quoteCrossPlatformHookArg(params.scriptPath)}`;
}
