import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createI18n, normalizeLanguage, detectLanguage, interpolate } from '../internal/web/static/js/i18n/core.js';
import { claudeCredentialState } from '../internal/web/static/js/features/settings/claude-credential-state.js';
import enStatic from '../internal/web/static/js/locales/en-static.js';
import twStatic from '../internal/web/static/js/locales/zh-TW-static.js';
import enDynamic from '../internal/web/static/js/locales/en-dynamic.js';
import twDynamic from '../internal/web/static/js/locales/zh-TW-dynamic.js';
import panelEn from '../internal/linkapp/static/locales/en.js';
import panelTw from '../internal/linkapp/static/locales/zh-TW.js';

test('language normalization respects script, regions and ordered browser preferences', () => {
  for (const [source, expected] of Object.entries({ zh:'zh-CN', 'zh-SG':'zh-CN', 'zh-Hans-HK':'zh-CN',
    'zh-TW':'zh-TW', 'zh_HK':'zh-TW', 'zh-MO':'zh-TW', 'zh-Hant-CN':'zh-TW', 'en-US':'en', 'en-GB':'en' })) {
    assert.equal(normalizeLanguage(source), expected, source);
  }
  assert.equal(normalizeLanguage('english'), undefined);
  assert.equal(detectLanguage(['fr-FR', 'zh-HK', 'en']), 'zh-TW');
  assert.equal(detectLanguage(['fr-FR']), 'en');
});

test('saved preference wins, switches persist, denied storage still works', () => {
  const stored = new Map([['agentbox.language', 'zh-TW']]);
  const locale = createI18n({ catalogs: { en: { '保存':'Save' }, 'zh-TW': { '保存':'儲存' } },
    systemLanguages: () => ['en-US'], storage: { getItem: k => stored.get(k) ?? null, setItem: (k,v) => stored.set(k,v) } });
  assert.equal(locale.locale, 'zh-TW');
  assert.equal(locale.t('保存'), '儲存');
  let changes = 0;
  const unsubscribe = locale.subscribe(() => changes++);
  locale.setLanguage('zh-CN'); assert.equal(locale.t('保存'), '保存');
  locale.setLanguage('system'); assert.equal(locale.t('保存'), 'Save');
  assert.equal(stored.get('agentbox.language'), 'system');
  assert.equal(changes, 2);
  locale.setLanguage('system'); assert.equal(changes, 2);
  unsubscribe(); locale.setLanguage('zh-TW'); assert.equal(changes, 2);
  locale.dispose();
  const denied = createI18n({ catalogs:{}, storage:{ getItem(){throw Error('denied');}, setItem(){throw Error('denied');} }, systemLanguages:()=>['zh-CN'] });
  assert.equal(denied.locale, 'zh-CN');
  denied.setLanguage('en'); assert.equal(denied.locale, 'en');
  denied.dispose();
});

test('fallback and interpolation preserve arbitrary user values exactly', () => {
  const locale = createI18n({ catalogs:{en:{'删除 {name}':'Delete {name}'}}, storage:null, systemLanguages:()=>['en'] });
  assert.equal(locale.t('未知消息'), '未知消息');
  assert.equal(locale.t('constructor'), 'constructor');
  assert.equal(locale.t('删除 {name}', {name:'保存 <script>{other}</script>'}), 'Delete 保存 <script>{other}</script>');
  assert.equal(interpolate('{a} {b}',{a:'{b}',b:0}), '{b} 0');
  assert.equal(interpolate('{missing}'), '{missing}');
  locale.dispose();
});

const placeholders = value => [...value.matchAll(/\{([a-zA-Z][\w]*)\}/g)].map(m=>m[1]).sort();
for (const [name, en, tw] of [['web static',enStatic,twStatic], ['web dynamic',enDynamic,twDynamic], ['panel',panelEn,panelTw]]) {
  test(`${name}: complete English/Traditional catalogs with matching placeholders`, () => {
    assert.deepEqual(Object.keys(en).sort(), Object.keys(tw).sort());
    for (const key of Object.keys(en)) for (const [language,catalog] of [['en',en],['zh-TW',tw]]) {
      assert.equal(typeof catalog[key], 'string', `${language}: ${key}`);
      assert.ok(catalog[key].trim(), `${language}: empty ${key}`);
      assert.deepEqual(placeholders(catalog[key]), placeholders(key), `${language}: ${key}`);
    }
  });
}

