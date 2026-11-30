/**
 * dsh-depth-elevation — enforce AGENTS.md §5 (主动升维询问机制) at the harness
 * level via `agent/pre-step` using `additionalContext` semantics (never `reject`).
 *
 * @module dsh-depth-elevation
 */

import { createUserMessage } from '@deepseek-ai/dsh-llm';
import z from '@deepseek-ai/schemastery';

import {
  DEFAULT_EXEMPT_PREFIX,
  DEFAULT_VERBS,
  EXEMPT_PREFIX_MAX_CHARS,
  GATE_SOURCE,
  LATCH_KEY,
  decideGate,
  instructionFor,
  isLatched,
  latchProjection,
} from './decide.js';

export {
  INSTRUCTION,
  LATCH_KEY,
  MAX_GATE_INJECTIONS,
  batchText,
  decideGate,
  hasElevationAsk,
  instructionFor,
  isLatched,
  latchProjection,
  matchClause,
} from './decide.js';

export const name = 'depth-elevation';
export const inject = ['agents', 'sessions', 'sessionProjections'];

export const Config = z.object({
  enabled: z.boolean().default(true)
    .description('Gate substantive prompts. Turn off to disable the plugin without unmounting it.'),
  verbs: z.array(z.string()).default(DEFAULT_VERBS)
    .description('Clause (b) trigger verbs — a prompt containing any of these gates.'),
  exemptPrefix: z.array(z.string()).default(DEFAULT_EXEMPT_PREFIX)
    .description(`Short follow-ups (<=${EXEMPT_PREFIX_MAX_CHARS} chars) starting with these never gate.`),
});



export function apply(ctx, config) {
  const resolved = {
    enabled: config?.enabled ?? true,
    verbs: config?.verbs ?? DEFAULT_VERBS,
    exemptPrefix: config?.exemptPrefix ?? DEFAULT_EXEMPT_PREFIX,
  };

  // Register durable projection when host provides sessionProjections; otherwise
  // fall back to a process-local Set (older hosts and unit-test stubs).
  const hasProjections = typeof ctx.sessionProjections?.register === 'function';
  let latch;
  const latchPromise = hasProjections
    ? Promise.resolve(ctx.sessionProjections.register(latchProjection))
      .then((h) => (latch = h))
      .catch((error) => {
        ctx.logger?.error?.('depth-elevation: failed to register latch projection', error);
        return undefined;
      })
    : Promise.resolve(undefined);
  const fallbackAsked = new Set();
  const inFlight = new Set();

  ctx.on('agent/pre-step', async ({ agent, messages }, next) => {
    const key = agent?.id;
    if (key !== undefined && inFlight.has(key)) return next();

    const session = key === undefined ? undefined : ctx.sessions?.get?.(key);
    const header = session?.header;
    const isChild = header
      ? header.origin === 'subagent' || (header.delegationDepth ?? 0) > 0
      : (typeof ctx.agents?.roots === 'function'
        ? !ctx.agents.roots().some((root) => root?.id === key)
        : false);

    if (hasProjections && latch === undefined) {
      try { latch = await latchPromise; } catch { /* fail open if projection setup errored */ }
    }
    const useDurable = hasProjections && session !== undefined;
    const latchState = useDurable
      ? (typeof latch?.stateOf === 'function'
        ? latch.stateOf(session)
        : ctx.sessionProjections?.stateOf?.(session, LATCH_KEY))
      : undefined;
    const alreadyAsked = useDurable
      ? isLatched(latchState)
      : (key !== undefined && fallbackAsked.has(key));

    const clause = decideGate(messages, { delegationDepth: isChild ? 1 : 0, alreadyAsked }, resolved);
    if (clause === null) return next();

    if (key !== undefined) inFlight.add(key);
    try {
      const downstream = await next();
      if (downstream.kind !== 'enter') return downstream;
      if (!useDurable && key !== undefined) fallbackAsked.add(key);
      ctx.logger?.debug?.(`depth-elevation: gated turn (${clause})`);
      return {
        ...downstream,
        messages: [
          ...downstream.messages,
          createUserMessage({
            content: [{ type: 'text', text: instructionFor(clause) }],
            source: { kind: GATE_SOURCE },
          }),
        ],
      };
    } finally {
      if (key !== undefined) inFlight.delete(key);
    }
  });
}
