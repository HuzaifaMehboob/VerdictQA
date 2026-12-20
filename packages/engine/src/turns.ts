import type { Ask } from './claude';
import { MaxTurnsError } from './claude';

/** Added to the prompt of the retry, so the model answers instead of reaching for tools. */
export const NO_TOOLS_NOTE =
  '\n\nNote: the earlier attempt used up its tool turns. Tools are off now: answer from the material above.';

/**
 * Wraps an {@link Ask} so a call with tools that runs out of turns is retried once,
 * without tools. The retry costs one more call; anything else is passed on.
 */
export function retryWithoutTools(ask: Ask, log: (line: string) => void = () => {}): Ask {
  return async (request) => {
    try {
      return await ask(request);
    } catch (error) {
      if (!(error instanceof MaxTurnsError) || !request.tools?.length) throw error;
      log(`${request.label ?? 'call'}: turn limit reached, retrying once without tools`);
      const { tools: _tools, maxTurns: _maxTurns, ...rest } = request;
      return ask({ ...rest, prompt: `${request.prompt}${NO_TOOLS_NOTE}` });
    }
  };
}
