export interface AgentFactoryOptions {
  /** Working directory for the agent */
  cwd: string;

  /** The agent's whole environment; without one it is this process's own. */
  env?: NodeJS.ProcessEnv;
}
