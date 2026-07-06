/**
 * Streaming parser for lov-* action tags embedded in model prose (docs/03-agent-spec.md).
 * Feed deltas with push(); it emits prose text, action-start (header parsed) and
 * complete action events. <think>...</think> blocks (Qwen3 / DeepSeek-R1) are discarded.
 */

export interface Action {
  tag: string;
  attrs: Record<string, string>;
  body: string;
}

export type ParseEvent =
  | { type: "prose"; text: string }
  | { type: "action-start"; tag: string; attrs: Record<string, string> }
  | { type: "action"; action: Action }
  | { type: "parse-error"; message: string };

export const KNOWN_TAGS = [
  "lov-write",
  "lov-line-replace",
  "lov-view",
  "lov-search-files",
  "lov-rename",
  "lov-delete",
  "lov-copy",
  "lov-add-dependency",
  "lov-remove-dependency",
  "lov-read-console-logs",
  "lov-read-network-requests",
  "lov-read-build-errors",
];

const CANDIDATES = ["<lov-", "<think>", "</think>"];

type State = "PROSE" | "HEADER" | "BODY" | "THINK";

function decodeAttr(v: string) {
  return v
    .replace(/\\(["'\\])/g, "$1") // models often backslash-escape quotes inside attributes
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&");
}

export class TagStreamParser {
  private buf = "";
  private state: State = "PROSE";
  private tag = "";
  private attrs: Record<string, string> = {};

  push(delta: string): ParseEvent[] {
    this.buf += delta;
    const events: ParseEvent[] = [];
    let progressed = true;
    while (progressed) {
      progressed = false;
      if (this.state === "PROSE") progressed = this.stepProse(events);
      else if (this.state === "HEADER") progressed = this.stepHeader(events);
      else if (this.state === "BODY") progressed = this.stepBody(events);
      else if (this.state === "THINK") progressed = this.stepThink();
    }
    return events;
  }

  /** Flush at stream end; an unclosed tag becomes a parse-error the agent loop reports back. */
  end(): ParseEvent[] {
    const events: ParseEvent[] = [];
    if (this.state === "PROSE" && this.buf) {
      events.push({ type: "prose", text: this.buf });
    } else if (this.state === "HEADER" || this.state === "BODY") {
      events.push({
        type: "parse-error",
        message: `Stream ended inside <${this.tag || "tag"}> — the output was cut off (likely max_tokens). Re-emit that action completely.`,
      });
    }
    this.buf = "";
    this.state = "PROSE";
    return events;
  }

  private stepProse(events: ParseEvent[]): boolean {
    const lt = this.buf.indexOf("<");
    if (lt === -1) {
      if (this.buf) {
        events.push({ type: "prose", text: this.buf });
        this.buf = "";
      }
      return false;
    }
    if (lt > 0) {
      events.push({ type: "prose", text: this.buf.slice(0, lt) });
      this.buf = this.buf.slice(lt);
    }
    // buf now starts with '<'
    const isPrefix = CANDIDATES.some((c) => c.startsWith(this.buf.slice(0, c.length)) || this.buf.startsWith(c));
    if (this.buf.startsWith("<think>")) {
      this.buf = this.buf.slice("<think>".length);
      this.state = "THINK";
      return true;
    }
    if (this.buf.startsWith("</think>")) {
      this.buf = this.buf.slice("</think>".length); // stray close — drop it
      return true;
    }
    if (this.buf.startsWith("<lov-")) {
      this.state = "HEADER";
      return true;
    }
    if (isPrefix && this.buf.length < 8) return false; // wait for more input to disambiguate
    // not one of ours — emit '<' as prose and continue
    events.push({ type: "prose", text: "<" });
    this.buf = this.buf.slice(1);
    return true;
  }

  private stepHeader(events: ParseEvent[]): boolean {
    // find '>' outside quotes, honoring backslash-escaped quotes inside values
    let inQuote: string | null = null;
    let escaped = false;
    for (let i = 1; i < this.buf.length; i++) {
      const ch = this.buf[i];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === "\\") {
        escaped = true;
        continue;
      }
      if (inQuote) {
        if (ch === inQuote) inQuote = null;
      } else if (ch === '"' || ch === "'") {
        inQuote = ch;
      } else if (ch === ">") {
        const header = this.buf.slice(1, i); // without '<' and '>'
        this.buf = this.buf.slice(i + 1);
        const selfClosing = header.trimEnd().endsWith("/");
        const clean = selfClosing ? header.trimEnd().slice(0, -1) : header;
        const m = clean.match(/^([\w-]+)([\s\S]*)$/);
        this.tag = m ? m[1] : "";
        this.attrs = {};
        if (m) {
          const attrRe = /([\w_-]+)\s*=\s*("((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)')/g;
          let a;
          while ((a = attrRe.exec(m[2]))) this.attrs[a[1]] = decodeAttr(a[3] ?? a[4] ?? "");
        }
        if (!KNOWN_TAGS.includes(this.tag)) {
          events.push({ type: "parse-error", message: `Unknown tag <${this.tag}> — it was ignored. Use only the documented action tags.` });
          this.state = "PROSE";
          return true;
        }
        events.push({ type: "action-start", tag: this.tag, attrs: this.attrs });
        if (selfClosing) {
          events.push({ type: "action", action: { tag: this.tag, attrs: this.attrs, body: "" } });
          this.state = "PROSE";
        } else {
          this.state = "BODY";
        }
        return true;
      }
    }
    return false; // header incomplete, wait
  }

  private stepBody(events: ParseEvent[]): boolean {
    const close = `</${this.tag}>`;
    const idx = this.buf.indexOf(close);
    if (idx === -1) return false;
    let body = this.buf.slice(0, idx);
    this.buf = this.buf.slice(idx + close.length);
    if (body.startsWith("\n")) body = body.slice(1); // trim the newline right after '>'
    events.push({ type: "action", action: { tag: this.tag, attrs: this.attrs, body } });
    this.state = "PROSE";
    return true;
  }

  private stepThink(): boolean {
    const idx = this.buf.indexOf("</think>");
    if (idx === -1) {
      // keep only a small tail in case the close tag straddles chunks
      if (this.buf.length > 16) this.buf = this.buf.slice(-15);
      return false;
    }
    this.buf = this.buf.slice(idx + "</think>".length);
    this.state = "PROSE";
    return true;
  }
}
