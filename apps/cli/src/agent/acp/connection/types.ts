import type {
  AgentApp,
  ReadTextFileRequest,
  ReadTextFileResponse,
  RequestPermissionRequest,
  RequestPermissionResponse,
  SessionNotification,
  Stream,
  WriteTextFileRequest,
  WriteTextFileResponse,
} from '@agentclientprotocol/sdk';

export type AcpClientTransport = Stream | AgentApp;

export type AcpClientConnectionHandlers = Readonly<{
  requestPermission: (
    params: RequestPermissionRequest,
  ) => RequestPermissionResponse | Promise<RequestPermissionResponse>;
  sessionUpdate: (params: SessionNotification) => void | Promise<void>;
  readTextFile?: (params: ReadTextFileRequest) => ReadTextFileResponse | Promise<ReadTextFileResponse>;
  writeTextFile?: (params: WriteTextFileRequest) => WriteTextFileResponse | Promise<WriteTextFileResponse>;
}>;

export type AcpClientConnectionOptions = Readonly<{
  name: string;
  transport: AcpClientTransport;
  handlers: AcpClientConnectionHandlers;
  /** Provider-owned fixed authentication setup category; arbitrary error data is never retained. */
  isAuthenticationSetupFailure?: (failure: Readonly<{ code: unknown; data: unknown }>) => boolean;
}>;
