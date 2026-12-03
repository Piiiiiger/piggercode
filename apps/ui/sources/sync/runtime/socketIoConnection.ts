/** What a socket.io socket exposes about its connection to {@link isSocketIoConnected}. */
export type SocketIoConnectionState = Readonly<{
    connected: boolean;
    io?: Readonly<{ engine?: Readonly<{ _hasPingExpired(): boolean }> }>;
}>;

/**
 * Whether a socket.io socket can send now, decided as socket.io decides before it sends: connected, with the server's
 * heartbeat still current by the wall clock. That clock keeps counting while the computer sleeps or a window's timers
 * are held back; past the heartbeat, socket.io holds what is sent and closes the connection, and asking here starts
 * that close.
 */
export function isSocketIoConnected(socket: SocketIoConnectionState): boolean {
    return socket.connected === true && socket.io?.engine?._hasPingExpired() !== true;
}
