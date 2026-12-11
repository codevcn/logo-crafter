import type { Readable } from "node:stream";
import { validateCredentialValue } from "../../config/credentials.js";
import { AppError } from "../../errors/codes.js";

const MAX_STDIN_CREDENTIAL_BYTES = 64 * 1024;
const UTF8_FATAL_DECODER = new TextDecoder("utf-8", { fatal: true });

export interface TtyReadableStream extends Readable {
  isTTY?: boolean;
  isRaw?: boolean;
  setRawMode?: (mode: boolean) => this;
}

export interface TtyWritableStream {
  isTTY?: boolean;
  write: (chunk: string) => unknown;
}

export function isInteractiveCredentialTty(
  stdin: Pick<TtyReadableStream, "isTTY"> = process.stdin,
  stderr: Pick<TtyWritableStream, "isTTY"> = process.stderr,
  stdout: Pick<TtyWritableStream, "isTTY"> = process.stdout,
): boolean {
  return Boolean(stdin.isTTY === true && (stderr.isTTY === true || stdout.isTTY === true));
}

export function readBoundedStdinCredentialsText(
  stdin: Readable = process.stdin,
  maxBytes = MAX_STDIN_CREDENTIAL_BYTES,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const cleanup = () => {
      stdin.off("data", onData);
      stdin.off("end", onEnd);
      stdin.off("error", onError);
      try {
        stdin.pause();
      } catch {
        // ignore pause failures on closed streams
      }
    };

    const fail = (err: AppError) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const onData = (chunk: Buffer | string) => {
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      totalBytes += buf.byteLength;
      if (totalBytes > maxBytes) {
        fail(
          new AppError(
            "INVALID_INPUT",
            `Credentials stdin input exceeds maximum ${maxBytes} bytes.`,
          ),
        );
        return;
      }
      chunks.push(buf);
    };

    const onEnd = () => {
      if (settled) return;
      settled = true;
      cleanup();
      let decoded: string;
      try {
        decoded = UTF8_FATAL_DECODER.decode(Buffer.concat(chunks));
      } catch {
        reject(new AppError("INVALID_INPUT", "Credentials stdin input must be valid UTF-8 text."));
        return;
      }
      if (decoded.trim().length === 0) {
        reject(new AppError("INVALID_INPUT", "No credentials supplied on stdin."));
        return;
      }
      resolve(decoded);
    };

    const onError = () => {
      fail(new AppError("IO_ERROR", "Failed to read credentials from stdin."));
    };

    stdin.on("data", onData);
    stdin.once("end", onEnd);
    stdin.once("error", onError);
    stdin.resume();
  });
}

/**
 * Prompt interactively on a TTY without ever writing the API Token to stdout or echoing raw token chars.
 */
export async function promptCredentialsTty(options?: {
  stdin?: TtyReadableStream;
  stderr?: (text: string) => void;
}): Promise<{ accountId: string; apiToken: string }> {
  const stdin = options?.stdin ?? (process.stdin as TtyReadableStream);
  const writeErr = options?.stderr ?? ((text: string) => process.stderr.write(text));

  let pending = "";
  let pendingSkipLeadingLf = false;

  const readLineRaw = (promptLabel: string, masked: boolean): Promise<string> =>
    new Promise((resolve, reject) => {
      const chars: string[] = [];
      let inEscSeq = false;
      let skipNextLf = pendingSkipLeadingLf;
      pendingSkipLeadingLf = false;
      let settled = false;
      const hadRawMode = typeof stdin.setRawMode === "function";
      const prevRaw = Boolean(stdin.isRaw);

      const cleanup = () => {
        stdin.off("data", onData);
        stdin.off("end", onEnd);
        stdin.off("error", onError);
        if (hadRawMode) {
          try {
            stdin.setRawMode!(prevRaw);
          } catch {
            // ignore raw-mode restore failure
          }
        }
        try {
          stdin.pause();
        } catch {
          // ignore
        }
      };

      const finishResolve = (value: string, remainder: string) => {
        if (settled) return;
        settled = true;
        pending = remainder;
        cleanup();
        resolve(value);
      };

      const finishReject = (err: AppError) => {
        if (settled) return;
        settled = true;
        pending = "";
        cleanup();
        reject(err);
      };

      const processText = (inputText: string) => {
        for (let i = 0; i < inputText.length; i++) {
          const ch = inputText[i]!;

          if (skipNextLf) {
            skipNextLf = false;
            if (ch === "\n") continue;
          }

          if (inEscSeq) {
            const code = ch.charCodeAt(0);
            if (code >= 0x40 && code <= 0x7e) {
              inEscSeq = false;
            }
            continue;
          }

          if (ch === "\u001b") {
            const next = inputText[i + 1];
            if (next === "[") {
              inEscSeq = true;
              i += 1;
            }
            continue;
          }

          if (ch === "\u0003") {
            writeErr("\n");
            finishReject(new AppError("INVALID_INPUT", "Interactive credential setup cancelled."));
            return;
          }

          if (ch === "\u0004") {
            writeErr("\n");
            if (chars.length === 0) {
              finishReject(new AppError("INVALID_INPUT", "Interactive credential setup cancelled."));
              return;
            }
            finishResolve(chars.join(""), inputText.slice(i + 1));
            return;
          }

          if (ch === "\r" || ch === "\n") {
            let rem = inputText.slice(i + 1);
            if (ch === "\r") {
              if (rem.startsWith("\n")) {
                rem = rem.slice(1);
              } else if (rem.length === 0) {
                pendingSkipLeadingLf = true;
              }
            }
            writeErr("\n");
            finishResolve(chars.join(""), rem);
            return;
          }

          if (ch === "\u0008" || ch === "\u007f") {
            if (chars.length > 0) {
              chars.pop();
              writeErr("\b \b");
            }
            continue;
          }

          const code = ch.charCodeAt(0);
          if (code < 0x20 || code === 0x7f) {
            continue;
          }

          chars.push(ch);
          writeErr(masked ? "*" : ch);
        }
      };

      const onData = (chunk: Buffer | string) => {
        const str = typeof chunk === "string" ? chunk : chunk.toString("utf8");
        processText(str);
      };

      const onEnd = () => {
        if (chars.length > 0) {
          writeErr("\n");
          finishResolve(chars.join(""), "");
          return;
        }
        finishReject(new AppError("INVALID_INPUT", "Interactive credential input ended unexpectedly."));
      };

      const onError = () => {
        finishReject(new AppError("IO_ERROR", "Failed to read interactive credential input."));
      };

      writeErr(promptLabel);
      if (hadRawMode) {
        try {
          stdin.setRawMode!(true);
        } catch {
          // Proceed cleanly if mock stream rejects raw-mode switch
        }
      }
      stdin.on("data", onData);
      stdin.once("end", onEnd);
      stdin.once("error", onError);
      stdin.resume();

      if (pending.length > 0) {
        const queued = pending;
        pending = "";
        processText(queued);
      }
    });

  const rawAccountId = await readLineRaw("Cloudflare Account ID: ", false);
  const accountId = validateCredentialValue(rawAccountId, "Cloudflare Account ID");
  const rawApiToken = await readLineRaw("Cloudflare API Token (hidden): ", true);
  const apiToken = validateCredentialValue(rawApiToken, "Cloudflare API Token");
  return { accountId, apiToken };
}
