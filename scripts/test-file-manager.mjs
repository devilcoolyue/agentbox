#!/usr/bin/env node
// File page regression: context menus, sorting, selection, clipboard, drag, shortcuts,
// new text file and image browsing.
// Real browser with an in-memory file API; no Docker or credentials.
import {launchBrowser} from './playwright-launch.mjs';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdir, readFile} from 'node:fs/promises';
import {extname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const picture = (label, color) => `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400"><rect width="640" height="400" fill="${color}"/><text x="320" y="225" fill="white" font-size="72" text-anchor="middle" font-family="sans-serif">${label}</text></svg>`;

export async function smoke(page) {
 await page.addInitScript(() => { if (window === window.top && /^https?:$/.test(location.protocol)) localStorage.setItem('agentbox.language', 'zh-CN'); });
 const root = resolve(fileURLToPath(new URL('../internal/web/static/', import.meta.url)));
 const server = createServer(async (req, res) => {
  try {
   const rel = decodeURIComponent(req.url.split('?')[0]).replace(/^\/_v\/[^/]+/, '');
   const path = resolve(root, '.' + (rel === '/' ? '/index.html' : rel));
   if (!path.startsWith(root + '/')) { res.writeHead(403).end(); return; }
   let data = await readFile(path);
   if (rel === '/') data = data.toString().replace(/<script type="module" src="[^"]*\/js\/main.js"><\/script>/, '');
   res.setHeader('Content-Type', ({'.js':'text/javascript','.css':'text/css','.html':'text/html'})[extname(path)] || 'application/octet-stream');
   res.end(data);
  } catch { res.writeHead(404).end(); }
 });
 await new Promise(done => server.listen(0, '127.0.0.1', done));
 const errors = []; page.on('pageerror', e => errors.push(e.message));

 // null = directory, string = file content
 const files = new Map([
  ['docs', null], ['docs/guide.md', '# Guide'], ['photos', null],
  ['photos/a.svg', picture('A', '#39629a')], ['photos/b.svg', picture('B', '#2f7d5b')],
  ['photos/c.svg', picture('C', '#9a5a2d')], ['photos/d.svg', picture('D', '#7a3f8f')],
  ['photos/notes.txt', 'not an image'], ['readme.txt', 'hello'],
 ]);
 const times = new Map(), uploads = [], deleted = [];
 const posts = [], reads = [], gates = new Map(), broken = new Set();
 const list = dir => [...files].filter(([path]) => path.split('/').slice(0, -1).join('/') === dir)
  .map(([path, body]) => ({name:path.split('/').pop(), is_dir:body === null, size:body?.length ?? 4096, mode:body === null ? 'drwxr-xr-x' : '-rw-r--r--', mtime:times.get(path) ?? '2026-12-08T08:00:00Z'}))
  .sort((a, b) => b.is_dir - a.is_dir || (a.name < b.name ? -1 : 1));
 await page.route('**/api/**', async route => {
  const req = route.request(), url = new URL(req.url()), path = url.searchParams.get('path') ?? '';
  const action = url.pathname.split('/').pop();
  if (req.method() === 'POST' && (action === 'mkdir' || action === 'create')) {
   const body = req.postDataJSON(), full = body.dir ? body.dir + '/' + body.name : body.name;
   posts.push({action, ...body});
   if (files.has(full)) { await route.fulfill({status:409, json:{error:'目标目录中已存在同名文件或目录'}}); return; }
   files.set(full, action === 'mkdir' ? null : '');
   await route.fulfill({json:{path:full}});
  } else if (action === 'copy' || action === 'move') {
   const body = req.postDataJSON(), name = body.source_path.split('/').pop();
   posts.push({action, ...body});
   const at = n => [body.destination_dir, n].filter(Boolean).join('/');
   let to = at(name);
   if (action === 'move' && files.has(to)) { await route.fulfill({status:409, json:{error:'目标目录中已存在同名文件或目录'}}); return; }
   for (let n = 2; files.has(to); n++) to = at(name.replace(/(\.\w+)?$/, ext => ` (${n})${ext}`));
   for (const [path, content] of [...files]) if (path === body.source_path || path.startsWith(body.source_path + '/')) {
    files.set(to + path.slice(body.source_path.length), content);
    if (action === 'move') files.delete(path);
   }
   await route.fulfill({json:{path:to, scope:body.destination_scope}});
  } else if (action === 'upload') {
   const name = /filename="([^"]+)"/.exec(req.postDataBuffer().toString())[1];
   uploads.push(name); files.set([path, name].filter(Boolean).join('/'), 'uploaded');
   await route.fulfill({json:{files:1, mode:'file'}});
  } else if (action === 'files' && req.method() === 'DELETE') {
   deleted.push(path);
   for (const other of [...files.keys()]) if (other === path || other.startsWith(path + '/')) files.delete(other);
   await route.fulfill({json:{deleted:true}});
  } else if (action === 'files') await route.fulfill({json:list(path)});
  else if (action === 'file' && req.method() === 'PUT') { files.set(path, req.postData() ?? ''); await route.fulfill({json:{ok:true}}); }
  else if (action === 'file') {
   reads.push(path);
   await gates.get(path);
   if (broken.has(path)) await route.fulfill({status:404, body:''}).catch(() => {});
   else await route.fulfill({body:files.get(path) ?? '', contentType:path.endsWith('.svg') ? 'image/svg+xml' : 'text/plain'}).catch(() => {});
  } else await route.fulfill({json:[]});
 });

 const row = name => page.locator('#files-list .file-row').filter({has:page.locator('.flabel', {hasText:new RegExp('^' + name.replace(/[.()]/g, '\\$&') + '$')})});
 const menu = page.locator('.menu-pop');
 const labels = () => menu.locator('button').allInnerTexts().then(all => all.map(text => text.trim()));
 const blank = async () => {
  const box = await page.locator('#files-list').boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height - 12, {button:'right'});
 };
 const names = () => page.locator('#files-list .file-row[data-path] .flabel').allInnerTexts();
 const selected = () => page.locator('#files-list .file-row.selected .flabel').allInnerTexts();
 const pickRow = (name, options) => row(name).locator('.ftime').click(options);
 const show = async dir => { await page.evaluate(async dir => { const {S} = await import('/js/state.js'), files = await import('/js/files.js'); S.filePath = dir; files.resetTree(); await files.loadFiles(); }, dir); };
 const shot = name => page.screenshot({path:`output/playwright/${name}.png`});
 try {
  await mkdir('output/playwright', {recursive:true});
  await page.setViewportSize({width:1280, height:800});
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.evaluate(async () => {
   const {S} = await import('/js/state.js');
   S.current = {id:'fixture', agent:'claude'}; S.token = 'synthetic'; S.fileScope = 'workspace'; S.filePath = '';
   const {decorateIcons} = await import('/js/icons.js'); decorateIcons();
   // Show only the file page: every ancestor visible, every sibling on the way hidden.
   for (let el = document.getElementById('tab-files'); el !== document.body; el = el.parentElement) {
    el.classList.remove('hidden');
    for (const other of el.parentElement.children) if (other !== el && other.tagName !== 'DIALOG') other.classList.add('hidden');
   }
   await (await import('/js/files.js')).loadFiles();
  });
  await row('readme.txt').waitFor();

  // Blank area: create here, upload, refresh. The menu opens at the pointer.
  await blank();
  assert.deepEqual(await labels(), ['新建文件夹', '新建文本文件', '粘贴', '上传', '刷新', '按名称排序 ↑', '按修改时间排序', '按大小排序']);
  await page.keyboard.press('Escape');
  assert.equal(await menu.count(), 0);

  const target = await row('docs').boundingBox();
  await page.mouse.click(target.x + 300, target.y + 10, {button:'right'});
  assert.deepEqual(await labels(), ['打开', '下载', '复制', '剪切', '粘贴', '新建文件夹', '新建文本文件', '复制路径', '重命名', '移动到…', '删除']);
  const box = await menu.boundingBox();
  assert.ok(Math.abs(box.x - target.x - 300) < 2 && Math.abs(box.y - target.y - 10) < 2, 'menu must open at the pointer');
  assert.deepEqual(await selected(), ['docs']);
  // A second right click moves the menu instead of stacking another one.
  await row('readme.txt').click({button:'right'});
  assert.equal(await menu.count(), 1);
  assert.deepEqual(await labels(), ['打开', '下载', '复制', '剪切', '粘贴', '新建文件夹', '新建文本文件', '复制路径', '重命名', '移动到…', '删除']);
  await shot('file-context-menu');
  // Near the bottom right corner it flips and stays inside the window.
  await page.keyboard.press('Escape');
  await page.mouse.click(1270, 790, {button:'right'});
  const corner = await menu.boundingBox();
  assert.ok(corner.x + corner.width <= 1280 && corner.y + corner.height <= 800, 'menu must stay inside the window');
  await page.keyboard.press('Escape');

  // New text file: default name with the stem selected, then straight into the editor.
  await blank();
  await menu.getByText('新建文本文件').click();
  const input = page.locator('#file-name-input');
  assert.equal(await input.inputValue(), '新建文本.txt');
  assert.equal(await input.evaluate(el => el.value.slice(el.selectionStart, el.selectionEnd)), '新建文本');
  await input.press('Enter');
  await page.locator('#fv-editor').waitFor({state:'visible'});
  assert.deepEqual(posts.at(-1), {action:'create', scope:'workspace', dir:'', name:'新建文本.txt'});
  await page.waitForFunction(() => document.activeElement?.id === 'fv-editor');
  await page.keyboard.type('memo');
  await page.locator('#fv-save').click();
  await page.locator('#fv-state').filter({hasText:'已保存'}).waitFor();
  assert.equal(files.get('新建文本.txt'), 'memo');
  await page.locator('#fv-close').click();
  await row('新建文本.txt').waitFor();

  // The next default name is free; a typed name that is taken is refused and keeps the dialog.
  await blank();
  await menu.getByText('新建文本文件').click();
  assert.equal(await input.inputValue(), '新建文本 (2).txt');
  await input.fill('readme.txt');
  await input.press('Enter');
  await page.locator('#file-name-error').filter({hasText:'已存在同名'}).waitFor();
  assert.equal(files.get('readme.txt'), 'hello');
  await page.locator('#file-name-cancel').click();

  // On a folder, new items go inside it and the folder opens to show them.
  await row('docs').click({button:'right'});
  await menu.getByText('新建文件夹').click();
  assert.match(await page.locator('#file-name-label').innerText(), /\/workspace\/docs/);
  await input.fill('drafts');
  await input.press('Enter');
  await row('drafts').waitFor();
  assert.deepEqual(posts.at(-1), {action:'mkdir', scope:'workspace', dir:'docs', name:'drafts'});
  // On a file, they go next to it. Markdown opens as source, not as an empty preview.
  await row('guide.md').click({button:'right'});
  await menu.getByText('新建文本文件').click();
  await input.fill('todo.md');
  await input.press('Enter');
  await page.locator('#fv-editor').waitFor({state:'visible'});
  assert.equal(posts.at(-1).dir, 'docs');
  await page.locator('#fv-close').click();
  await row('todo.md').waitFor();

  // Phones have no right click; the toolbar menu offers the same thing.
  await page.locator('#btn-files-more').click();
  assert.ok((await labels()).includes('新建文本文件'));
  await page.keyboard.press('Escape');

  // Images: browse the folder in list order, other files are skipped.
  await row('photos').click({button:'right'});
  await menu.getByText('打开').click();
  await row('b.svg').waitFor();
  await row('b.svg').locator('.flabel').click();
  const state = text => page.waitForFunction(text => document.querySelector('#fv-state').textContent === text && !document.querySelector('#fv-state .spin'), text);
  const shown = () => page.locator('#fv-img').evaluate(async img => (await (await fetch(img.src)).text()).match(/>(\w)<\/text>/)[1]);
  await state('2 / 4');
  assert.equal(await shown(), 'B');
  await shot('file-image-browse');
  await page.locator('#fv-next').click();
  await state('3 / 4');
  assert.equal(await shown(), 'C');
  assert.equal(await page.locator('#fv-name').innerText(), 'c.svg');
  assert.match(await page.locator('#fv-meta').textContent(), /\/workspace\/photos\/c\.svg/);
  assert.equal(reads.filter(path => path === 'photos/c.svg').length, 1, 'the neighbour must come from the preload');
  await page.keyboard.press('ArrowRight');
  await state('4 / 4');
  assert.equal(await page.locator('#fv-next').getAttribute('aria-disabled'), 'true');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'fv-next');
  await page.keyboard.press('ArrowRight'); // the end is the end
  await state('4 / 4');
  for (const at of [3, 2, 1]) { await page.keyboard.press('ArrowLeft'); await state(`${at} / 4`); }
  assert.equal(await shown(), 'A');
  assert.equal(await page.locator('#fv-prev').getAttribute('aria-disabled'), 'true');
  // Clicking the picture drops focus to the page; the arrow keys must still work.
  await page.locator('#fv-img').click();
  await page.keyboard.press('ArrowRight');
  await state('2 / 4');
  await page.locator('#fv-close').click();

  // Pressing quickly past a slow image: the late response must not replace the newer one.
  let release; gates.set('photos/b.svg', new Promise(done => { release = done; }));
  await row('a.svg').locator('.flabel').click();
  await state('1 / 4');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await state('3 / 4');
  release(); gates.clear();
  await page.waitForTimeout(100);
  assert.equal(await shown(), 'C');
  // A file that vanished shows the reason and can be stepped over.
  await page.locator('#fv-close').click();
  broken.add('photos/c.svg');
  await row('b.svg').locator('.flabel').click();
  await state('2 / 4');
  await page.keyboard.press('ArrowRight');
  await page.locator('#fv-notice').filter({hasText:'图片加载失败'}).waitFor();
  await page.keyboard.press('ArrowRight');
  await state('4 / 4');
  assert.equal(await page.locator('#fv-img').isVisible(), true);
  assert.equal(await shown(), 'D');
  await page.setViewportSize({width:390, height:844});
  assert.ok(await page.locator('#fv-next').evaluate(el => el.getBoundingClientRect().right <= innerWidth));
  await shot('file-image-browse-mobile');
  await page.locator('#fv-close').click();
  await page.setViewportSize({width:1280, height:800});

  // Text keeps its arrow keys and gets no image buttons.
  await row('notes.txt').locator('.flabel').click();
  await page.locator('#fv-editor').waitFor({state:'visible'});
  assert.equal(await page.locator('#fv-next').isVisible(), false);
  await page.locator('#fv-editor').press('ArrowRight');
  assert.equal(await page.locator('#fv-name').innerText(), 'notes.txt');
  await page.locator('#fv-close').click();

  // ---- Sorting: folders first, numbers by value, remembered, shared with image browsing ----
  for (const [path, body, time] of [['w', null], ['w/zdir', null, '2020-01-01T00:00:00Z'], ['w/adir', null, '2026-01-01T00:00:00Z'],
   ['w/img10.svg', picture('X', '#555'), '2026-03-01T00:00:00Z'], ['w/img2.svg', picture('Y', '#777'), '2026-01-01T00:00:00Z'], ['w/note.txt', 'n'.repeat(9999), '2026-02-01T00:00:00Z']]) { files.set(path, body); if (time) times.set(path, time); }
  await show('w');
  assert.deepEqual(await names(), ['adir', 'zdir', 'img2.svg', 'img10.svg', 'note.txt']);
  const head = key => page.locator(`.files-sort[data-sort="${key}"]`);
  await head('mtime').click();
  await row('img10.svg').waitFor();
  assert.deepEqual(await names(), ['adir', 'zdir', 'img10.svg', 'note.txt', 'img2.svg'], 'newest first');
  await row('img10.svg').locator('.flabel').click();
  await state('1 / 2'); // by name it would be the second
  await page.locator('#fv-close').click();
  await head('mtime').click();
  assert.deepEqual(await names(), ['zdir', 'adir', 'img2.svg', 'note.txt', 'img10.svg']);
  await head('size').click();
  assert.deepEqual((await names()).slice(0, 3), ['adir', 'zdir', 'note.txt']);
  assert.equal(await page.evaluate(() => localStorage.getItem('agentbox.files-sort')), 'size:desc');
  await blank();
  await menu.getByText('按名称排序').click();
  await page.waitForFunction(() => document.querySelector('.files-sort[data-sort=name]').dataset.dir === 'asc');
  assert.deepEqual(await names(), ['adir', 'zdir', 'img2.svg', 'img10.svg', 'note.txt']);

  // ---- Selection ----
  await pickRow('img2.svg');
  await pickRow('note.txt', {modifiers:['Shift']});
  assert.deepEqual(await selected(), ['img2.svg', 'img10.svg', 'note.txt']);
  await row('img10.svg').locator('.flabel').click({modifiers:['Control']});
  assert.deepEqual(await selected(), ['img2.svg', 'note.txt'], 'Ctrl+click on a name selects, it does not open');
  assert.equal(await page.locator('#dlg-file').isVisible(), false);
  await pickRow('note.txt', {button:'right'});
  assert.deepEqual(await labels(), ['复制 2 项', '剪切 2 项', '复制路径', '删除 2 项']);
  await shot('file-multi-select');

  // ---- Copy and paste: menu, then keyboard; the same folder keeps both ----
  await menu.getByText('复制 2 项').click();
  await row('adir').click({button:'right', position:{x:400, y:10}});
  await menu.getByText('粘贴 2 项').click();
  await page.locator('#toast').filter({hasText:'已复制 2 项到 /workspace/w/adir'}).waitFor();
  assert.ok(files.has('w/adir/img2.svg') && files.has('w/img2.svg'));
  await page.keyboard.press('Escape');
  await pickRow('zdir');
  await page.keyboard.press('ArrowDown');
  assert.deepEqual(await selected(), ['img2.svg']);
  await page.keyboard.press('Control+c');
  await page.locator('#toast').filter({hasText:'已复制 1 项，到目标文件夹粘贴'}).waitFor();
  await page.keyboard.press('Control+v');
  await row('img2 (2).svg').waitFor();
  await page.waitForFunction(() => document.querySelector('.file-row.selected .flabel')?.textContent === 'img2 (2).svg');

  // ---- Cut: dimmed until pasted, then gone from the old place; a conflict is reported, not overwritten ----
  await page.keyboard.press('Control+x');
  assert.equal(await page.locator('.file-row.cut').count(), 1);
  await pickRow('zdir');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('#files-crumb').textContent.includes('zdir'));
  await page.keyboard.press('Control+v');
  await row('img2 (2).svg').waitFor();
  assert.ok(files.has('w/zdir/img2 (2).svg') && !files.has('w/img2 (2).svg'));
  await page.keyboard.press('Backspace');
  await row('note.txt').waitFor();
  files.set('w/zdir/note.txt', 'keep');
  await pickRow('note.txt');
  await page.keyboard.press('Control+x');
  await row('zdir').click({button:'right', position:{x:400, y:10}});
  await menu.getByText('粘贴 1 项').click();
  await page.locator('#toast').filter({hasText:'1 项没有完成'}).waitFor();
  assert.equal(files.get('w/zdir/note.txt'), 'keep');
  // A folder cannot be pasted into itself.
  await show('w');
  await pickRow('zdir');
  await page.keyboard.press('Control+c');
  await row('zdir').click({button:'right', position:{x:400, y:10}});
  assert.equal(await menu.locator('button', {hasText:'粘贴'}).isDisabled(), true);
  await page.keyboard.press('Escape');

  // ---- Files and screenshots from the computer's own clipboard are uploaded here ----
  const pasteFile = name => page.evaluate(name => {
   const data = new DataTransfer(); data.items.add(new File(['x'], name, {type:'image/png'}));
   document.body.dispatchEvent(new ClipboardEvent('paste', {clipboardData:data, bubbles:true, cancelable:true}));
  }, name);
  await pasteFile('image.png');
  await page.waitForFunction(() => [...document.querySelectorAll('.flabel')].some(el => /^截图-\d{8}-\d{6}\.png$/.test(el.textContent)));
  await pasteFile('img2.svg');
  await page.locator('#dlg-ask').filter({hasText:'继续会覆盖'}).waitFor();
  await page.locator('#ask-cancel').click();
  assert.equal(uploads.length, 1);

  // ---- Drag into a folder moves, with Ctrl it copies ----
  const dragCopy = async (from, to) => {
   const data = await page.evaluateHandle(() => new DataTransfer());
   await row(from).dispatchEvent('dragstart', {dataTransfer:data});
   await to.dispatchEvent('dragover', {dataTransfer:data, ctrlKey:true});
   await to.dispatchEvent('drop', {dataTransfer:data, ctrlKey:true});
  };
  await dragCopy('img10.svg', row('zdir'));
  await page.locator('#toast').filter({hasText:'已复制 1 项到 /workspace/w/zdir'}).waitFor();
  assert.ok(files.has('w/img10.svg') && files.has('w/zdir/img10.svg'));
  await show('w');
  await row('img2.svg').dragTo(page.locator('#files-crumb a').first()); // real mouse drag
  await page.locator('#toast').filter({hasText:'已移动 1 项到 /workspace'}).waitFor();
  assert.ok(files.has('img2.svg') && !files.has('w/img2.svg'));

  // ---- F2, Ctrl+A, Delete ----
  await show('w');
  await pickRow('img10.svg');
  await page.keyboard.press('F2');
  assert.equal(await input.inputValue(), 'img10.svg');
  // Typing in a dialog must never reach the list shortcuts behind it.
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Delete');
  assert.equal(await page.locator('#dlg-ask').isVisible(), false);
  await page.locator('#file-name-cancel').click();
  await page.locator('#files-list').click({position:{x:600, y:600}});
  await page.keyboard.press('Control+a');
  const all = await selected();
  assert.deepEqual(all, await names());
  await page.keyboard.press('Delete');
  await page.locator('#dlg-ask').filter({hasText:`确认删除选中的 ${all.length} 项`}).waitFor();
  assert.equal(deleted.length, 0);
  await page.locator('#ask-ok').click();
  await page.locator('#toast').filter({hasText:`已删除 ${all.length} 项`}).waitFor();
  assert.equal(deleted.length, all.length);
  assert.deepEqual(errors, []);
  console.log('File manager: context menus, placement, new text file and folder, conflicts, sorting, selection, copy/cut/paste, clipboard upload, drag, shortcuts, image browsing, preload, fast stepping and missing images passed');
 } finally { await page.unroute('**/api/**'); server.closeAllConnections(); await new Promise(done => server.close(done)); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
 const browser = await launchBrowser();
 try { await smoke(await browser.newPage()); } finally { await browser.close(); }
}
