import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';

// The terminal page's transcript view (term-record.ts) with a synthetic stream.
// What matters: nothing on the page changes while the reader is scrolled up, the
// terminal's own PTY stream is closed meanwhile, one button sends or stops, and
// input names the terminal and conversation it belongs to.
// Needs a running Claude workspace; leaves the page on the plain terminal.
export async function termRecordSmoke(page, {session}) {
  const streams = [], posts = [], olders = [], ptys = {open: 0, closed: 0};
  const terminals = {main: {conversation: 'c1', status: 'idle'}, t1: {conversation: 'c2', status: 'idle'}};
  const projects = [{id: 'p1', session_id: session, name: '工作区', path: '.', arguments: [], revision: 1, created_at: ''}];
  const open = [['t1', 'agent'], ['t2', 'shell']].map(([id, kind]) => ({id, session_id: session, project_id: 'p1', kind, state: 'open', arguments: [], created_at: ''}));
  const t0 = Date.now() - 60000;
  let at = 1000;
  const ev = (kind, more = {}) => ({at: at += 10, kind, ts: t0 + at, ...more});
  const long = n => Array.from({length: n}, (_, i) => `第 ${i + 1} 段`).join('\n\n');
  const history = [ev('user', {text: '先看看'}), ev('tool', {id: 'r1', name: 'Read', text: '/workspace/a.ts'}), ev('result', {id: 'r1', detail: 'ok'}), ev('text', {text: long(40)}), ev('turn', {ms: 3000})];
  const ws = () => streams.at(-1).ws;
  const send = m => ws().send(JSON.stringify(m));
  const state = patch => { Object.assign(terminals.main, patch); send({type: 'state', terminals, now: Date.now()}); };
  const log = (...events) => send({type: 'log', conversation: 'c1', from: 1000, next: at + 10, events});

  const clientProjects = `**/api/sessions/${session}/client-projects`, clientTerminals = `**/api/sessions/${session}/client-terminals`, older = `**/api/sessions/${session}/term-record/*/older?*`, input = `**/api/sessions/${session}/term-record/*/input`;
  await page.route(clientProjects, route => route.fulfill({json: projects}));
  await page.route(clientTerminals, route => route.fulfill({json: open}));
  await page.route(older, route => {
    olders.push(new URL(route.request().url()).searchParams.get('before'));
    return route.fulfill({json: {events: [{at: 10, kind: 'user', ts: t0, text: '更早的一句'}, {at: 20, kind: 'text', ts: t0 + 1, text: '更早的回答'}], from: 0, next: 1000}});
  });
  let refuse = '';
  await page.route(input, route => {
    const req = route.request();
    posts.push({terminal: new URL(req.url()).pathname.split('/').at(-2), ...req.postDataJSON()});
    return refuse ? route.fulfill({status: 409, json: {error: refuse}}) : route.fulfill({json: {ok: true}});
  });
  await page.routeWebSocket(new RegExp(`/api/sessions/${session}/client-terminals/[^/]+/stream`), s => { ptys.open++; s.onClose(() => { ptys.closed++; }); });
  await page.routeWebSocket(new RegExp(`/api/sessions/${session}/term-record/stream`), s => {
    const q = new URL(s.url()).searchParams;
    streams.push({ws: s, q});
    s.onMessage(() => {});
    const key = q.get('terminal');
    if (q.get('agent')) {
      s.send(JSON.stringify({type: 'log', conversation: 'c1', reset: true, from: 0, next: 99, events: [{at: 1, kind: 'user', ts: t0, text: '子代理的任务'}, {at: 2, kind: 'text', ts: t0 + 1, text: '子代理 ' + q.get('agent')}]}));
      return;
    }
    s.send(JSON.stringify({type: 'state', terminals, now: Date.now()}));
    if (key === 'main' && !q.get('next')) s.send(JSON.stringify({type: 'log', conversation: 'c1', reset: true, from: 1000, next: at + 10, events: history}));
    if (key === 't1') s.send(JSON.stringify({type: 'log', conversation: 'c2', reset: true, from: 0, next: 10, events: []}));
  });

  const size = page.viewportSize();
  await page.setViewportSize({width: 390, height: 844});
  await page.reload();
  await page.locator('#app').waitFor({state: 'visible'});
  await page.evaluate(id => { location.hash = `#/sessions/${id}/term`; }, session);
  const R = page.locator('#term-record'), feed = R.locator('.tr-log:not(.hidden)'), view = page.locator('#term-view');
  const box = R.locator('textarea'), go = R.locator('.tr-go'), jump = R.locator('.tr-jump'), what = R.locator('.tr-info .what');
  const tab = name => page.locator('#term-tablist .term-tab-btn', {hasText: name});
  const says = async (locator, text) => { await locator.filter({hasText: text}).first().waitFor(); };
  const until = async (ok, message) => { const end = Date.now() + 8000; while (!await ok()) { assert.ok(Date.now() < end, message); await page.waitForTimeout(40); } };
  const shot = async name => {
    if (!process.env.AGENTBOX_TERM_RECORD_SCREENSHOTS) return;
    await mkdir('output/playwright', {recursive: true});
    await page.screenshot({path: `output/playwright/term-record-${name}.png`, animations: 'disabled'});
  };

  // The terminal stays the default; a shell has no transcript.
  await tab('Claude 1').click();
  await until(() => ptys.open === 1, 'a terminal tab attaches to its PTY');
  assert.equal(await view.innerText(), '记录');
  assert.equal(await R.isVisible(), false);
  await tab('Shell 1').click();
  assert.equal(await view.isVisible(), false, 'a shell tab offers no transcript');
  await tab('Claude 1').click();

  // Switching closes the PTY of the Claude tab, so its screen is no longer sent.
  await view.click();
  await says(feed, 'Claude 已经打开');
  await until(() => ptys.closed >= 1, 'the PTY stream closes while the transcript is shown');
  assert.equal(await page.locator('#term-mount').isVisible(), false);
  assert.equal(await page.locator('#term-keys').isVisible(), false);
  await tab('主终端').click();
  await says(feed, '第 40 段');
  assert.equal(streams.at(-1).q.get('terminal'), 'main');
  const bottom = () => feed.evaluate(l => l.scrollHeight - l.clientHeight - l.scrollTop);
  assert.ok(await bottom() < 2, 'opens at the newest message');
  assert.match(await feed.locator('.tr-proc > summary').innerText(), /过程 1 步，用时 3 秒/);
  for (const width of [320, 390]) {
    await page.setViewportSize({width, height: 844});
    assert.deepEqual(await page.evaluate(() => [document.documentElement.scrollWidth - innerWidth, document.querySelector('#term-record .tr-log:not(.hidden)').scrollWidth - document.querySelector('#term-record .tr-log:not(.hidden)').clientWidth]), [0, 0], `no sideways scrolling at ${width}`);
  }

  // Sending names the terminal and conversation; the bubble becomes the recorded one.
  await box.fill('改一下标题');
  await go.click();
  await until(() => posts.length === 1, 'the message is posted');
  assert.deepEqual(posts[0], {terminal: 'main', action: 'send', conversation: 'c1', text: '改一下标题'});
  await go.click({force: true}).catch(() => {});
  assert.equal(posts.length, 1, 'a second tap right after sending does nothing');
  state({status: 'busy', since: Date.now()});
  log(ev('user', {text: '改一下标题', ts: Date.now()}), ev('tool', {id: 'b1', name: 'Bash', text: '跑测试', detail: 'npm test', ts: Date.now()}));
  await says(what, '正在运行 跑测试');
  assert.equal(await feed.locator('.tr-sent').count(), 0, 'the sent bubble is replaced, not doubled');
  assert.equal(await feed.locator('.tr-me', {hasText: '改一下标题'}).count(), 1);
  assert.ok(await bottom() < 2, 'at the bottom it follows');

  // Scrolled up: nothing on the page moves or changes, new messages are only counted.
  await feed.evaluate(l => { l.scrollTop = 200; });
  await jump.waitFor();
  const still = () => feed.evaluate(l => l.scrollTop + l.innerHTML);
  const before = await still();
  log(ev('result', {id: 'b1', detail: 'passed', ts: Date.now()}), ev('text', {text: '测试过了', ts: Date.now()}), ev('text', {text: long(12), ts: Date.now()}));
  send({type: 'agents', conversation: 'c1', agents: []});
  await until(async () => /^\d+ 条新的$/.test(await jump.innerText()), 'new messages are counted');
  assert.equal(await still(), before, 'the page does not change while reading');
  state({status: 'idle'});
  await page.waitForTimeout(2800); // past the moment a finished turn is folded
  assert.equal(await still(), before, 'a finished turn is not folded under the reader either');
  await shot('reading');
  await jump.click();
  await says(feed, '测试过了');
  assert.ok(await bottom() < 2, 'the button goes to the newest message');
  assert.equal(await jump.isVisible(), false);

  // Earlier messages load above without moving what is on screen.
  await feed.evaluate(l => { l.scrollTop = 0; });
  const anchor = () => feed.locator('.tr-me', {hasText: '先看看'}).evaluate(n => Math.round(n.getBoundingClientRect().top));
  const y = await anchor();
  await R.locator('.tr-log:not(.hidden) .tr-older').click();
  await says(feed, '更早的回答');
  assert.deepEqual(olders, ['1000']);
  assert.ok(Math.abs(await anchor() - y) <= 60, 'the reader stays where they were');
  await jump.click();

  // A dropped connection resumes after the last byte, without reloading the page's content.
  const n = streams.length;
  ws().close({code: 1011, reason: ''});
  await until(() => streams.length > n, 'reconnects');
  assert.equal(streams.at(-1).q.get('conversation'), 'c1');
  assert.equal(streams.at(-1).q.get('next'), String(at + 10));
  assert.equal(await feed.locator('.tr-me', {hasText: '改一下标题'}).count(), 1);

  // Stop needs two taps.
  state({status: 'busy', since: Date.now()});
  await page.waitForTimeout(1300);
  await go.click();
  assert.equal(posts.length, 1, 'one tap does not stop');
  await says(go, '再点停止');
  await go.click();
  await until(() => posts.length === 2, 'the second tap stops');
  assert.deepEqual(posts[1], {terminal: 'main', action: 'stop', conversation: 'c1'});

  // A single-choice question is answered in place; anything else goes to the terminal.
  const ask = (id, multiSelect) => ev('tool', {id, name: 'AskUserQuestion', input: {questions: [{question: '发在哪里？', multiSelect, options: [{label: '朋友圈', description: '竖版'}, {label: '打印'}]}]}, ts: Date.now()});
  log(ask('q1', false));
  state({status: 'waiting', waiting: 'input needed'});
  await R.locator('.tr-pick .o').nth(1).waitFor();
  assert.equal(await page.locator('.term-tab[data-mark="ask"]').count(), 1);
  await shot('question');
  await R.locator('.tr-pick .o').nth(1).click();
  await until(() => posts.length === 3, 'the choice is posted');
  assert.deepEqual(posts[2], {terminal: 'main', action: 'choose', conversation: 'c1', question: 'q1', option: 1});
  log(ev('result', {id: 'q1', detail: '打印', ts: Date.now()}), ask('q2', true));
  state({status: 'waiting'});
  await says(R.locator('.tr-pick'), '去终端处理');
  assert.deepEqual(await R.locator('.tr-pick .o').allInnerTexts(), ['去终端处理']);

  // Subagents: one row each, opened in place, next/previous in the order they were started.
  log(ev('result', {id: 'q2', ts: Date.now()}), ev('tool', {id: 'a1', name: 'Agent', text: '找资料', ts: Date.now()}), ev('tool', {id: 'a2', name: 'Agent', text: '写介绍', ts: Date.now()}));
  send({type: 'agents', conversation: 'c1', agents: [{id: 'k2', tool: 'a2', name: '写介绍', ts: Date.now()}, {id: 'k1', tool: 'a1', name: '找资料', state: 'done', ts: Date.now()}]});
  state({status: 'busy', since: Date.now()});
  await says(feed.locator('.tr-team'), '2 个子代理，做完 1 个');
  await shot('agents');
  await feed.locator('.tr-kid').first().click();
  await says(feed, '子代理 k1');
  await R.locator('.tr-sib button').last().click();
  await says(feed, '子代理 k2');
  await R.locator('.tr-subtop button').click();
  await says(feed, '改一下标题');

  // Each terminal keeps its own draft, and a refused message goes back to the box.
  await box.fill('还没写完');
  await tab('Claude 1').click();
  await says(feed, 'Claude 已经打开');
  assert.equal(await box.inputValue(), '');
  refuse = '这个终端里的对话换了';
  await box.fill('给另一个终端');
  await go.click();
  await until(async () => await box.inputValue() === '给另一个终端', 'the refused text is back in the box');
  assert.equal(posts.at(-1).terminal, 't1');
  refuse = '';
  await tab('主终端').click();
  assert.equal(await box.inputValue(), '还没写完');

  // Desktop: a centred column; Enter sends, Shift+Enter does not.
  await page.setViewportSize({width: 1440, height: 900});
  state({status: 'idle'});
  const column = await feed.evaluate(l => { const s = getComputedStyle(l); return l.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight); });
  assert.ok(Math.abs(column - 780) <= 20, `text column is ${column}px wide`);
  await shot('desktop');
  const count = posts.length;
  await box.fill('一');
  await box.press('Shift+Enter');
  await page.keyboard.type('二');
  assert.equal(posts.length, count);
  await box.press('Enter');
  await until(() => posts.length === count + 1, 'Enter sends');
  assert.equal(posts.at(-1).text, '一\n二');

  // The choice survives a reload; going back reconnects the PTY and ends the transcript stream.
  await page.reload();
  await page.locator('#app').waitFor({state: 'visible'});
  await says(feed, '第 40 段');
  let ended = false;
  ws().onClose(() => { ended = true; });
  await view.click();
  await until(() => ended, 'the transcript stream ends in the terminal');
  await page.locator('#term-mount .xterm').first().waitFor();
  assert.equal(await R.isVisible(), false);
  assert.equal(await view.innerText(), '记录');

  for (const url of [clientProjects, clientTerminals, older, input]) await page.unroute(url);
  await page.setViewportSize(size);
  console.log('Terminal transcript: terminal by default, PTY closed while reading, frozen while scrolled up, counted/jump, earlier pages, resume, send/stop/choose targets, subagents, drafts, refusal, narrow and desktop layout passed');
}
