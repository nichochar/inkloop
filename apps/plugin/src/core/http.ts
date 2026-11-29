/**
 * Bytes read from a file on the tablet, ready to be sent as a request body.
 * `data` is whatever the platform layer can hand to its HTTP stack (a React
 * Native Blob on the device, anything in tests); the core never looks inside.
 */
export interface LocalBytes {
  size: number;
  data: unknown;
}

export interface HttpRequest {
  method: 'GET' | 'POST';
  url: string;
  headers: Record<string, string>;
  body?: string | LocalBytes;
  timeoutMs: number;
}

export interface HttpResponse {
  status: number;
  text: string;
}

/**
 * Sends one request. Resolves for every HTTP status; rejects only with an
 * InkloopError of kind 'offline' or 'timeout' when no response arrived.
 */
export type Http = (req: HttpRequest) => Promise<HttpResponse>;
