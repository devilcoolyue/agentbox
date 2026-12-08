import { setText, setTextRender, t as i18nText } from "./i18n.js";
import "./responsive.js";
/* preview：文件预览 / 在线编辑弹窗（HTML 实时渲染、Markdown 渲染、文本编辑、
 * 图片查看、二进制/超大文件提示）。
 *
 * HTML 走 iframe 真实渲染而不是贴源码：产品改原型时要看的是页面本身。渲染用的
 * 直链由服务端另发一张限权通行证（见 internal/server/preview.go），iframe 再叠一层
 * sandbox —— 原型里的脚本能跑，但拿不到控制台的登录令牌。
 *
 * Markdown 使用独立 GFM 解析器和 HTML 白名单清洗，保留 GitHub 文档排版。
 * 画的是编辑器里的当前内容，所以改一行切过去就能看到，不必先保存。 */
"use strict";
import { actionButton } from "./icons.js";
import { S } from "./state.js";
import { $, spinEl, withSpin, fmtSize, askConfirm, startDownload, fmtClock } from "./util.js";
import { api, fileDownloadURL } from "./api.js";
import { loadFiles } from "./files.js";
import { sortEntries } from "./file-sort.js";
import { hideTip } from "./tip.js";
import { splitFrontMatter, frontMatterChips } from "./chat-render.js";
import { SourceEditor } from "./source-editor.js";
import { markdownPreview } from "./markdown-preview.js";
const sourceEditor = new SourceEditor();
let scrollMDAnchor;
const FV = {
    path: "",
    scope: "workspace",
    name: "",
    dirty: false,
    kind: "plain",
    mode: "preview",
    /** 服务端签发的预览直链，刷新时加 cache-buster 重新载入 */
    url: "",
    /** 源码已经拉过一次，切回「源码」不再重复请求 */
    srcLoaded: false,
    /** 上次看到的 mtime，用来发现 Agent 改了文件 */
    mtime: "",
    poll: 0,
    reloadSeq: 0,
};
const IMG_EXT = ["png", "jpg", "jpeg", "gif", "svg", "webp", "ico", "bmp"];
const HTML_EXT = ["html", "htm"];
const MD_EXT = ["md", "markdown", "mdx"];
const EDIT_MAX = 2 << 20; // 编辑器最大 2MB
const POLL_MS = 2500;
/* 弹窗自己的 scope：从对话里点开的 HTML 可能落在共享目录，不能跟着文件页的
 * 全局 S.fileScope 走，否则会去错误的根下找文件。 */
const qs = () => (FV.scope === "shared" ? "&scope=shared" : "");
const fileAPI = (extra = "") => `/api/sessions/${S.current.id}/file?path=${encodeURIComponent(FV.path)}${qs()}${extra}`;
function fvShow(which) {
    $("fv-source").classList.toggle("hidden", which !== "editor");
    if (which === "editor")
        sourceEditor.refresh();
    $("fv-framewrap").classList.toggle("hidden", which !== "frame");
    $("fv-mdwrap").classList.toggle("hidden", which !== "md");
    $("fv-imgwrap").classList.toggle("hidden", which !== "img");
    $("fv-notice").classList.toggle("hidden", which !== "notice");
}
function notice(text) {
    $("fv-notice").textContent = text;
    fvShow("notice");
}
/* 头部按钮的显隐：HTML / Markdown 提供模式切换与刷新，源码也能全屏；
 * 视口模拟和「新标签页」是 iframe 独有的。 */
