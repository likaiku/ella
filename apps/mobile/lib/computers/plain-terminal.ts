const ESC = 0x1b;
const BEL = 0x07;
const NEWLINE = 0x0a;
const TAB = 0x09;
const CARRIAGE_RETURN = 0x0d;
const DELETE = 0x7f;

/**
 * The text of a shell's output, without the escape sequences a terminal would interpret. The
 * computer's shell runs with `TERM=xterm-256color`, so its output carries colour and cursor
 * movement; a phone view that cannot draw a grid shows the words instead.
 */
export function plainTerminalText(output: string): string {
  let text = "";
  for (let index = 0; index < output.length; index += 1) {
    const code = output.charCodeAt(index);
    if (code === ESC) {
      index = scanEscape(output, index).end;
      continue;
    }
    if (code === CARRIAGE_RETURN) {
      // A shell ends its lines with \r\n; either form is one line break here.
      if (output.charCodeAt(index + 1) === NEWLINE) index += 1;
      text += "\n";
      continue;
    }
    if (code === NEWLINE || code === TAB) {
      text += output[index];
      continue;
    }
    // Every other control byte is something a terminal would act on, not show.
    if (code < 0x20 || code === DELETE) continue;
    text += output[index];
  }
  return text;
}

/**
 * Splits output into text that is safe to show and a trailing partial escape to hold until the
 * rest of it arrives, so a sequence split across two frames is never shown as characters.
 */
export function splitTerminalChunk(carry: string, chunk: string): { text: string; carry: string } {
  const combined = carry + chunk;
  const start = combined.lastIndexOf("\u001b");
  if (start !== -1 && !scanEscape(combined, start).complete) {
    return { text: plainTerminalText(combined.slice(0, start)), carry: combined.slice(start) };
  }
  return { text: plainTerminalText(combined), carry: "" };
}

/** Keeps the end of a long session, which is what a phone can show and scroll. */
export function keepTerminalTail(text: string, limit = 100_000): string {
  if (text.length <= limit) return text;
  const start = text.length - limit;
  if (text[start - 1] === "\n") return text.slice(start);
  const line = text.indexOf("\n", start);
  return line === -1 ? text.slice(start) : text.slice(line + 1);
}

/** Where the escape starting at `start` ends, and whether its last byte has arrived. */
function scanEscape(text: string, start: number): { end: number; complete: boolean } {
  const kind = text[start + 1];
  if (kind === undefined) return { end: start, complete: false };
  if (kind === "[") {
    for (let index = start + 2; index < text.length; index += 1) {
      const code = text.charCodeAt(index);
      if (code >= 0x40 && code <= 0x7e) return { end: index, complete: true };
    }
    return { end: text.length - 1, complete: false };
  }
  if (kind === "]") {
    for (let index = start + 2; index < text.length; index += 1) {
      const code = text.charCodeAt(index);
      if (code === BEL) return { end: index, complete: true };
      if (code === ESC && text[index + 1] === "\\") return { end: index + 1, complete: true };
    }
    return { end: text.length - 1, complete: false };
  }
  return { end: start + 1, complete: true };
}
