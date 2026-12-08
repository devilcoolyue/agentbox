/* file-selection：文件列表的选中状态，用法照资源管理器。
 * 点一行的空白处选中、双击打开，Ctrl / ⌘ 加选，Shift 连选；点名字仍是直接打开。
 * 选中按路径记，列表重画后还在，已经不在列表里的由 syncSelection 去掉。 */
"use strict";
import { $ } from "./util.js";
const items = new WeakMap();
const picked = new Set();
let anchor = ""; // Shift 连选的起点
let cursor = ""; // 方向键走到的位置
const list = $("files-list");
const rows = () => [...list.querySelectorAll(".file-row[data-path]")];
function paint() {
    for (const row of rows())
        row.classList.toggle("selected", picked.has(row.dataset.path));
}
export function selectPaths(paths) {
    picked.clear();
    for (const path of paths)
        picked.add(path);
    anchor = cursor = paths.at(-1) || "";
    paint();
}
export const clearSelection = () => selectPaths([]);
export const selectAll = () => selectPaths(rows().map((row) => row.dataset.path));
export const hasSelection = () => picked.size > 0;
export const isSelected = (path) => picked.has(path);
/** 选中的项，按列表顺序；文件夹和它里面的东西同时选中时只算文件夹 */
export function selectedItems() {
    return rows().map((row) => items.get(row)).filter(({ path }) => {
        if (!picked.has(path))
            return false;
        const parts = path.split("/");
        return !parts.some((_, i) => i > 0 && picked.has(parts.slice(0, i).join("/")));
    });
}
export function syncSelection() {
    const shown = new Set(rows().map((row) => row.dataset.path));
    for (const path of picked)
        if (!shown.has(path))
            picked.delete(path);
    paint();
}
function selectTo(path) {
    const all = rows().map((row) => row.dataset.path);
    const to = all.indexOf(path), from = all.indexOf(anchor);
    if (from < 0) {
        selectPaths([path]);
        return;
    }
    picked.clear();
    for (const p of all.slice(Math.min(from, to), Math.max(from, to) + 1))
        picked.add(p);
    cursor = path;
    paint();
}
/** 方向键：移动选中的行，extend 时从起点连选过去 */
export function moveSelection(delta, extend) {
    const all = rows();
    if (!all.length)
        return;
    const at = all.findIndex((row) => row.dataset.path === cursor);
    const row = all[at < 0 ? (delta > 0 ? 0 : all.length - 1) : Math.max(0, Math.min(all.length - 1, at + delta))];
    if (extend)
        selectTo(row.dataset.path);
    else
        selectPaths([row.dataset.path]);
    row.scrollIntoView({ block: "nearest" });
}
export function bindRow(row, item) {
    items.set(row, item);
    row.dataset.path = item.path;
    row.classList.toggle("selected", picked.has(item.path));
    const control = (e) => e.target.closest(".farrow, .factions");
    // 捕获阶段：按着 Ctrl / Shift 点名字是选择，不能触发打开
    row.addEventListener("click", (e) => {
        if (control(e))
            return;
        if (e.shiftKey)
            selectTo(item.path);
        else if (e.ctrlKey || e.metaKey) {
            if (!picked.delete(item.path))
                picked.add(item.path);
            anchor = cursor = item.path;
            paint();
        }
        else {
            selectPaths([item.path]);
            return;
        }
        e.stopPropagation();
    }, true);
    row.addEventListener("mousedown", (e) => { if (e.shiftKey && !control(e))
        e.preventDefault(); }); // 连选不要拖黑文字
    row.addEventListener("dblclick", (e) => {
        if (control(e) || e.target.closest(".flabel") || e.ctrlKey || e.metaKey || e.shiftKey)
            return;
        item.open();
    });
}
list.addEventListener("click", (e) => {
    if (!e.target.closest(".file-row[data-path]"))
        clearSelection();
});