test('all marked static web text and attributes have translations', async () => {
  const html = await readFile(new URL('../internal/web/static/index.html', import.meta.url),'utf8');
  const decode = value => value.replaceAll('&quot;','"').replaceAll('&#x27;',"'").replaceAll('&lt;','<').replaceAll('&gt;','>').replaceAll('&amp;','&');
  for (const match of html.matchAll(/data-i18n="([^"]*)"/g)) {
    const key=decode(match[1]);
    assert.ok(Object.hasOwn(enStatic,key)||Object.hasOwn(enDynamic,key), `Missing English: ${key}`);
    assert.ok(Object.hasOwn(twStatic,key)||Object.hasOwn(twDynamic,key), `Missing Traditional: ${key}`);
  }
  for (const match of html.matchAll(/data-i18n-(text|attrs)="([^"]*)"/g)) {
    const data = JSON.parse(decode(match[2]));
    for (const key of (Array.isArray(data) ? data : Object.values(data))) {
      assert.ok(Object.hasOwn(enStatic,key.trim()), `Missing English: ${key}`);
      assert.ok(Object.hasOwn(twStatic,key.trim()), `Missing Traditional: ${key}`);
    }
  }
});

test('standalone panel core is exactly the generated shared core', async () => {
  const [web,panel] = await Promise.all([
    readFile(new URL('../internal/web/static/js/i18n/core.js',import.meta.url),'utf8'),
    readFile(new URL('../internal/linkapp/static/i18n-core.js',import.meta.url),'utf8'),
  ]);
  assert.equal(panel,web);
});

test('Claude OAuth settings render refresh expiry and reauthorization from embedded JS', () => {
  const parse = time => Date.parse('2026-06-01T' + time + 'Z');
  const account = {
    cred_status: 'ok', auto_refresh: true, expires_at: parse('12:42:00'),
    refresh_token_expires_at: parse('12:00:00'),
  };
  const locale = createI18n({ catalogs: { en: enDynamic, 'zh-TW': twDynamic },
    storage: null, systemLanguages: () => ['zh-CN'] });
  const fmt = ms => new Date(ms).toISOString().slice(0,19).replace('T',' ');
  const draw = (a, time) => claudeCredentialState(a, (text, vars) => locale.t(text, vars), fmt, fmt, parse(time));
  assert.deepEqual(draw(account, '11:59:59'), [
    'warn', '刷新授权即将到期', '刷新授权将于 2026-06-01 12:00:00 到期，届时需重新登录',
  ]);
  for (const clock of ['12:00:00', '12:05:00', '12:45:00']) {
    assert.deepEqual(draw({ ...account, cred_status: 'reauth_required', auto_refresh: false,
      reauth_reason: 'refresh_token_expired' }, clock), [
      'warn', '刷新令牌已过期，请重新登录', '刷新令牌到期时间：2026-06-01 12:00:00',
    ]);
    assert.deepEqual(draw(account, clock), [
      'warn', '刷新令牌已过期，请重新登录', '刷新令牌到期时间：2026-06-01 12:00:00',
    ]);
  }
  const invalid = { ...account, cred_status: 'reauth_required', auto_refresh: false, reauth_reason: 'invalid_grant' };
  assert.deepEqual(draw(invalid, '11:35:00'), [
    'warn', '刷新授权已失效，请重新登录', '刷新授权已失效（invalid_grant）',
  ]);
  locale.setLanguage('en');
  assert.deepEqual(draw(invalid, '11:35:00'), [
    'warn', 'Refresh authorization invalid. Sign in again.', 'Refresh authorization is invalid (invalid_grant)',
  ]);
  assert.deepEqual(draw(account, '11:35:00'), [
    'warn', 'Refresh authorization expires soon',
    'Refresh authorization expires at 2026-06-01 12:00:00. Sign in again at that time.',
  ]);
  locale.setLanguage('zh-TW');
  assert.deepEqual(draw(invalid, '11:35:00'), [
    'warn', '更新授權已失效，請重新登入', '更新授權已失效（invalid_grant）',
  ]);
  assert.deepEqual(draw(account, '12:05:00'), [
    'warn', '更新權杖已過期，請重新登入', '更新權杖到期時間：2026-06-01 12:00:00',
  ]);
  locale.setLanguage('zh-CN');
  const { refresh_token_expires_at, ...legacy } = account;
  assert.deepEqual(draw(legacy, '12:05:00'), ['ok', '凭证正常', '令牌 2026-06-01 12:42:00 到期（自动续期）']);
  locale.dispose();
});
