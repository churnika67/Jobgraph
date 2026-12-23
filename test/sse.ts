import type { setup } from "./helpers.js";

/** Opens a GraphQL subscription over Server-Sent Events and returns a function that reads the next event. */
export async function subscribe(yoga: Awaited<ReturnType<typeof setup>>["yoga"], token: string | undefined, query = "subscription { applicationUpdated { id status job { id } } }") {
  const res = await yoga.fetch("http://test/graphql", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "text/event-stream",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ query }),
  });
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  // Keep one read in flight; a timed-out read must not drop the chunk it later returns.
  let pending: Promise<ReadableStreamReadResult<Uint8Array>> | null = null;
  async function next(timeoutMs = 1000): Promise<any | null> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const match = buffer.match(/event: next\ndata: (.*)\n\n/);
      if (match) {
        buffer = buffer.slice(buffer.indexOf(match[0]) + match[0].length);
        return JSON.parse(match[1]);
      }
      pending ??= reader.read();
      const chunk = await Promise.race([
        pending,
        new Promise<null>((r) => setTimeout(() => r(null), Math.max(1, deadline - Date.now()))),
      ]);
      if (!chunk) continue;
      pending = null;
      if (chunk.done) return null;
      buffer += decoder.decode(chunk.value);
    }
    return null;
  }
  // The server starts the subscription once the stream is read; wait for its first chunk
  // (a keep-alive ping or an error) so events published right after this call are not missed.
  const firstChunk = await reader.read();
  if (!firstChunk.done) buffer += decoder.decode(firstChunk.value);
  return { next, close: () => reader.cancel() };
}

