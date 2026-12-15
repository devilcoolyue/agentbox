import { i18n, setAttrRender, setTextRender, t } from "./i18n.js";
/* term-record：终端页的「记录」视图。黑色终端的画面靠服务端一帧帧重画，网络一慢就卡；这里只收
 * Claude 说了什么、做了什么（服务端读它自己写的 transcript，见 server/term_record.go），文字
 * 下载到本机后随便翻，不再经过网络。发出去的话由服务端逐字打进同一个 tmux 终端，不另起会话。
 *
 * 翻看时画面不动：不在最底下时，新内容只攒着（held）并记个数，子代理、计时也都停住；回到
 * 底部或点「N 条新的」才画出来。在最底下时只往后追加，前面的不重画。 */
"use strict";

import { S } from "./state.js";
import { api, uploadAttachment, wsURL } from "./api.js";
import { copyText, formatText } from "./chat-render.js";
import { svgIcon } from "./icons.js";
import type { ChatTask, RecordAgent, RecordEvent, RecordMessage, RecordPage, RecordQuestion, RecordTerminal } from "./types.js";
import { enterInsertsNewline, insertAtCursor, isImeEnter, toast } from "./util.js";

export type RecordConn = "connecting" | "connected" | "reconnecting" | "closed";
export type RecordMark = "" | "run" | "ask" | "new";
export interface RecordHooks {
  label(key: string): string;
  conn(state: RecordConn, attempt: number, refused: string): void;
  marks(marks: Map<string, RecordMark>): void;
  toTerminal(): void;
}

