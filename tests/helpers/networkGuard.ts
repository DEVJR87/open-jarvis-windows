import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import dgram from 'node:dgram';

export class BlockedExternalNetworkError extends Error {
  public readonly transport: string;
  public readonly target: string;

  constructor(transport: string, target: string) {
    super(
      `[STARK_NETWORK_GUARD] Blocked unauthorized ${transport} access to "${target}". ` +
        `Real network traffic (Gemini, Vertex, ElevenLabs, Edge TTS, external hosts, or UDP 20777) is strictly prohibited in offline tests.`
    );
    this.name = 'BlockedExternalNetworkError';
    this.transport = transport;
    this.target = target;
  }
}

export interface NetworkGuardMetrics {
  installed: boolean;
  blockedExternalAttempts: number;
  allowedLoopbackAttempts: number;
  mockedFetchCalls: number;
  lastBlockedTarget: string | null;
}

type FetchMockHandler = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> | Response;

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', 'localhost', '[::1]']);

let guardInstalled = false;
let originalFetch: typeof globalThis.fetch | null = null;
let originalHttpRequest: typeof http.request | null = null;
let originalHttpGet: typeof http.get | null = null;
let originalHttpsRequest: typeof https.request | null = null;
let originalHttpsGet: typeof https.get | null = null;
let originalNetConnect: typeof net.Socket.prototype.connect | null = null;
let originalTlsConnect: typeof tls.connect | null = null;
let originalDgramCreateSocket: typeof dgram.createSocket | null = null;
let originalWebSocket: typeof globalThis.WebSocket | undefined;
let hasOriginalWebSocket = false;

const allowedLoopbackPorts = new Set<number>();
let activeFetchMock: FetchMockHandler | null = null;

const metrics: NetworkGuardMetrics = {
  installed: false,
  blockedExternalAttempts: 0,
  allowedLoopbackAttempts: 0,
  mockedFetchCalls: 0,
  lastBlockedTarget: null,
};

function recordBlock(transport: string, target: string): never {
  metrics.blockedExternalAttempts += 1;
  metrics.lastBlockedTarget = `${transport}:${target}`;
  throw new BlockedExternalNetworkError(transport, target);
}

function isAllowedLoopbackHostPort(host: string | undefined, port: number | undefined): boolean {
  if (!host || port === undefined || !Number.isFinite(port)) return false;
  const normalizedHost = host.trim().toLowerCase();
  if (!LOOPBACK_HOSTS.has(normalizedHost)) return false;
  if (port === 20777) return false; // Never allow real F1 UDP port
  return allowedLoopbackPorts.has(port);
}

export function extractFetchUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.toString();
  if (typeof Request !== 'undefined' && input instanceof Request) return input.url;
  if (input && typeof input === 'object' && 'url' in input && typeof input.url === 'string') {
    return input.url;
  }
  return String(input);
}

function parseUrlTarget(input: RequestInfo | URL): { href: string; hostname: string; port: number; protocol: string } {
  const raw = extractFetchUrl(input);
  try {
    const parsed = new URL(raw);
    const defaultPort = parsed.protocol === 'https:' || parsed.protocol === 'wss:' ? 443 : 80;
    const port = parsed.port ? Number(parsed.port) : defaultPort;
    return {
      href: parsed.toString(),
      hostname: parsed.hostname,
      port,
      protocol: parsed.protocol,
    };
  } catch {
    return {
      href: raw,
      hostname: '',
      port: -1,
      protocol: '',
    };
  }
}

function extractHttpRequestTarget(args: unknown[]): { target: string; host?: string; port?: number } {
  const first = args[0];
  if (typeof first === 'string' || first instanceof URL) {
    const parsed = parseUrlTarget(first);
    return { target: parsed.href, host: parsed.hostname, port: parsed.port };
  }
  if (first && typeof first === 'object') {
    const opts = first as {
      hostname?: string;
      host?: string;
      port?: number | string;
      protocol?: string;
      path?: string;
    };
    const rawHost = opts.hostname || opts.host || '';
    const host = rawHost.replace(/:\d+$/, '');
    const defaultPort = opts.protocol === 'https:' ? 443 : 80;
    const port = opts.port !== undefined ? Number(opts.port) : defaultPort;
    return {
      target: `${opts.protocol || 'http:'}//${host || 'unknown'}:${port}${opts.path || ''}`,
      host,
      port,
    };
  }
  return { target: 'unknown' };
}