function syncChrome() {
    const dual = FV.kind !== "plain";
    const preview = dual && FV.mode === "preview";
    const frame = FV.kind === "html" && preview;
    $("fv-modes").classList.toggle("hidden", !dual);
    $("fv-vps").classList.toggle("hidden", !frame);
    $("fv-auto-wrap").classList.toggle("hidden", !preview);
    $("fv-reload").classList.toggle("hidden", !preview);
    $("fv-newtab").classList.toggle("hidden", !frame);
    $("fv-full").classList.toggle("hidden", !dual && !FV.srcLoaded);
    $("fv-mode-view").classList.toggle("active", FV.mode === "preview");
    $("fv-mode-src").classList.toggle("active", FV.mode === "source");
    // iframe 预览态没有「保存」可言，避免和 fv-state 的提示打架；Markdown 预览
    // 画的就是编辑器内容，留着保存键才能改完直接存。
    $("fv-save").classList.toggle("hidden", frame);
}
const gallery = { list: [], loaded: new Map(), seq: 0 };
const PRELOAD_MAX = 20 << 20; // 更大的图等真的翻到再下载
const isImage = (name) => IMG_EXT.includes((name.split(".").pop() || "").toLowerCase());
const imagePath = (name) => FV.path.slice(0, FV.path.lastIndexOf("/") + 1) + name;
const imageAt = () => gallery.list.findIndex((e) => e.name === FV.name);
function nearImages() {
    const at = imageAt();
    return at < 0 ? [] : [gallery.list[at + 1], gallery.list[at - 1]].filter((e) => !!e);
}
function preloadNear() {
    for (const e of nearImages())
        if (e.size <= PRELOAD_MAX)
            fetchImage(imagePath(e.name)).catch(() => { });
}
function fetchImage(path) {
    const have = gallery.loaded.get(path);
    if (have)
        return have.url;
    const ctrl = new AbortController();
    let made = "", dropped = false;
    const url = authFetch(`/api/sessions/${S.current.id}/file?path=${encodeURIComponent(path)}${qs()}`, ctrl.signal)
        .then((res) => res.blob())
        .then((blob) => {
        if (dropped)
            throw new Error("aborted");
        return made = URL.createObjectURL(blob);
    });
    url.catch(() => { if (gallery.loaded.get(path)?.url === url)
        gallery.loaded.delete(path); }); // 失败的下次重取
    gallery.loaded.set(path, { url, drop: () => { dropped = true; ctrl.abort(); if (made)
            URL.revokeObjectURL(made); } });
    return url;
}
function keepImages(paths) {
    for (const [path, img] of [...gallery.loaded]) {
        if (paths.includes(path))
            continue;
        gallery.loaded.delete(path);
        img.drop();
    }
}
function resetGallery() {
    gallery.seq++;
    gallery.list = [];
    keepImages([]);
    $("fv-imgwrap").classList.remove("loading");
    syncGallery();
}
function syncGallery(loading = false) {
    const at = imageAt(), many = at >= 0 && gallery.list.length > 1;
    $("fv-prev").classList.toggle("hidden", !many);
    $("fv-next").classList.toggle("hidden", !many);
    // 不用 disabled：刚点过的按钮一禁用，键盘事件就没有落点，← → 会失灵
    $("fv-prev").setAttribute("aria-disabled", String(at <= 0));
    $("fv-next").setAttribute("aria-disabled", String(at >= gallery.list.length - 1));
    if (many)
        $("fv-state").replaceChildren(...(loading ? [spinEl()] : []), `${at + 1} / ${gallery.list.length}`);
}
async function showImage() {
    const seq = ++gallery.seq;
    keepImages([FV.path, ...nearImages().map((e) => imagePath(e.name))]);
    $("fv-imgwrap").classList.add("loading"); // 新图到之前旧图变淡，不闪「加载中」
    syncGallery(true);
    try {
        const url = await fetchImage(FV.path);
        if (seq !== gallery.seq)
            return;
        const img = $("fv-img");
        img.src = url;
        await img.decode().catch(() => { }); // 解不开的图照样换上，由浏览器显示破图
        if (seq !== gallery.seq)
            return;
        fvShow("img");
    }
    catch (e) {
        if (seq !== gallery.seq)
            return;
        notice(i18nText("图片加载失败：") + e.message);
    }
    $("fv-imgwrap").classList.remove("loading");
    syncGallery();
    preloadNear();
}
/* 列目录与取图同时进行：先看到图，列表到了再出现左右按钮 */
async function openGallery() {
    const path = FV.path, scope = FV.scope;
    const shown = showImage();
    const list = sortEntries((await listDir()).filter((e) => !e.is_dir && isImage(e.name)));
    if (FV.path !== path || FV.scope !== scope || !$("dlg-file").open)
        return;
    gallery.list = list;
    setMeta(list.find((e) => e.name === FV.name)); // 从对话点进来时还没有大小和权限
    syncGallery($("fv-imgwrap").classList.contains("loading"));
    await shown;
    if (gallery.list === list)
        preloadNear(); // 图可能比列表先到，那时还不知道左右是谁
}
function stepImage(delta) {
    const at = imageAt(), ent = at < 0 ? undefined : gallery.list[at + delta];
    if (!ent)
        return;
    FV.path = imagePath(ent.name);
    FV.name = ent.name;
    FV.mtime = ent.mtime;
    $("fv-name").textContent = ent.name;
    setMeta(ent);
    void showImage();
}
$("fv-prev").addEventListener("click", () => stepImage(-1));
$("fv-next").addEventListener("click", () => stepImage(1));
// 挂在 document 上：点一下图片后焦点落在 body，弹窗自己收不到按键。没在看图时列表是空的
document.addEventListener("keydown", (e) => {
    if (!gallery.list.length || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey)
        return;
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight")
        return;
    e.preventDefault();
    // 焦点跟到对应的箭头上：弹窗默认停在「下载」，按过键后焦点框会一直框着它
    $(e.key === "ArrowLeft" ? "fv-prev" : "fv-next").focus();
    hideTip();
    stepImage(e.key === "ArrowLeft" ? -1 : 1);
});
/* ---------------- 打开 ---------------- */
/* 新建的文件：不管什么类型都直接进源码态，光标放好 */
export async function openEditor(fullRel, scope) {
    await openPreview(fullRel, undefined, scope);
    if (FV.path !== fullRel || FV.scope !== scope)
        return;
    await setMode("source");
    if (FV.path === fullRel && FV.srcLoaded)
        $("fv-editor").focus();
}
export async function openPreview(fullRel, ent, scope = S.fileScope) {
    scrollMDAnchor = undefined;
    FV.path = fullRel;
    FV.scope = scope;
    FV.name = fullRel.split("/").pop() || fullRel;
    FV.dirty = false;
    FV.srcLoaded = false;
    FV.url = "";
    FV.mtime = ent?.mtime || "";
    const ext = (FV.name.split(".").pop() || "").toLowerCase();
    FV.kind = HTML_EXT.includes(ext) ? "html" : MD_EXT.includes(ext) ? "md" : "plain";
    FV.mode = FV.kind === "plain" ? "source" : "preview";
    $("fv-name").textContent = FV.name;
    setMeta(ent);
    $("fv-state").textContent = "";
    resetGallery();
    $("fv-save").disabled = true;
    $("fv-notice").replaceChildren(withSpin(() => i18nText("加载中…")));
    fvShow("notice");
    syncChrome();
    $("dlg-file").showModal();
    hideTip(); // 文件名上的「预览 / 编辑」气泡在顶层，不收掉会盖在弹窗上
    // 从对话点进来时没有 ent，补一次 stat 把大小/权限填上
    const fillMeta = () => {
        if (ent)
            return;
        statFile().then((e) => { if (e && FV.path === fullRel) {
            setMeta(e);
            FV.mtime = e.mtime;
        } });
    };
    if (FV.kind === "html") {
        await mountFrame();
        startPoll();
        fillMeta();
        return;
    }
    if (FV.kind === "md") {
        // 源码本来就要拉：预览和编辑共用同一份文本。没有 ent 时先 stat 一次拿大小，
        // 顺手把元信息也补了，不用再发第二次列目录。
        let info = ent || null;
        if (!info) {
            info = await statFile();
            if (FV.path !== fullRel)
                return; // 期间又点开了别的文件
            if (info) {
                setMeta(info);
                FV.mtime = info.mtime;
            }
        }
        await loadSource(info?.size ?? 0);
        if (FV.path !== fullRel)
            return;
        if (FV.srcLoaded) {
            renderMD();
            $("fv-state").textContent = ""; // loadSource 留下的「可编辑」是源码态的说明
            startPoll();
        }
        else {
            // 太大 / 是二进制：loadSource 已经把原因写在提示区了，别再留一个点不开的「预览」
            FV.kind = "plain";
            FV.mode = "source";
        }
        syncChrome();
        return;
    }
    if (isImage(FV.name)) {
        await openGallery();
        return;
    }
    await loadSource(ent?.size ?? 0);
}
function setMeta(ent) {
    const rootName = FV.scope === "shared" ? "/shared" : "/workspace";
    const tail = ent ? ` · ${ent.mode || ""} · ${fmtSize(ent.size)}` : "";
    $("fv-meta").textContent = `${rootName}/${FV.path}${tail}`;
}
async function authFetch(url, signal) {
    const res = await fetch(url, { headers: { Authorization: "Bearer " + S.token }, signal });
    if (!res.ok)
        throw new Error(res.statusText);
    return res;
}
/* 本文件所在目录的列表，读不到当作空 */
async function listDir() {
    const dir = FV.path.split("/").slice(0, -1).join("/");
    try {
        return await api(`/sessions/${S.current.id}/files?path=${encodeURIComponent(dir)}${qs()}`);
    }
    catch (_) {
        return [];
    }
}
/* 目录列表里捞出本文件的条目：既用于补元信息，也用于轮询 mtime */
async function statFile() {
    const name = FV.path.split("/").pop();
    return (await listDir()).find((e) => e.name === name) || null;
}
/* ---------------- 源码态 ---------------- */
async function loadSource(size) {
    if (size > EDIT_MAX) {
        notice(i18nText("文件超过 {p0}，不支持在线编辑，请下载查看。", { p0: String(fmtSize(EDIT_MAX)) }));
        return;
    }
    try {
        const buf = new Uint8Array(await (await authFetch(fileAPI())).arrayBuffer());
        // 前 8KB 含 NUL 视为二进制
        for (let i = 0; i < Math.min(buf.length, 8192); i++) {
            if (buf[i] === 0) {
                notice(i18nText("二进制文件，无法预览，请下载查看。"));
                return;
            }
        }
        $("fv-editor").value = new TextDecoder("utf-8").decode(buf);
        sourceEditor.load(FV.name);
        FV.srcLoaded = true;
        syncChrome();
        fvShow("editor");
        setText($("fv-state"), "可编辑");
    }
    catch (e) {
        notice(i18nText("读取失败：") + e.message);
    }
}
/* ---------------- Markdown 渲染态 ---------------- */
/* 画的是编辑器里的当前文本（含未保存的改动），改一行切过来就能看到效果。
 * front matter 单独列成小标签，免得开头的 --- 被当成分隔线加几行碎文字。
 * 重画保留滚动位置：Agent 正在往长文档里追加时，自动刷新不该把人踢回开头。 */
