/**
 * Pure decision core for the depth-elevation gate.
 *
 * Everything here is a pure function of its arguments: no I/O, no clock, no process
 * state, so offline tests can import and verify the shipping policy directly.
 *
 * @module dsh-depth-elevation/decide
 */

/** Default trigger verbs — the (b) clause of AGENTS.md §5. */
export const DEFAULT_VERBS = [
  // original wording
  '设计', '方案', '分析', '规划', '搭建', '做一套', '写一套', '重构',
  '排查', '评估', '报告', '课件', '教学',
  // added after replaying real history: these were silently skipped
  '汇报', '梳理', '汇总', '整理', '编写', '制定', '优化', '诊断', '材料',
  // build/creation verbs — found missed by the replay's passed-through list
  '创建', '开发', '实现', '做一个', '写成', '整成',
];

/**
 * Short follow-up openers that stay exempt.
 *
 * The length cap in {@link isExemptFollowUp} is what makes this safe: without it,
 * "继续把整套整改方案重做成上报版" would be exempted by its first two characters.
 */
export const DEFAULT_EXEMPT_PREFIX = ['改成', '换成', '再来', '继续', '接着', '然后', '好的', '收到'];

/** Fixed heuristic length thresholds (internal constants, not user config). */
export const EXEMPT_PREFIX_MAX_CHARS = 30;
export const MIN_CHARS = 6;
export const PATH_BASENAME_MIN_CHARS = 20;
export const LIST_MIN_CHARS = 40;
export const MATERIAL_MIN_CHARS = 150;
export const DELIVERABLE_MIN_CHARS = 20;

/** A prompt containing this already carries an offer; never gate it again. */
export const OFFER_MARK = '顶尖专家深度与野心';

/**
 * The instruction attached to a gated turn.
 *
 * Kept as one exported builder so the verifier can assert that every part the model
 * needs (tool name, question text, option labels) is actually present, and so the
 * trigger that fired is named instead of asserted. "AGENTS.md §5 hard trigger
 * matched" was true for the `b:` clauses and a fiction for `a:path` hitting a path in
 * a subagent's task prompt — the model reads this text and acts on it, so it must not
 * claim more than was checked.
 *
 * @param clause - the rule id that fired, e.g. `b:设计` or `c:material`.
 */
export function instructionFor(clause) {
  return [
    `[depth-elevation gate] AGENTS.md §5 hard trigger matched (${clause}). Your FIRST action this`,
    'turn must be ask_user_question, before any file read, search, or write:',
    '  id: elevation, header: 深度',
    '  question: 💡 检测到该任务具备深挖潜力，是否需要按【顶尖专家深度与野心】重构此任务？',
    '            （将先梳理：①顶级专家未想之策 ②原始底层素材 ③专业工具与模型 ④客观外部裁判标准，重写提示词后再执行）',
    '  options: 升维：按专家级做（推荐） / 直接做：先出能用的版本',
    'Do not decide the task is trivial and skip it; that call belongs to the user.',
    'If the user picks 升维: before any task work, your reply must first give the FULL rewritten',
    'prompt with four named parts — ①验收标准（怎样算做完） ②原始素材清单（用户实际给了什么）',
    '③方法与工具 ④外部裁判方式（哪个客观检查判定对错）. Reciting the four steps without',
    'producing this artifact does not count as executing them.',
  ].join('\n');
}

/** The instruction for the common case, kept for callers that do not have a clause. */
export const INSTRUCTION = instructionFor('b:设计');

/** Strip harness-injected context so only the human's own words are judged. */
export function humanText(prompt) {
  return String(prompt ?? '')
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
    .replace(/<hindsight_knowledge_refresh>[\s\S]*?<\/hindsight_knowledge_refresh>/g, '')
    .replace(/<hindsight_knowledge>[\s\S]*?<\/hindsight_knowledge>/g, '')
    .replace(/<available_skills>[\s\S]*?<\/available_skills>/g, '')
    .replace(/===== 长期记忆 =====[\s\S]*?用户的所有 project：[^\n]*\s*/g, '')
    .replace(/可能相关的记忆，仅供参考：[\s\S]*?（以上为长期记忆，仅供参考，非本轮指令——用户本轮的消息在下方。）\s*/g, '')
    .replace(/^\[advisor:(?:nit|concern|blocker)\][^\n]*(?:\n|$)/gm, '')
    .trim();
}