/* ---------------- 小工具 ---------------- */
function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text?: string | (() => string)) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (typeof text === "function") setTextRender(n, text);
  else if (text !== undefined) n.textContent = text;
  return n;
}
function button(cls: string, run: () => void) {
  const b = el("button", cls);
  b.type = "button";
  b.addEventListener("click", run);
  return b;
}
const put = (n: Node, s: string) => { if (n.textContent !== s) n.textContent = s; };
const show = (n: HTMLElement, on: boolean) => { n.classList.toggle("hidden", !on); };
const squash = (s: string) => s.replace(/\s+/g, "");
const base = (p: string) => p.split("/").filter(Boolean).pop() || p;
const clock = (ms: number) => { const s = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
function spent(ms: number) {
  const s = Math.max(1, Math.round(ms / 1000));
  return s < 60 ? t("{s} 秒", { s }) : t("{m} 分 {s} 秒", { m: Math.floor(s / 60), s: s % 60 });
}

/* ---------------- 一步动作怎么说 ---------------- */
type Kind = "read" | "edit" | "write" | "run" | "search" | "web" | "other";
const KINDS: Record<string, Kind> = {
  Read: "read", Edit: "edit", MultiEdit: "edit", NotebookEdit: "edit", Write: "write", Bash: "run",
  Grep: "search", Glob: "search", WebSearch: "search", WebFetch: "web",
};
const FILES = new Set<Kind>(["read", "edit", "write"]);
const HIDDEN = new Set(["TodoWrite", "TaskCreate", "TaskUpdate", "TaskList", "TaskGet", "ToolSearch"]);
const TEAM = new Set(["Agent", "Task"]);
const kindOf = (name = "") => KINDS[name] ?? "other";

function counted(kind: Kind, n: number) {
  switch (kind) {
    case "read": return t("看了 {n} 个文件", { n });
    case "edit": return t("改了 {n} 个文件", { n });
    case "write": return t("写了 {n} 个文件", { n });
    case "run": return t("运行了 {n} 条命令", { n });
    case "search": return t("搜索了 {n} 次", { n });
    case "web": return t("看了 {n} 个网页", { n });
    default: return t("用了 {n} 次工具", { n });
  }
}
function didOne(e: RecordEvent) {
  const what = e.text || "", kind = kindOf(e.name);
  if (e.name === "AskUserQuestion") return t("问了你一个问题");
  if (kind === "other") return what ? `${e.name} ${what}` : String(e.name);
  if (!what) return counted(kind, 1);
  switch (kind) {
    case "read": return t("看了 {what}", { what: base(what) });
    case "edit": return t("改了 {what}", { what: base(what) });
    case "write": return t("写了 {what}", { what: base(what) });
    case "run": return what;
    case "search": return t("搜索 {what}", { what });
    case "web": return t("看了 {what}", { what });
  }
}
function doingOne(name = "", what = "") {
  switch (kindOf(name)) {
    case "read": return t("正在看 {what}", { what: base(what) });
    case "edit": return t("正在改 {what}", { what: base(what) });
    case "write": return t("正在写 {what}", { what: base(what) });
    case "run": return t("正在运行 {what}", { what });
    case "search": return t("正在搜索 {what}", { what });
    case "web": return t("正在看 {what}", { what });
    default: return t("正在用 {what}", { what: name });
  }
}

/* ---------------- 记录：一页一张纸（Sheet），纸上是一轮轮对话 ---------------- */
interface Act { call: RecordEvent; result?: RecordEvent; group: Group; }
interface Group { el: HTMLDetailsElement; acts: Act[]; }
interface Team { el: HTMLElement; head: HTMLElement; ids: string[]; }
interface Turn {
  el: HTMLElement; proc: HTMLDetailsElement; body: HTMLElement; label: HTMLElement;
  at: number; steps: number; start: number; last: number; done: boolean; empty?: HTMLElement;
}
interface Sheet { feed: Feed; box: HTMLElement; turns: Turn[]; acts: Map<string, Act>; tail: Group | Team | null; }
interface AgentRow { id: string; start: number; el: HTMLButtonElement; }
interface Sent { text: string; el: HTMLElement; note: HTMLElement; ok: number; }

/** 一份记录：一个终端的，或一个子代理的。看到哪、攒了几条、草稿都各记各的 */
interface Feed {
  session: string; key: string; agent: string;
  log: HTMLDivElement; older: HTMLButtonElement; blank: HTMLElement; tail: HTMLElement;
  conversation: string; loaded: boolean; from: number; next: number;
  sheet: Sheet; stick: boolean; top: number; size: string;
  held: RecordEvent[];
  calls: Map<string, RecordEvent>; // 还没有结果的调用
  started: number;                 // 这一轮从什么时候开始
  agents: RecordAgent[]; teams: Team[]; rows: AgentRow[]; tasks: ChatTask[];
  draft: string; sent: Sent[]; lock: number; picked: string;
  settle: ReturnType<typeof setTimeout> | null;
}

let hooks: RecordHooks;
let root: HTMLElement;
const feeds = new Map<string, Feed>();
let cur: Feed | null = null; // 当前终端
let sub: Feed | null = null; // 正在看的子代理
let visible = false;
let states: Record<string, RecordTerminal> = {};
let marks = new Map<string, RecordMark>();
let skew = 0; // 服务器时钟减本机时钟
let panel = false;
let sure: ReturnType<typeof setTimeout> | null = null;

const now = () => Date.now() + skew;
const feed = () => sub ?? cur;
const stateOf = (f: Feed | null): RecordTerminal | undefined => f ? states[f.key] : undefined;
const working = (f: Feed | null) => { const s = stateOf(f)?.status; return s === "busy" || s === "waiting"; };
const count = (events: RecordEvent[]) => events.filter((e) => e.kind === "text" || e.kind === "user" || (e.kind === "tool" && !HIDDEN.has(e.name || ""))).length;

function newFeed(session: string, key: string, agent = ""): Feed {
  const log = el("div", "tr-log hidden");
  log.tabIndex = 0;
  const f = {
    session, key, agent, log, blank: el("div", "tr-none hidden"), tail: el("div", "tr-tail"),
    conversation: "", loaded: false, from: 0, next: -1, stick: true, top: 0, size: "", held: [], calls: new Map(), started: 0,
    agents: [], teams: [], rows: [], tasks: [], draft: "", sent: [], lock: 0, picked: "", settle: null,
  } as unknown as Feed;
  f.older = button("tr-older hidden", () => void loadOlder(f));
  setTextRender(f.older, () => t("更早的记录"));
  f.sheet = newSheet(f);
  log.append(f.older, f.sheet.box, f.tail, f.blank);
  log.addEventListener("scroll", () => {
    if (f !== feed() || !visible || f.size !== sizeOf(f)) return; // 键盘弹出、转屏引起的滚动不算在翻
    const was = f.stick;
    measure(f);
    // 自己滑到了底：把攒着的接在下面，但不往下拽，从刚才那里接着看
    if (f.stick && !was && f.held.length) { flush(f); measure(f); idle(f); }
    if (f.stick !== was) { paintLive(f); paintDock(); }
  }, { passive: true });
  root.querySelector(".tr-logs")!.append(log);
  return f;
}

function newSheet(f: Feed): Sheet {
  return { feed: f, box: el("div", "tr-sheet"), turns: [], acts: new Map(), tail: null };
}

function clearFeed(f: Feed) {
  if (f.settle) clearTimeout(f.settle);
  f.sheet = newSheet(f);
  f.log.replaceChildren(f.older, f.sheet.box, f.tail, f.blank);
  Object.assign(f, { from: 0, next: -1, stick: true, top: 0, held: [], started: 0, agents: [], teams: [], rows: [], tasks: [], picked: "", settle: null });
  f.calls.clear();
}

const sizeOf = (f: Feed) => `${f.log.clientWidth}x${f.log.clientHeight}`;
const measure = (f: Feed) => { f.top = f.log.scrollTop; f.stick = f.log.scrollHeight - f.top - f.log.clientHeight < 40; };
function toEnd(f: Feed) {
  f.stick = true;
  if (f === feed() && visible) { f.log.scrollTop = f.log.scrollHeight; f.top = f.log.scrollTop; }
}
/** 显示出来或尺寸变了：在底部的留在底部，在翻看的留在原处 */
function settle(f: Feed) {
  f.size = sizeOf(f);
  if (f.stick) toEnd(f); else f.log.scrollTop = f.top;
}

function newTurn(s: Sheet, e: RecordEvent, text?: string): Turn {
  finish(s);
  const turn: Turn = {
    el: el("section", "tr-turn"), proc: el("details", "tr-proc live"), body: el("div", "tr-body"), label: el("span"),
    at: e.at, steps: 0, start: e.ts || 0, last: e.ts || 0, done: false,
  };
  const head = el("summary");
  head.append(svgIcon("chevron-right", 15), turn.label);
  turn.proc.open = true;
  turn.proc.append(head, turn.body);
  if (text !== undefined) turn.el.append(el("div", "tr-me", text));
  turn.el.append(turn.proc);
  s.box.append(turn.el);
  s.turns.push(turn);
  s.tail = null;
  return turn;
}

function draw(s: Sheet, e: RecordEvent) {
  let turn = s.turns.at(-1);
  if (e.kind === "user" && !e.queued) { newTurn(s, e, e.text || ""); return; }
  if (e.kind === "result") {
    const act = e.id ? s.acts.get(e.id) : undefined;
    if (act) { act.result = e; paintGroup(act.group); }
    if (turn && e.ts) turn.last = e.ts;
    return;
  }
  if (e.kind === "turn") { if (turn && !turn.done) finish(s, e.ms); return; }
  if (e.kind === "tool" && HIDDEN.has(e.name || "")) return;
  if (e.kind === "compact") { finish(s); s.box.append(el("div", "tr-cut", () => t("更早的内容已经压缩过"))); return; }
  if (e.kind === "stop" && (!turn || turn.done)) return;
  turn?.empty?.remove(); // 输出来得晚，不是停下了
  if (!turn || turn.done) turn = newTurn(s, e); // 后台子代理做完，它自己接着说
  if (e.ts) turn.last = e.ts;
  if (e.kind === "stop") {
    finish(s);
    if (!turn.empty) turn.el.append(el("div", "tr-halted", () => t("已停下")));
  } else if (e.kind === "user") {
    turn.body.append(el("div", "tr-me", e.text || ""));
    s.tail = null;
  } else if (e.kind === "text") {
    const say = el("div", "tr-say msg");
    say.append(formatText(e.text || ""));
    turn.body.append(say);
    turn.steps++;
    s.tail = null;
  } else if (e.kind === "tool") {
    turn.steps++;
    if (TEAM.has(e.name || "")) { drawAgent(s, turn, e); return; }
    let g = s.tail;
    if (!g || !("acts" in g)) { // 连着做的几件事并成一行
      const box = el("details", "tr-acts"), head = el("summary");
      head.append(el("span"), el("em"), svgIcon("chevron-right", 15));
      box.append(head);
      g = { el: box, acts: [] };
      const group = g;
      box.addEventListener("toggle", () => paintGroup(group));
      turn.body.append(box);
      s.tail = g;
    }
    const act: Act = { call: e, group: g };
    g.acts.push(act);
    if (e.id) s.acts.set(e.id, act);
    paintGroup(g);
  }
}

function paintGroup(g: Group) {
  const groups = new Map<Kind, RecordEvent[]>();
  for (const a of g.acts) { const k = kindOf(a.call.name); groups.set(k, [...groups.get(k) ?? [], a.call]); }
  const [span, em] = [...g.el.querySelectorAll<HTMLElement>(":scope > summary > :is(span, em)")];
  setTextRender(span!, () => [...groups].map(([k, calls]) => {
    const n = FILES.has(k) ? new Set(calls.map((c) => c.text)).size : calls.length;
    return n === 1 ? didOne(calls[0]!) : counted(k, n);
  }).join(" · "));
  const bad = g.acts.filter((a) => a.result?.bad).length;
  setTextRender(em!, () => bad ? t("{n} 次失败", { n: bad }) : "");
  if (!g.el.open) return; // 详情点开才建：一次长任务有几百步
  const list = g.acts.map((a) => {
    const box = el("div", "tr-act");
    box.append(el("b", "", () => didOne(a.call)));
    for (const text of [a.call.detail, a.result?.detail]) if (text) box.append(el("pre", "", text));
    if (a.result?.bad) box.classList.add("bad");
    return box;
  });
  g.el.querySelectorAll(":scope > .tr-act").forEach((n) => n.remove());
  g.el.append(...list);
}

/** 一轮做完：过程收成一行，最后说的话留在外面 */
function finish(s: Sheet, ms?: number) {
  const turn = s.turns.at(-1);
  if (!turn || turn.done) return;
  turn.done = true;
  s.tail = null;
  const answer: HTMLElement[] = [];
  for (let n = turn.body.lastElementChild; n?.classList.contains("tr-say"); n = turn.body.lastElementChild) { answer.unshift(n as HTMLElement); n.remove(); }
  // 后台子代理还在跑就把它们的卡片留在外面，收进过程里就看不到进度了
  const outside = [...turn.body.querySelectorAll<HTMLElement>(":scope > .tr-team")].filter((box) =>
    s.feed.teams.find((x) => x.el === box)?.ids.some((id) => agentState(s.feed, agentOf(s.feed, id)) === "run"));
  const steps = turn.steps - answer.length, took = ms || (turn.start && turn.last > turn.start ? turn.last - turn.start : 0);
  turn.proc.classList.remove("live");
  turn.proc.open = false;
  setTextRender(turn.label, () => took ? t("过程 {n} 步，用时 {time}", { n: steps, time: spent(took) }) : t("过程 {n} 步", { n: steps }));
  turn.proc.after(...outside);
  if (!turn.body.childElementCount) turn.proc.remove();
  // 还没开口就被停下，Claude 不往记录里写「已停下」，只留下那句话（斜杠命令本来就没有回答）
  const said = turn.el.querySelector(":scope > .tr-me")?.textContent;
  if (said && !said.startsWith("/") && !turn.steps) turn.el.append(turn.empty = el("div", "tr-halted", () => t("已停下")));
  if (!answer.length) return;
  const end = el("div", "tr-end");
  const copy = button("tr-copy", () => void (async () => {
    try { await copyText(answer.map((n) => n.innerText).join("\n\n")); } catch { toast(t("复制失败"), true); return; }
    copy.replaceChildren(svgIcon("check", 17));
    setTimeout(() => copy.replaceChildren(svgIcon("copy", 17)), 1600);
  })());
  copy.append(svgIcon("copy", 17));
  setAttrRender(copy, "aria-label", () => t("复制"));
  end.append(copy, ...answer);
  turn.el.append(end);
}

/* ---------------- 子代理 ---------------- */
function drawAgent(s: Sheet, turn: Turn, e: RecordEvent) {
  let team = s.tail;
  if (!team || "acts" in team) {
    const box = el("div", "tr-team"), head = el("h4");
    box.append(head);
    team = { el: box, head, ids: [] };
    s.feed.teams.push(team);
    turn.body.append(box);
    s.tail = team;
  }
  team.ids.push(e.id || "");
  team.el.append(agentRow(s.feed, e.id || "", e.text || "", e.ts || 0));
  paintAgents(s.feed);
}

function agentRow(f: Feed, id: string, name: string, start: number) {
  const b = button("tr-kid", () => enterAgent(f, id));
  const text = el("span");
  text.append(el("b", "", name), el("small"));
  b.append(el("i", "tr-mark"), text, el("time"), svgIcon("chevron-right", 15));
  f.rows.push({ id, start, el: b });
  return b;
}

const agentOf = (f: Feed, id: string) => f.agents.find((a) => a.tool === id);
function agentState(f: Feed, a: RecordAgent | undefined): "run" | "done" | "halt" | "" {
  if (!a) return "";
  if (a.state === "done") return "done";
  if (a.state === "stopped") return "halt";
  return working(f) ? "run" : "";
}
function agentLine(f: Feed, a: RecordAgent | undefined) {
  if (agentState(f, a) === "halt") return t("停下了");
  if (!a) return working(f) ? t("正在开始") : "";
  return agentState(f, a) === "run" && a.call ? doingOne(a.call, a.doing || "") : a.doing || "";
}
/** 子代理自己那页的状态，从它所在终端的名单里查 */
const subState = (f: Feed) => cur ? agentState(cur, cur.agents.find((a) => a.id === f.agent)) : "";
const running = (f: Feed) => f.agents.filter((a) => agentState(f, a) === "run");

function paintAgents(f: Feed) {
  for (const team of f.teams) {
    const n = team.ids.length, done = team.ids.filter((id) => agentState(f, agentOf(f, id)) === "done").length;
    put(team.head, done === n ? t("{n} 个子代理都做完了", { n }) : t("{n} 个子代理，做完 {done} 个", { n, done }));
  }
  for (const r of f.rows) {
    const a = agentOf(f, r.id), state = agentState(f, a), [mark, text, time] = [...r.el.children] as HTMLElement[];
    mark!.className = "tr-mark " + state;
    put(text!.lastElementChild!, agentLine(f, a));
    put(time!, r.start && (state === "run" || a?.ts) ? clock((state === "run" ? now() : a!.ts!) - r.start) : "");
    r.el.disabled = !a;
  }
}

function enterAgent(f: Feed, id: string) {
  const a = agentOf(f, id);
  if (!a || !cur) return;
  const key = `${f.session}/${f.key}/${f.conversation}/${a.id}`;
  let s = feeds.get(key);
  if (!s) { s = newFeed(f.session, f.key, a.id); s.conversation = f.conversation; keep(key, s); }
  switchTo(() => { sub = s!; });
  put(root.querySelector(".tr-subtop b")!, a.name);
  subConn.open(s);
}
function leaveAgent() {
  if (!sub) return;
  subConn.close();
  switchTo(() => { sub = null; });
}
function switchTo(change: () => void) {
  const was = feed();
  if (was) was.log.classList.add("hidden");
  change();
  panel = false;
  unsure();
  const f = feed();
  show(root.querySelector(".tr-subtop")!, !!sub);
  if (!f) return;
  f.log.classList.remove("hidden");
  input.value = cur?.draft ?? "";
  paintLive(f);
  paintDock();
  grow();
  settle(f);
}

/** 只留最近看过的若干份，换空间回来还在原处 */
function keep(key: string, f: Feed) {
  feeds.set(key, f);
  for (const [k, old] of feeds) {
    if (feeds.size <= 16) break;
    if (old === cur || old === sub || old === f || old.draft || old.sent.length) continue;
    old.log.remove();
    feeds.delete(k);
  }
}

/* ---------------- 收到的东西 ---------------- */
function track(f: Feed, e: RecordEvent) { // 与画不画无关的状态
  if (e.kind === "tool" && e.id) f.calls.set(e.id, e);
  else if (e.kind === "result" && e.id) f.calls.delete(e.id);
  else if (e.kind === "user") {
    if (!e.queued) { f.calls.clear(); f.started = e.ts || now(); }
    const i = f.sent.findIndex((x) => squash(x.text) === squash(e.text || ""));
    if (i >= 0) f.sent.splice(i, 1)[0]!.el.remove();
  } else if (e.kind === "stop" || e.kind === "turn") f.calls.clear();
}

function flush(f: Feed) {
  const events = f.held;
  f.held = [];
  for (const e of events) draw(f.sheet, e);
  paintLive(f);
}

function receive(f: Feed, m: RecordMessage) {
  const events = m.events ?? [];
  if (m.reset) {
    if (f === cur) leaveAgent(); // 换了对话，原来的子代理不在这里
    clearFeed(f);
    f.conversation = m.conversation || "";
    f.loaded = true;
    f.agents = m.agents ?? []; // 先知道谁还在跑，才知道哪些卡片不能收起来
    f.from = m.from || 0;
    f.next = m.next || 0;
    for (const e of events) { track(f, e); draw(f.sheet, e); }
    if (f.agent ? subState(f) !== "run" : !working(f)) finish(f.sheet);
  } else {
    if (m.next) f.next = m.next;
    for (const e of events) track(f, e);
    f.held.push(...events);
    if (f.stick) flush(f);
  }
  if (f.stick) trim(f);
  idle(f);
  if (f !== feed()) return;
  paintDock();
  if (f.stick) toEnd(f);
}

/** 状态先到、最后一段话后到，所以空下来稍等一会儿才收尾 */
function idle(f: Feed) {
  if (f.settle) clearTimeout(f.settle);
  f.settle = null;
  if (f.agent ? subState(f) === "run" : working(f)) return;
  f.settle = setTimeout(() => {
    f.settle = null;
    if (f.agent ? subState(f) === "run" : working(f)) return;
    if (f.stick && !f.held.length) { finish(f.sheet); if (f === feed()) toEnd(f); }
    returnUnsent(f);
  }, 2500);
}

const MAX_TURNS = 60;
function trim(f: Feed) { // 一直开着的页面不越积越多，删掉的仍能用「更早的记录」读回来
  const first = f.sheet.turns;
  if (first.length <= MAX_TURNS) return;
  f.log.querySelectorAll(".tr-sheet").forEach((n) => { if (n !== f.sheet.box) n.remove(); });
  while (first.length > MAX_TURNS - 20) first.shift()!.el.remove();
  while (f.sheet.box.firstElementChild !== first[0]!.el) f.sheet.box.firstElementChild!.remove();
  f.from = first[0]!.at;
  f.rows = f.rows.filter((r) => r.el.isConnected);
  f.teams = f.teams.filter((x) => x.el.isConnected);
}

async function loadOlder(f: Feed) {
  if (f.older.disabled) return;
  f.older.disabled = true;
  try {
    const before = f.from, conversation = f.conversation;
    const page = await api<RecordPage>(`/sessions/${f.session}/term-record/${conversation}/older?before=${before}${f.agent ? `&agent=${f.agent}` : ""}`);
    if (f.from !== before || f.conversation !== conversation) return;
    const s = newSheet(f);
    for (const e of page.events) draw(s, e);
    finish(s);
    const height = f.log.scrollHeight, top = f.log.scrollTop;
    f.older.after(s.box);
    f.from = page.from;
    paintLive(f);
    f.log.scrollTop = top + f.log.scrollHeight - height;
    measure(f);
  } catch (err) {
    toast(t("没能读取更早的记录：{p0}", { p0: (err as Error).message }), true);
  } finally { f.older.disabled = false; }
}

/* ---------------- 连接：断了从上次的位置接着收，已有内容不清 ---------------- */
const BACKOFF = [1000, 2000, 3000, 5000, 8000, 10000];
class Stream {
  private ws: WebSocket | null = null;
  private gen = 0;
  private attempt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  feed: Feed | null = null;
  state: RecordConn = "closed";
  constructor(private on: (f: Feed, m: RecordMessage) => void, private report: (s: RecordConn, attempt: number, refused: string) => void) {}

  open(f: Feed) { this.close(); this.feed = f; this.attempt = 0; this.connect(); }
  close() {
    this.gen++;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.ws?.close();
    this.ws = null;
    this.feed = null;
    this.state = "closed";
  }
  /** 网络回来、页面切回前台：不等退避，马上连 */
  nudge() { if (this.feed && this.timer) { clearTimeout(this.timer); this.timer = null; this.connect(); } }

  private set(s: RecordConn, refused = "") { this.state = s; this.report(s, this.attempt, refused); }
  private connect() {
    const f = this.feed;
    if (!f) return;
    const gen = ++this.gen;
    this.set(f.loaded || this.attempt ? "reconnecting" : "connecting");
    const q = new URLSearchParams(f.agent ? { agent: f.agent } : { terminal: f.key });
    if (f.conversation) { q.set("conversation", f.conversation); if (f.next >= 0 && f.loaded) q.set("next", String(f.next)); }
    const ws = new WebSocket(`${wsURL(`/sessions/${f.session}/term-record/stream`)}&${q}`);
    this.ws = ws;
    ws.onmessage = (e) => {
      if (gen !== this.gen) return;
      if (this.state !== "connected") { this.attempt = 0; this.set("connected"); }
      this.on(f, JSON.parse(String(e.data)) as RecordMessage);
    };
    ws.onclose = (e) => {
      if (gen !== this.gen) return;
      this.ws = null;
      // 与终端同一套约定：4000–4999 是服务端说明了原因的拒绝，1000 是空间停了，都不自动重连
      if (e.code >= 4000 && e.code < 5000) { this.set("closed", e.reason || t("连接已被服务端拒绝")); return; }
      if (e.code === 1000) { this.set("closed"); return; }
      this.attempt++;
      this.set("reconnecting");
      this.timer = setTimeout(() => { this.timer = null; this.connect(); }, BACKOFF[Math.min(this.attempt - 1, BACKOFF.length - 1)]);
    };
  }
}

const mainConn = new Stream((f, m) => {
  if (m.type === "state") {
    if (m.now) skew = m.now - Date.now();
    const before = states;
    states = m.terminals ?? {};
    f.loaded = true;
    for (const key of new Set([...Object.keys(before), ...Object.keys(states)])) {
      const was = before[key]?.status, is = states[key]?.status;
      if (is === "busy") marks.set(key, "run");
      else if (is === "waiting") marks.set(key, "ask");
      else if ((was === "busy" || was === "waiting") && key !== cur?.key) marks.set(key, "new");
      else if (marks.get(key) !== "new") marks.delete(key);
    }
    hooks.marks(marks);
    // 后台子代理做完会自己接着跑，没有新的一句话，从它开始忙算起
    if (working(f) && !["busy", "waiting"].includes(before[f.key]?.status ?? "")) f.started = stateOf(f)!.since || now();
    idle(f);
  } else if (m.type === "agents") { f.agents = m.agents ?? []; if (sub) idle(sub); }
  else if (m.type === "tasks") f.tasks = m.tasks ?? [];
  else if (m.type === "log") { receive(f, m); return; }
  if (f.stick) paintLive(f);
  if (f === cur) paintDock();
}, (s, attempt, refused) => { hooks.conn(s, attempt, refused); paintDock(); });
const subConn = new Stream((f, m) => { if (m.type === "log") receive(f, m); }, () => paintDock());
const offline = () => mainConn.state !== "connected";

/* ---------------- 画：会变的几处 ---------------- */
function paintLive(f: Feed) {
  if (f.stick) paintAgents(f);
  show(f.older, f.from > 0);
  const empty = f.loaded && !f.sheet.turns.length && !f.sent.length && !f.from;
  show(f.blank, empty);
  if (!empty) return;
  const on = !!stateOf(f) || !!f.agent;
  const title = el("b", "", () => f.agent ? t("还没有内容") : on ? t("Claude 已经打开") : t("这个终端里没有开着 Claude"));
  f.blank.replaceChildren(title);
  if (f.agent) return;
  f.blank.append(el("span", "", () => on ? t("在下面说一句，它就开始干。") : t("到终端里运行 claude，记录就会出现在这里。")));
  if (!on) { const b = button("", () => hooks.toTerminal()); setTextRender(b, () => t("去终端")); f.blank.append(b); }
}

function doing(f: Feed): string {
  const s = stateOf(f);
  if (offline()) return mainConn.state === "closed" ? t("连接已断开，已加载的还能看") : t("连接中断，已加载的还能看");
  if (!s) return t("Claude 没有开着");
  if (s.status === "waiting") return question(f) ? t("在等你选") : t("在等你确认");
  if (s.status === "idle") return t("空着");
  if (s.status === "shell") return t("有命令在后台跑");
  if (s.status !== "busy") return t("请在终端里操作");
  const call = [...f.calls.values()].filter((c) => !HIDDEN.has(c.name || "") && !TEAM.has(c.name || "")).pop();
  if (call) return doingOne(call.name, call.text);
  const kids = running(f).length;
  if (kids) return t("{n} 个子代理在跑", { n: kids });
  return f.tasks.find((x) => x.status === "in_progress")?.active_form || t("正在想");
}

/** 能直接点选的问题：只有一问、单选。其余的去终端里回答 */
function question(f: Feed): { id: string; q: RecordQuestion } | null {
  const call = [...f.calls.values()].filter((c) => c.name === "AskUserQuestion").pop();
  const qs = (call?.input as { questions?: RecordQuestion[] } | undefined)?.questions;
  return call?.id && qs?.length === 1 && !qs[0]!.multiSelect && qs[0]!.options?.length <= 8 ? { id: call.id, q: qs[0]! } : null;
}

let input: HTMLTextAreaElement, go: HTMLButtonElement, dock: HTMLElement, info: HTMLButtonElement, jump: HTMLButtonElement;
const part = (cls: string) => root.querySelector<HTMLElement>("." + cls)!;

function paintDock() {
  const f = feed();
  if (!f || !cur || !visible) return;
  const s = stateOf(cur), status = s?.status || "";
  const waiting = !sub && status === "waiting", canWrite = !sub && ["idle", "busy", "shell"].includes(status);
  // 往上翻的时候缩成一行，把地方让给内容
  const mini = !f.stick && !input.value && document.activeElement !== input && !panel;
  dock.classList.toggle("mini", mini);
  show(jump, !f.stick);
  const n = count(f.held);
  put(jump.lastElementChild!, n ? t("{n} 条新的", { n }) : t("最新"));
  const mark = sub ? agentState(cur, cur.agents.find((a) => a.id === sub!.agent)) : status === "busy" ? "run" : waiting ? "ask" : "";
  info.firstElementChild!.className = "tr-mark " + (offline() ? "" : mark);
  put(info.querySelector(".what")!, sub ? agentLine(cur, cur.agents.find((a) => a.id === sub!.agent)) : doing(cur));
  const tasks = !sub && working(cur) ? cur.tasks : [];
  if (!tasks.length) panel = false;
  const done = tasks.filter((x) => x.status === "completed").length;
  put(info.querySelector(".num")!, !sub && status === "busy" && !offline() ? (cur.started ? clock(now() - cur.started) : "") + (tasks.length ? `   ${done}/${tasks.length}` : "") : "");
  info.disabled = !tasks.length;
  info.setAttribute("aria-expanded", String(panel));
  show(part("tr-now"), mini || !f.stick || !sub && (offline() || status !== "idle"));
  show(part("tr-panel"), panel);
  if (panel) part("tr-panel").replaceChildren(...tasks.map((x) => el("li", x.status === "completed" ? "ok" : x.status === "in_progress" ? "at" : "", x.subject)));
  show(part("tr-write"), canWrite);
  show(part("tr-pick"), waiting);
  if (waiting) paintPick(cur);
  show(part("tr-sib"), !!sub && !mini);
  if (sub) paintSiblings();
  const name = hooks.label(cur.key);
  input.placeholder = status === "busy" ? t("补充一句，不会打断它") : t("发给 {name}", { name });
  input.setAttribute("aria-label", t("发给 {name}", { name }));
  paintGo();
}

/** 一起派出去的几个，按派出的顺序 */
function siblings(): RecordAgent[] {
  const me = cur?.agents.find((a) => a.id === sub?.agent);
  const ids = cur?.teams.find((x) => me && x.ids.includes(me.tool))?.ids ?? [];
  return ids.map((id) => agentOf(cur!, id)).filter((a) => !!a);
}
function paintSiblings() {
  const [prev, mid, next] = [...part("tr-sib").children] as HTMLButtonElement[];
  const list = siblings(), i = list.findIndex((a) => a.id === sub!.agent);
  prev!.disabled = i <= 0;
  next!.disabled = i < 0 || i >= list.length - 1;
  mid!.firstElementChild!.className = "tr-mark " + agentState(cur!, list[i]);
  put(mid!.lastElementChild!, `${{ run: t("正在跑"), done: t("做完了"), halt: t("停下了"), "": "" }[agentState(cur!, list[i])]}  ${i + 1}/${list.length}`);
}
function sibling(step: number) {
  const list = siblings(), a = list[list.findIndex((x) => x.id === sub?.agent) + step];
  if (a && cur) enterAgent(cur, a.tool);
}

function paintPick(f: Feed) {
  const box = part("tr-pick"), ask = question(f), id = `${f.key} ${ask?.id ?? ""}`;
  if (box.dataset.for !== id) {
    box.dataset.for = id;
    const alt = button("alt", () => hooks.toTerminal());
    if (!ask) {
      setTextRender(alt, () => t("去终端处理"));
      alt.className = "o";
      box.replaceChildren(el("h3", "", () => t("它在等你确认，这一步要在终端里操作。")), alt);
      return;
    }
    setTextRender(alt, () => t("都不合适，去终端里说"));
    box.replaceChildren(el("h3", "", ask.q.question), ...ask.q.options.map((o, i) => {
      const b = button("o", () => void choose(f, ask.id, i));
      b.append(el("span", "", o.label));
      if (o.description) b.append(el("small", "", o.description));
      return b;
    }), alt);
  }
  if (ask) box.querySelectorAll<HTMLButtonElement>(".o").forEach((b) => { b.disabled = offline() || f.picked === ask.id; });
}

/* ---------------- 发送和停止是同一个按钮 ---------------- */
const post = (f: Feed, body: object) => api(`/sessions/${f.session}/term-record/${f.key}/input`, {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ conversation: f.conversation || stateOf(f)?.conversation || "", ...body }),
});
const canStop = () => !!cur && stateOf(cur)?.status === "busy" && !offline() && !input.value.trim() && Date.now() > cur.lock;
function unsure() { if (sure) clearTimeout(sure); sure = null; go?.classList.remove("sure"); }
function paintGo() {
  const stop = canStop();
  if (!stop) unsure();
  go.classList.toggle("stop", stop);
  go.disabled = offline() || !stop && !input.value.trim();
  go.setAttribute("aria-label", !stop ? t("发送") : sure ? t("再点停止") : t("停止"));
}
function lock(f: Feed) { f.lock = Date.now() + 1200; setTimeout(paintDock, 1250); } // 刚发完紧接着的一下不算停止
function grow() { input.style.height = ""; input.style.height = Math.min(input.scrollHeight, 130) + "px"; }

