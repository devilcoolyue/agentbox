#!/usr/bin/env node
import {featureLifetimeSmoke, thinkingStreamSmoke} from './test-feature-lifetimes-browser.mjs';
import {diagnosticsSmoke} from './test-diagnostics-browser.mjs';
// Synthetic API/browser regression. No Docker, real accounts or provider calls.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {loginProblemsSmoke, problemsSmoke} from './test-problems-browser.mjs';
import { responsiveSmoke } from './test-responsive.mjs';
import { skinsSmoke } from './test-skins.mjs';
import { themesSmoke } from './test-themes.mjs';
import { iconManagerSmoke } from './test-icon-manager.mjs';
import { switchAccountSmoke } from './test-switch-account.mjs';
import { keepaliveSmoke } from './test-keepalive.mjs';
import { announcementSmoke } from './test-announcement.mjs';
import { accountModelsSmoke } from './test-account-models.mjs';
import { userPickerSmoke } from './test-user-picker.mjs';
import { userStorageSmoke } from './test-user-storage.mjs';
import { mcpSmoke } from './test-mcp.mjs';
import { extensionsSmoke } from './test-extensions.mjs';
import { remoteBrowserSmoke } from './test-remote-browser.mjs';
import { imageUpdateSmoke } from './test-image-updates.mjs';
import {updateComponentsSmoke} from './test-update-components.mjs';
import { pricingSmoke } from './test-pricing.mjs';
import { chatFooterSmoke } from './test-chat-footer.mjs';
import { chatContextSmoke } from './test-chat-context.mjs';
import { chatCommandsSmoke } from './test-chat-commands.mjs';
import { chatMentionsSmoke } from './test-chat-mentions.mjs';
import { chatTasksSmoke } from './test-chat-tasks.mjs';
import { chatCodexItemsSmoke } from './test-chat-codex-items.mjs';
import { chatClaudeToolsSmoke } from './test-chat-claude-tools.mjs';
import { chatHistorySettingsSmoke, chatPagesSmoke } from './test-chat-pages.mjs';
import { chatOutlineSmoke } from './test-chat-outline.mjs';
import { headFoldSmoke } from './test-head-fold.mjs';
import { assertActionIcons, fileActionSmoke } from './test-actions.mjs';
import { terminalTouchSmoke } from './test-term-touch.mjs';
import { terminalClipboardSmoke } from './test-term-clipboard.mjs';
import { terminalTabsSmoke } from './test-term-tabs.mjs';
import { termRecordSmoke } from './test-term-record.mjs';
import { humanActivitySmoke, userActivitySmoke } from './test-user-activity.mjs';
import { chatParallelSmoke } from './test-chat-parallel.mjs';
import { motionSmoke } from './test-motion.mjs';
import {browserEngine,cancelledFetchError,launchBrowser,recordNavigations} from './playwright-launch.mjs';

