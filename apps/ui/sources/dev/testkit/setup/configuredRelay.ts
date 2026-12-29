/**
 * A native build names its relay with EXPO_PUBLIC_PIGGERCODE_SERVER_URL. Without one the app has no relay and
 * `serverFetch` refuses every authenticated request, which is the real first start and what tests get by default.
 * A test whose subject starts from a configured relay imports this file first, before any module reads the address.
 */
process.env.EXPO_PUBLIC_PIGGERCODE_SERVER_URL = 'https://relay.example.test';

export {};
