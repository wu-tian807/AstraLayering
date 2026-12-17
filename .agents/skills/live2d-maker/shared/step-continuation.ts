import type { PromptRound } from './prompt-rounds.ts';

type RunRound<Round extends PromptRound = PromptRound> = (round: Round, position: { first: boolean; last: boolean }) => Promise<void>;

// Adapters provide the session-bound call and their completion fact. A later
// round can only run after the earlier one has published that fact.
export async function runContinuation<Round extends PromptRound>(options: {
  rounds: readonly Round[];
  completed: readonly string[];
  run: RunRound<Round>;
  commit(round: Round): Promise<void>;
  signal?: AbortSignal;
}): Promise<void> {
  for (let index = options.completed.length; index < options.rounds.length; index++) {
    const round = options.rounds[index];
    options.signal?.throwIfAborted();
    await options.run(round, { first: index === 0, last: index + 1 === options.rounds.length });
    options.signal?.throwIfAborted();
    await options.commit(round);
  }
}
