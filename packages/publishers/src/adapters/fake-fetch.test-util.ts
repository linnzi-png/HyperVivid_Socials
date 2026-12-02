/** A scripted fetch for adapter tests: routes requests to handlers and records every call. */

export interface RecordedCall {
  readonly method: string;
  readonly url: URL;
  readonly headers: Headers;
  /** The request body as bytes (streams are read to the end). */
  readonly body: Uint8Array;
  readonly text: string;
  readonly form: URLSearchParams;
  json(): unknown;
}

type Handler = (call: RecordedCall) => Response | Promise<Response>;

interface Route {
  readonly method: string;
  readonly match: (url: URL) => boolean;
  readonly handler: Handler;
  /** When set, the route is used this many times and then skipped. */
  remaining: number;
}

export interface FakeFetch {
  readonly fetch: typeof fetch;
  readonly calls: RecordedCall[];
  on(method: string, match: string | RegExp | ((url: URL) => boolean), handler: Handler, times?: number): FakeFetch;
  callsTo(method: string, match: string | RegExp): RecordedCall[];
}

async function readBody(body: BodyInit | null | undefined): Promise<Uint8Array> {
  if (body === null || body === undefined) return new Uint8Array(0);
  return new Uint8Array(await new Response(body).arrayBuffer());
}

export function fakeFetch(): FakeFetch {
  const routes: Route[] = [];
  const calls: RecordedCall[] = [];

  const matcher = (match: string | RegExp | ((url: URL) => boolean)) => (url: URL) =>
    typeof match === "function"
      ? match(url)
      : typeof match === "string"
        ? url.toString().startsWith(match)
        : match.test(url.toString());

  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    const method = (init?.method ?? "GET").toUpperCase();
    const body = await readBody(init?.body);
    const text = new TextDecoder().decode(body);
    const call: RecordedCall = {
      method,
      url,
      headers: new Headers(init?.headers),
      body,
      text,
      form: new URLSearchParams(text),
      json: () => JSON.parse(text) as unknown,
    };
    calls.push(call);
    const route = routes.find((r) => r.method === method && r.remaining !== 0 && r.match(url));
    if (!route) throw new Error(`fake fetch: no route for ${method} ${url.toString()}`);
    if (route.remaining > 0) route.remaining -= 1;
    return route.handler(call);
  };

  const api: FakeFetch = {
    fetch: fetchImpl as typeof fetch,
    calls,
    on(method, match, handler, times = -1) {
      routes.push({ method: method.toUpperCase(), match: matcher(match), handler, remaining: times });
      return api;
    },
    callsTo(method, match) {
      const m = matcher(match);
      return calls.filter((c) => c.method === method.toUpperCase() && m(c.url));
    },
  };
  return api;
}

export function json(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    ...init,
    headers: { "Content-Type": "application/json", ...(init.headers as Record<string, string> | undefined) },
  });
}

/** A media response of `size` bytes, streamed in uneven pieces to exercise chunk reassembly. */
export function mediaResponse(size: number, contentType = "video/mp4"): Response {
  let sent = 0;
  const piece = 1_000_003;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent >= size) {
        controller.close();
        return;
      }
      const n = Math.min(piece, size - sent);
      const bytes = new Uint8Array(n);
      bytes.fill(sent % 251);
      sent += n;
      controller.enqueue(bytes);
    },
  });
  return new Response(stream, { headers: { "Content-Type": contentType, "Content-Length": String(size) } });
}

export const FIXED_NOW = new Date("2026-12-02T12:00:00Z");