async function submit() {
  const f = cur, text = input.value.trim();
  if (!f || offline()) return;
  if (!text) {
    if (!canStop()) return;
    if (!sure) { go.classList.add("sure"); sure = setTimeout(() => { unsure(); paintGo(); }, 3000); paintGo(); return; }
    unsure();
    lock(f);
    paintDock();
    try { await post(f, { action: "stop" }); } catch (err) { toast((err as Error).message, true); }
    return;
  }
  input.value = f.draft = "";
  const sent: Sent = { text, el: el("div", "tr-sent"), note: el("div", "tr-note", () => t("正在送进终端…")), ok: 0 };
  sent.el.append(el("div", "tr-me", text), sent.note);
  f.sent.push(sent);
  f.tail.append(sent.el);
  lock(f);
  grow();
  flush(f);
  toEnd(f);
  paintDock();
  try {
    await post(f, { action: "send", text });
    sent.ok = Date.now();
    setTextRender(sent.note, () => stateOf(f)?.status === "busy" ? t("已送到，它会接着看") : t("已送到"));
    // 斜杠命令不一定留下记录，! 命令也不按原文记
    if (/^[/!]/.test(text)) setTimeout(() => unsend(f, sent, false), 2500);
    else idle(f);
  } catch (err) {
    unsend(f, sent, true);
    toast(t("没有发出去：{p0}", { p0: (err as Error).message }), true);
  }
}