export async function smoke(page) {
 await page.addInitScript(() => { if (window === window.top && /^https?:$/.test(location.protocol)) localStorage.setItem("agentbox.language", "zh-CN"); });
 page.setDefaultTimeout(15000);
 recordNavigations(page, 'console');
 const root = resolve(fileURLToPath(new URL('../internal/web/static/', import.meta.url)));
 const server = createServer(async (req,res) => {
  try {
   const rel = decodeURIComponent(req.url.split('?')[0]).replace(/^\/_v\/[^/]+/, '');
   const path = resolve(root, '.' + (rel === '/' ? '/index.html' : rel));
   if (!path.startsWith(root + '/')) {res.writeHead(403).end();return;}
   const data = await readFile(path);
   res.setHeader('Content-Type', ({'.js':'text/javascript','.css':'text/css','.html':'text/html','.svg':'image/svg+xml'})[extname(path)] || 'application/octet-stream');
   res.end(data);
  } catch { res.writeHead(404).end(); }
 });
 const fixtureSockets=new Set();
 server.on('connection',socket=>{fixtureSockets.add(socket);socket.once('close',()=>fixtureSockets.delete(socket));});
 await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
 const base = `http://127.0.0.1:${server.address().port}`;
 // WebKit reports fetches cancelled by reload/navigation as page errors although refreshAll
 // catches the rejection; see cancelledFetchError.
 const errors = []; page.on('pageerror', e => { if (cancelledFetchError(e)) return; errors.push(e.stack || e.message); console.error('Browser page error:', e.stack || e.message); });
 let settingsWrites = 0, monitorCalls = 0, updateChecks = 0, updateReads = 0;
 let release = {current_version:'v0.1.0-rc.2-updates2',revision:'0123456789abcdef',built_at:'2026-09-24T08:00:00Z',latest_version:'',available:false,comparable:true,release_url:'https://github.com/devilcoolyue/agentbox/releases',notes:'',checked_at:0,attempted_at:0,error:''};
 let nextRelease = {latest_version:'v0.2.0',available:true,notes:'新增版本提醒。\n\n## 升级说明\n\n- **自动备份**后重启\n- [发行记录](https://github.com/devilcoolyue/agentbox/releases) · [仓库文档](docs/i18n.md) · [坏链接](javascript:window.__notesXSS=1)\n\n```bash\nsudo agentbox --version\n```\n\n<script>window.__notesXSS=1</script>\n<img src="x" onerror="window.__notesXSS=1">'};
 let upgrade = {supported:true,reason:'',current_version:release.current_version,job:null};
 let upgradeStarts = 0, upgradeReads = 0, loseUpgradeResponse = false, upgradeOffline = false;
 const accounts = []; let accountCreates = 0, failOAuthOnce = true, oauthFinishes = 0, keyWrites = 0, modelDiscoveries = 0;
 let settings = { listen:'127.0.0.1:8180', agent_image:'fixture', permission_mode:'bypassPermissions', max_upload_mb:10,
  idle_timeout_min:30, turn_timeout_min:120, timezone:'UTC', container:{memory_mb:512,cpus:1,pids_limit:128,network:'none'},
  resources:{max_running:2,max_running_per_user:1,min_free_bytes:0},models:{claude:[],codex:[{id:'fixture',label:'Fixture',reasoning:{support:'supported',control:'effort',levels:['low','high','xhigh']}},{id:'fixture-lite',label:'Fixture Lite',reasoning:{support:'supported',control:'effort',levels:['low','high']}},{id:'fixture-none',label:'No adjustment',reasoning:{support:'unsupported'}},{id:'fixture-custom',label:'Custom'}]}, default_models:{claude:'fixture',codex:'fixture'},
  terminal_tips:{tips:['fixture'],interval_sec:4,animation:'scroll'},tunnel:{enabled:false},proxy_bridge:{bind:'127.0.0.1:1081'},
  model_gateway:{bind:'172.17.0.1:1083',host:'172.17.0.1',dedicated_connections:false,active:false,needed:false},pricing:{} };
 const me = {user:'fixture',role:'admin',timezone:'UTC',models:{claude:[],codex:[]},quota:{metered:false}};
 Object.defineProperty(me,'chat_history_timeout_sec',{enumerable:true,get:()=>settings.chat_history_timeout_sec});
 let sessions = [{id:'fixture-space',name:'Fixture workspace',agent:'codex',account_id:'fixture',account_label:'Fixture',status:'stopped',default_model:'fixture'}];
 const chatMessages = []; let chatSocket, historyEntries = [], historyCosts = {}, historyThread = null;
 let usageRows = [];
 let usageTrend = {granularity:'hour',buckets:[],timezone:'Asia/Shanghai'}, usageTrendFail = false, usageTrendReads = 0, usageTrendQuery;
 await page.routeWebSocket('**/api/sessions/*/chat?*', ws => { chatSocket=ws; ws.onMessage(data => chatMessages.push(JSON.parse(data))); });
 let usageLiveSocket;
 await page.routeWebSocket('**/api/usage/live?*', ws => { usageLiveSocket = ws; });
 const terminalInput = []; let terminalSocket;
 await page.routeWebSocket('**/api/sessions/*/term?*', ws => {
  terminalSocket = ws;
  ws.onMessage(data => { if (typeof data !== 'string') terminalInput.push(data.toString()); });
 });
 await page.route('**/api/**', async route => {
  const u = new URL(route.request().url()), path=u.pathname;
  let body={};
  if (path === '/api/me/activity' && !/^Bearer \S/.test(route.request().headers().authorization||'')) errors.push('activity reported without a login');
  if (path === '/api/login') body={token:'synthetic-browser-token'};
  else if(path === '/api/me') body=me;
  else if(path === '/api/git/connections') body=[];
  else if(path === '/api/me/git') body={user:'fixture',name:'Fixture',email:'fixture@example.com'};
  else if(path === '/api/proxies') body={proxies:[],bridge_up:false,bridge_host:'127.0.0.1'};
  else if(path === '/api/pricing') body={active:{revision:'1',prices:{},managed:{},history:[],catalog:{url:'',auto_check:false}},candidate:{catalog:{schema:1,version:'fixture',published_at:'',entries:{}},revision:'c1',url:'',bundled:true,checked_at:0,attempted_at:0,error:''},changes:[],warnings:[],warnings_truncated:false,in_use:[]};
  else if(path === '/api/me/git/default') body={connection_id:''};
  else if(path === '/api/image-updates') body={settings:{enabled:false,channel:'stable',time:'04:00',update_codex:false},agent_image:settings.agent_image,previous_image:'',timezone:'UTC',status:{running:false,current:{},target:{}}};
  else if(path === '/api/updates') { updateReads++; body=release; }
  else if(path === '/api/updates/components') body={version:1,observed_at:Date.now(),server:{version:release.current_version,schema:11,candidate_compatibility:'preflight_required'},image:{reference:settings.agent_image,id:'',claude:'',codex:'',state:'unavailable',observed_at:0},desktop:{installed_version_state:'browser_unknown',server_protocol:1,sync_enabled:false}};
  else if(path === '/api/updates/upgrade') {
   if(route.request().method()==='POST') {
    upgradeStarts++;
    assert.equal(route.request().postDataJSON().version,'v0.2.0');
    upgrade.job={id:'a'.repeat(32),version:'v0.2.0',from_version:release.current_version,phase:'downloading',message:'正在下载发布包',error:'',started_at:Date.now(),updated_at:Date.now()};
    if(loseUpgradeResponse) { loseUpgradeResponse=false; await route.abort(); return; }
   } else {
    upgradeReads++;
    if(upgradeOffline) { await route.abort(); return; }
   }
   body=upgrade;
  }
  else if(path === '/api/updates/check') {
   assert.equal(route.request().method(),'POST'); updateChecks++;
   release={...release,...nextRelease,checked_at:Date.now(),attempted_at:Date.now()};body=release;
  }
  else if(path === '/api/system') body={version:'v0.1.0',go_version:'go1.26.6',docker_version:'28.5.2',schema_version:2,sessions_running:0,sessions_total:1,users:1,accounts:0,listen:'127.0.0.1:8180',data_dir:'/fixture/data',config_path:'/fixture/config.json',started_at:Date.now()};
  else if(path === '/api/tunnel/status') body={enabled:true,transparent:true,client_transparent:true,connected:true,proxy_up:true,since:Date.now()-10000,remote:'192.0.2.10:1234',maps:[],rules:['db.corp:5432','10.20.0.0/16'],workspaces:[{session:'fixture-space',name:'Fixture workspace',ready:true}]};
  else if(path === '/api/tunnel/probe') { assert.equal(route.request().postDataJSON().target,'db.corp:5432'); body={ok:true,elapsed_ms:12}; }
  else if(path === '/api/sessions') body=sessions;
  else if(path.endsWith('/models') && path.startsWith('/api/sessions/')) body={models:settings.models.codex,default_reasoning:{support:'unknown',control:'effort'},discovery:'available'};
  else if(path === '/api/accounts') {
   if(route.request().method()==='POST') {
    const data=route.request().postDataJSON(); accountCreates++;
    body={...data,cred_status:'missing',sessions:0};accounts.push(body);
   } else body=accounts;
  } else if(path.startsWith('/api/accounts/') && route.request().method()==='PATCH') {
   const id=path.split('/')[3], account=accounts.find(a=>a.id===id);Object.assign(account,route.request().postDataJSON());body=account;
  } else if(path.endsWith('/oauth/start')) {
   body={url:'https://auth.example.invalid/authorize?state=fixture'};
  } else if(path.endsWith('/oauth/finish')) {
   oauthFinishes++;
   if(failOAuthOnce){failOAuthOnce=false;await route.fulfill({status:400,json:{error:'state 不匹配，请重新粘贴回调地址'}});return;}
   accounts.find(a=>a.id===path.split('/')[3]).auth_mode='oauth';
   accounts.find(a=>a.id===path.split('/')[3]).cred_status='ok'; body={ok:true};
  } else if(path.endsWith('/models/discover')) {
   modelDiscoveries++; body={source:'api',endpoint:'https://relay.example.invalid/v1/models',latency_ms:5,models:[{id:'fixture',label:'Fixture'}]};
  } else if(path.endsWith('/apikey')) {
   keyWrites++; accounts.find(a=>a.id===path.split('/')[3]).auth_mode='apikey';
   accounts.find(a=>a.id===path.split('/')[3]).cred_status='ok';body={ok:true};
  } else if(['/api/proxies','/api/users','/api/tunnel/clients'].includes(path) || path.endsWith('/files')) body=[];
  else if(path.endsWith('/history')) body={entries:historyEntries,thread:historyThread,costs:historyCosts};
  else if(path === '/api/settings') {
   if(route.request().method()==='PUT'){settingsWrites++;const patch=route.request().postDataJSON();settings={...settings,...patch,...(patch.model_gateway?{model_gateway:{...settings.model_gateway,...patch.model_gateway}}:{})};}
   body=settings;
  } else if(path==='/api/monitor') {
   monitorCalls++;
   body={now:Date.now(),window_ms:0,process:{rss:0,heap_alloc:0,goroutines:1,uptime_ms:100},host:{cpu_count:1,load1:0,mem_total:0,mem_used:0,disks:[{roles:['system'],total:30*2**30,used:19*2**30,available:11*2**30},{roles:['data','tools'],total:49*2**30,used:35*2**30,available:14*2**30}]},summary:{total:0,running:0,cpu_percent:0,mem_usage:0},containers:[]};
  } else if(path==='/api/usage/trend') {
   usageTrendQuery=u.searchParams; usageTrendReads++;
   if(usageTrendFail) { await route.fulfill({status:500,json:{error:'boom'}}); return; }
   body=usageTrend;
  } else if(path==='/api/usage/events') {
   const kind=u.searchParams.get('kind'),rows=usageRows.filter(row=>!kind||row.kind===kind);
   const sum=key=>rows.reduce((n,row)=>n+(row[key]||0),0);
   body={rows,total:{rows:rows.length,turns:rows.length,input_tokens:sum('input_tokens'),output_tokens:sum('output_tokens'),cache_read_tokens:sum('cache_read_tokens'),cache_write_tokens:sum('cache_write_tokens'),cost_micro_usd:0},facets:{users:[],agents:[],models:[]},scope:'all',timezone:'UTC',order:'desc',limit:20,offset:0,sync:{last_scan_at:Date.now(),last_success_at:Date.now(),scanning:false,errors:0}};
  }
  await route.fulfill({json:body});
 });
 try {
  await page.goto(base + '/#/settings/container');
  await loginProblemsSmoke(page);
  await page.locator('#login-user').fill('fixture');await page.locator('#login-pass').fill('fixture-password');
  const password = page.locator('#login-pass'), reveal = page.locator('#login-password-toggle');
  assert.equal(await password.getAttribute('type'),'password');
  assert.equal(await reveal.getAttribute('data-icon'),'eye','hidden password offers the reveal action');
  assert.equal(await page.locator('.login-field-icon .ui-icon').count(),2);
  await reveal.click();
  assert.equal(await password.getAttribute('type'),'text');
  assert.equal(await reveal.getAttribute('aria-label'),'隐藏密码');
  assert.equal(await reveal.getAttribute('data-icon'),'eye-off','visible password offers the hide action');
  assert.equal(await password.inputValue(),'fixture-password');
  assert.equal(await page.locator('#login').isVisible(),true,'reveal must not submit login');
  await reveal.press('Space');
  assert.equal(await password.getAttribute('type'),'password');
  assert.equal(await password.inputValue(),'fixture-password');
  await reveal.click();
  await page.evaluate(async()=>{const {showLogin}=await import('/_v/{{BUILD}}/js/login.js');showLogin();});
  assert.equal(await password.getAttribute('type'),'password','returning to login resets visibility');
  await reveal.click();
  await page.locator('#login-btn').click();
  await page.locator('#app').waitFor({state:'visible'});
  assert.equal(await password.getAttribute('type'),'password');
  assert.equal(await password.inputValue(),'','successful login clears the password');
  await page.locator('#sec-container').waitFor({state:'visible'});
  assert.equal(new URL(page.url()).hash,'#/settings/container','login preserves destination');
  assert.equal(await page.locator('#login-btn').isDisabled(),false);
  async function usageSummarySmoke() {
  const texts=sel=>page.locator(sel).allInnerTexts();
  await page.waitForFunction(()=>document.querySelector('#us-main .us-value')?.textContent);
  assert.deepEqual(await texts('#us-main .us-label'),['总花费','总请求数','总 Token','缓存命中率']);
  // 80 read of 110 input + 80 read + 10 write: output never enters the rate.
  assert.deepEqual(await texts('#us-main .us-value'),['$0.00','3','3.2K','40.0%']);
  // Four metrics in one row of the card the chart shares; the round toggle sits centred on the divider below them.
  const tops=await page.locator('#us-main .us-item').evaluateAll(els=>els.map(e=>e.getBoundingClientRect().top));
  assert.equal(new Set(tops).size,1);
  const more=page.locator('#us-more'),lastCard=await page.locator('#us-main .us-item').nth(3).boundingBox();
  const card=await page.locator('#usage-stats').boundingBox(),divider=await page.locator('.us-divider').boundingBox();
  assert.ok(await page.locator('#usage-stats #ut-chart').count(),'chart lives in the same card as the metrics');
  const toggleBox=await more.boundingBox(),toggleMid={x:toggleBox.x+toggleBox.width/2,y:toggleBox.y+toggleBox.height/2};
  assert.ok(Math.abs(toggleMid.x-(card.x+card.width/2))<1,'toggle is centred on the card');
  assert.ok(Math.abs(toggleMid.y-divider.y)<1.5&&divider.y>=lastCard.y+lastCard.height-0.5,'toggle rides the divider under the metrics');
  assert.ok(Math.abs(toggleBox.width-toggleBox.height)<0.5&&toggleBox.width<=32,'toggle is a small round button');
  assert.equal(await more.getAttribute('aria-label'),'更多指标');
  assert.equal(await page.locator('#us-detail .us-item').first().isVisible(),false,'the buckets start tucked away');
  assert.equal(await more.getAttribute('aria-expanded'),'false');
  await more.click();
  assert.equal(await more.getAttribute('aria-expanded'),'true');
  assert.deepEqual(await texts('#us-detail .us-label'),['输入','输出','缓存写入','缓存读取']);
  assert.deepEqual(await texts('#us-detail .us-value'),['110','3.0K','10','80']);
  // Cache read lines up under the hit rate, as the reference does.
  const under=await page.locator('#us-detail .us-item').nth(3).boundingBox(),rate=await page.locator('#us-main .us-item').nth(3).boundingBox();
  assert.ok(Math.abs(under.x-rate.x)<1&&Math.abs(under.width-rate.width)<1,'second row aligns with the cards');
  assert.ok(under.y>rate.y+rate.height,'second row sits below the cards');
  const openToggle=await more.boundingBox();
  assert.ok(openToggle.y+openToggle.height/2>=under.y+under.height-0.5,'the toggle moves down under the second row');
  assert.equal(await more.getAttribute('data-tip'),'收起指标');
  assert.equal(await page.evaluate(()=>localStorage.getItem('agentbox_usage_more_metrics')),'open');
  // The card tip carries the exact number, the ? explains the definition.
  assert.equal(await page.locator('#us-main .us-item').nth(2).getAttribute('data-tip'),'3,200');
  assert.match(await page.locator('#us-main .us-help').nth(1).getAttribute('data-tip'),/不含输出 token/);
  assert.equal(await page.locator('#us-main .us-help').nth(1).getAttribute('aria-label'),'缓存命中率');
  if(process.env.AGENTBOX_USAGE_SCREENSHOTS) await page.screenshot({path:'output/playwright/usage-summary-desktop.png',animations:'disabled'});
  // The secondary buckets are figures, not chart switches.
  assert.equal(await page.locator('#us-detail .us-pick').count(),0);
  await more.click();
  assert.equal(await page.locator('#us-detail .us-item').first().isVisible(),false);
  assert.equal(await page.evaluate(()=>localStorage.getItem('agentbox_usage_more_metrics')),'closed');
  }

  async function usageTrendSmoke() {
  const trendTexts=sel=>page.locator(sel).allInnerTexts();
  const box=sel=>page.locator(sel).boundingBox();
  // Starts collapsed when the page loaded in a short window, which leaves the height to the table.
  if(await page.locator('#ut-toggle').getAttribute('aria-expanded')==='false') await page.locator('#ut-toggle').click();
  await page.waitForFunction(()=>document.querySelectorAll('#ut-slots .ut-slot').length===14);
  assert.equal(await page.locator('#ut-slots .ut-bar').count(),2,'empty hours keep their slot but draw no bar');
  assert.equal(await page.locator('#ut-title').innerText(),'Token · 按小时');
  // Total tokens is the charted metric until another figure is picked; a dark underline marks it.
  const picked=()=>page.locator('#us-main .us-item.active .us-pick').getAttribute('data-metric');
  const underlineUnder=async n=>{
   const tile=await box(`#us-main .us-item:nth-child(${n+1})`),ink=await box('#us-main > .ink');
   const style=await page.locator('#us-main > .ink').evaluate(e=>{const c=getComputedStyle(e);return {width:c.borderBottomWidth,style:c.borderBottomStyle};});
   assert.deepEqual(style,{width:'2px',style:'solid'});
   assert.ok(Math.abs(ink.x-tile.x)<1&&Math.abs(ink.width-tile.width)<1&&Math.abs(ink.y+ink.height-tile.y-tile.height)<1,`underline sits under metric ${n}`);
  };
  assert.equal(await picked(),'tokens');
  assert.deepEqual(await page.locator('#us-main .us-pick').evaluateAll(els=>els.map(e=>e.getAttribute('aria-pressed'))),['false','false','true','false']);
  await underlineUnder(2);
  // Axis steps follow the reference chart: 2.14M tops out at 3M with a 1.5M midline.
  assert.deepEqual(await trendTexts('#ut-y span'),['3M','1.5M','0']);
  assert.equal(await page.evaluate(async()=>{const {axisTop}=await import('/_v/{{BUILD}}/js/usage-trend.js');return [1,2,3,5,13,1910000,2138741,4200].map(axisTop).join();}),'2,2,4,6,16,2000000,3000000,5000');
  const plot=await box('#ut-plot'),tall=await box('#ut-slots .ut-slot:nth-child(14) .ut-bar'),tiny=await box('#ut-slots .ut-slot:nth-child(10) .ut-bar');
  assert.ok(Math.abs(tall.height-plot.height*2138741/3000000)<1.5,'bar height is proportional to the axis');
  assert.ok(tiny.height>=2&&tiny.height<3,'a near-zero value still leaves a visible mark');
  assert.ok(Math.abs(tall.y+tall.height-plot.y-plot.height)<1,'bars grow from the baseline');
  // Tick labels stay inside the chart and never touch each other.
  const ticks=await page.locator('#ut-x span').evaluateAll(els=>els.map(e=>{const r=e.getBoundingClientRect();return {text:e.textContent,left:r.left,right:r.right};}));
  assert.equal(ticks[0].text,'00:00');
  assert.ok(ticks.length>=4,'wide charts show several ticks');
  assert.ok(ticks[0].left>=plot.x-0.5&&ticks.at(-1).right<=plot.x+plot.width+0.5,'edge tick labels are pulled inside the chart');
  ticks.slice(1).forEach((tick,i)=>assert.ok(tick.left>=ticks[i].right+4,`ticks ${ticks[i].text} and ${tick.text} overlap`));

  // The whole column is the hit target, even for an hour with no bar at all.
  const emptyHour=await box('#ut-slots .ut-slot:nth-child(3)');
  await page.mouse.move(emptyHour.x+emptyHour.width/2,emptyHour.y+10);
  await page.locator('#ut-tip').waitFor({state:'visible'});
  assert.equal(await page.locator('#ut-tip-head').innerText(),'2026/11/02 02:00');
  assert.equal(await page.locator('#ut-tip-value').innerText(),'0');
  // The tooltip flips to the left of the last column instead of covering its bar.
  await page.mouse.move(tall.x+tall.width/2,tall.y+tall.height/2);
  await page.waitForFunction(()=>document.querySelector('#ut-tip-head').textContent==='2026/11/02 13:00');
  assert.deepEqual(await page.locator('#ut-tip-name').innerText(),'Token');
  assert.equal(await page.locator('#ut-tip-value').innerText(),'2,138,741');
  assert.equal(await page.locator('#ut-slots .ut-slot.on').count(),1);
  const tipBox=await box('#ut-tip'),onBox=await box('#ut-slots .ut-slot.on');
  assert.ok(tipBox.x+tipBox.width<=onBox.x,'tooltip sits beside the hovered column');
  if(process.env.AGENTBOX_USAGE_SCREENSHOTS) {
   await page.screenshot({path:'output/playwright/usage-trend-desktop.png',animations:'disabled'});
   await page.evaluate(()=>{document.documentElement.dataset.theme='dark';});
   await page.screenshot({path:'output/playwright/usage-trend-dark.png',animations:'disabled'});
   await page.evaluate(()=>{document.documentElement.dataset.theme='light';});
  }

  // Picking a figure redraws locally: same buckets, no new request. The whole tile is the target, not just its name.
  const reads=usageTrendReads;
  await page.locator('#us-main .us-pick[data-metric="cost"]').click();
  assert.deepEqual(await trendTexts('#ut-y span'),['$3','$1.5','$0']);
  assert.equal(await page.locator('#ut-title').innerText(),'费用 · 按小时');
  const requestsValue=await box('#us-main .us-item:nth-child(2) .us-value');
  await page.mouse.click(requestsValue.x+requestsValue.width/2,requestsValue.y+requestsValue.height/2);
  assert.deepEqual(await trendTexts('#ut-y span'),['16','8','0']);
  assert.equal(await page.locator('#ut-title').innerText(),'请求 · 按小时');
  assert.equal(await page.locator('#us-main .us-pick[data-metric="requests"]').getAttribute('aria-pressed'),'true');
  assert.equal(await picked(),'requests');
  await underlineUnder(1);
  assert.equal(await page.evaluate(()=>localStorage.getItem('agentbox_usage_trend_metric')),'requests');
  // The ? keeps its own tip instead of switching the chart.
  await page.locator('#us-main .us-item:nth-child(4) .us-help').click();
  assert.equal(await picked(),'requests','the ? is not part of the switch');
  // The hit rate is charted per bucket with the same formula as the summary; hours without input draw nothing.
  await page.locator('#us-main .us-pick[data-metric="hit"]').click();
  assert.deepEqual(await trendTexts('#ut-y span'),['100%','50%','0%']);
  assert.equal(await page.locator('#ut-title').innerText(),'缓存命中率 · 按小时');
  assert.equal(await page.locator('#ut-slots .ut-bar').count(),1,'0% and no-input hours leave no bar');
  const hitBar=await box('#ut-slots .ut-slot:nth-child(14) .ut-bar');
  assert.ok(Math.abs(hitBar.height-plot.height*0.935)<1.5,'hit-rate bar is a share of 100%');
  await page.mouse.move(hitBar.x+hitBar.width/2,hitBar.y+hitBar.height/2);
  await page.waitForFunction(()=>document.querySelector('#ut-tip-head').textContent==='2026/11/02 13:00');
  assert.equal(await page.locator('#ut-tip-value').innerText(),'93.5%');
  assert.equal(await page.locator('#ut-tip-name').innerText(),'缓存命中率');
  await page.mouse.move(emptyHour.x+emptyHour.width/2,emptyHour.y+10);
  await page.waitForFunction(()=>document.querySelector('#ut-tip-head').textContent==='2026/11/02 02:00');
  assert.equal(await page.locator('#ut-tip-value').innerText(),'—');
  await underlineUnder(3);
  assert.equal(usageTrendReads,reads,'switching metric must not refetch');

  // Keyboard reaches the same readout as the pointer.
  await page.mouse.move(0,0);
  await page.locator('#ut-tip').waitFor({state:'hidden'});
  await page.locator('#us-main .us-pick[data-metric="cost"]').focus();
  await page.keyboard.press('Enter');
  assert.equal(await picked(),'cost','the metric buttons work from the keyboard');
  await page.locator('#ut-toggle').focus();
  await page.keyboard.press('Tab');
  await page.locator('#ut-tip').waitFor({state:'visible'});
  assert.equal(await page.locator('#ut-tip-value').innerText(),'$2.8800');
  await page.keyboard.press('ArrowLeft');
  assert.equal(await page.locator('#ut-tip-head').innerText(),'2026/11/02 12:00');
  await page.keyboard.press('Escape');
  await page.locator('#ut-tip').waitFor({state:'hidden'});
  await page.locator('#us-main .us-pick[data-metric="tokens"]').click();

  // Multi-day hourly and daily axes label the change of day.
  const stored=usageTrend;
  usageTrend={...stored,buckets:Array.from({length:38},(_,i)=>{const hour=(i+10)%24;return {...stored.buckets[0],start:`2026-11-0${i+10<24?1:2}T${String(hour).padStart(2,'0')}:00`};})};
  await page.locator('#uf-refresh').click();
  await page.waitForFunction(()=>document.querySelectorAll('#ut-slots .ut-slot').length===38);
  assert.ok((await trendTexts('#ut-x span')).includes('11/02'),'hourly axis marks midnight with the date');
  usageTrend={...stored,granularity:'month',buckets:['2025-12','2026-01'].map(m=>({...stored.buckets[0],start:m+'-01T00:00'}))};
  await page.locator('#uf-refresh').click();
  await page.waitForFunction(()=>document.querySelectorAll('#ut-slots .ut-slot').length===2);
  assert.deepEqual(await trendTexts('#ut-x span'),['2025/12','2026/01']);

  // No records and a failed read both explain themselves inside the chart, without a toast.
  usageTrend={...stored,buckets:[]};
  await page.locator('#uf-refresh').click();
  await page.locator('#ut-note').filter({hasText:'这个时间范围内没有记录'}).waitFor();
  assert.deepEqual(await trendTexts('#ut-y span'),['0']);
  usageTrendFail=true;
  await page.locator('#uf-refresh').click();
  await page.locator('#ut-note').filter({hasText:'读取使用趋势失败'}).waitFor();
  assert.equal(await page.locator('#ut-chart.busy').count(),0);
  assert.equal(await page.locator('.toast').filter({hasText:'读取使用趋势失败'}).count(),0);
  usageTrendFail=false;
  // A body of the wrong shape counts as a failed read and must not poison later redraws.
  usageTrend={};
  await page.locator('#uf-refresh').click();
  await page.waitForFunction(()=>!document.querySelector('#ut-chart').classList.contains('busy'));
  await page.setViewportSize({width:1200,height:900});
  await page.setViewportSize({width:1280,height:900});
  await page.locator('#ut-note').filter({hasText:'读取使用趋势失败'}).waitFor();
  usageTrend=stored;
  await page.locator('#uf-refresh').click();
  await page.waitForFunction(()=>document.querySelectorAll('#ut-slots .ut-slot').length===14&&document.querySelector('#ut-note').hidden);

  // A failed refresh keeps the chart on screen.
  usageTrendFail=true;
  await page.locator('#uf-refresh').click();
  await page.waitForFunction(()=>!document.querySelector('#ut-chart').classList.contains('busy'));
  assert.equal(await page.locator('#ut-slots .ut-bar').count(),2);
  assert.equal(await page.locator('#ut-note').isVisible(),false);
  usageTrendFail=false;

  // Collapsed means collapsed: no reads until it is reopened, and the choice is remembered.
  await page.locator('#ut-toggle').click();
  assert.equal(await page.locator('#ut-chart').isVisible(),false);
  assert.equal(await page.locator('#ut-toggle').getAttribute('aria-expanded'),'false');
  const closedReads=usageTrendReads;
  await page.locator('#uf-refresh').click();
  await page.waitForFunction(()=>document.querySelector('#usage-table-scroll').getAttribute('aria-busy')==='false');
  assert.equal(usageTrendReads,closedReads);
  assert.equal(await page.evaluate(()=>localStorage.getItem('agentbox_usage_trend')),'closed');
  await page.locator('#ut-toggle').click();
  await page.waitForFunction(n=>document.querySelectorAll('#ut-slots .ut-slot').length===n,14);
  assert.equal(usageTrendReads,closedReads+1);
  assert.equal(await page.evaluate(()=>localStorage.getItem('agentbox_usage_trend')),'open');
  // Picking a figure while the chart is folded opens it on that metric, with one read.
  await page.locator('#ut-toggle').click();
  await page.locator('#us-main .us-pick[data-metric="requests"]').click();
  assert.equal(await page.locator('#ut-toggle').getAttribute('aria-expanded'),'true');
  await page.waitForFunction(n=>document.querySelectorAll('#ut-slots .ut-slot').length===n,14);
  assert.equal(usageTrendReads,closedReads+2);
  assert.deepEqual(await trendTexts('#ut-y span'),['16','8','0']);
  await page.locator('#us-main .us-pick[data-metric="tokens"]').click();
  assert.equal(usageTrendReads,closedReads+2,'picking while open never refetches');

  // The table still gets the space the chart leaves on a small laptop screen.
  await page.setViewportSize({width:1280,height:800});
  assert.ok((await box('#usage-table-scroll')).height>=140,'table keeps room next to the chart');
  await page.setViewportSize({width:1280,height:900});
  }

  async function usageSmoke() {
  usageTrend = {granularity:'hour',timezone:'Asia/Shanghai',buckets:Array.from({length:14},(_,hour)=>{
    // 13:00 keeps 2,138,741 tokens in all, 2M of them cache reads: a 93.5% hit rate. 09:00 has input but no reads.
    const [input_tokens,cache_read_tokens,requests,cost_micro_usd]=hour===13?[138741,2000000,13,2880000]:hour===9?[500,0,1,1000]:[0,0,0,0];
    return {start:`2026-11-02T${String(hour).padStart(2,'0')}:00`,requests,input_tokens,output_tokens:0,cache_read_tokens,cache_write_tokens:0,cost_micro_usd};
  })};
  usageRows = [
    {input_tokens:10,cache_read_tokens:80,cache_write_tokens:10,provider:'firstParty',effort:'xhigh',effort_control:'effort'},
    {input_tokens:100,cache_read_tokens:0,cache_write_tokens:0,kind:'title'},
    {input_tokens:0,cache_read_tokens:0,cache_write_tokens:0,effort:'medium',effort_control:'budget'},
  ].map((tokens,i)=>({id:i+1,ts:Date.now(),user:'fixture',session_id:'fixture-space',session_name:'Fixture workspace',thread_id:'thread',turn_id:'turn-'+i,agent:'claude',account_id:'fixture',model:'fixture-model',kind:'chat',billing:'table',output_tokens:1000,total_tokens:1100,cost_micro_usd:1000,ttft_ms:100,wall_ms:1000,duration_ms:900,...tokens}));
  await page.evaluate(async()=>{ const {emit}=await import('/_v/{{BUILD}}/js/state.js');emit('open-usage'); });
  await page.locator('#view-usage').waitFor({state:'visible'});
  await page.locator('#usage-sub').filter({hasText:'终端全量扫描'}).waitFor();
  await page.locator('#usage-rows .u-hit').first().waitFor();
  assert.deepEqual(await page.locator('#usage-rows .u-hit .u-v').allTextContents(),['80.0%','0.0%','—']);
  await usageSummarySmoke();
  await usageTrendSmoke();
  // The reasoning effort a web turn was sent with sits under its model.
  assert.deepEqual(await page.locator('#usage-rows .u-effort').allInnerTexts(),['Extra High','Medium (13000)']);
  assert.match(await page.locator('#usage-rows tr').first().locator('.u-sub:has(.u-effort)').innerText(),/官方直连[\s\S]*Extra High/);
  // A pushed usage notice reloads the page at once, without the refresh button or the poll.
  for (let i=0; !usageLiveSocket && i<100; i++) await new Promise(r=>setTimeout(r,50));
  assert.ok(usageLiveSocket,'usage page opened the live usage socket');
  const liveRows=await page.locator('#usage-rows tr').count(),liveTrendReads=usageTrendReads;
  await page.locator('#us-main .us-help').first().focus();
  usageRows.unshift({...usageRows[0],id:99,turn_id:'turn-live',kind:'terminal'});
  usageLiveSocket.send(JSON.stringify({type:'usage',sessions:['fixture-space']}));
  await page.waitForFunction(n=>document.querySelectorAll('#usage-rows tr').length===n,liveRows+1);
  assert.equal(await page.locator('#us-main .us-value').nth(1).innerText(),'4','the summary updates in place');
  assert.equal(await page.evaluate(()=>document.activeElement?.classList.contains('us-help')),true,'a live refresh keeps keyboard focus on the summary');
  assert.ok(usageTrendReads>liveTrendReads,'a pushed usage notice refreshes the chart too');
  usageRows.shift();
  usageLiveSocket.send(JSON.stringify({type:'usage',sessions:null}));
  await page.waitForFunction(n=>document.querySelectorAll('#usage-rows tr').length===n,liveRows);
  // Every type is its name with an icon in front, as plain text without a box.
  const kindBadges=page.locator('#usage-rows .u-kind');
  assert.deepEqual(await kindBadges.evaluateAll(els=>els.map(el=>[el.dataset.kind,el.querySelector('.ui-icon').dataset.iconName])),[['chat','message'],['title','type'],['chat','message']]);
  assert.equal(await kindBadges.nth(1).getAttribute('data-tip'),'起标题\n服务端自动为新对话生成标题的那趟消耗，不是用户发起的');
  assert.deepEqual(await kindBadges.evaluateAll(els=>els.map(el=>el.querySelector('.u-kind-label').innerText)),['对话','起标题','对话']);
  assert.equal(await kindBadges.nth(1).locator('.u-kind-label').isVisible(),true);
  assert.equal(await kindBadges.nth(0).evaluate(el=>getComputedStyle(el).borderTopStyle),'none','the type is not boxed');
  // Actions stay on the filter title row and the token card sums all four buckets.
  assert.equal(await page.locator('.uf-head .uf-actions #uf-export').count(),1);
  assert.equal(await page.locator('#uf-fields .uf-actions').count(),0);
  assert.equal(await page.locator('#us-main .us-item').nth(2).locator('.us-label').innerText(),'总 Token');
  const downloaded=page.waitForEvent('download');
  await page.locator('#uf-export').click();
  const csv=await readFile(await (await downloaded).path(),'utf8');
  const csvLines=csv.trim().split('\r\n'), hitColumn=csvLines[0].split(',').indexOf('缓存命中率');
  assert.ok(hitColumn>=0);
  assert.deepEqual(csvLines.slice(1).map(line=>line.split(',')[hitColumn]),['80.0%','0.0%','—']);
  const effortColumn=csvLines[0].split(',').indexOf('思考强度');
  assert.deepEqual(csvLines.slice(1).map(line=>line.split(',')[effortColumn]),['Extra High','','Medium (13000)']);
  // Worker spend stays on the owner workspace and carries the delegate call's ID.
  const delegationID='a'.repeat(32);
  usageRows.push(
    {...usageRows[0],id:4,session_id:'owner-space',session_name:'Owner project',kind:'delegation',model:'claude-sonnet-5-5',delegation_id:delegationID},
    {...usageRows[0],id:5,session_id:'deleted-owner',session_name:'',kind:'delegation',model:'gpt-5.5-mini',delegation_id:'b'.repeat(32)},
    {...usageRows[0],id:6,kind:'decision',agent:'decision',provider:'jev',effort:'',session_name:'Owner project',delegation_id:delegationID},
  );
  await page.locator('#uf-refresh').click();
  await page.waitForFunction(()=>document.querySelectorAll('#usage-rows tr').length===6);
  const workerUsage=page.locator('#usage-rows tr').nth(3),deletedUsage=page.locator('#usage-rows tr').nth(4),decisionUsage=page.locator('#usage-rows tr').nth(5);
  assert.equal(await workerUsage.locator('.u-sess').innerText(),'Owner project');
  assert.equal(await deletedUsage.locator('.u-sess').innerText(),'deleted-owner');
  assert.match(await workerUsage.innerText(),/委派跑腿/);
  assert.match(await decisionUsage.innerText(),/决策调用/);
  await workerUsage.locator('.u-why').click();
  assert.match(await page.locator('#cost-head').innerText(),new RegExp(`委派 ID：${delegationID}`));
  await page.locator('#cost-close').click();
  const delegationDownload=page.waitForEvent('download');
  await page.locator('#uf-export').click();
  const delegationCSV=await readFile(await(await delegationDownload).path(),'utf8');
  const delegationLines=delegationCSV.trim().split('\r\n').map(line=>line.split(',')),columns=delegationLines[0];
  const exported=(row,label)=>row[columns.indexOf(label)];
  assert.equal(exported(delegationLines[4],'工作空间'),'Owner project');
  assert.equal(exported(delegationLines[4],'类型'),'委派跑腿');
  assert.equal(exported(delegationLines[4],'委派ID'),delegationID);
  assert.equal(exported(delegationLines[6],'类型'),'决策调用');
  assert.equal(exported(delegationLines[6],'委派ID'),delegationID);
  await page.locator('#uf-kind').selectOption('delegation',{force:true});
  await page.waitForFunction(()=>document.querySelectorAll('#usage-rows tr').length===2);
  assert.deepEqual(await page.locator('#usage-rows .u-sess').allInnerTexts(),['Owner project','deleted-owner']);
  assert.equal(usageTrendQuery.get('kind'),'delegation','the chart follows the same filter as the table');
  await page.locator('#uf-kind').selectOption('',{force:true});
  await page.waitForFunction(()=>document.querySelectorAll('#usage-rows tr').length===6);
  // Terminal effort comes from the transcript, and survives display and CSV export.
  usageRows.push(
    {...usageRows[0],id:7,kind:'terminal',agent:'codex',provider:'',effort:'high',effort_control:'effort',ttft_ms:0,wall_ms:0,duration_ms:0},
    {...usageRows[0],id:8,kind:'terminal',agent:'claude',provider:'',effort:'max',effort_control:'effort',ttft_ms:620,wall_ms:4000,duration_ms:0},
    // Timed by the CLI itself (telemetry): exact, and preferred over the log estimate.
    {...usageRows[0],id:9,kind:'terminal',agent:'claude',provider:'',effort:'max',effort_control:'effort',ttft_ms:0,wall_ms:12600,duration_ms:0,api_ttft_ms:1502,api_duration_ms:12696},
    {...usageRows[0],id:10,kind:'terminal',agent:'claude',provider:'',effort:'max',effort_control:'effort',output_tokens:78,ttft_ms:0,wall_ms:5100,duration_ms:0,api_ttft_ms:4758,api_duration_ms:5252},
  );
  await page.locator('#uf-kind').selectOption('terminal',{force:true});
  await page.waitForFunction(()=>document.querySelectorAll('#usage-rows tr').length===4);
  assert.deepEqual(await page.locator('#usage-rows .u-effort').allInnerTexts(),['High','Max','Max','Max']);
  // Terminal rows carry one request's timing: measured by the CLI when its
  // telemetry arrived, otherwise estimated from the CLI log (marked ≈). Speed is
  // output ÷ (duration − first token); a short burst or an untimed row stays blank.
  assert.deepEqual(await page.locator('#usage-rows .u-lat .u-v').allInnerTexts(),['—','首字 ≈620 ms\n耗时 ≈4.0 s','首字 1.5 s\n耗时 12.7 s','首字 4.8 s\n耗时 5.3 s']);
  assert.deepEqual(await page.locator('#usage-rows .u-speed .u-v').allInnerTexts(),['—','≈296\ntok/s','89\ntok/s','—']);
  assert.equal(await page.locator('#usage-rows .u-speed').first().getAttribute('data-l'),'输出速度');
  assert.match(await page.locator('#usage-rows .u-lat').nth(2).getAttribute('data-tip'),/^Claude Code 自己量的这一次请求/);
  assert.match(await page.locator('#usage-rows .u-speed').nth(3).getAttribute('data-tip'),/^输出太少或生成用时太短/);
  const terminalDownload=page.waitForEvent('download');
  await page.locator('#uf-export').click();
  const terminalCSV=await readFile(await(await terminalDownload).path(),'utf8');
  const terminalLines=terminalCSV.trim().split('\r\n').map(line=>line.split(','));
  const terminalEffortColumn=terminalLines[0].indexOf('思考强度');
  assert.ok(terminalEffortColumn>=0);
  assert.deepEqual(terminalLines.slice(1).map(row=>row[terminalEffortColumn]),['High','Max','Max','Max']);
  const terminalSpeedColumn=terminalLines[0].indexOf('输出速度tok/s');
  assert.deepEqual(terminalLines.slice(1).map(row=>row[terminalSpeedColumn]),['','295.9','89.3','']);
  const requestTTFTColumn=terminalLines[0].indexOf('请求首字ms'),requestDurationColumn=terminalLines[0].indexOf('请求耗时ms');
  assert.deepEqual(terminalLines.slice(1).map(row=>[row[requestTTFTColumn],row[requestDurationColumn]]),[['',''],['',''],['1502','12696'],['4758','5252']]);
  // A web chat row the CLI timed shows that request, with the turn's own numbers in the tip.
  usageRows.push({...usageRows[0],id:11,api_ttft_ms:1990,api_duration_ms:4009,ttft_ms:3100,wall_ms:9000},
    // Codex reports its requests too (matched by thread and tokens), with its own wording.
    {...usageRows[0],id:12,agent:'codex',model:'gpt-6.1-sol',output_tokens:167,api_ttft_ms:2845,api_duration_ms:8558,ttft_ms:5565,wall_ms:11411});
  await page.locator('#uf-kind').selectOption('chat',{force:true});
  await page.waitForFunction(()=>document.querySelectorAll('#usage-rows tr').length===4);
  const timedCodex=page.locator('#usage-rows tr').nth(3);
  assert.equal(await timedCodex.locator('.u-lat .u-v').innerText(),'首字 2.8 s\n耗时 8.6 s');
  assert.match(await timedCodex.locator('.u-lat').getAttribute('data-tip'),/^Codex 遥测报的这一次请求.*首字 5\.6 s，总耗时 11\.4 s$/);
  assert.equal(await timedCodex.locator('.u-speed .u-v').innerText(),'29\ntok/s');
  assert.match(await timedCodex.locator('.u-speed').getAttribute('data-tip'),/来自 Codex 的遥测/);
  // Codex background requests (warm-up, terminal side conversations) come from telemetry only.
  usageRows.push({...usageRows[0],id:13,kind:'background',agent:'codex',model:'gpt-6.1-sol',input_tokens:12498,output_tokens:0,cache_read_tokens:0,ttft_ms:0,wall_ms:0,duration_ms:0,api_ttft_ms:0,api_duration_ms:591},
    {...usageRows[0],id:14,kind:'background',agent:'codex',model:'gpt-5.6-luna',output_tokens:62,ttft_ms:0,wall_ms:0,duration_ms:0});
  await page.locator('#uf-kind').selectOption('background',{force:true});
  await page.waitForFunction(()=>document.querySelectorAll('#usage-rows tr').length===2);
  assert.deepEqual(await page.locator('#usage-rows .u-kind').evaluateAll(els=>els.map(el=>[el.dataset.kind,el.querySelector('.ui-icon').dataset.iconName,el.innerText])),[['background','cpu','后台请求'],['background','cpu','后台请求']]);
  assert.match(await page.locator('#usage-rows .u-kind').first().getAttribute('data-tip'),/^后台请求\nCodex 自己在后台发的请求/);
  assert.deepEqual(await page.locator('#usage-rows .u-lat .u-v').allInnerTexts(),['耗时 591 ms','—']);
  assert.match(await page.locator('#usage-rows .u-lat').nth(1).getAttribute('data-tip'),/算不出耗时/);
  assert.match(await page.locator('#usage-rows .u-speed').nth(1).getAttribute('data-tip'),/^这次请求缺首字或耗时/);
  // Cache keepalive has its own filter entry and the heart-pulse icon of its menu entry.
  usageRows.push({...usageRows[0],id:15,kind:'keepalive',input_tokens:3,output_tokens:2,cache_read_tokens:152000,ttft_ms:0,wall_ms:0,duration_ms:0});
  await page.locator('#uf-kind').selectOption('keepalive',{force:true});
  await page.waitForFunction(()=>document.querySelectorAll('#usage-rows tr').length===1);
  assert.deepEqual(await page.locator('#usage-rows .u-kind').evaluateAll(els=>els.map(el=>[el.dataset.kind,el.querySelector('.ui-icon').dataset.iconName,el.innerText])),[['keepalive','heart-pulse','缓存保活']]);
  await page.locator('#uf-kind').selectOption('chat',{force:true});
  await page.waitForFunction(()=>document.querySelectorAll('#usage-rows tr').length===4);
  const timedChat=page.locator('#usage-rows tr').nth(2);
  assert.equal(await timedChat.locator('.u-lat .u-v').innerText(),'首字 2.0 s\n耗时 4.0 s');
  assert.match(await timedChat.locator('.u-lat').getAttribute('data-tip'),/这一回合从容器就绪算起（含 CLI 启动与工具执行）：首字 3\.1 s，总耗时 9\.0 s$/);
  assert.equal(await timedChat.locator('.u-speed .u-v').innerText(),'495\ntok/s');
  assert.equal(await page.locator('#usage-rows tr').first().locator('.u-speed .u-v').innerText(),'—','turn-level chat timings give no speed');
  usageRows=usageRows.filter(row=>row.id<9);
  await page.locator('#uf-kind').selectOption('',{force:true});
  await page.waitForFunction(()=>document.querySelectorAll('#usage-rows tr').length===8);
  // One row per provider request, drawn like sub2api: arrows for input/output,
  // compact cache buckets, an info tip with exact counts, the request's place in
  // its turn, and legacy merged rows labelled as such.
  Object.assign(usageRows[0],{input_tokens:2,output_tokens:12182,cache_read_tokens:6775776,cache_write_tokens:1178,total_tokens:6789138,turn_seq:1,turn_requests:27});
  Object.assign(usageRows[1],{cache_read_tokens:236230,cache_write_tokens:0,turn_seq:2,turn_requests:27,ttft_ms:0,wall_ms:0,duration_ms:0});
  usageRows[2].merged_requests=27;
  await page.locator('#uf-refresh').click();
  await page.locator('#usage-rows tr').first().locator('.u-tk.read').waitFor();
  const firstUsage=page.locator('#usage-rows tr').first(), secondUsage=page.locator('#usage-rows tr').nth(1);
  assert.deepEqual(await firstUsage.locator('.u-tk').allInnerTexts(),['2','12,182','6.8M','1.2K']);
  assert.deepEqual(await firstUsage.locator('.u-tk .ui-icon').evaluateAll(icons=>icons.map(i=>i.dataset.iconName)),['arrow-down','arrow-up','archive','edit']);
  assert.equal(await firstUsage.locator('.u-tk.in').getAttribute('aria-label'),'输入 2');
  assert.equal(await secondUsage.locator('.u-tk.write').count(),0,'empty cache buckets are omitted');
  assert.equal(await secondUsage.locator('.u-tk.read').innerText(),'236.2K');
  assert.equal(await firstUsage.locator('.u-tk-info').getAttribute('data-tip'),'输入 2\n输出 12,182\n缓存读取 6,775,776\n缓存写入 1,178\n合计 6,789,138');
  assert.equal(await firstUsage.locator('.u-seq').innerText(),'第 1/27 次');
  assert.equal(await secondUsage.locator('.u-seq').innerText(),'第 2/27 次');
  assert.equal(await page.locator('#usage-rows tr').nth(2).locator('.u-seq').innerText(),'合并 27 次');
  assert.equal(await secondUsage.locator('.u-lat .u-v').innerText(),'—','later requests of a turn carry no turn latency');
  assert.match(await firstUsage.locator('.u-time .u-v').innerText(),/^\d\d:\d\d:\d\d/,'request rows show seconds');
  assert.equal(await page.locator('#us-detail .us-item').nth(3).locator('.us-value').textContent(),'7.0M','summary cards abbreviate token totals');
  const requestDownload=page.waitForEvent('download');
  await page.locator('#uf-export').click();
  const requestLines=(await readFile(await(await requestDownload).path(),'utf8')).trim().split('\r\n').map(line=>line.split(','));
  const seqColumn=requestLines[0].indexOf('回合内序号'),mergedColumn=requestLines[0].indexOf('合并请求数'),readColumn=requestLines[0].indexOf('缓存读取');
  assert.deepEqual([requestLines[1][seqColumn],requestLines[2][seqColumn],requestLines[3][mergedColumn]],['1/27','2/27','27']);
  assert.equal(requestLines[1][readColumn],'6775776','CSV keeps exact token counts');
  if(process.env.AGENTBOX_USAGE_SCREENSHOTS) {
    await mkdir('output/playwright',{recursive:true});
    await page.screenshot({path:'output/playwright/usage-cache-desktop.png',animations:'disabled'});
    const theme=await page.evaluate(()=>{const old=document.documentElement.dataset.theme||'';document.documentElement.dataset.theme='dark';return old;});
    await page.screenshot({path:'output/playwright/usage-cache-desktop-dark.png',animations:'disabled'});
    await page.evaluate(old=>{document.documentElement.dataset.theme=old;},theme);
  }
  await page.setViewportSize({width:390,height:844});
  assert.equal(await page.locator('#usage-rows .u-hit').first().getAttribute('data-l'),'缓存命中率');
  if(await page.locator('#uf-toggle').getAttribute('aria-expanded')==='true') await page.locator('#uf-toggle').click();
  assert.equal(await page.locator('#uf-export').isVisible(),true,'collapsing the filters keeps the actions');
  await page.locator('#usage-rows .u-hit').first().scrollIntoViewIfNeeded();
  assert.equal(await page.locator('#usage-rows .u-hit .u-v').first().innerText(),'100.0%');
  assert.equal(await page.locator('#view-usage').evaluate(el=>el.scrollWidth<=el.clientWidth),true,'usage page overflows on mobile');
  assert.equal(await page.locator('#usage-rows tr').first().locator('.u-tk').count(),4,'token buckets stay visible on mobile');
  // Card labels start at one edge whatever the column's alignment, and the provider/effort line sits under the model on the right.
  const card=await page.locator('#usage-rows tr').first().evaluate(row=>{
   const label=td=>{const css=getComputedStyle(td,'::before');return [css.textAlign,css.fontWeight];};
   const v=row.querySelector('.u-sub:has(.u-effort)'),model=row.querySelector('.u-model');
   return {cost:label(row.querySelector('.u-cost')),lat:label(row.querySelector('.u-lat')),kind:label(row.querySelector('.u-cell-kind')),
    effortRight:Math.round(v.lastElementChild.getBoundingClientRect().right)===Math.round(model.getBoundingClientRect().right)};
  });
  assert.deepEqual(card,{cost:['left','400'],lat:['left','400'],kind:['left','400'],effortRight:true},'usage card labels and effort line');
  // The time zone moves into the top bar on phones, leaving the list the row it used to take.
  assert.equal(await page.locator('.topbar .usage-zone').isVisible(),true,'time zone in the top bar');
  assert.equal(await page.locator('.usage-head').isVisible(),false,'usage header row hidden on phones');
  await page.setViewportSize({width:1280,height:900});
  // responsive.ts moves it on the media query's change event, which may land after the resize returns
  await page.locator('.usage-head .usage-zone').waitFor({state:'visible',timeout:3000}).catch(()=>{});
  assert.equal(await page.locator('.usage-head .usage-zone').isVisible(),true,'time zone back in the header on desktop');
  await page.setViewportSize({width:390,height:844});
  await page.evaluate(()=>{location.hash='#/';});
  await page.waitForFunction(()=>document.querySelector('.topbar .usage-zone')?.classList.contains('hidden'));
  await page.evaluate(()=>{location.hash='#/usage';});
  await page.locator('.topbar .usage-zone').waitFor({state:'visible'});
  if(process.env.AGENTBOX_USAGE_SCREENSHOTS) await page.screenshot({path:'output/playwright/usage-cache-mobile.png',animations:'disabled'});
  assert.ok(await page.locator('#usage-trend').evaluate(el=>el.scrollWidth<=el.clientWidth),'chart must not overflow a phone');
  assert.ok(await page.locator('#usage-summary').evaluate(el=>el.scrollWidth<=el.clientWidth),'summary must not overflow a phone');
  const phoneCards=await page.locator('#us-main .us-item').evaluateAll(els=>els.map(e=>e.getBoundingClientRect().top));
  assert.ok(phoneCards[0]===phoneCards[1]&&phoneCards[2]===phoneCards[3]&&phoneCards[2]>phoneCards[0],'cards stack two by two on a phone');
  // The underline follows the picked tile into the second row.
  const phoneTile=await page.locator('#us-main .us-item.active').boundingBox(),phoneInk=await page.locator('#us-main > .ink').boundingBox();
  assert.ok(Math.abs(phoneInk.x-phoneTile.x)<1&&Math.abs(phoneInk.y+phoneInk.height-phoneTile.y-phoneTile.height)<1,'underline under the picked tile on a phone');
  const phoneToggle=await page.locator('#us-more').boundingBox();
  assert.ok(phoneToggle.width>=30,'toggle is easier to hit on a phone');
  await page.setViewportSize({width:1280,height:900});
  usageRows=[];
  usageTrend={granularity:'hour',buckets:[],timezone:'Asia/Shanghai'};
  }
  if (process.env.AGENTBOX_BROWSER_ONLY_USAGE === '1') {
   await page.setViewportSize({width:1280,height:900});
   await usageSmoke();
   assert.deepEqual(errors,[]);
   console.log('Usage browser: ordinary and delegation rows, owner workspaces, decision attribution, category filtering, cost details, CSV and narrow layout passed. Synthetic API only.');
   return;
  }
  if (process.env.AGENTBOX_BROWSER_ONLY_TERM_RECORD === '1') {
   sessions = [{...sessions[0], agent:'claude'}];
   await termRecordSmoke(page, {session:'fixture-space'});
   assert.deepEqual(errors,[]); return;
  }
  if (process.env.AGENTBOX_BROWSER_ONLY_CHAT_INPUT === '1') {
   await page.goto(base + '/#/sessions/fixture-space/chat');
   await page.locator('#chat-input').waitFor({state:'visible'});
   await chatCommandsSmoke(page,{setHistory:(entries,costs={})=>{historyEntries=entries;historyCosts=costs;},messages:()=>chatMessages,socket:()=>chatSocket,setAgent:agent=>{sessions=[{...sessions[0],agent}];}});
   await chatMentionsSmoke(page,{setHistory:(entries,costs={})=>{historyEntries=entries;historyCosts=costs;},messages:()=>chatMessages,socket:()=>chatSocket,setAgent:agent=>{sessions=[{...sessions[0],agent}];}});
   await chatTasksSmoke(page,{setHistory:(entries,costs={})=>{historyEntries=entries;historyCosts=costs;},send:msg=>chatSocket.send(JSON.stringify(msg)),socket:()=>chatSocket,setAgent:agent=>{sessions=[{...sessions[0],agent}];},setThread:t=>{historyThread=t;}});
   await chatCodexItemsSmoke(page,{setHistory:(entries,costs={})=>{historyEntries=entries;historyCosts=costs;},send:msg=>chatSocket.send(JSON.stringify(msg)),socket:()=>chatSocket,setAgent:agent=>{sessions=[{...sessions[0],agent}];}});
   await chatClaudeToolsSmoke(page,{setHistory:(entries,costs={})=>{historyEntries=entries;historyCosts=costs;},send:msg=>chatSocket.send(JSON.stringify(msg)),socket:()=>chatSocket,setAgent:agent=>{sessions=[{...sessions[0],agent}];}});
   assert.deepEqual(errors,[]); return;
  }
  if (process.env.AGENTBOX_BROWSER_ONLY_CHAT_PAGES === '1') {
   await chatHistorySettingsSmoke(page);
   await page.goto(base + '/#/sessions/fixture-space/chat');
   await page.locator('#chat-input').waitFor({state:'visible'});
   await chatPagesSmoke(page,{session:'fixture-space',closeChat:()=>chatSocket.close()});
   await chatOutlineSmoke(page,{session:'fixture-space',send:msg=>chatSocket.send(JSON.stringify(msg))});
   await headFoldSmoke(page,{setHistory:entries=>{historyEntries=entries;historyCosts={};},setStatus:status=>{sessions=[{...sessions[0],status}];}});
   assert.deepEqual(errors,[]); return;
  }
  // A dialog's close event arrives in a later task. Reopening the shared confirmation before the previous one
  // lands (a busy renderer, CI) must not hand the old answer to the new question. The first close event is
  // held back until the dialog opens again, or 300ms if askConfirm correctly waits for it.
  await page.evaluate(()=>{window.__agentboxUtil??=import('/_v/{{BUILD}}/js/util.js').then(m=>window.__agentboxUtil=m);});
  await page.waitForFunction(()=>!(window.__agentboxUtil instanceof Promise));
  await page.evaluate(()=>{
   const d=document.getElementById('dlg-ask');window.__askAnswers=[];
   d.addEventListener('close',e=>{
    e.stopImmediatePropagation();let sent=false;
    const send=()=>{if(sent)return;sent=true;observer.disconnect();d.dispatchEvent(new Event('close'));};
    const observer=new MutationObserver(()=>{if(d.open)send();});observer.observe(d,{attributes:true,attributeFilter:['open']});setTimeout(send,300);
   },{capture:true,once:true});
   window.__agentboxUtil.askConfirm('first').then(v=>window.__askAnswers.push(['first',v]));
   d.close('');
   window.__agentboxUtil.askConfirm('second').then(v=>window.__askAnswers.push(['second',v]));
  });
  await page.locator('#ask-text').filter({hasText:'second'}).waitFor();
  await page.locator('#dlg-ask').waitFor({state:'visible'});
  await page.locator('#ask-ok').click();
  await page.waitForFunction(()=>window.__askAnswers.length===2);
  assert.deepEqual(await page.evaluate(()=>window.__askAnswers),[['first',false],['second',true]],'a late close event answered the next confirmation');
  await diagnosticsSmoke(page,base);
  if (process.env.AGENTBOX_BROWSER_ONLY_DIAGNOSTICS === '1') { assert.deepEqual(errors,[]); return; }
  await switchAccountSmoke(page,base);
  await keepaliveSmoke(page,base);
  await announcementSmoke(page,()=>usageLiveSocket);
  if (process.env.AGENTBOX_BROWSER_ONLY_ANNOUNCEMENT === '1') { assert.deepEqual(errors,[]); return; }
  await userActivitySmoke(page);
  if (process.env.AGENTBOX_BROWSER_ONLY_USER_ACTIVITY === '1') { assert.deepEqual(errors,[]); return; }
  if (process.env.AGENTBOX_BROWSER_ONLY_SWITCH_ACCOUNT === '1') { assert.deepEqual(errors,[]); return; }
  await accountModelsSmoke(page,base);
  if (process.env.AGENTBOX_BROWSER_ONLY_ACCOUNT_MODELS === '1') { assert.deepEqual(errors,[]); return; }
  await userPickerSmoke(page,base,()=>settings);
  if (process.env.AGENTBOX_BROWSER_ONLY_USER_PICKER === '1') { assert.deepEqual(errors,[]); return; }
  await userStorageSmoke(page,base);
  if (process.env.AGENTBOX_BROWSER_ONLY_USER_STORAGE === '1') { assert.deepEqual(errors,[]); return; }
  await problemsSmoke(page,base,()=>chatSocket,entries=>{historyEntries=entries;});
  if (process.env.AGENTBOX_BROWSER_ONLY_PROBLEMS === '1') { assert.deepEqual(errors,[]); return; }
  if (process.env.AGENTBOX_BROWSER_ONLY_IMAGE_UPDATES === '1') {
   await imageUpdateSmoke(page); assert.deepEqual(errors,[]); return;
  }
  if (process.env.AGENTBOX_BROWSER_ONLY_REMOTE === '1') {
   await remoteBrowserSmoke(page); assert.deepEqual(errors,[]); return;
  }
  if (process.env.AGENTBOX_BROWSER_ONLY_MCP === '1') {
   sessions = [{...sessions[0], agent:'claude'}];
   await mcpSmoke(page);
   assert.deepEqual(errors,[]);
   return;
  }
  if (process.env.AGENTBOX_BROWSER_ONLY_PRICING === '1') {
   await pricingSmoke(page);
   assert.deepEqual(errors,[]);
   return;
  }
  if (process.env.AGENTBOX_BROWSER_ONLY_ICONS === '1') {
   await iconManagerSmoke(page);
   assert.deepEqual(errors,[]);
   return;
  }
  if (process.env.AGENTBOX_BROWSER_ONLY_EXTENSIONS === '1') {
   await extensionsSmoke(page,base,next=>{sessions=next;});
   assert.deepEqual(errors,[]);
   return;
  }
  // Transient /me errors must show a usable login form, including stored-token reload.
  await page.route('**/api/me',route=>route.fulfill({status:503,json:{error:'fixture unavailable'}}));
  await page.reload();
  await page.locator('#login').waitFor({state:'visible'});
  assert.match(await page.locator('#login-error').innerText(),/读取登录状态失败/);
  assert.equal(await page.locator('#login-btn').isDisabled(),false);
  await page.unroute('**/api/me');
  await page.locator('#login-user').fill('fixture');await page.locator('#login-pass').fill('fixture-password');
  await page.locator('#login-btn').click();
  await page.locator('#sec-container').waitFor({state:'visible'});
  // A stalled login request must time out and allow another attempt without reload.
  await page.evaluate(async()=>{const {showLogin}=await import('/_v/{{BUILD}}/js/login.js');showLogin();});
  await page.evaluate(()=>{window.__originalTimeout=AbortSignal.timeout;AbortSignal.timeout=()=>window.__originalTimeout(100);});
  await page.route('**/api/login',async route=>{await new Promise(resolve=>setTimeout(resolve,400));await route.abort().catch(()=>{});});
  await password.fill('fixture-password');await page.locator('#login-btn').click();
  await page.locator('#login-error').filter({hasText:'无法连接服务器'}).waitFor();
  assert.equal(await page.locator('#login-btn').isDisabled(),false,'timed out login remains disabled');
  await page.evaluate(()=>{AbortSignal.timeout=window.__originalTimeout;});
  await page.unroute('**/api/login');
  await password.fill('fixture-password');await page.locator('#login-btn').click();
  await page.locator('#sec-container').waitFor({state:'visible'});
  // Version entry, shared state, failure recovery, responsive layout and focus.
  await page.locator('#version-badge.has-update').waitFor();
  assert.equal(updateChecks,1,'initial automatic update check missing or duplicated');
  await page.locator('#version-badge').click();
  await page.locator('#version-menu').waitFor({state:'visible'});
  assert.match(await page.locator('#version-menu [data-update-status]').innerText(),/v0.2.0 可用/);
  await page.keyboard.press('Escape');
  await page.locator('#version-menu').waitFor({state:'hidden'});
  await page.locator('#version-badge').click();
  await page.locator('#version-upgrade').click();
  await page.locator('#sec-about').waitFor({state:'visible'});
  await page.waitForFunction(()=>location.hash==='#/settings/about');
  await page.locator('#update-notes-wrap summary').click();
  // Release notes render as sanitized Markdown: structure kept, script/handlers/unsafe links dropped.
  assert.equal(await page.locator('#update-notes h2').innerText(),'升级说明');
  assert.equal(await page.locator('#update-notes li strong').innerText(),'自动备份');
  assert.match(await page.locator('#update-notes pre code').innerText(),/sudo agentbox --version/);
  assert.equal(await page.locator('#update-notes a[href]').count(),1,'only the absolute https link stays clickable');
  assert.equal(await page.locator('#update-notes a[href]').evaluate(a=>[a.target,a.rel].join(' ')),'_blank noopener noreferrer');
  assert.equal(await page.locator('#update-notes :is(script,[onerror],img[src])').count(),0);
  assert.equal(await page.evaluate(()=>window.__notesXSS),undefined);
  await page.locator('#update-notes-wrap summary').click();
  const screenshot = async name => {
   if(process.env.AGENTBOX_UPDATE_SCREENSHOTS) {
    await mkdir('output/playwright',{recursive:true});
    await page.screenshot({path:`output/playwright/updates-${name}.png`,animations:'disabled'});
   }
  };
  const check = () => page.locator('#sec-about [data-update-check]').click();
  const status = text => page.locator('#sec-about [data-update-status]').filter({hasText:text}).waitFor();
  await page.setViewportSize({width:1440,height:960});
  for(const theme of ['dark','light']) {
   await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);
   await page.locator('#version-badge').click();
   await screenshot(theme);
   const bounds=await page.locator('#version-menu').boundingBox();
   assert.ok(bounds.x>=0 && bounds.x+bounds.width<=1440,'desktop popover outside viewport');
   await page.keyboard.press('Escape');
  }
  await page.evaluate(()=>document.documentElement.dataset.theme='dark');
  nextRelease={available:true,error:'暂时无法获取发布信息，请稍后重试。'};
  await check(); await status('上次检查结果');
  assert.equal(await page.locator('#version-badge.has-update').count(),1,'failure lost update indicator');
  nextRelease={current_version:'v0.1.0',latest_version:'v0.1.0',available:false,error:''};
  await check(); await status('已是最新版本');
  assert.equal(await page.locator('#version-badge.has-update').count(),0);
  await page.locator('#version-badge').click();
  assert.equal(await page.locator('#version-current').isVisible(),true);
  await screenshot('current');
  await page.keyboard.press('Escape');
  nextRelease={error:'暂时无法获取发布信息，请稍后重试。'};
  await check(); await status('检查未完成');
  nextRelease={latest_version:'',error:''};
  await check(); await status('暂无正式发布的版本');
  nextRelease={current_version:'dev',latest_version:'v0.2.0',comparable:false,available:true};
  await check(); await status('可切换至正式版 v0.2.0');
  // WebKit 26 (Playwright 1.58) ends innerText of an icon + label button with a newline.
  assert.equal((await page.locator('#update-install').innerText()).trim(),'切换到正式版并重启');
  assert.equal(await page.locator('#update-install > svg').count(),1,'switch button lost its icon');
  await page.locator('#update-install').click();
  assert.match(await page.locator('#dlg-ask').innerText(),/从开发构建 dev 切换至正式版 v0.2.0/);
  assert.match(await page.locator('#dlg-ask').innerText(),/不兼容时会阻止切换/);
  await page.locator('#ask-cancel').click();
  nextRelease={current_version:'v0.3.0-dev.1',latest_version:'v0.2.0',comparable:false,available:true};
  await check(); await status('可切换至正式版 v0.2.0');
  // Upgrade confirmation, lost submission response, reload recovery and actual-version verification.
  const upgradeMessage = text => page.locator('#upgrade-message').filter({hasText:text}).waitFor();
  await page.locator('#update-install').click();
  await page.locator('#ask-cancel').click();
  assert.equal(upgradeStarts,0,'cancelled confirmation submitted an upgrade');
  loseUpgradeResponse=true;
  await page.locator('#update-install').click();
  await page.locator('#ask-ok').click();
  await upgradeMessage('正在下载发布包');
  assert.equal(upgradeStarts,1,'lost response repeated POST');
  assert.equal(await page.locator('#update-install').isDisabled(),true);
  await screenshot('upgrading');
  await page.setViewportSize({width:390,height:844});
  await screenshot('upgrading-mobile');
  assert.equal(await page.locator('#sec-about').evaluate(el=>el.scrollWidth<=el.clientWidth),true,'mobile upgrade progress overflows');
  await page.setViewportSize({width:1440,height:960});
  await page.reload();
  await page.locator('#sec-about').waitFor({state:'visible'});
  await upgradeMessage('正在下载发布包');
  assert.equal(upgradeStarts,1,'page reload restarted upgrade');
  upgradeOffline=true;
  await page.locator('#upgrade-refresh').click();
  await page.locator('#upgrade-error').filter({hasText:'等待恢复'}).waitFor();
  upgradeOffline=false;
  upgrade.job={...upgrade.job,phase:'failed',message:'升级失败',error:'校验发布包失败'};
  await page.locator('#upgrade-refresh').click();
  await page.locator('#upgrade-error').filter({hasText:'校验发布包失败'}).waitFor();
  assert.equal(await page.locator('#update-install').isEnabled(),true);
  upgrade.job={...upgrade.job,phase:'succeeded',message:'升级完成',error:''};
  await page.locator('#upgrade-refresh').click();
  await upgradeMessage('当前运行版本与目标不一致');
  assert.equal(await page.locator('#upgrade-reload').isVisible(),false,'claimed success before actual version matched');
  upgrade.current_version='v0.2.0';
  await page.locator('#upgrade-refresh').click();
  await upgradeMessage('当前运行 v0.2.0');
  assert.equal(await page.locator('#upgrade-reload').isVisible(),true);
  upgrade={supported:false,reason:'当前部署请使用手工升级。',current_version:release.current_version,job:null};
  await page.locator('#upgrade-refresh').click();
  await page.locator('#upgrade-support').filter({hasText:'手工升级'}).waitFor();
  assert.equal(await page.locator('#update-install').isVisible(),false);
  upgrade={supported:true,reason:'',current_version:release.current_version,job:null};
  await check(); await status('可切换至正式版 v0.2.0');
  // Collapsed rail hides the version entry; a pending update leaves only a dot on the expand button.
  await page.locator('#btn-sidebar-toggle').click();
  await page.locator('#version-badge').waitFor({state:'hidden'});
  assert.equal(await page.locator('#btn-sidebar-toggle').evaluate(el=>getComputedStyle(el,'::after').content),'""','collapsed rail lost update indicator');
  await screenshot('collapsed');
  await page.locator('#btn-sidebar-toggle').click();
  await page.locator('#version-badge').waitFor({state:'visible'});
  await page.setViewportSize({width:390,height:844});
  await screenshot('mobile-about');
  assert.equal(await page.locator('#sec-about').evaluate(el=>el.scrollWidth<=el.clientWidth),true,'mobile update panel overflows');
  await page.locator('#btn-menu').click();
  await page.locator('#version-badge').click();
  await screenshot('mobile-menu');
  const mobileBounds=await page.locator('#version-menu').boundingBox();
  assert.ok(mobileBounds.x>=0 && mobileBounds.x+mobileBounds.width<=390,'mobile popover outside viewport');
  await page.keyboard.press('Escape');
  await page.locator('#btn-sidebar-close').click();
  await page.setViewportSize({width:1280,height:900});
  // Reload restores the shared server cache without another upstream check.
  const beforeReload=updateChecks;
  await page.reload();
  await page.locator('#version-badge.has-update').waitFor();
  assert.equal(updateChecks,beforeReload,'fresh cache triggered another automatic check');
  // Open through public event used by sidebar; user UI may nest the button in a menu.
  await page.evaluate(async () => { const {emit}=await import('/_v/{{BUILD}}/js/state.js');emit('open-settings'); });
  await page.locator('#set-nav [data-sec="container"]').click();
  // One save bar for every card: it appears on edit, names the changed cards and submits once.
  assert.equal(await page.locator('#set-savebar').isVisible(),false,'save bar shown without changes');
  await page.locator('#set-running').fill('4');
  await page.locator('#set-idle').fill('45');
  assert.equal(await page.locator('#set-turn-timeout').inputValue(),'120');
  await page.locator('#set-turn-timeout').fill('180');
  await page.locator('#set-savebar').waitFor();
  assert.match(await page.locator('#set-savebar-text').innerText(),/容量与磁盘、空闲自动停机、单轮对话时长上限/);
  // Switching sections with unsaved edits asks first; cancelling keeps the edits.
  await page.locator('#set-nav [data-sec="interface"]').click();
  await page.locator('#dlg-ask[open]').waitFor();
  await page.locator('#ask-cancel').click();
  assert.equal(await page.locator('#sec-container').isVisible(),true);
  assert.equal(await page.locator('#set-running').inputValue(),'4');
  await page.locator('#set-save').click();
  await page.waitForFunction(() => document.querySelector('#set-savebar').hidden);
  assert.equal(settingsWrites,1,'save bar must merge dirty cards into one write');
  assert.equal(settings.resources.max_running,4);
  assert.equal(settings.idle_timeout_min,45);
  assert.equal(settings.turn_timeout_min,180);
  // Discard restores the last saved values without a write.
  await page.locator('#set-running').fill('9');
  await page.locator('#set-discard').click();
  assert.equal(await page.locator('#set-running').inputValue(),'4');
  assert.equal(await page.locator('#set-savebar').isVisible(),false);
  // Reinitialization must not double-bind form submission.
  await page.evaluate(async () => { const m=await import('/_v/{{BUILD}}/js/settings.js');m.initSettings();m.initSettings(); });
  await page.locator('#set-running').fill('5');
  await page.locator('#set-save').click();
  await page.waitForTimeout(100);assert.equal(settingsWrites,2);
  await imageUpdateSmoke(page);
  await updateComponentsSmoke(page);
  // Account creation stays in one dialog; authorization failure is retryable.
  await page.locator('#set-nav [data-sec="accounts"]').click();
  await page.locator('#btn-acct-add').click();
  await page.locator('#acct-form label.agent-codex').click();
  await page.locator('#acct-id').fill('codex-oauth-fixture');
  await page.locator('#acct-label').fill('Codex subscription fixture');
  assert.match(await page.locator('#auth-oauth-hint').innerText(),/localhost:1455/);
  if(process.env.AGENTBOX_ACCOUNT_SCREENSHOTS) await page.screenshot({path:'/tmp/agentbox-account-desktop.png',animations:'disabled'});
  await page.locator('#auth-gen').click();
  await page.locator('#auth-linkrow').waitFor({state:'visible'});
  assert.equal(accountCreates,1);assert.equal(accounts[0].type,'codex');
  assert.equal(await page.locator('#acct-id').isDisabled(),true);
  await page.locator('#auth-code').fill('http://localhost:1455/auth/callback?code=fixture&state=fixture');
  await page.locator('#auth-finish').click();
  await page.locator('#auth-msg').filter({hasText:'state 不匹配'}).waitFor();
  assert.equal(await page.locator('#dlg-auth').isVisible(),true);
  await page.locator('#auth-finish').click();
  await page.locator('#dlg-auth').waitFor({state:'hidden'});
  assert.equal(accountCreates,1);assert.equal(oauthFinishes,2);
  // A new account continues to model selection, reading the upstream list at once.
  await page.locator('#dlg-acct-models').waitFor({state:'visible'});
  await page.locator('#acct-models-list .am-row').first().waitFor();
  await page.locator('#acct-models-cancel').click();
  await page.locator('#dlg-acct-models').waitFor({state:'hidden'});
  for (const type of ['claude','codex']) {
   await page.locator('#btn-acct-add').click();
   await page.locator(`#acct-form label.agent-${type}`).click();
   await page.locator('#acct-id').fill(type+'-key-fixture');
   await page.locator('#auth-mode-key').click();
   assert.equal(await page.locator('#auth-key').isVisible(),true);
   assert.equal(await page.locator('#auth-oauth').isVisible(),false);
   await page.locator('#auth-apikey').fill('synthetic-key');
   await page.locator('#auth-baseurl').fill('https://relay.example.invalid/v1');
   await page.locator('#auth-savekey').click();
   await page.locator('#dlg-auth').waitFor({state:'hidden'});
   await page.locator('#dlg-acct-models').waitFor({state:'visible'});
   await page.locator('#acct-models-cancel').click();
   await page.locator('#dlg-acct-models').waitFor({state:'hidden'});
  }
  assert.equal(accountCreates,3);assert.equal(keyWrites,2);assert.equal(modelDiscoveries,3);
  // Accounts are split by type: a new account opens its own tab, and the tab has an address.
  const acctTabs=()=>page.locator('#acct-tabs [role=tab]').evaluateAll(tabs=>tabs.map(t=>[t.dataset.tab,t.getAttribute('aria-selected'),Number(t.querySelector('.count').textContent)]));
  const shownTypes=()=>page.locator('.acct-row .acct-type').evaluateAll(tags=>[...new Set(tags.map(t=>t.textContent))]);
  const perType=type=>accounts.filter(a=>a.type===type).length;
  await page.locator('.acct-row').filter({hasText:'codex-key-fixture'}).waitFor();
  assert.deepEqual(await acctTabs(),[['claude','false',perType('claude')],['codex','true',perType('codex')]]);
  assert.deepEqual(await shownTypes(),['Codex']);
  assert.equal(await page.locator('.acct-row').count(),perType('codex'));
  await page.locator('#acct-tab-claude').click();
  await page.locator('.acct-row').filter({hasText:'claude-key-fixture'}).waitFor();
  assert.deepEqual(await shownTypes(),['Claude']);
  assert.equal(await page.locator('.acct-row').count(),perType('claude'));
  await page.waitForFunction(()=>location.hash==='#/settings/accounts/claude');
  await page.goBack();
  await page.locator('.acct-row').filter({hasText:'codex-key-fixture'}).waitFor();
  assert.equal(new URL(page.url()).hash,'#/settings/accounts/codex');
  // Adding from a tab starts with that type.
  await page.locator('#btn-acct-add').click();
  assert.equal(await page.locator('#acct-form input[name="atype"]:checked').inputValue(),'codex');
  await page.locator('#auth-close').click();
  const acctRow = page.locator('.acct-row').filter({hasText:'codex-key-fixture'});
  // Secondary account actions live in the row menu; delete stays last.
  await acctRow.locator('.more-btn').click();
  assert.deepEqual((await page.locator('.menu-pop [role=menuitem]').allInnerTexts()).map(t=>t.trim()),['使用范围 · 全体用户','可用模型…','模型能力','删除账号']);
  await page.getByRole('menuitem',{name:'模型能力',exact:true}).click();
  // The model is chosen from the system list; only models outside it are typed.
  const pickDialog=page.locator('dialog[open]').filter({has:page.locator('select[name="model"]')});
  await pickDialog.getByRole('combobox').click();
  assert.deepEqual(await page.getByRole('option').allInnerTexts(),['Fixture (fixture)','Fixture Lite (fixture-lite)','No adjustment (fixture-none)','Custom (fixture-custom)','其他模型 ID…']);
  await page.getByRole('option',{name:'Fixture (fixture)',exact:true}).click();
  assert.equal(await pickDialog.locator('input[name="custom"]').isVisible(),false);
  await assertActionIcons(page);await pickDialog.getByRole('button',{name:'下一步',exact:true}).click();
  const overrideDialog=page.locator('dialog[open]').filter({has:page.locator('select[name="support"]')});
  await overrideDialog.locator('label').filter({hasText:'支持范围'}).getByRole('combobox').click();
  await overrideDialog.getByRole('option',{name:'不支持调整',exact:true}).click();
  await assertActionIcons(page);await overrideDialog.getByRole('button',{name:'保存',exact:true}).click();
  // Wait for the account write instead of a fixed delay; slower engines finish later.
  for(const until=Date.now()+5000;!accounts.find(a=>a.id==='codex-key-fixture').model_reasoning&&Date.now()<until;)await page.waitForTimeout(50);
  assert.equal(accounts.find(a=>a.id==='codex-key-fixture').model_reasoning.fixture.support,'unsupported');
  // Overridden models come first with their capability; "other" reveals a validated ID field.
  await acctRow.locator('.more-btn').click();
  await page.getByRole('menuitem',{name:'模型能力',exact:true}).click();
  await pickDialog.getByRole('combobox').filter({hasText:'Fixture (fixture) · 不支持调整'}).waitFor();
  await pickDialog.getByRole('combobox').click();
  assert.deepEqual(await page.locator('.select-panel:popover-open .select-group').allInnerTexts(),['已覆盖','系统模型列表','其他']);
  await page.getByRole('option',{name:'其他模型 ID…',exact:true}).click();
  const customModel=pickDialog.locator('input[name="custom"]');
  await customModel.fill('bad/id');await customModel.press('Enter');
  await pickDialog.locator('[role="alert"]').filter({hasText:'请输入有效的模型 ID'}).waitFor();
  await customModel.fill('relay-only');await pickDialog.getByRole('button',{name:'下一步',exact:true}).click();
  await overrideDialog.locator('h2').filter({hasText:'relay-only'}).waitFor();
  await overrideDialog.getByRole('button',{name:'取消',exact:true}).click();
  await overrideDialog.waitFor({state:'detached'});
  assert.deepEqual(Object.keys(accounts.find(a=>a.id==='codex-key-fixture').model_reasoning),['fixture'],'cancelled override was saved');

  await page.setViewportSize({width:390,height:844});
  await page.locator('#btn-acct-add').click();
  await page.locator('#acct-form label.agent-codex').click();
  await page.locator('#acct-id').fill('mobile-fixture');
  await page.locator('#auth-mode-key').click();
  if(process.env.AGENTBOX_ACCOUNT_SCREENSHOTS) await page.screenshot({path:'/tmp/agentbox-account-mobile.png',animations:'disabled'});
  assert.equal(await page.locator('#dlg-auth').evaluate(el=>el.scrollWidth<=el.clientWidth),true,'mobile dialog overflows');
  await page.locator('#auth-close').click();
  assert.equal(accountCreates,3,'closing untouched form created an account');
  await page.setViewportSize({width:1280,height:900});
  await page.locator('#set-nav [data-sec="monitor"]').click();
  await page.waitForFunction(()=>document.querySelector("#mon-tiles")?.textContent.includes("用户数据 / 工具与缓存"));
  assert.equal(monitorCalls,1);
  assert.match(await page.locator("#mon-tiles").innerText(),/系统盘/);
  await usageSmoke();
  await page.evaluate(async()=>{ const {emit}=await import('/_v/{{BUILD}}/js/state.js');emit('unauthorized'); });
  await page.locator('#login').waitFor({state:'visible'});
  await page.waitForTimeout(5200);assert.equal(monitorCalls,1,'monitor leaked after leaving view/login');
  const state=await page.evaluate(async()=>{const {S}=await import('/_v/{{BUILD}}/js/state.js');return {user:S.user,current:S.current,token:S.token};});
  assert.deepEqual(state,{user:'',current:null,token:''});
  // Connection generations drop stale messages and dispose cancels pending retry.
  const result=await page.evaluate(async()=>{
   const {ChatConnection}=await import('/_v/{{BUILD}}/js/features/chat/connection.js');
   const RealWS=window.WebSocket, sockets=[]; let messages=0;
   class FakeWS { static OPEN=1;readyState=1; constructor(){sockets.push(this);} close(){} send(){} }
   window.WebSocket=FakeWS;
   try {
    const c=new ChatConnection({message:()=>messages++,state:()=>{},reconnect:()=>{}});
    c.connect('ws://fixture/one');c.connect('ws://fixture/two');
    sockets[0].onmessage({data:'stale'});sockets[1].onmessage({data:'current'});
    sockets[1].onclose({code:1006});c.dispose();
    await new Promise(r=>setTimeout(r,1200));return {messages,opened:sockets.length};
   } finally { window.WebSocket=RealWS; }
  });
  assert.deepEqual(result,{messages:1,opened:2});assert.deepEqual(errors,[]);
  await page.setViewportSize({width:390,height:844});
  await page.locator('#login-user').fill('fixture');await page.locator('#login-pass').fill('fixture-password');await page.locator('#login-btn').click();
  await page.locator('#app').waitFor({state:'visible'});
  // URL navigation survives refresh, history traversal and a fresh login.
  await page.setViewportSize({width:1280,height:900});
  const at = async (hash, selector) => {
   await page.waitForFunction(hash => location.hash === hash, hash);
   await page.locator(selector).waitFor({state:'visible'});
  };
  const open = event => page.evaluate(async event => {
   const {emit}=await import('/_v/{{BUILD}}/js/state.js');emit(event);
  }, event);
  await at('#/usage','#view-usage');
  await page.reload();
  await at('#/usage','#view-usage');
  await open('open-settings');
  await page.locator('#set-nav [data-sec="container"]').click();
  await at('#/settings/container','#sec-container');
  await page.reload();
  await at('#/settings/container','#sec-container');
  await page.locator('#set-nav [data-sec="models"]').click();
  await at('#/settings/models','#sec-models');
  // The system model list is a tab of 模型管理 with its own address.
  await page.locator('#mdl-tab-system').click();
  await at('#/settings/models/system','#mdl-panel-system');
  await page.reload();
  await at('#/settings/models/system','#mdl-panel-system');
  const capabilityRow = page.locator('.model-row').filter({hasText:'Fixture Lite'});
  await capabilityRow.getByRole('button',{name:'推理强度 · low / high'}).click();
  const capabilityDialog = page.locator('dialog[open]').filter({hasText:'模型能力'});
  await capabilityDialog.locator('input[value="low"]').uncheck();
  await page.setViewportSize({width:390,height:844});
  assert.equal(await capabilityDialog.evaluate(el=>el.scrollWidth<=el.clientWidth),true,'capability dialog overflows');
  await mkdir(resolve('output/playwright'),{recursive:true});
  await page.screenshot({path:resolve('output/playwright/reasoning-editor-mobile.png')});
  await assertActionIcons(page);await capabilityDialog.getByRole('button',{name:'保存',exact:true}).click();
  await capabilityRow.getByRole('button',{name:'模型能力 · 推理强度 · high',exact:true}).waitFor();
  assert.deepEqual(settings.models.codex.find(m=>m.id==='fixture-lite').reasoning.levels,['high']);
  await capabilityRow.getByRole('button',{name:'模型能力 · 推理强度 · high',exact:true}).click();
  await capabilityDialog.locator('input[value="low"]').check();
  await assertActionIcons(page);await capabilityDialog.getByRole('button',{name:'保存',exact:true}).click();
  await capabilityRow.getByRole('button',{name:'推理强度 · low / high'}).waitFor();
  await page.setViewportSize({width:1280,height:900});
  // Tabs are history entries too.
  await page.goBack();
  await at('#/settings/models','#mdl-panel-accounts');
  await page.goBack();
  await at('#/settings/container','#sec-container');
  await page.goForward();
  await at('#/settings/models','#mdl-panel-accounts');
  await page.goForward();
  await at('#/settings/models/system','#mdl-panel-system');
  await open('open-tunnel');
  await at('#/tunnel','#view-tunnel');
  await page.locator('#tun-network').waitFor({state:'visible'});
  assert.match(await page.locator('#tun-modes').innerText(),/默认推荐/);
  assert.match(await page.locator('#tun-modes').innerText(),/暂不推荐/);
  assert.match(await page.locator('#tun-mode-current').innerText(),/当前连接：透明模式/);
  assert.match(await page.locator('#tun-network-rules').innerText(),/db.corp:5432/);
  assert.match(await page.locator('#tun-network-workspaces').innerText(),/网络就绪/);
  await page.locator('#tun-probe-target').fill('db.corp:5432');
  await page.locator('#tun-probe').click();
  await page.locator('#tun-probe-result').filter({hasText:'12 ms'}).waitFor();
  await mkdir(resolve('output/playwright'),{recursive:true});
  await page.screenshot({path:resolve('output/playwright/transparent-network.png')});
  await page.reload();
  await at('#/tunnel','#view-tunnel');
  await page.locator('[data-session-id="fixture-space"]').click();
  await at('#/sessions/fixture-space/chat','#tab-chat');
  // Model capabilities: compatible choices survive, incompatible/unknown ones reset.
  await page.setViewportSize({width:1280,height:900});
  const pick = async (kind, label) => {
   await page.locator('#btn-pick').click();
   await page.locator('#pick-menu .pick-row').filter({hasText:kind}).hover();
   await page.locator('#pick-fly .pick-opt').filter({hasText:label}).click();
  };
  await page.locator('#btn-pick').filter({hasText:'Fixture'}).waitFor();
  await pick('推理强度','Extra High');
  await pick('模型','Fixture Lite');
  // Known levels have no "default" entry: the pill names the level a turn uses.
  assert.match(await page.locator('#btn-pick').innerText(),/Fixture Lite · High/);
  await page.locator('#chat-input').fill('synthetic reasoning message');
  await page.locator('#chat-send').click();
  await page.waitForTimeout(100);
  assert.equal(chatMessages.at(-1).effort,'high');
  assert.equal(chatMessages.at(-1).effort_control,'effort');
  assert.equal(chatMessages.at(-1).model,'fixture-lite');
  await pick('模型','No adjustment');
  assert.match(await page.locator('#btn-pick').innerText(),/不支持调整/);
  await pick('模型','Custom');
  await page.locator('#btn-pick').click();
  await page.locator('#pick-menu .pick-row').filter({hasText:'推理强度'}).hover();
  assert.equal(await page.locator('#pick-fly .pick-opt').count(),2,'unknown model must require manual opt-in');
  await page.locator('#pick-fly .pick-opt').filter({hasText:'手动指定'}).click();
  await page.locator('#pick-menu .pick-opt').filter({hasText:'Extra High'}).click();
  await page.reload();
  await page.locator('#btn-pick').filter({hasText:'Extra High'}).waitFor();
  // Seed the legacy fixture before the next document's application scripts.
  // The pill can render before /models finishes; writing in the live page
  // races with refreshModelCapabilities saving its current v2 selection.
  await page.addInitScript(origin => {
   if (window !== window.top || location.origin !== origin) return;
   const seeded = 'agentbox_test_legacy_pick_seeded';
   if (sessionStorage.getItem(seeded)) return;
   localStorage.setItem('agentbox_pick_fixture-space',JSON.stringify({model:'fixture-lite',effort:'xhigh'}));
   sessionStorage.setItem(seeded,'1');
  },base);
  await page.reload();
  await page.locator('#btn-pick').filter({hasText:'Fixture Lite'}).waitFor();
  // v1 budgets are never reinterpreted: the stored xhigh is dropped for the model's default level.
  assert.match(await page.locator('#btn-pick').innerText(),/Fixture Lite · High/,'v1 persisted choice must migrate safely');
  assert.doesNotMatch(await page.locator('#btn-pick').innerText(),/Extra High/,'v1 persisted choice must migrate safely');
  await page.setViewportSize({width:390,height:844});
  await page.locator('#btn-pick').click();
  await page.locator('#pick-menu .pick-row').filter({hasText:'推理强度'}).click();
  assert.deepEqual(await page.locator('#pick-menu .pick-opt .lbl').allInnerTexts(),['Low','High']);
  await mkdir(resolve('output/playwright'),{recursive:true});
  await page.screenshot({path:resolve('output/playwright/reasoning-mobile.png')});
  await page.locator('#pick-menu .pick-opt').filter({hasText:'Low'}).click();
  await page.setViewportSize({width:1280,height:900});
  await featureLifetimeSmoke(page);
  await thinkingStreamSmoke(page);
  await chatFooterSmoke(page,{setHistory:(entries,costs={})=>{historyEntries=entries;historyCosts=costs;},send:msg=>chatSocket.send(JSON.stringify(msg))});
  await chatContextSmoke(page,{setHistory:(entries,costs={})=>{historyEntries=entries;historyCosts=costs;},send:msg=>chatSocket.send(JSON.stringify(msg)),socket:()=>chatSocket,setAgent:agent=>{sessions=[{...sessions[0],agent}];}});
  await chatCommandsSmoke(page,{setHistory:(entries,costs={})=>{historyEntries=entries;historyCosts=costs;},messages:()=>chatMessages,socket:()=>chatSocket,setAgent:agent=>{sessions=[{...sessions[0],agent}];}});
  await chatMentionsSmoke(page,{setHistory:(entries,costs={})=>{historyEntries=entries;historyCosts=costs;},messages:()=>chatMessages,socket:()=>chatSocket,setAgent:agent=>{sessions=[{...sessions[0],agent}];}});
  await chatTasksSmoke(page,{setHistory:(entries,costs={})=>{historyEntries=entries;historyCosts=costs;},send:msg=>chatSocket.send(JSON.stringify(msg)),socket:()=>chatSocket,setAgent:agent=>{sessions=[{...sessions[0],agent}];},setThread:t=>{historyThread=t;}});
  await chatParallelSmoke(page,{setHistory:(entries,costs={})=>{historyEntries=entries;historyCosts=costs;},send:msg=>chatSocket.send(JSON.stringify(msg)),setThread:t=>{historyThread=t;}});
  await chatCodexItemsSmoke(page,{setHistory:(entries,costs={})=>{historyEntries=entries;historyCosts=costs;},send:msg=>chatSocket.send(JSON.stringify(msg)),socket:()=>chatSocket,setAgent:agent=>{sessions=[{...sessions[0],agent}];}});
  await chatClaudeToolsSmoke(page,{setHistory:(entries,costs={})=>{historyEntries=entries;historyCosts=costs;},send:msg=>chatSocket.send(JSON.stringify(msg)),socket:()=>chatSocket,setAgent:agent=>{sessions=[{...sessions[0],agent}];}});
  await chatPagesSmoke(page,{session:'fixture-space',closeChat:()=>chatSocket.close()});
  await chatOutlineSmoke(page,{session:'fixture-space',send:msg=>chatSocket.send(JSON.stringify(msg))});
  await headFoldSmoke(page,{setHistory:entries=>{historyEntries=entries;historyCosts={};},setStatus:status=>{sessions=[{...sessions[0],status}];}});
  await page.locator('.tab[data-tab="files"]').click();
  await at('#/sessions/fixture-space/files','#tab-files');
  await page.reload();
  await at('#/sessions/fixture-space/files','#tab-files');
  await fileActionSmoke(page);
  await motionSmoke(page,{sessions:()=>sessions,setSessions:list=>{sessions=list;}});
  await page.locator('#btn-home').click();
  await at('#/','#empty');
  await page.goBack();
  await at('#/sessions/fixture-space/files','#tab-files');
  await page.goto(base + '/#/sessions/fixture-space/skills');
  await at('#/sessions/fixture-space/chat','#tab-chat'); // Codex has no skills tab.
  // Mobile keys go through the real xterm input and binary WebSocket path.
  // The terminal header's spend uses the usage page's K/M/B abbreviation; the tip keeps the exact count.
  const savedUsageRows = usageRows;
  usageRows = [{input_tokens:1_000_000_000,output_tokens:84_000_000,cache_read_tokens:99_999_000,cache_write_tokens:1_000}];
  await page.setViewportSize({width:390,height:844});
  await page.locator('.tab[data-tab="term"]').click();
  await page.locator('#term-state[data-state="connected"]').waitFor();
  await page.locator('#term-spend .ts-tok').filter({hasText:'1.2B tok'}).waitFor();
  assert.match(await page.locator('#term-spend').getAttribute('data-tip'), /合计 1,184,000,000 tokens。/);
  usageRows = savedUsageRows;
  await humanActivitySmoke(page,()=>terminalSocket,terminalInput);
  const key = name => page.locator(`[data-term-key="${name}"]`);
  const modifier = name => page.locator(`[data-term-mod="${name}"]`);
  const lastInput = async expected => {
   await page.waitForTimeout(50);
   assert.equal(terminalInput.at(-1),expected);
  };
  await key('escape').click(); await lastInput('\x1b');
  await key('tab').click(); await lastInput('\t');
  await key('shift-tab').click(); await lastInput('\x1b[Z');
  await key('interrupt').click(); await lastInput('\x03');
  assert.equal(await page.locator('.xterm-helper-textarea').evaluate(el=>el===document.activeElement),true);
  await modifier('ctrl').click();
  assert.equal(await modifier('ctrl').getAttribute('aria-pressed'),'true');
  await page.keyboard.type('c'); await lastInput('\x03');
  await page.keyboard.type('c'); await lastInput('c');
  assert.equal(await modifier('ctrl').getAttribute('aria-pressed'),'false');
  await modifier('alt').click(); await page.keyboard.type('b'); await lastInput('\x1bb');
  await key('up').click(); await lastInput('\x1b[A');
  terminalSocket.send('\x1b[?1h'); // Vim/tmux application cursor mode.
  await page.waitForFunction(async()=> (await import('/_v/{{BUILD}}/js/state.js')).S.term.modes.applicationCursorKeysMode);
  await key('up').click(); await lastInput('\x1bOA');
  await modifier('ctrl').click(); await key('left').click(); await lastInput('\x1b[1;5D');
  await key('|').click(); await lastInput('|');
  // iOS Chinese keyboards commit "，" as a keydown without a printable keyCode plus insertText;
  // xterm 6 skips that input event. Keycode 229 is diffed by xterm itself, so it must not double-send.
  // iOS may also write the text after xterm's keycode-229 textarea diff has already run.
  const commit = (ch, keyCode, late = 0) => page.locator('.xterm-helper-textarea').evaluate(async (t, [ch, keyCode, late]) => {
   const key = type => t.dispatchEvent(new KeyboardEvent(type, {key:keyCode === 229 ? 'Process' : ch, keyCode, bubbles:true, cancelable:true, composed:true}));
   key('keydown');
   if (late) await new Promise(r => setTimeout(r, late));
   t.value += ch;
   t.dispatchEvent(new InputEvent('input', {inputType:'insertText', data:ch, bubbles:true, composed:true}));
   key('keyup');
  }, [ch, keyCode, late]);
  const imeStart = terminalInput.length;
  await commit('，', 0); await lastInput('，');
  await commit('，', 229); await lastInput('，');
  await commit('，', 229, 15); await lastInput('，');
  await page.keyboard.type(','); await lastInput(',');
  assert.deepEqual(terminalInput.slice(imeStart), ['，','，','，',','], 'IME punctuation must be sent exactly once');
  // Repeated taps on the iOS punctuation key cycle ，→。→？ by deleting or replacing the last symbol
  // without key events; the terminal needs a backspace first.
  const retype = (ch, mode) => page.locator('.xterm-helper-textarea').evaluate((t, [ch, mode]) => {
   const fire = (type, inputType, data) => t.dispatchEvent(new InputEvent(type, {inputType, data, bubbles:true, cancelable:true, composed:true}));
   const chars = [...t.value];
   if (mode === 'delete') {
    fire('beforeinput','deleteContentBackward',null); t.value = chars.slice(0,-1).join(''); fire('input','deleteContentBackward',null);
    fire('beforeinput','insertText',ch); t.value += ch; fire('input','insertText',ch);
   } else {
    fire('beforeinput','insertText',ch); t.value = chars.slice(0,-1).join('') + ch; fire('input','insertText',ch);
   }
  }, [ch, mode]);
  const cycleStart = terminalInput.length;
  await retype('。','delete'); await lastInput('。');
  await retype('？','replace'); await lastInput('？');
  await page.keyboard.press('Backspace'); await lastInput('\x7f');
  // Message boundaries depend on whether xterm or the bridge sends the insertion; the PTY sees one byte stream.
  assert.equal(terminalInput.slice(cycleStart).join(''), '\x7f。\x7f？\x7f', 'cycled punctuation must replace the previous symbol');
  // Real touch input is driven through CDP, which only Chromium exposes.
  if (browserEngine() === 'chromium') {
   await terminalTouchSmoke(page, {send:data => terminalSocket.send(data), input:() => terminalInput});
   await terminalClipboardSmoke(page, {send:data => terminalSocket.send(data), input:() => terminalInput});
  } else console.log(`Terminal touch and clipboard: not run in ${browserEngine()} (CDP-only touch input, clipboard permissions)`);
  await page.locator('#term-keyboard').click();
  assert.equal(await page.locator('.xterm-helper-textarea').evaluate(el=>el===document.activeElement),false);
  await page.locator('#term-keyboard').click();
  assert.equal(await page.locator('.xterm-helper-textarea').evaluate(el=>el===document.activeElement),true);
  // Emulate a keyboard shrinking/panning only the visual viewport (iOS behavior).
  await page.evaluate(()=>{
   Object.defineProperty(visualViewport,'height',{configurable:true,value:440});
   Object.defineProperty(visualViewport,'offsetTop',{configurable:true,value:18});
   visualViewport.dispatchEvent(new Event('resize'));
  });
  const keysBounds = await page.locator('#term-keys').boundingBox();
  assert.ok(keysBounds.y+keysBounds.height<=458 && keysBounds.y>=18,'keys obscured by keyboard');
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await page.locator('.term-keys-scroll').evaluate(el=>{el.scrollLeft=0;});
  await mkdir(resolve('output/playwright'),{recursive:true});
  await page.screenshot({path:resolve('output/playwright/terminal-mobile-keyboard.png')});
  await page.evaluate(()=>{
   delete visualViewport.height; delete visualViewport.offsetTop;
   visualViewport.dispatchEvent(new Event('resize'));
  });
  await modifier('ctrl').click();
  await page.locator('.tab[data-tab="chat"]').click();
  await page.waitForFunction(()=>!document.querySelector('#app').classList.contains('term-viewport'));
  assert.equal(await modifier('ctrl').getAttribute('aria-pressed'),'false');
  await page.locator('.tab[data-tab="term"]').click();
  terminalSocket.close({code:4003,reason:'fixture quota'});
  await page.locator('#term-state[data-state="closed"]').waitFor();
  assert.equal(await key('interrupt').isDisabled(),true);
  await page.setViewportSize({width:1280,height:900});
  assert.equal(await page.locator('#term-keys').isVisible(),false,'desktop toolbar should stay hidden');
  await terminalTabsSmoke(page, {session:'fixture-space', agentName:'Codex CLI', agentShort:'Codex'});
  await remoteBrowserSmoke(page);
  sessions = [{...sessions[0], agent:"claude"}];
  await termRecordSmoke(page, {session:'fixture-space'});
  await mcpSmoke(page);
  sessions = [];
  // The boot screen shows its mascot while main.js and its module graph are
  // still downloading (an empty cache), and main.js does not stamp it twice.
  // main.js is held until the mascot is seen rather than for a fixed time:
  // a slow WebKit runner can take longer than any fixed delay just to reload.
  // Poll on a timer: WebKit runs no animation frames before its first paint.
  let releaseMain;
  const mainHeld = new Promise(r => { releaseMain = r; });
  const slowMain = async route => { await Promise.race([mainHeld, new Promise(r => setTimeout(r, 15000))]); await route.continue(); };
  await page.route('**/js/main.js', slowMain);
  const reloaded = page.reload();
  try {
   await page.waitForFunction(() => document.documentElement.hasAttribute('data-boot') && !!document.querySelector('#boot [data-mascot] svg'), null, {timeout:10000, polling:100});
  } finally {
   releaseMain();
   await reloaded.catch(() => {}); // a failed check above is the error to report, not the reload
   await page.unroute('**/js/main.js', slowMain);
  }
  await at('#/','#empty'); // Deleted or inaccessible workspace.
  assert.equal(await page.locator('#boot [data-mascot] > svg').count(), 1, 'boot mascot stamped twice');
  await responsiveSmoke(page, base);
  await skinsSmoke(page, base);
  await themesSmoke(page);
  await iconManagerSmoke(page);
  await pricingSmoke(page);
  await extensionsSmoke(page,base,next=>{sessions=next;});
  const checksBeforeUser=updateChecks, readsBeforeUser=updateReads, upgradesBeforeUser=upgradeReads;
  me.role = 'user';
  await page.reload();
  await page.locator('#app').waitFor({state:'visible'});
  await page.goto(base + '/#/settings/security');
  await at('#/settings/interface','#set-local-saving');
  assert.equal(await page.locator('#sec-security').isVisible(),false);
  assert.deepEqual(await page.locator('#set-nav button:not(.hidden)').evaluateAll(nodes=>nodes.map(node=>node.dataset.sec)),['interface']);
  // Login records and last-active times are for administrators only: no entry, no section, not even a request.
  let activityReads=0;
  page.on('request',request=>{if(/\/api\/(user-activity|login-events)/.test(request.url()))activityReads++;});
  await page.goto(base + '/#/settings/logins');
  await at('#/settings/interface','#set-local-saving');
  assert.equal(await page.locator('#sec-logins').isVisible(),false);
  assert.equal(activityReads,0,'ordinary user requested login records');
  await page.goto(base + '/#/sessions/%E0%A4%A/files');
  await at('#/','#empty'); // Malformed URL must not break initialization.
  assert.equal(await page.locator('#version-badge').isVisible(),false);
  assert.equal(await page.locator('#btn-extensions').isVisible(),false,'ordinary user sees the 扩展 entry');
  assert.equal(updateChecks,checksBeforeUser,'ordinary user initiated update check');
  assert.equal(updateReads,readsBeforeUser,'ordinary user fetched update metadata');
  assert.equal(upgradeReads,upgradesBeforeUser,'ordinary user fetched upgrade status');
  assert.deepEqual(errors,[]);
  console.log('Browser: model capabilities/editor/account overrides/safe selection migration, update status/cache/permissions, responsive update popover, unified account creation, Codex OAuth retry, Claude/Codex API keys, mobile account form, login, capacity save, repeated init, usage sync, monitor cleanup, socket generation, mobile re-login, URL refresh/history/deep links/permissions passed');
 } finally {
  // Focused runs return while an authenticated page still polls/reconnects.
  // Dispose it first and close all owned sockets, including upgraded streams.
  await page.close();
  const closed=new Promise(r=>server.close(r));
  server.closeAllConnections();for(const socket of fixtureSockets)socket.destroy();
  await closed;
 }
}
if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
 const browser=await launchBrowser();
 try { await smoke(await browser.newPage()); } finally { await browser.close(); }
}
