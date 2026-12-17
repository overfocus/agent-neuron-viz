// Loading a kept run: how much of it has arrived, as a person reads it. Pure, so it is tested without a page.

/** "Loading the run… 45%" when the size is known, else "Loading the run… 312 KB". */
export function progressText(what: string, received: number, total: number | null): string {
  if (total && total > 0) return `Loading ${what}… ${Math.min(100, Math.floor((received / total) * 100))}%`;
  return `Loading ${what}… ${Math.round(received / 1024).toLocaleString("en-US")} KB`;
}

/** A body that reports its bytes as they pass, unchanged. */
export function counted(body: ReadableStream<Uint8Array<ArrayBuffer>>, onBytes: (received: number) => void): ReadableStream<Uint8Array<ArrayBuffer>> {
  let received = 0;
  return body.pipeThrough(
    new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
      transform(chunk, out) {
        received += chunk.byteLength;
        onBytes(received);
        out.enqueue(chunk);
      },
    }),
  );
}
