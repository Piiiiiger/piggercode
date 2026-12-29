import chalk from 'chalk';

import { neutral } from '@piggercode/cli-common/output';

import { NO_RELAY_YET, relaySetupSteps } from '@/server/builtinRelay';

export function printNoRelayYet(): void {
  console.log(neutral(NO_RELAY_YET));
  for (const step of relaySetupSteps()) console.log(chalk.gray(`  ${step}`));
}
