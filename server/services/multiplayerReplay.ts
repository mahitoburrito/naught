export function stripUnsafeTerminalControls(value: string, keepSgr = false): string {
  let result = "";
  for (let index = 0; index < value.length;) {
    const code = value.charCodeAt(index);
    if (code === 0x1b) {
      const family = value[index + 1];
      if (family === "[") {
        let end = index + 2;
        while (end < value.length && !/[\x40-\x7e]/.test(value[end])) end++;
        if (end >= value.length) break;
        const sequence = value.slice(index, end + 1);
        if (keepSgr && value[end] === "m" && /^\x1b\[[0-9;:?]*m$/.test(sequence)) {
          result += sequence;
        }
        index = end + 1;
        continue;
      }
      if (family === "]" || family === "P" || family === "_" || family === "^" || family === "X") {
        index += 2;
        while (index < value.length) {
          if (value.charCodeAt(index) === 0x07) {
            index++;
            break;
          }
          if (value.charCodeAt(index) === 0x1b && value[index + 1] === "\\") {
            index += 2;
            break;
          }
          index++;
        }
        continue;
      }
      // Fe/charset/two-byte escape.
      index += Math.min(2, value.length - index);
      continue;
    }
    if (code === 0x9b) {
      let end = index + 1;
      while (end < value.length && !/[\x40-\x7e]/.test(value[end])) end++;
      if (end >= value.length) break;
      const sequence = value.slice(index, end + 1);
      if (keepSgr && value[end] === "m" && /^\x9b[0-9;:?]*m$/.test(sequence)) result += sequence;
      index = end + 1;
      continue;
    }
    if (code < 0x20 && code !== 0x08 && code !== 0x09 && code !== 0x0a && code !== 0x0d) {
      index++;
      continue;
    }
    if (code === 0x7f) {
      index++;
      continue;
    }
    result += value[index];
    index++;
  }
  return result;
}

/**
 * Active CLI agents commonly redraw a primary-screen frame with CSI 2 J.
 * For those explicitly marked blocks, bytes before the last complete full
 * erase are an obsolete frame rather than history. Ordinary shell output does
 * not opt in and therefore keeps its existing clear/scrollback semantics.
 */
export function compactTerminalFrameRedraws(value: string): string {
  let lastClearEnd = 0;
  for (let index = 0; index < value.length;) {
    const code = value.charCodeAt(index);
    const csiLength = code === 0x9b ? 1 : code === 0x1b && value[index + 1] === "[" ? 2 : 0;
    if (!csiLength) {
      index++;
      continue;
    }
    const parameterStart = index + csiLength;
    let end = parameterStart;
    while (end < value.length && !/[\x40-\x7e]/.test(value[end])) end++;
    if (end >= value.length) break;
    if (value[end] === "J") {
      const parameters = value.slice(parameterStart, end).replace(/^[?>!]+/, "");
      const mode = parameters.split(";", 1)[0] || "0";
      if (mode === "2") lastClearEnd = end + 1;
    }
    index = end + 1;
  }
  return lastClearEnd > 0 ? value.slice(lastClearEnd) : value;
}

/**
 * Applies the terminal's most important destructive text controls so progress
 * redraws and backspaces become readable instead of leaking cursor artifacts.
 */
export function terminalOutputToPlainText(
  value: string,
  options: { frameRedrawsInPlace?: boolean } = {},
): string {
  const source = options.frameRedrawsInPlace ? compactTerminalFrameRedraws(value) : value;
  const input = stripUnsafeTerminalControls(source, false);
  const lines: string[] = [];
  let line: string[] = [];
  let cursor = 0;
  let lastWasCarriageReturn = false;

  const finishLine = () => {
    lines.push(line.join("").replace(/\s+$/g, ""));
    line = [];
    cursor = 0;
  };

  for (const character of input) {
    if (character === "\r") {
      cursor = 0;
      lastWasCarriageReturn = true;
      continue;
    }
    if (character === "\n") {
      finishLine();
      lastWasCarriageReturn = false;
      continue;
    }
    lastWasCarriageReturn = false;
    if (character === "\b") {
      cursor = Math.max(0, cursor - 1);
      continue;
    }
    if (character === "\t") {
      const spaces = 8 - (cursor % 8);
      for (let offset = 0; offset < spaces; offset++) line[cursor++] = " ";
      continue;
    }
    line[cursor++] = character;
  }
  if (line.length || lastWasCarriageReturn) finishLine();

  while (lines[0] === "") lines.shift();
  while (lines[lines.length - 1] === "") lines.pop();
  return lines.join("\n");
}
