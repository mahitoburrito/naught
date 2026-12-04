// Gemini models offered in the new-agent picker. Each runs as
// `gemini --model <id>` in a terminal session.
export interface GeminiModel { id: string; label: string; description: string }

export const GEMINI_MODELS: GeminiModel[] = [
  { id: "gemini-4-neon", label: "Neon", description: "Fast and cheaper. Good for most coding." },
  { id: "gemini-4-carbon", label: "Carbon", description: "Google's strongest. Slower, for the hardest work." },
];

export const DEFAULT_GEMINI_MODEL = GEMINI_MODELS[0].id;

const MODEL_FLAG = /(?:^|\s)(?:--model|-m)(?:=|\s+)(['"]?)([A-Za-z0-9][A-Za-z0-9._:/-]*)\1(?=\s|$)/;

/** The model named by `--model x`, `--model=x` or `-m x` in the arguments, if any. */
export function geminiModelFromArgs(args: string): string | null {
  return MODEL_FLAG.exec(args)?.[2] ?? null;
}

/** The arguments with their model flag set to `model`, keeping every other flag. */
export function withGeminiModel(args: string, model: string): string {
  const flag = `--model ${model}`;
  const match = MODEL_FLAG.exec(args);
  if (!match) return args.trim() ? `${flag} ${args.trim()}` : flag;
  const start = match.index + (match[0].length - match[0].trimStart().length);
  return `${args.slice(0, start)}${flag}${args.slice(match.index + match[0].length)}`.trim();
}
