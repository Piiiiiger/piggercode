/** A mount table line as Linux writes it. */
export function mountLine(path: string, source: string): string {
  return `91 30 0:52 / ${path} rw,nosuid,nodev,relatime shared:2 - fuse.sshfs ${source} rw,user_id=1000,group_id=1000\n`;
}

/** The authorized_keys line by which this server lets a computer mount folders at `places`. */
export function shareLine(label: string, places: readonly string[], machineId: string): string {
  const placeArgs = places.map((place) => `'--place' '${place}'`).join(' ');
  return `restrict,command="'/opt/piggercode' 'machine' 'shared-folders' 'serve' '--label' '${label}' ${placeArgs}" `
    + `ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAJVPx8qobM6cn2cdoT1VJ30fi/QBW/E9V0nQAWskEj9 piggercode-shared-folders:${machineId}\n`;
}
