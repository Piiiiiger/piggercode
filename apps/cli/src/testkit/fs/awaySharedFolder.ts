import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Makes `~/<place>` of `home` a folder the computer `label` shares on this server, while that computer is away: its
 * authorized_keys line allows it to mount a folder there, and nothing is mounted.
 */
export function addAwaySharedFolder(home: string, label: string, place: string): void {
  mkdirSync(join(home, '.ssh'), { recursive: true });
  writeFileSync(
    join(home, '.ssh', 'authorized_keys'),
    `restrict,command="'/opt/piggercode' 'machine' 'shared-folders' 'serve' '--label' '${label}' '--place' '${place}'" `
      + 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAJVPx8qobM6cn2cdoT1VJ30fi/QBW/E9V0nQAWskEj9 piggercode-shared-folders:machine-1\n',
  );
}