function renderMD() {
    const wrap = $("fv-mdwrap");
    const top = wrap.scrollTop;
    const { meta, body } = splitFrontMatter($("fv-editor").value);
    const parts = [];
    if (meta.length)
        parts.push(frontMatterChips(meta));
    const rendered = markdownPreview(body, { image: resolveMDImg, file: resolveMDLink });
    parts.push(rendered.content);
    scrollMDAnchor = rendered.scrollTo;
    $("fv-md").replaceChildren(...parts);
    fvShow("md");
    wrap.scrollTop = top;
}
/* Local URLs stay inside the selected workspace/shared root. External resources
 * never receive the console credential. Raw HTML links use the same resolver. */
function mdTarget(raw) {
    if (!raw || /^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith("//") || /[\\\x00-\x1f\x7f]/.test(raw))
        return;
    const hash = raw.indexOf("#");
    let path, anchor;
    try {
        path = decodeURIComponent((hash < 0 ? raw : raw.slice(0, hash)).split("?")[0]);
        anchor = hash < 0 ? "" : decodeURIComponent(raw.slice(hash + 1));
    }
    catch {
        return;
    }
    if (/[\\\x00-\x1f\x7f]/.test(path))
        return;
    let scope = FV.scope, rel;
    if (path.startsWith("/workspace/")) {
        scope = "workspace";
        rel = joinFrom("", path.slice(11));
    }
    else if (path.startsWith("/shared/")) {
        scope = "shared";
        rel = joinFrom("", path.slice(8));
    }
    else if (path.startsWith("/"))
        return;
    else
        rel = joinFrom(FV.path, path);
    if (!rel)
        return;
    return { rel, scope, anchor };
}
function resolveMDImg(src) {
    const raw = src.trim();
    if (!raw || !S.current)
        return "";
    if (/^(https?:\/\/|data:image\/)/i.test(raw))
        return raw;
    const target = mdTarget(raw);
    if (!target)
        return "";
    const sq = target.scope === "shared" ? "&scope=shared" : "";
    return `/api/sessions/${S.current.id}/file?path=${encodeURIComponent(target.rel)}` +
        `&token=${encodeURIComponent(S.token)}${sq}`;
}
function resolveMDLink(raw) {
    const target = mdTarget(raw);
    if (!target)
        return;
    return () => void (async () => {
        if (FV.dirty && !await askConfirm(() => i18nText("有未保存的修改，确定关闭？")))
            return;
        await openPreview(target.rel, undefined, target.scope);
        if (FV.path === target.rel && FV.scope === target.scope && target.anchor)
            scrollMDAnchor?.(target.anchor);
    })();
}
/* 相对 base 文件所在目录解析 src，顺手把 . / .. 折掉；爬出根目录返回空串 */
function joinFrom(base, src) {
    const dir = base.split("/").slice(0, -1);
    const out = [];
    for (const seg of dir.concat(src.split(/[/\\]/))) {
        if (!seg || seg === ".")
            continue;
        if (seg === "..") {
            if (!out.length)
                return "";
            out.pop();
            continue;
        }
        out.push(seg);
    }
    return out.join("/");
}
/* 重新从磁盘拉一遍源码再画（「刷新」按钮和自动刷新都走这里） */
async function reloadMD(known) {
    const ent = known === undefined ? await statFile() : known;
    if (ent) {
        FV.mtime = ent.mtime;
        setMeta(ent);
    }
    await loadSource(ent?.size ?? 0);
    if (!FV.srcLoaded)
        return; // 读失败/被换成二进制：提示区已经说明原因
    FV.dirty = false;
    $("fv-save").disabled = true;
    if (FV.mode === "preview")
        renderMD();
}
/* ---------------- 预览态 ---------------- */
async function mountFrame() {
    try {
        const g = await api(`/sessions/${S.current.id}/preview?path=${encodeURIComponent(FV.path)}${qs()}`);
        FV.url = g.url;
        reloadFrame();
        fvShow("frame");
        $("fv-state").textContent = "";
    }
    catch (e) {
        notice(i18nText("预览失败：") + e.message);
    }
}
/* 通行证响应带 no-store，重新赋 src 就是一次真刷新；查询串不参与相对路径解析，
 * 所以 cache-buster 不会打乱页面里 ./xxx 的引用。 */