function extractNetConnectTarget(args: unknown[]): { target: string; host?: string; port?: number } {
  const first = args[0];
  if (Array.isArray(first)) {
    return extractNetConnectTarget(first);
  }
  if (typeof first === 'number') {
    const host = typeof args[1] === 'string' ? args[1] : 'localhost';
    return { target: `${host}:${first}`, host, port: first };
  }
  if (first && typeof first === 'object') {
    const opts = first as { host?: string; servername?: string; port?: number | string; path?: string };
    if (opts.path) {
      return { target: `ipc:${opts.path}` };
    }
    const host = opts.host || opts.servername || 'localhost';
    const port = opts.port !== undefined ? Number(opts.port) : undefined;
    return { target: `${host}:${port ?? 'unknown'}`, host, port };
  }
  return { target: String(first ?? 'unknown') };
}

export function installStrictNetworkGuard(): void {
  if (guardInstalled) return;
  guardInstalled = true;
  metrics.installed = true;

  originalFetch = globalThis.fetch;
  originalHttpRequest = http.request;
  originalHttpGet = http.get;
  originalHttpsRequest = https.request;
  originalHttpsGet = https.get;
  originalNetConnect = net.Socket.prototype.connect;
  originalTlsConnect = tls.connect;
  originalDgramCreateSocket = dgram.createSocket;
  hasOriginalWebSocket = 'WebSocket' in globalThis;
  originalWebSocket = globalThis.WebSocket;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const parsed = parseUrlTarget(input);
    if (parsed.protocol === 'http:' && isAllowedLoopbackHostPort(parsed.hostname, parsed.port)) {
      metrics.allowedLoopbackAttempts += 1;
      if (!originalFetch) {
        recordBlock('fetch', parsed.href);
      }
      return originalFetch(input, init);
    }
    if (activeFetchMock) {
      metrics.mockedFetchCalls += 1;
      return await activeFetchMock(input, init);
    }
    recordBlock('fetch', parsed.href);
  }) as typeof globalThis.fetch;

  const guardHttp =
    (transport: 'http.request' | 'http.get', original: typeof http.request) =>
    (...args: unknown[]) => {
      const info = extractHttpRequestTarget(args);
      if (isAllowedLoopbackHostPort(info.host, info.port)) {
        metrics.allowedLoopbackAttempts += 1;
        return (original as (...a: unknown[]) => http.ClientRequest).apply(http, args);
      }
      recordBlock(transport, info.target);
    };

  const guardHttps =
    (transport: 'https.request' | 'https.get') =>
    (...args: unknown[]) => {
      const info = extractHttpRequestTarget(args);
      recordBlock(transport, info.target);
    };

  http.request = guardHttp('http.request', originalHttpRequest) as typeof http.request;
  http.get = guardHttp('http.get', originalHttpGet) as typeof http.get;
  https.request = guardHttps('https.request') as typeof https.request;
  https.get = guardHttps('https.get') as typeof https.get;

  net.Socket.prototype.connect = function guardedNetConnect(this: net.Socket, ...args: unknown[]) {
    const info = extractNetConnectTarget(args);
    if (isAllowedLoopbackHostPort(info.host, info.port)) {
      metrics.allowedLoopbackAttempts += 1;
      return (originalNetConnect as (...a: unknown[]) => net.Socket).apply(this, args);
    }
    recordBlock('net.connect', info.target);
  } as typeof net.Socket.prototype.connect;

  tls.connect = ((...args: unknown[]) => {
    const info = extractNetConnectTarget(args);
    recordBlock('tls.connect', info.target);
  }) as typeof tls.connect;

  dgram.createSocket = ((...args: unknown[]) => {
    const socket = (originalDgramCreateSocket as (...a: unknown[]) => dgram.Socket).apply(dgram, args);
    const origBind = socket.bind.bind(socket);
    const origSend = socket.send.bind(socket);
    const origConnect = socket.connect.bind(socket);

    socket.bind = ((...bindArgs: unknown[]) => {
      const first = bindArgs[0];
      const port =
        typeof first === 'number'
          ? first
          : first && typeof first === 'object'
            ? Number((first as { port?: number }).port)
            : undefined;
      if (port === 20777) {
        socket.close();
        recordBlock('dgram.bind', 'udp://0.0.0.0:20777');
      }
      return (origBind as (...a: unknown[]) => dgram.Socket)(...bindArgs);
    }) as typeof socket.bind;

    socket.connect = ((...connectArgs: unknown[]) => {
      const port = typeof connectArgs[0] === 'number' ? connectArgs[0] : undefined;
      const address = typeof connectArgs[1] === 'string' ? connectArgs[1] : '127.0.0.1';
      if (!isAllowedLoopbackHostPort(address, port)) {
        recordBlock('dgram.connect', `udp://${address || 'unknown'}:${port ?? 'unknown'}`);
      }
      return (origConnect as (...a: unknown[]) => void)(...connectArgs);
    }) as typeof socket.connect;

    socket.send = ((...sendArgs: unknown[]) => {
      // Signatures: send(msg, port, address?, cb?) or send(msg, offset, length, port, address?, cb?)
      let port: number | undefined;
      let address: string | undefined;
      if (typeof sendArgs[1] === 'number' && typeof sendArgs[2] === 'number' && typeof sendArgs[3] === 'number') {
        port = sendArgs[3];
        address = typeof sendArgs[4] === 'string' ? sendArgs[4] : '127.0.0.1';
      } else if (typeof sendArgs[1] === 'number') {
        port = sendArgs[1];
        address = typeof sendArgs[2] === 'string' ? sendArgs[2] : '127.0.0.1';
      }
      if (!isAllowedLoopbackHostPort(address, port)) {
        recordBlock('dgram.send', `udp://${address || 'unknown'}:${port ?? 'unknown'}`);
      }
      return (origSend as (...a: unknown[]) => void)(...sendArgs);
    }) as typeof socket.send;

    return socket;
  }) as typeof dgram.createSocket;

  if (hasOriginalWebSocket) {
    const GuardedWebSocket = class {
      constructor(url: string | URL) {
        recordBlock('WebSocket', String(url));
      }
    };
    (globalThis as unknown as { WebSocket: unknown }).WebSocket = GuardedWebSocket;
  }
}