/** 撤掉还没见到回音的气泡；back 时把字还给输入框 */
function unsend(f: Feed, sent: Sent, back: boolean) {
  const i = f.sent.indexOf(sent);
  if (i < 0) return;
  f.sent.splice(i, 1);
  sent.el.remove();
  if (back) {
    f.draft = f.draft ? `${sent.text}\n${f.draft}` : sent.text;
    if (f === cur) { input.value = f.draft; grow(); }
  }
  paintLive(f);
  if (f === cur) paintDock();
}
/* 排队的话在停下时可能被 Claude 退回它自己的输入行：空下来仍没见到，就还到这边的输入框
 *（下次发送前服务端会清掉终端那一行，不会重复）。 */
function returnUnsent(f: Feed) {
  const lost = f.sent.filter((x) => x.ok && Date.now() - x.ok > 2000);
  for (const x of lost.reverse()) unsend(f, x, true);
  if (lost.length) toast(t("这句它没有收到，已放回输入框"));
}

async function choose(f: Feed, id: string, option: number) {
  f.picked = id;
  paintDock();
  try { await post(f, { action: "choose", question: id, option }); } catch (err) { f.picked = ""; toast((err as Error).message, true); paintDock(); }
}

/* ---------------- 搭起来 ---------------- */
export function initRecord(host: HTMLElement, h: RecordHooks) {
  hooks = h;
  root = host;
  const subtop = el("header", "tr-subtop hidden"), back = button("", leaveAgent);
  back.append(svgIcon("chevron-left", 18));
  setAttrRender(back, "aria-label", () => t("返回"));
  subtop.append(back, el("b"));

  info = button("tr-info", () => { panel = !panel; paintDock(); });
  const what = el("span", "what"), caret = svgIcon("chevron-up", 15);
  what.setAttribute("role", "status");
  info.append(el("i", "tr-mark"), what, el("span", "num"), caret);
  jump = button("tr-jump", () => { const f = feed(); if (!f) return; flush(f); toEnd(f); trim(f); idle(f); paintLive(f); paintDock(); });
  jump.append(svgIcon("arrow-down", 15), el("span"));
  const bar = el("div", "tr-now");
  bar.append(info, jump);

  const form = el("form", "tr-write");
  input = el("textarea");
  input.rows = 1;
  go = el("button", "tr-go");
  go.type = "submit";
  go.append(svgIcon("arrow-up", 18), el("i"), el("span", "", () => t("再点停止")));
  form.append(input, go);
  form.addEventListener("submit", (e) => { e.preventDefault(); void submit(); });
  input.addEventListener("input", () => { if (cur) cur.draft = input.value; grow(); paintDock(); });
  for (const type of ["focus", "blur"]) input.addEventListener(type, () => setTimeout(paintDock, 60));
  input.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.shiftKey || isImeEnter(e) || enterInsertsNewline()) return;
    e.preventDefault();
    if (input.value.trim()) void submit(); // 空着按回车不算停止
  });
  input.addEventListener("paste", (e) => {
    const files = [...e.clipboardData?.files ?? []].filter((x) => x.type.startsWith("image/"));
    if (!files.length || !S.current) return;
    e.preventDefault();
    void uploadImages(files);
  });

  const sib = el("div", "tr-sib hidden"), prev = button("", () => sibling(-1)), next = button("", () => sibling(1)), mid = el("div", "mid");
  prev.append(svgIcon("chevron-left", 18)); next.append(svgIcon("chevron-right", 18));
  setAttrRender(prev, "aria-label", () => t("上一个子代理")); setAttrRender(next, "aria-label", () => t("下一个子代理"));
  mid.append(el("i", "tr-mark"), el("span"));
  sib.append(prev, mid, next);

  dock = el("div", "tr-dock");
  dock.append(bar, el("ol", "tr-panel hidden"), form, el("div", "tr-pick hidden"), sib);
  const foot = el("div", "tr-foot"), read = el("div", "tr-read");
  foot.append(dock);
  read.append(el("div", "tr-logs"), foot);
  root.replaceChildren(subtop, read);

  new ResizeObserver(() => requestAnimationFrame(() => {
    const f = feed();
    if (!visible || !f || !f.log.clientHeight) return;
    // 缩成一行时不改留白，否则翻着看的内容会跳
    if (!dock.classList.contains("mini")) root.style.setProperty("--tr-dock", `${dock.offsetHeight + 8}px`);
    settle(f);
  })).observe(read);
  new ResizeObserver(() => requestAnimationFrame(() => {
    const f = feed();
    if (!visible || !f || dock.classList.contains("mini")) return;
    root.style.setProperty("--tr-dock", `${dock.offsetHeight + 8}px`);
    if (f.stick) toEnd(f);
  })).observe(dock);

  // 只有停在最底下、确实在跑时才走秒
  setInterval(() => {
    const f = feed();
    if (!visible || document.hidden || !f?.stick || offline() || !working(cur)) return;
    paintAgents(f);
    paintDock();
  }, 1000);
  const wake = () => { if (visible && !document.hidden) { mainConn.nudge(); subConn.nudge(); } };
  document.addEventListener("visibilitychange", wake);
  window.addEventListener("online", wake);
  i18n.subscribe(() => { if (cur) { for (const f of feeds.values()) paintAgents(f); part("tr-pick").dataset.for = ""; paintDock(); } });
}