function reloadFrame() {
    if (!FV.url)
        return;
    $("fv-frame").src = FV.url + "?_=" + ++FV.reloadSeq;
}
function setViewport(vp) {
    const wrap = $("fv-framewrap");
    wrap.dataset.vp = vp;
    for (const b of $("fv-vps").querySelectorAll("[data-vp]")) {
        b.classList.toggle("active", b.dataset.vp === vp);
    }
}
/* Agent 写完文件 → mtime 变 → 自动重渲染。勾掉自动刷新就只提示不动画面，
 * 免得正在里面点着看的时候被踹回首屏；本地有未保存的改动时同样只提示，
 * 重新拉源码会把人正在写的内容冲掉。 */
function startPoll() {
    stopPoll();
    FV.poll = setInterval(async () => {
        if (FV.kind === "plain" || FV.mode !== "preview")
            return;
        const ent = await statFile();
        if (!ent || !ent.mtime || ent.mtime === FV.mtime)
            return;
        FV.mtime = ent.mtime;
        setMeta(ent);
        // md 自动刷新要重拉源码，本地有未保存改动时只提示不覆盖；iframe 重渲染不碰
        // 编辑器，照刷不误
        const keep = FV.kind === "md" && FV.dirty;
        if ($("fv-auto").checked && !keep) {
            if (FV.kind === "md")
                await reloadMD(ent);
            else
                reloadFrame();
            setTextRender($("fv-state"), () => i18nText("已更新 ") + fmtClock(Date.now()));
        }
        else {
            setTextRender($("fv-state"), () => keep
                ? i18nText("文件已在外部更新，保存会覆盖")
                : i18nText("文件已更新，点「刷新」查看"));
        }
    }, POLL_MS);
}
function stopPoll() {
    if (FV.poll)
        clearInterval(FV.poll);
    FV.poll = 0;
}
async function setMode(mode) {
    if (FV.kind === "plain" || FV.mode === mode)
        return;
    FV.mode = mode;
    syncChrome();
    if (mode === "preview") {
        if (FV.kind === "md") {
            renderMD();
            setTextRender($("fv-state"), () => FV.dirty ? i18nText("未保存") : "");
            return;
        }
        if (FV.url) {
            fvShow("frame");
            reloadFrame();
        }
        else
            await mountFrame();
        $("fv-state").textContent = "";
        return;
    }
    if (FV.srcLoaded) {
        fvShow("editor");
        setTextRender($("fv-state"), () => FV.dirty ? i18nText("未保存") : i18nText("可编辑"));
        return;
    }
    $("fv-notice").replaceChildren(withSpin(() => i18nText("加载中…")));
    fvShow("notice");
    const ent = await statFile();
    await loadSource(ent?.size ?? 0);
}
/* ---------------- 编辑 / 保存 ---------------- */
function markDirty() {
    FV.dirty = true;
    $("fv-save").disabled = false;
    setText($("fv-state"), "未保存");
}
$("fv-editor").addEventListener("input", markDirty);
/* Tab 键在编辑器里插入两个空格 */
$("fv-editor").addEventListener("keydown", (e) => {
    if (e.key === "Tab") {
        e.preventDefault();
        const t = e.target, s = t.selectionStart;
        t.setRangeText("  ", s, t.selectionEnd, "end");
        sourceEditor.update();
        markDirty();
    }
    if ((e.ctrlKey || e.metaKey) && e.key === "s") {
        e.preventDefault();
        saveFile();
    }
});
async function saveFile() {
    if (!FV.path || $("fv-save").disabled)
        return;
    $("fv-save").disabled = true;
    $("fv-state").replaceChildren(withSpin(() => i18nText("保存中…")));
    try {
        const res = await fetch(fileAPI(), {
            method: "PUT",
            headers: { Authorization: "Bearer " + S.token },
            body: $("fv-editor").value,
        });
        if (!res.ok) {
            let msg = res.statusText;
            try {
                msg = (await res.json()).error || msg;
            }
            catch (_) { }
            throw new Error(msg);
        }
        FV.dirty = false;
        setTextRender($("fv-state"), () => i18nText("已保存 ") + fmtClock(Date.now()));
        // 自己刚写的内容不该在下一次轮询里再被当成「外部改动」提示一遍
        const ent = await statFile();
        if (ent) {
            FV.mtime = ent.mtime;
            setMeta(ent);
        }
        loadFiles(); // 刷新大小/时间
    }
    catch (e) {
        $("fv-save").disabled = false;
        setTextRender($("fv-state"), () => i18nText("保存失败：") + e.message);
    }
}
/* ---------------- 头部动作 ---------------- */
$("fv-save").addEventListener("click", saveFile);
$("fv-mode-view").addEventListener("click", () => setMode("preview"));
$("fv-mode-src").addEventListener("click", () => setMode("source"));
$("fv-reload").addEventListener("click", async () => {
    if (FV.kind === "md") {
        // Markdown 刷新 = 重新拉源码，会盖掉编辑器里没保存的东西，先问一句
        if (FV.dirty) {
            const ok = await askConfirm(() => i18nText("重新载入会丢弃未保存的修改，确定继续？"), {
                get title() { return i18nText("重新载入"); }, get hint() { return i18nText("弹窗里改的内容会被磁盘上的版本覆盖。"); },
                get okLabel() { return i18nText("丢弃并重载"); }, icon: "refresh", danger: true,
            });
            if (!ok)
                return;
        }
        await reloadMD();
    }
    else {
        reloadFrame();
    }
    setTextRender($("fv-state"), () => i18nText("已刷新 ") + fmtClock(Date.now()));
});
$("fv-newtab").addEventListener("click", () => {
    if (FV.url)
        window.open(FV.url, "_blank", "noopener");
});
$("fv-full").addEventListener("click", () => {
    const full = $("dlg-file").classList.toggle("fv-max");
    actionButton($("fv-full"), () => full ? i18nText("还原") : i18nText("全屏"), full ? "collapse" : "expand", () => full ? i18nText("退出全屏，恢复预览窗口") : i18nText("全屏预览"));
});
$("fv-vps").addEventListener("click", (e) => {
    const b = e.target.closest("[data-vp]");
    if (b)
        setViewport(b.dataset.vp);
});
$("fv-download").addEventListener("click", () => {
    if (FV.path)
        startDownload(fileDownloadURL(FV.path, FV.scope));
});
/* ---------------- 关闭 ---------------- */
async function closePreview() {
    if (FV.dirty) {
        const ok = await askConfirm(() => i18nText("有未保存的修改，确定关闭？"), {
            get title() { return i18nText("放弃修改"); }, get hint() { return i18nText("关闭后未保存的内容会丢失。"); }, get okLabel() { return i18nText("放弃并关闭"); }, icon: "close", danger: true,
        });
        if (!ok)
            return;
    }
    stopPoll();
    FV.dirty = false;
    FV.url = "";
    resetGallery();
    $("fv-editor").value = "";
    sourceEditor.load("");
    $("fv-md").replaceChildren();
    scrollMDAnchor = undefined;
    $("fv-frame").src = "about:blank"; // 别让原型在后台继续跑
    $("dlg-file").classList.remove("fv-max");
    actionButton($("fv-full"), () => i18nText("全屏"), "expand", () => i18nText("全屏预览"));
    $("dlg-file").close();
}
$("fv-close").addEventListener("click", closePreview);
$("dlg-file").addEventListener("cancel", (e) => {
    // Esc
    e.preventDefault();
    closePreview();
});
/* ---------------- 对话里的 HTML 入口 ---------------- */
/* Agent 报出来的多是容器内绝对路径，映射回文件页的「范围 + 相对路径」。
 * 认不出来的（/etc/... 之类）返回 null，chip 就不做成可点。 */
function previewTarget(raw) {
    const p = String(raw || "").trim();
    if (!/\.html?$/i.test(p))
        return null;
    if (p.startsWith("/workspace/"))
        return { rel: p.slice("/workspace/".length), scope: "workspace" };
    if (p.startsWith("/shared/"))
        return { rel: p.slice("/shared/".length), scope: "shared" };
    if (!p.startsWith("/"))
        return { rel: p.replace(/^\.\//, ""), scope: "workspace" };
    return null;
}
/* 对话流是流式追加的，用事件委托而不是逐条挂监听 */
$("chat-log").addEventListener("click", (e) => {
    const el = e.target.closest("[data-html-preview]");
    if (!el || !S.current)
        return;
    const t = previewTarget(el.dataset.htmlPreview || "");
    if (t)
        openPreview(t.rel, undefined, t.scope);
});