export function restoreNetworkGuard(): void {
  if (!guardInstalled) return;
  if (originalFetch) globalThis.fetch = originalFetch;
  if (originalHttpRequest) http.request = originalHttpRequest;
  if (originalHttpGet) http.get = originalHttpGet;
  if (originalHttpsRequest) https.request = originalHttpsRequest;
  if (originalHttpsGet) https.get = originalHttpsGet;
  if (originalNetConnect) net.Socket.prototype.connect = originalNetConnect;
  if (originalTlsConnect) tls.connect = originalTlsConnect;
  if (originalDgramCreateSocket) dgram.createSocket = originalDgramCreateSocket;
  if (hasOriginalWebSocket) {
    (globalThis as unknown as { WebSocket: typeof globalThis.WebSocket | undefined }).WebSocket = originalWebSocket;
  }
  activeFetchMock = null;
  allowedLoopbackPorts.clear();
  guardInstalled = false;
  metrics.installed = false;
}

export function allowLoopbackPort(port: number): () => void {
  if (!Number.isInteger(port) || port <= 0 || port === 20777) {
    throw new Error(`Invalid loopback test port: ${port}`);
  }
  allowedLoopbackPorts.add(port);
  return () => {
    allowedLoopbackPorts.delete(port);
  };
}

export async function withMockedFetch<T>(handler: FetchMockHandler, fn: () => Promise<T> | T): Promise<T> {
  if (!guardInstalled) {
    installStrictNetworkGuard();
  }
  const previous = activeFetchMock;
  activeFetchMock = handler;
  try {
    return await fn();
  } finally {
    activeFetchMock = previous;
  }
}

export function getNetworkGuardMetrics(): NetworkGuardMetrics {
  return { ...metrics };
}

export function resetNetworkGuardCounters(): void {
  metrics.blockedExternalAttempts = 0;
  metrics.allowedLoopbackAttempts = 0;
  metrics.mockedFetchCalls = 0;
  metrics.lastBlockedTarget = null;
}
