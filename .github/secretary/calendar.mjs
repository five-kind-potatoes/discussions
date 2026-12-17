// 감자비서 6주 달력 그림 렌더러
// 사용: node calendar.mjs <events.json> <출력.png>
// - events.json: { today: "YYYY-MM-DD", events: [{ start, end, time, title, section, owner, status, note }] }
// - 이번 주 월요일부터 6주를 그림. 여러 날 일정은 날마다 칸에 나눠 그림
// - 구분(마감·발표·제출 등)마다 색이 다르고, 추정 일정은 점선 테두리와 "?" 표시
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const here = path.dirname(fileURLToPath(import.meta.url));
const [, , input, output = "calendar.png"] = process.argv;
const data = JSON.parse(fs.readFileSync(input, "utf8"));

const DAY = 86400000;
const WEEK = ["월", "화", "수", "목", "금", "토", "일"];
const toDate = (s) => new Date(`${String(s).slice(0, 10)}T00:00:00Z`);
const key = (d) => d.toISOString().slice(0, 10);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

// [정규식, 아이콘, 배경색, 글자색]
const KINDS = [
  [/참고|공휴일|휴일|휴무|쉬는/, "🏖", "#ffe1e1", "#b23a3a", "휴일"],
  [/부재|휴가|외출/, "🙋", "#efe6ff", "#6b46c1", "부재"],
  [/마감/, "⏰", "#ffd9c7", "#b4441a", "마감"],
  [/제출/, "📤", "#fff1b8", "#8a6100", "제출"],
  [/발표|리허설/, "🎤", "#d7ecff", "#1f5fa8", "발표"],
  [/평가|리뷰/, "📝", "#d9f5e4", "#1e7a47", "평가"],
  [/멘토/, "🤝", "#ffe3f1", "#a8336d", "멘토"],
  [/준비|점검/, "🧰", "#e6f0f3", "#3d6470", "준비"],
  [/개발|구현/, "💻", "#e3e8ff", "#3949ab", "개발"],
  [/회의|코어|스크럼/, "🗂", "#f1ecdf", "#6d5a2e", "회의"],
  [/공통|시작/, "🚀", "#fde9d4", "#9a4f12", "공통"],
];
function kindOf(e) {
  for (const t of [e.section || "", `${e.section || ""} ${e.title || ""}`]) {
    const k = KINDS.find(([re]) => re.test(t));
    if (k) return k;
  }
  return [null, "📌", "#f3efe9", "#5b4636", "기타"];
}

const today = toDate(data.today);
const dow = (today.getUTCDay() + 6) % 7; // 월=0
const first = new Date(today.getTime() - dow * DAY);
const days = Array.from({ length: 42 }, (_, i) => new Date(first.getTime() + i * DAY));
const last = days[days.length - 1];

const byDay = new Map(days.map((d) => [key(d), []]));
for (const e of data.events || []) {
  const s = toDate(e.start);
  const en = toDate(e.end || e.start);
  for (let d = new Date(Math.max(s, first)); d <= en && d <= last; d = new Date(d.getTime() + DAY)) {
    const list = byDay.get(key(d));
    if (list) list.push({ ...e, cont: d > s, multi: en > s });
  }
}
for (const list of byDay.values()) {
  list.sort((a, b) => (a.multi === b.multi ? 0 : a.multi ? -1 : 1) || String(a.time || "99").localeCompare(String(b.time || "99")));
}

const usedKinds = new Map();
const MAX = 4;
function chip(e) {
  const [, icon, bg, fg, label] = kindOf(e);
  usedKinds.set(label, [icon, bg, fg]);
  const guess = e.status === "추정";
  const live = e.status === "진행중";
  const time = e.time && !e.cont ? `<b>${esc(e.time)}</b> ` : "";
  const owner = e.owner && e.owner !== "-" ? `<span class="own">${esc(e.owner)}</span>` : "";
  return `<div class="chip${guess ? " guess" : ""}${live ? " live" : ""}${e.cont ? " cont" : ""}" style="--bg:${bg};--fg:${fg}">
    <span class="ic">${icon}</span><span class="t">${time}${e.cont ? "↳ " : ""}${esc(e.title)}${guess ? " <i>?</i>" : ""}</span>${owner}</div>`;
}

let monthShown = -1;
const cells = days
  .map((d) => {
    const list = byDay.get(key(d));
    const isToday = key(d) === key(today);
    const past = d < today;
    const w = (d.getUTCDay() + 6) % 7;
    const m = d.getUTCMonth();
    const label = m !== monthShown || d.getUTCDate() === 1 ? `${m + 1}/${d.getUTCDate()}` : `${d.getUTCDate()}`;
    monthShown = m;
    const holiday = list.some((e) => kindOf(e)[4] === "휴일");
    const more = list.length > MAX ? `<div class="more">+${list.length - MAX}개 더</div>` : "";
    return `<div class="cell${isToday ? " today" : ""}${past ? " past" : ""}${w >= 5 || holiday ? " weekend" : ""}${w === 6 || holiday ? " sun" : ""}">
      <div class="dn">${label}${isToday ? '<span class="tb">오늘</span>' : ""}</div>
      ${list.slice(0, MAX).map(chip).join("")}${more}</div>`;
  })
  .join("");