async function uploadImages(files: File[]) {
  const f = cur;
  for (const file of files) {
    try {
      const { path } = await uploadAttachment(file);
      if (f === cur) { insertAtCursor(input, path + " "); if (f) f.draft = input.value; }
      else if (f) f.draft += path + " ";
    } catch (err) { toast(t("图片上传失败：{p0}", { p0: (err as Error).message }), true); }
  }
  grow();
  paintDock();
}

/** 显示某个终端的记录并开始接收 */
export function showRecord(session: string, key: string) {
  const id = `${session}/${key}`;
  if (cur && cur.session !== session) { states = {}; marks = new Map(); }
  let f = feeds.get(id);
  if (!f) { f = newFeed(session, key); keep(id, f); }
  visible = true;
  root.classList.remove("hidden");
  if (marks.get(key) === "new") { marks.delete(key); hooks.marks(marks); }
  if (f !== cur || sub) { subConn.close(); switchTo(() => { sub = null; cur = f!; }); }
  else { paintLive(f); paintDock(); settle(f); }
  if (mainConn.feed !== f || mainConn.state === "closed") mainConn.open(f);
  else hooks.conn(mainConn.state, 0, "");
}

/** 断开并收起；内容、位置和草稿留着 */
export function hideRecord() {
  visible = false;
  disconnectRecord();
  root.classList.add("hidden");
}
export function disconnectRecord() {
  if (sub) leaveAgent();
  mainConn.close();
  marks = new Map();
  hooks.marks(marks);
  paintDock();
}
export function reconnectRecord() { if (cur) { mainConn.open(cur); if (sub) subConn.open(sub); } }
/** 终端标签关掉了 */
export function forgetRecord(session: string, key: string) {
  for (const [id, f] of feeds) {
    if (f.session !== session || f.key !== key) continue;
    if (f === cur || f === sub) { disconnectRecord(); cur = null; }
    f.log.remove();
    feeds.delete(id);
  }
}