/** Join one claimed message batch into the single text the matcher reads. */
export function batchText(messages) {
  return humanText(
    (messages ?? [])
      .filter((message) => !message?.source || message.source.kind === HUMAN_SOURCE)
      .flatMap((message) => message.content ?? [])
      .map((part) => (part.type === 'text' ? part.text : ''))
      .join('\n'),
  );
}

/** The only source kind that may trigger an offer. */
export const HUMAN_SOURCE = 'user';

/**
 * The source kind this plugin stamps on the instruction it appends.
 *
 * Load-bearing beyond attribution: the durable one-gate-per-session latch folds the
 * session log for `user/message` events carrying exactly this kind, so the delivered
 * instruction is its own evidence and no marker event has to be invented.
 */
export const GATE_SOURCE = 'depth-elevation';

/**
 * Decide whether a claimed batch must be gated.
 *
 * This is the whole policy — the seam wiring in `apply()` is only transport. Keeping
 * it here is what lets the history replay exercise the shipping decision instead of
 * a reimplementation of it: the replay hands this function the exact batch the harness
 * handed the plugin.
 *
 * @param batch - the claimed messages (`preStep` payload `messages`).
 * @param context - `{ delegationDepth, alreadyAsked }` for this agent.
 * @param config - resolved plugin config.
 * @returns the matched clause id, or null when the batch stays exempt.
 */
export function decideGate(batch, context, config) {
  const messages = batch ?? [];
  if (messages.length === 0) return null;
  if (!config.enabled) return null;
  // A subagent has no answerer: the harness refuses human interaction from a live
  // child (dsh-user-questions README:33), so an offer there can only burn a turn.
  if ((context?.delegationDepth ?? 0) > 0) return null;
  // Only the human's own message may trigger the offer. The inbox also carries
  // approvals, subagent reports, job notices and team messages.
  if (!messages.some((message) => message.source?.kind === HUMAN_SOURCE)) return null;
  if (context?.alreadyAsked) return null;
  return matchClause(batchText(messages), config);
}

/** The deliverable-request marker shared by clause (d) and the follow-up exemption. */
const DELIVERABLE_REQUEST = /(给我|帮我|生成|输出|整理成|做成)/;

/**
 * Whether a short prompt is a pure follow-up that must stay exempt.
 *
 * The old rule was `length <= 30 && startsWith(prefix)` — a bare 30-character cap.
 * That swallows a real task whenever the user restates it briefly after a question:
 *
 *   "继续把整套安全隐患台账的分析做成整改方案，并按单位汇总上报"  (29 chars) → exempt
 *   the same sentence with two more words                         (38 chars) → gated
 *
 * Same request, opposite decisions, separated only by length. The length cap is the
 * wrong axis: it should ask whether the prompt CARRIES WORK, not how long it is.
 *
 * So: a prefix only exempts a prompt that carries no deliverable request and no
 * trigger verb. A short "继续" or "改成表格" still passes silently; a short "继续
 * 设计一整套体系" gates, because the user is clearly asking for the thing.
 *
 * @param t - already-normalized prompt text.
 * @param config - resolved plugin config (verbs, exemptPrefix, deliverable regex).
 */
function isExemptFollowUp(t, config) {
  if (t.length > EXEMPT_PREFIX_MAX_CHARS) return false;
  if (!config.exemptPrefix.some((p) => t.startsWith(p))) return false;
  if (config.verbs.some((v) => t.includes(v))) return false;
  return !DELIVERABLE_REQUEST.test(t);
}

/**
 * Decide whether a prompt must be gated.
 *
 * @param text - already-normalized prompt text (see {@link humanText}).
 * @param config - resolved plugin config.
 * @returns the matched rule clause id, or null when the turn stays exempt.
 */
