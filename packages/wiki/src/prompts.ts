import { createInterface } from "node:readline";

export async function withPrompts<T>(run: (ask: (question: string, fallback?: string) => Promise<string>) => Promise<T>) {
  const terminal = createInterface({ input: process.stdin, output: process.stderr, terminal: false });
  const lines = terminal[Symbol.asyncIterator]();
  try {
    return await run(async (question, fallback) => {
      process.stderr.write(fallback ? `${question} [${fallback}]: ` : `${question}: `);
      const answer = await lines.next();
      if (answer.done) throw new Error("Interactive operation cancelled before making changes.");
      return answer.value.trim() || fallback || "";
    });
  } finally {
    terminal.close();
  }
}