const fmt = (d) => `${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
const legend = [...usedKinds.entries()]
  .map(([label, [icon, bg, fg]]) => `<span class="lg" style="--bg:${bg};--fg:${fg}">${icon} ${label}</span>`)
  .join("");
const potato = fs.readFileSync(path.join(here, "potato.png")).toString("base64");
const stamp = new Date(Date.now() + 9 * 3600e3).toISOString().replace("T", " ").slice(0, 16);

const html = `<!doctype html><html><head><meta charset="utf-8">
<link href="https://fonts.googleapis.com/css2?family=Jua&family=Gowun+Dodum&display=swap" rel="stylesheet">
<style>
  * { box-sizing: border-box; }
  body { margin: 0; width: 1480px; padding: 28px 30px 24px; background: #fff7f0; color: #3b2a20;
         font-family: "Gowun Dodum", "Noto Sans KR", sans-serif; word-break: keep-all; }
  header { display: flex; align-items: center; gap: 18px; margin-bottom: 18px; }
  header img { width: 92px; height: 92px; border-radius: 50%; border: 4px solid #f4b9a0; background: #ffe6d6; }
  h1 { font-family: "Jua", sans-serif; font-size: 42px; margin: 0; color: #5a3b2a; }
  .sub { font-size: 19px; color: #8a6a58; margin-top: 4px; }
  .grid { display: grid; grid-template-columns: repeat(7, 1fr); gap: 6px; }
  .wh { font-family: "Jua", sans-serif; text-align: center; font-size: 22px; padding: 6px 0; color: #6b5547; }
  .wh.sat { color: #2f6bb3; } .wh.sun { color: #c0392b; }
  .cell { background: #fff; border-radius: 12px; min-height: 150px; padding: 7px 7px 8px;
          box-shadow: 0 1px 0 #ead9cc; border: 2px solid transparent; }
  .cell.weekend { background: #fffaf6; }
  .cell.past { opacity: .45; }
  .cell.today { border-color: #ff8a5c; box-shadow: 0 0 0 4px #ffd8c6; }
  .dn { font-family: "Jua", sans-serif; font-size: 20px; color: #6b5547; margin-bottom: 4px; display: flex; align-items: center; gap: 6px; }
  .cell.sun .dn { color: #c0392b; }
  .tb { font-size: 14px; background: #ff8a5c; color: #fff; border-radius: 999px; padding: 1px 8px; }
  .chip { display: flex; align-items: flex-start; gap: 4px; background: var(--bg); color: var(--fg);
          border: 2px solid var(--bg); border-radius: 8px; padding: 3px 6px; margin-top: 4px;
          font-size: 14.5px; line-height: 1.25; }
  .chip.guess { background: #fff; border-style: dashed; border-color: var(--fg); }
  .chip.live { box-shadow: inset 4px 0 0 #3b82f6; }
  .chip.cont { opacity: .8; }
  .chip .ic { flex: none; }
  .chip .t { flex: 1; overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
  .chip i { font-style: normal; font-weight: bold; }
  .own { flex: none; font-size: 12px; background: rgba(255,255,255,.75); border-radius: 6px; padding: 0 5px; margin-left: 2px; color: #5b4636; }
  .more { font-size: 13px; color: #8a6a58; margin-top: 4px; text-align: right; }
  footer { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-top: 16px; font-size: 16px; color: #8a6a58; }
  .lg { background: var(--bg); color: var(--fg); border-radius: 999px; padding: 3px 12px; }
  .lg.guess { background: #fff; border: 2px dashed #8a6a58; color: #5b4636; }
  .lg.live { background: #fff; box-shadow: inset 4px 0 0 #3b82f6; color: #5b4636; border: 1px solid #ddd; }
  .stamp { margin-left: auto; }
</style></head><body>
<header>
  <img src="data:image/png;base64,${potato}">
  <div><h1>감자비서 팀 캘린더</h1>
  <div class="sub">${fmt(first)} ~ ${fmt(last)} · 6주 일정 · 오늘은 ${fmt(today)}(${WEEK[dow]})</div></div>
</header>
<div class="grid">
  ${WEEK.map((w, i) => `<div class="wh${i === 5 ? " sat" : ""}${i === 6 ? " sun" : ""}">${w}</div>`).join("")}
  ${cells}
</div>
<footer>${legend}<span class="lg guess">? 추정</span><span class="lg live">진행 중</span>
  <span class="stamp">${stamp} KST 갱신 · 감자비서 🥔</span></footer>
</body></html>`;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1480, height: 900 }, deviceScaleFactor: 1.5 });
await page.setContent(html, { waitUntil: "networkidle" });
await page.evaluate(() => document.fonts.ready);
await page.screenshot({ path: output, fullPage: true });
await browser.close();