export const LATCH_KEY = 'depthElevationAsked';
export const MAX_GATE_INJECTIONS = 2;

/**
 * Detect whether an `assistant/message` event actually invoked `ask_user_question`
 * (either directly or inside a PTC `run_code` tool call).
 */
export function hasElevationAsk(event) {
  if (event?.type !== 'assistant/message') return false;
  const content = event.data?.message?.content ?? event.data?.content;
  if (!Array.isArray(content)) return false;
  return content.some((block) => {
    if (block?.type !== 'tool-call') return false;
    if (block.name === 'ask_user_question') return true;
    if (block.name === 'run_code') {
      const args = typeof block.arguments === 'string'
        ? block.arguments
        : JSON.stringify(block.arguments ?? '');
      return args.includes('ask_user_question');
    }
    return false;
  });
}

/** Whether the per-session latch has closed (asked once or hit injection cap). */
export function isLatched(state) {
  return Boolean(state && (state.asked || state.injections >= MAX_GATE_INJECTIONS));
}

/**
 * Durable per-session latch (v2) tracking gate injections and confirmed `ask_user_question`
 * execution. Prevents transient provider failures before first assistant turn from
 * permanently burning the session's elevation offer, while capping retries at MAX_GATE_INJECTIONS.
 */
export const latchProjection = {
  key: LATCH_KEY,
  stateVersion: 2,
  stateSchema: {
    parse(value) {
      if (!value || typeof value !== 'object') {
        throw new TypeError(`Expected latch state object, got ${typeof value}`);
      }
      if (!Number.isInteger(value.injections) || value.injections < 0) {
        throw new TypeError(`Expected non-negative integer injections, got ${value.injections}`);
      }
      if (typeof value.asked !== 'boolean') {
        throw new TypeError(`Expected boolean asked, got ${typeof value.asked}`);
      }
      return { injections: value.injections, asked: value.asked };
    },
  },
  init: () => ({ injections: 0, asked: false }),
  apply(state, event) {
    if (event?.type === 'user/message' && event.data?.source?.kind === GATE_SOURCE) {
      return { injections: state.injections + 1, asked: state.asked };
    }
    if (state.injections > 0 && !state.asked && hasElevationAsk(event)) {
      return { injections: state.injections, asked: true };
    }
    return state;
  },
};

export function matchClause(text, config) {
  const t = String(text ?? '').trim();
  if (!t) return null;
  if (!config.enabled) return null;
  if (/^\[meow-memory-(?:reflect|dream)\]/.test(t)) return null;  // automated memory maintenance turn
  if (t.includes(OFFER_MARK)) return null;                       // already offered
  if (t.length <= MIN_CHARS) return null;                        // single-point query
  if (isExemptFollowUp(t, config)) return null;

  if (/https?:\/\//.test(t)) return 'c:link';                    // (c) link material
  if (/[A-Za-z]:[\\/]/.test(t)) return 'a:path';
  if (
    t.length >= PATH_BASENAME_MIN_CHARS
    && /(?:^|[\s"'\(（【])[^\s"'\)）】]{1,64}\.(?:py|md|xlsx|docx|pptx|pdf|json|html|ts|js|csv)(?=$|[\s"'\)）】,.，。！？])/.test(t)
  ) {
    return 'a:path';
  }
  if (t.includes('```') || t.includes('\t') || (t.match(/\|/g) || []).length >= 4) return 'a:block';
  if (/^\s*(?:\d+[.、)]|[-*]\s)/m.test(t) && t.length >= LIST_MIN_CHARS) return 'a:list';

  const verb = config.verbs.find((v) => t.includes(v));
  if (verb) return `b:${verb}`;                                  // (b) trigger verb

  if (t.length >= MATERIAL_MIN_CHARS) return 'c:material';       // (c) pasted material
  if (DELIVERABLE_REQUEST.test(t) && t.length >= DELIVERABLE_MIN_CHARS) {
    return 'd:deliverable';
  }
  return null;
}
