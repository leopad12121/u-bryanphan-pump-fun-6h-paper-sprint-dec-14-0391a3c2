// Entry point for the pumpfun-replay/v2 harness: speak the protocol on
// stdin/stdout via the vendored SDK shim, with all decisions in strategy.ts.

import { runBot } from './vendor/makefun-bot.ts';
import { Sniper } from './strategy.ts';

const sniper = new Sniper();

await runBot({
  onBatch: (state, batch) => sniper.onBatch(state, batch),
});
