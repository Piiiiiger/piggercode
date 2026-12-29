
// Commands that support session targeting
export const COMMANDS_SUPPORTING_TARGET = new Set([
  'send-keys',
  'capture-pane',
  'new-window',
  'kill-window',
  'select-window',
  'split-window',
  'select-pane',
  'kill-pane',
  'select-layout',
  'display-message',
  'attach-session',
  'detach-client',
  // NOTE: `new-session -t` targets a *group name*, not a session/window target.
  'kill-session',
  'list-windows',
  'list-panes',
]);
