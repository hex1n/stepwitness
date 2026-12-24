// The conclusion at the head of a report: worked out from the same judgement as facts.md, written into the report by the
// final close, and compared there with what the rest of the report claims in blanket terms.
import { assertionText, assertionsOf, missingNumbers, scenarioSummary, verdictLabel } from './scenario-view.mjs';
import { scenariosOf } from './results.mjs';

const START = '<!-- stepwitness:conclusion 由 results close 写入，改动会被覆盖 -->', END = '<!-- /stepwitness:conclusion -->';
const LISTED = 6;
const CASES = { passed: '通过', failed: '失败', blocked: '受阻', unverified: '未验证', skipped: '跳过' };
const oneLine = (t, n = 240) => { const s = String(t).replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n)}……` : s; };
const list = (title, all, where) => (all.length ? [`- ${title}（${all.length}）：`, ...all.slice(0, LISTED).map((x) => `  - ${oneLine(x)}`), ...(all.length > LISTED ? [`  - 另有 ${all.length - LISTED} 项，见${where}`] : [])] : []);

/**
 * What a reconciled run comes to: { state, sentence, passed, lines }. `r` is what the close reconciled; `facts` names facts.md for
 * the reader. state: 'failed' when something contradicts its expectation, else 'unverifiable' with a gap, else 'incomplete'
 * when something is not done, not reached or passed with a limit, else 'passed'.
 */
export function conclusionOf(r, facts) {
  const where = /^[\x20-\x7e]/.test(facts) ? ` ${facts}` : facts;
  const scenes = scenariosOf({ items: r.scopeItems ?? [] }).map((scene) => ({ scene, verdict: r.states.get(scene.id) }));
  const name = ({ id, name: n }) => (n && n !== id ? `${id} ${n}` : id), only = (records, status) => records.filter((x) => x.a.status === status);
  const failedScenes = scenes.filter((x) => x.verdict.state === 'failed'), shown = new Set(failedScenes.flatMap((x) => x.verdict.cases));
  const failedCases = r.judged.filter((s) => s.status === 'failed' && !shown.has(s));
  const failed = [...failedScenes.map(({ scene, verdict }) => `${name(scene)}：${scene.expect}。${assertionText(only(assertionsOf(scene, verdict.cases), 'failed'))}`),
    ...failedCases.map((s) => `用例 ${s.title}：${assertionText(only(s.asserted.map((a) => ({ record: s, a })), 'failed')) || s.id}`)];
  // A pass that rests on a stand-in, on the code itself or on an empty comparison is not the pass that was asked for.
  const limited = r.judged.filter((s) => s.status === 'passed' && (s.limits.length || s.class !== 'real')).map((s) => `用例 ${s.id}：${[...s.limits, ...(s.class === 'real' ? [] : [s.class])].join('、')}`);
  // A case that left its scenario open is named with that scenario, once.
  const lacking = scenes.filter((x) => !['passed', 'failed', 'unlinked'].includes(x.verdict.state));
  const waiting = scenes.filter((x) => x.verdict.state === 'unlinked').map(({ scene, verdict }) => `${name(scene)}：${verdict.missing.join('、')}`);
  // An attempt that broke off is not counted once the case ran to its end. A reader still sees that it took more than one.
  const resumed = r.retried.filter((x) => x.brokeOff).map((x) => `用例 ${x.id}：${x.attempts.map((a) => `${a.file} ${CASES[a.status]}`).join('，')}`);
  const told = [...scenes.map(({ scene }) => `scenario ${scene.id}:`), ...r.judged.filter((s) => lacking.some(({ scene }) => s.covers?.includes(scene.id))).map((s) => `${s.id}: ${s.status}`)];
  const open = [...lacking.map(({ scene, verdict }) => `${name(scene)}：${verdictLabel(verdict)}`), ...r.unfinished.filter((u) => !told.some((t) => u.startsWith(t)))];
  const gaps = r.gaps.map((g) => `${g.topic}: ${g.detail}${g.ids ? ` -- ${g.ids.slice(0, 3).join('; ')}${g.ids.length > 3 ? '……' : ''}` : ''}`);
  const numbers = scenes.flatMap(({ scene, verdict }) => { const n = missingNumbers(scene, verdict); return n.length ? [`${name(scene)}：预期里的 ${n.join('、')} 不在断言的值里`] : []; });
  const doubt = numbers.length ? `；其中 ${numbers.length} 个场景的断言里找不到预期写的数字，先核对再采信` : '';
  const wrong = [...(failedScenes.length ? [`${failedScenes.length} 个场景`] : []), ...(failedCases.length ? [`${failedCases.length} 条用例`] : [])].join('和');
  const link = waiting.length ? [`${waiting.length} 个场景的用例通过，待写明由哪条检查证明`] : [];
  const rest = [...(gaps.length ? [`有 ${gaps.length} 处核对缺口，没有证据支撑的部分不能当作通过`] : []), ...(open.length ? [`${open.length} 项没有完成或没有验到`] : []), ...link];
  const state = failed.length ? 'failed' : gaps.length ? 'unverifiable' : open.length || limited.length || waiting.length ? 'incomplete' : 'passed';
  const sentence = {
    failed: () => `有失败：${wrong}与预期不符${rest.length ? `；另外${rest.join('，')}` : ''}。`,
    unverifiable: () => `无法核实：${rest.join('，')}。`,
    incomplete: () => `没有发现失败，但没有验全：${[...(open.length ? [`${open.length} 项没有完成或没有验到`] : []), ...link, ...(limited.length ? [`${limited.length} 条通过的用例证据受限`] : [])].join('，')}${doubt}。`,
    passed: () => `要求验的 ${scenes.length || r.judged.length} ${scenes.length ? '个场景' : '条用例'}都通过：系统的答复与用例断言一致${doubt}。`,
  }[state]();
  const reached = ['operation', 'control'].filter((k) => r.cov?.[k]).map((k) => `${k === 'operation' ? '接口到达' : '控件操作'} ${r.cov[k].tested}/${r.cov[k].total}`);
  return { state, sentence, passed: Math.max(r.counts.passed, r.scenarioCounts?.passed ?? 0), lines: [
    ...(scenes.length ? [`- ${scenarioSummary(r.scenarioCounts)}`] : []),
    `- 用例共 ${r.counts.selected} 条，${Object.entries(CASES).map(([k, v]) => `${v} ${r.counts[k]}`).join('，')}${reached.length ? `；${reached.join('，')}` : ''}`,
    ...list('失败', failed, where), ...list('没有完成或没有验到', open, where), ...list('用例通过，待写明由哪条检查证明', waiting, where), ...list('通过但证据受限', limited, where), ...list('补跑后才有结论', resumed, where), ...list('核对缺口', gaps, where),
    ...list('预期和断言可能不是一个意思，请核对', numbers, where),
    `- 每个用例断言了什么、出处是什么，见${where}。断言写得对不对，工具不判断。`,
  ] };
}

/** The conclusion as Markdown lines, without the marks that a report carries. */
export const conclusionLines = (c) => ['## 结论', '', `**${c.sentence}**`, '', ...c.lines];

// ---------- the report ----------

const OWN_HEADING = /^ {0,3}#{1,6}\s*(?:[\d一二三四五六七八九十]+\s*[.、)）]\s*)?(?:(?:总体|整体|最终|测试|验收|本轮|验证)的?)?(?:结论|总结|conclusions?|verdict)\s*[:：]?\s*#*\s*$/i;
// “通过”also means "by way of", as in 所有请求都通过网关: it is a verdict only where the clause ends with it.
const ALL_PASSED = /(?:全部|全都|所有|均|都)[^|]{0,14}?(?:通过了?(?:验证|测试|验收|校验|检查)?|符合预期|与预期一致)(?=[^\p{L}\p{N}]*$)|一切正常|零缺陷|验收(?:已经?|测试|全部)?(?:通过|合格)|\ball\b[^|]{0,40}?\bpass(?:ed|es)?\b(?!\s+(?:through|by|via|to|on|over)\b)|\beverything (?:works|pass(?:ed|es))\b/iu;
// The words that a claim about the whole run is made of. A clause that holds any other word names its own part: 查询类用例全部通过.
const WHOLE = /本次|这次|此次|本轮|这轮|当前|目前|现在|至此|最终|最后|整体|总体|综上|因此|所以|经过?|用例|场景|接口|测试|验证|验收|回归|自动化|端到端|功能|流程|业务|检查|校验|核对|项目?|结果|结论|表明|显示|说明|完成|执行|运行|全部|全都|所有|已经|而且|并且|通过|符合|预期|一致|合格|要求|需求|系统|请求|操作|控件|页面|模块|版本|改动|总共|以上|上述|一切|正常|零缺陷|我们|认为|确认|可以|[条个跑完全均都已了的也并且皆与共计各每我说即是为和及]|\b(?:all|every|everything|the|of|them|these|those|our|its?|tests?|cases?|checks?|scenarios?|operations?|interfaces?|apis?|endpoints?|suites?|steps?|runs?|ran|items?|results?|ha(?:s|ve|d)|be|been|is|are|was|were|now|we|so|and|overall|finally|in|total|successfully|pass(?:ed|es)?|works?|fine|as|expected|planned|selected|automated|functional|regression|this|verification|acceptance)\b/giu;
const partOf = (clause) => clause.replace(WHOLE, '').replace(/[^\p{L}]/gu, '');
const NOT_ALL = /不|未|没|无法|是否|能否|并非|除|其余|其他|其它|剩下|\bnot\b|n't\b|\bno\b|\bnever\b|\bexcept\b|\bother\b|\brest\b|\bremaining\b/i;
// 发布 and "release" are also what the users of a product do. They are a go-ahead only for a release: nothing else follows as
// the object (可以发布评论), and for 发布 what comes before is a version, the work or its acceptance (not 用户可以发布).
const SHIP_END = String.raw`(?=(?:了|吧)?\s*(?:$|[|)）\]】}”」』’:：(（…—-]|["'](?![\p{L}\p{N}]))|\s*(?:使用|运行|上线|到?(?:生产|线上|正式|外网)|(?:这个|这一|本次|本轮|此|该|新)?(?:版本|改动|功能|需求)(?!的)|v?\d))`;
const MAY = String.raw`(?:可以?|能够?|建议|允许|准予|同意)\s*(?:直接|放心|正式|立即|按期)?\s*`;
const MAY_SHIP = new RegExp(String.raw`${MAY}(?:上线|发版|投产)${SHIP_END}|(?:^|\||(?:版本|功能|流程|系统|需求|改动|代码|服务|项目|应用|分支|本次|本轮|整体|总体|因此|所以|综上|目前|现在|均|都|我们?|认为|正常|(?:验证|测试|验收|检查)(?:已经?|全部)?(?:完成|完毕|通过|结束|合格)|\d)\s*(?:已经?|也|就)?)\s*[:：]?\s*${MAY}发布${SHIP_END}|\b(?:ready|safe|ok|okay|good|cleared)\s+(?:to|for)\s+(?:ship|release|deploy|launch|go live|production)\b(?!\s+(?:an?|their|his|her|your|new|orders?|drafts?)\b)`, 'iu');
const CONDITION = /后|才|若|如果|除非|待|等|前提|之前|\bonce\b|\bafter\b|\bif\b|\buntil\b|\bbefore\b|\bunless\b/i;

// 两条查询都通过 names a part, and is false all the same when only one passed.
const COUNTED = /(?<![\p{L}\d.])(\d+|[两二三四五六七八九十])\s*(?:条[^|]*通过了?[^\p{L}\p{N}]*$|(?:[a-z]+\s+)?(?:tests?|cases?|checks?|scenarios?)\b[^|]*\bpass)/iu;
const countIn = (clause) => { const n = COUNTED.exec(clause)?.[1]; return n ? Number(n) || '..二三四五六七八九十'.indexOf(n.replace('两', '二')) : 0; };

/** A line without its list, quote and heading marks and without emphasis. */
const plain = (l) => l.replace(/^[\s>#+-]+/, '').replace(/\*+/g, '').trim();

/** The sentences of the report's own text that claim a whole pass, or more passes than the `passed` there are, as [{ line, text }]. Fenced code is left out. */
export function blanketClaims(text, passed = Infinity) {
  const found = [];
  let fence = null;
  // The subject of the whole report is no part of it: 手续费用例全部通过 in a report titled 手续费验收.
  const title = partOf(plain(text.split(/\r?\n/).find((l) => /^#\s/.test(l)) ?? '').split(/[，,]/)[0]);
  const ofPart = (clause) => ![title, ''].includes(partOf(clause));
  text.split(/\r?\n/).forEach((l, i) => {
    const mark = /^\s*(```|~~~)/.exec(l)?.[1];
    if (mark && (!fence || fence === mark)) { fence = fence ? null : mark; return; }
    if (fence) return;
    for (const sentence of plain(l).split(/[。；;！!？?]|\.(?=\s|$)/)) {
      let before = '';
      for (const part of sentence.split(/[，,]/)) {
        if ((ALL_PASSED.test(part) && (!ofPart(part) || countIn(part) > passed) && !NOT_ALL.test(part) && !CONDITION.test(part)) || (MAY_SHIP.test(part) && !NOT_ALL.test(part) && !CONDITION.test(before + part))) found.push({ line: i + 1, text: oneLine(part.replace(/^[\s>#*|-]+|[\s*|]+$/g, ''), 60) });
        before = part;
      }
    }
  });
  return found;
}

/**
 * The report with the conclusion `c` at its head: after the title, or first when there is none. An earlier block is
 * replaced. Throws when the rest of the report gives a conclusion of its own, or claims a whole pass that `c` denies.
 */
export function withConclusion(text, c) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n', lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const from = lines.findIndex((l) => l.trim() === START), to = lines.findIndex((l) => l.trim() === END);
  if ((from < 0) !== (to < 0) || to < from) throw new Error('the report holds only one of the two marks of the conclusion block: remove the block, and the close writes it again');
  // Line numbers in a message are those of the file as it stands.
  const own = from < 0 ? lines : lines.map((l, i) => (i >= from && i <= to ? '' : l));
  const heading = own.findIndex((l) => OWN_HEADING.test(l));
  if (heading >= 0) throw new Error(`the report was not sealed: line ${heading + 1} opens a conclusion of its own ("${own[heading].trim()}"). The close writes the conclusion at the head from the evidence. Give your text another heading, such as what the result means and what to do next`);
  const claims = c.state === 'passed' ? [] : blanketClaims(own.join('\n'), c.passed);
  if (claims.length) {
    throw new Error(`the report was not sealed, because it contradicts the evidence: ${claims.map((x) => `line ${x.line} says "${x.text}"`).join('; ')}. The evidence says: ${c.sentence} Name what passed by ID, by number or by its part, or remove the sentence`);
  }
  const body = from < 0 ? lines : [...lines.slice(0, from), ...lines.slice(to + 1)];
  let at = body.findIndex((l) => l.trim());
  if (at >= 0 && body[at].trim() === '---') { const end = body.findIndex((l, i) => i > at && l.trim() === '---'); if (end > 0) at = body.findIndex((l, i) => i > end && l.trim()); }
  const title = at >= 0 && /^#\s/.test(body[at]) ? at + 1 : Math.max(at, 0);
  const head = body.slice(0, title), rest = body.slice(title);
  while (rest.length && !rest[0].trim()) rest.shift();
  return [...head, ...(head.length ? [''] : []), START, ...conclusionLines(c), END, '', ...rest].join(eol);
}
