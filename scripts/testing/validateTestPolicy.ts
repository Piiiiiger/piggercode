import { collectFileInventory } from './lib/collectFileInventory.ts';
import { collectPolicyFindings } from './lib/testPolicyRules.ts';

const findings = collectPolicyFindings(collectFileInventory({ include: /\.[cm]?[jt]sx?$/ }));

if (findings.length === 0) {
  console.log('test:policy passed.');
} else {
  console.error(`test:policy found ${findings.length} issue(s):`);
  for (const finding of findings) console.error(`- ${finding.filePath}: ${finding.message}`);
  process.exitCode = 1;
}
