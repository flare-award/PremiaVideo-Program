import advanced from './advanced.mjs';
import holdPause from './holdFlow.mjs';
import pauseFlow from './pauseFlow.mjs';
import smoke from './smoke.mjs';

/** Все сценарии: { id, title, run(ctx) }. */
export const scenarios = [smoke, ...pauseFlow, ...advanced, holdPause];
