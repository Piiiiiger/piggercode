import { methods, type ClientApp } from '@agentclientprotocol/sdk';

import type { AcpClientConnectionHandlers } from './types';

export function registerAcpClientHandlers(params: Readonly<{
  app: ClientApp;
  handlers: AcpClientConnectionHandlers;
}>): void {
  params.app
    .onRequest(methods.client.session.requestPermission, (context) => (
      params.handlers.requestPermission(context.params)
    ))
    .onNotification(methods.client.session.update, (context) => (
      params.handlers.sessionUpdate(context.params)
    ));

  if (params.handlers.readTextFile) {
    const readTextFile = params.handlers.readTextFile;
    params.app.onRequest(methods.client.fs.readTextFile, (context) => readTextFile(context.params));
  }

  if (params.handlers.writeTextFile) {
    const writeTextFile = params.handlers.writeTextFile;
    params.app.onRequest(methods.client.fs.writeTextFile, (context) => writeTextFile(context.params));
  }
}
