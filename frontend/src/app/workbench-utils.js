import { platformOf } from '../features/platforms/content-platforms.js';

const PROFILE_URL = "https://www.xiaohongshu.com/user/profile/";
const EXPLORE_URL = "https://www.xiaohongshu.com/explore/";
function callDesktop(method, accountId, ...args) {
  const desktop = globalThis.collectorDesktop;
  if (typeof desktop?.[method] !== "function") throw new Error(`桌面端暂不支持 ${method}`);
  // The multi-account preload exposes `accounts`; keep the legacy signature usable
  // for older desktop shells and local visual checks.
  return desktop.accounts ? desktop[method](accountId, ...args) : desktop[method](...args);
}

function resolveEventAccountId(payload, fallbackId, accountCount) {
  const explicit = payload?.accountId || payload?.account?.id;
  if (explicit) return explicit;
  return accountCount <= 1 ? fallbackId : "";
}

function noteIdFromUrl(rawUrl) {
  try {
    const match = new URL(rawUrl).pathname.match(/\/(?:explore|discovery\/item)\/([a-f\d]{24})/i);
    return match?.[1] || "";
  } catch {
    return "";
  }
}

function asQueueTask(note) {
  return {
    id: note.id || noteIdFromUrl(note.link),
    title: note.title || "未命名笔记",
    author: note.author || "",
    link: note.link,
    platform: platformOf(note),
    selected: true,
    status: "待执行",
    likeStatus: "待执行",
    commentStatus: "待执行",
    collectStatus: "待执行",
    sentComment: "",
    elapsedSeconds: 0,
  };
}

function mergeQueue(previous, notes) {
  const incoming = notes.filter((note) => note?.link).map(asQueueTask);
  const merged = new Map(previous.map((task) => [task.id || task.link, task]));
  for (const task of incoming) {
    const key = task.id || task.link;
    const existing = merged.get(key);
    merged.set(key, existing ? { ...existing, title: task.title, author: task.author, link: task.link, selected: true } : task);
  }
  return Array.from(merged.values());
}

const csvEscape = (value) => `"${String(value ?? "").replaceAll('"', '""')}"`;

function downloadCsv(name, rows, columns) {
  const body = [columns.map((column) => csvEscape(column.label)).join(",")]
    .concat(rows.map((row) => columns.map((column) => csvEscape(row[column.key])).join(",")))
    .join("\n");
  const url = URL.createObjectURL(new Blob(["\ufeff", body], { type: "text/csv;charset=utf-8" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  URL.revokeObjectURL(url);
}

function parseCsv(text) {
  const lines = text.replace(/^\ufeff/, "").split(/\r?\n/).filter(Boolean);
  if (lines.length < 2) return [];
  const parseLine = (line) => {
    const cells = [];
    let value = "";
    let quoted = false;
    for (let index = 0; index < line.length; index += 1) {
      const char = line[index];
      if (char === '"' && quoted && line[index + 1] === '"') { value += '"'; index += 1; }
      else if (char === '"') quoted = !quoted;
      else if (char === "," && !quoted) { cells.push(value); value = ""; }
      else value += char;
    }
    cells.push(value);
    return cells;
  };
  const headers = parseLine(lines[0]);
  return lines.slice(1).map((line) => Object.fromEntries(headers.map((header, index) => [header, parseLine(line)[index] ?? ""])));
}

export { PROFILE_URL, EXPLORE_URL, callDesktop, resolveEventAccountId, noteIdFromUrl, asQueueTask, mergeQueue, downloadCsv, parseCsv };
