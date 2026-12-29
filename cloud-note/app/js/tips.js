// 녹음 중 AI 제안. 받아쓴 글을 따라가며, 회의에서 꺼낼 만한 아이디어와 던질 만한 질문을 골라 준다.
// 아끼는 법: 전사 전체를 다시 보내지 않는다. 지난번 뒤로 새로 들은 부분과, AI가 직접 적어 둔 두 문장짜리 흐름 요약,
// 이미 한 제안 목록만 보낸다. 새로 들은 말이 적으면 묻지 않고, 덧붙일 것이 없으면 AI도 제안 없이 흐름만 돌려준다.
// 제안은 Spark 서버를 거쳐 Claude가 만든다(폰 AI는 쓰지 않는다).
// 화면(노트에 적기, 알림)은 main.js 가 맡고 여기는 언제 묻고 무엇을 받는지만 안다.
import { askClaude } from './ai.js';

export const TIPS_GAP = 60000;   // 한 번 물은 뒤 다음에 묻기까지(녹음 시간 기준)
const MIN_NEW = 200;             // 새로 들은 글자가 이만큼은 쌓여야 묻는다
const NEW_MAX = 3000;            // 한 번에 보내는 새 전사의 상한. 넘으면 최근 것만 보낸다
const SAID_KEEP = 8;             // 겹치지 않게 함께 보내는 지난 제안 수
const SYSTEM = `너는 회의에 함께 앉아 듣고 있는 조력자다. 사용자가 주는 [새로 들은 내용]은 회의를 기계가 받아쓴 글의 최근 부분이고, 줄 앞의 [분:초]는 말한 시각이다. 잘못 받아쓴 낱말이 섞여 있으니 문맥으로 바로잡아 읽어라.
지금 이 시점에 사용자가 회의에서 꺼내면 좋을 아이디어나 던지면 좋을 질문을 골라 아래 형식으로만 답하라.
흐름: 지금까지의 회의 흐름을 두 문장 이내로 (다음에 이어서 들을 때 쓴다. 반드시 쓴다)
아이디어: 한 문장
질문: 한 문장
아이디어와 질문은 합쳐서 두 개까지만 쓴다. 새로 들은 내용에서 주제가 바뀌었거나 새 쟁점, 빠뜨린 점, 확인이 필요한 점이 나왔을 때만 쓰고, [이미 한 제안]과 겹치거나 덧붙일 것이 없으면 흐름 줄만 써라. 회의에서 이미 나온 말을 되풀이하지 말고, 이 회의에만 맞는 구체적인 내용으로 써라. 받아쓴 글에 없는 사실은 지어내지 마라.`;

let st = null;   // { id, at, lastMs, flow, said, busy, fails, holdUntil, warned }
export function tipsReset() { st = null; }

const mmss = ms => { const x = Math.floor(ms / 1000); return (x >= 3600 ? Math.floor(x / 3600) + ':' : '') + String(Math.floor(x % 3600 / 60)).padStart(2, '0') + ':' + String(x % 60).padStart(2, '0'); };

// AI 답에서 흐름과 제안을 가려낸다. [{ k: '아이디어' | '질문', x }]
export function parseTips(out) {
  let flow = ''; const items = [];
  for (const raw of (out || '').split('\n')) {
    const m = raw.replace(/\*\*/g, '').match(/^\s*(?:[-*•]\s*)?(흐름|아이디어|질문)\s*[:：]\s*(.+)$/);
    if (!m) continue;
    const x = m[2].trim();
    if (!x || /^\(?없음\)?\.?$/.test(x)) continue;
    if (m[1] === '흐름') flow = x.slice(0, 400);
    else if (items.length < 2) items.push({ k: m[1], x: x.slice(0, 300) });
  }
  return { flow, items };
}

// 녹음 상태를 읽을 때마다 부른다. 물을 때가 되면 묻고, 제안이 오면 onTips(items, ms), 처음 실패하면 onError(msg).
// rec: { id, segs:[{t,x}] }  ms: 지금 녹음 시간  context(): { title, memo }
export async function tipsTick(rec, ms, context, onTips, onError) {
  if (!st || st.id !== rec.id) st = { id: rec.id, at: 0, lastMs: 0, flow: '', said: [], busy: false, fails: 0, holdUntil: 0, warned: false };
  const s = st;
  if (s.busy || ms - s.lastMs < TIPS_GAP || ms < s.holdUntil) return;
  const upto = rec.segs.length, fresh = rec.segs.slice(s.at, upto);
  let body = fresh.map(g => `[${mmss(g.t)}] ${g.x}`).join('\n');
  if (body.replace(/\[[\d:]+\]|\s/g, '').length < MIN_NEW) return;
  if (body.length > NEW_MAX) body = body.slice(-NEW_MAX).replace(/^[^\n]*\n/, '');
  const c = context() || {};
  const prompt = [
    c.title && `[노트 제목] ${c.title.slice(0, 100)}`,
    c.memo && `[내가 적은 메모]\n${c.memo.slice(0, 500)}`,
    s.flow && `[지금까지 흐름] ${s.flow}`,
    s.said.length && `[이미 한 제안]\n${s.said.map(x => '- ' + x).join('\n')}`,
    `[새로 들은 내용]\n${body}`,
  ].filter(Boolean).join('\n\n');
  s.busy = true; s.lastMs = ms;
  try {
    const { flow, items } = parseTips((await askClaude(SYSTEM, prompt)).text);
    if (st !== s) return;   // 그사이 녹음이 끝났다
    s.at = upto; s.fails = 0;
    if (flow) s.flow = flow;
    if (items.length) {
      s.said.push(...items.map(i => `${i.k}: ${i.x}`)); s.said = s.said.slice(-SAID_KEEP);
      onTips(items, ms);
    }
  } catch (e) {
    if (st !== s) return;
    // 연결이 안 되면 간격을 늘려 가며 다시 묻는다(최대 8분). 못 물은 전사는 다음에 함께 보낸다.
    s.fails++; s.holdUntil = ms + Math.min(TIPS_GAP * 2 ** s.fails, 480000);
    if (!s.warned) { s.warned = true; onError(e.message); }
  } finally { s.busy = false; }
}
