/* file-sort：文件列表的排序方式，列表和图片翻看共用。文件夹始终排在文件前面。
 * 只记在当前浏览器，不进服务端。 */
"use strict";

import type { FileEntry } from "./types.js";

export type SortKey = "name" | "mtime" | "size";
export interface FileSort { key: SortKey; desc: boolean; }

const STORE = "agentbox.files-sort";
// 与资源管理器一致：数字按大小比（图2 在 图10 前），中文按拼音，不分大小写
const names = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" });

let current: FileSort = load();

function load(): FileSort {
  try {
    const [key, dir] = (localStorage.getItem(STORE) || "").split(":");
    if (key === "name" || key === "mtime" || key === "size") return { key, desc: dir === "desc" };
  } catch (_) { /* 隐私模式 */ }
  return { key: "name", desc: false };
}

export const fileSort = (): FileSort => current;

/** 再选一次同一项就反过来；时间和大小先排最新、最大的 */
export function toggleSort(key: SortKey) {
  current = { key, desc: current.key === key ? !current.desc : key !== "name" };
  // 隐私模式下可能不可写：本次仍生效，只是记不住
  try { localStorage.setItem(STORE, `${key}:${current.desc ? "desc" : "asc"}`); } catch (_) {}
}

function byName(a: FileEntry, b: FileEntry) {
  return names.compare(a.name, b.name) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
}

export function sortEntries(entries: FileEntry[]): FileEntry[] {
  const { key, desc } = current, sign = desc ? -1 : 1;
  return [...entries].sort((a, b) => {
    if (a.is_dir !== b.is_dir) return a.is_dir ? -1 : 1;
    if (key === "name") return sign * byName(a, b);
    // 文件夹没有有意义的大小，按大小排时仍按名称
    const diff = key === "mtime" ? Date.parse(a.mtime) - Date.parse(b.mtime) : a.is_dir ? 0 : a.size - b.size;
    return sign * diff || byName(a, b);
  });
}
