/** Turns text into an estimated token count. Swappable for a real tokenizer. */
export type TokenCounter = (text: string) => number;

/** About 3.5 characters per token for code and English. */
export const estimateTokens: TokenCounter = (text) => Math.ceil(text.length / 3.5);

/** The estimate for text of a known length, without building the text. */
export const charsToTokens = (chars: number) => Math.ceil(chars / 3.5);
