/** Strip framed terminal metadata before it reaches terminal replay and xterm. */
export class TerminalFrameDecoder {
  private pending = "";

  constructor(private readonly prefix: string, private readonly receive: (data: unknown) => void) {}

  feed(chunk: string): string {
    this.pending += chunk;
    let output = "";
    for (;;) {
      const start = this.pending.indexOf(this.prefix);
      if (start < 0) {
        let keep = Math.min(this.pending.length, this.prefix.length - 1);
        while (keep > 0 && !this.prefix.startsWith(this.pending.slice(-keep))) keep--;
        output += this.pending.slice(0, this.pending.length - keep);
        this.pending = this.pending.slice(this.pending.length - keep);
        return output;
      }
      output += this.pending.slice(0, start);
      this.pending = this.pending.slice(start);
      const end = this.pending.indexOf("\x07", this.prefix.length);
      if (end < 0) {
        if (this.pending.length > 65_536) this.pending = "";
        return output;
      }
      const encoded = this.pending.slice(this.prefix.length, end);
      this.pending = this.pending.slice(end + 1);
      if (encoded.length > 65_536 || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) continue;
      try { this.receive(JSON.parse(Buffer.from(encoded, "base64").toString("utf8"))); }
      catch { /* Malformed terminal metadata must not affect the terminal. */ }
    }
  }
}
