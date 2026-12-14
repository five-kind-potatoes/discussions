// 팀 규칙 그림 렌더러
// 사용: node render.mjs <규칙.md> <출력.png>
// - "## N. 제목" 아래 "- 항목"을 규칙 한 줄로, 들여쓴 "- 항목"은 작은 보충 설명으로 그림
// - "## 함께 할 일" 절의 항목은 오른쪽 체크리스트로 그림
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const here = path.dirname(fileURLToPath(import.meta.url));
const [, , input, output = "rules.png"] = process.argv;
const md = fs.readFileSync(input, "utf8");

const ICONS = [
  [/의사\s*결정|행동|고민/, "🧑‍🤝‍🧑"],
  [/목표|프로덕트/, "🏆"],
  [/피드백/, "💬"],
  [/경험|성장/, "⛰️"],
  [/분위기|다정/, "💗"],
  [/코어타임/, "📅"],
  [/스크럼/, "⏰"],
  [/deadline|마감|기한/i, "✅"],
  [/지각|페널티|벌금/, "💰"],
  [/리뷰|PR/, "🔍"],
  [/회의|미팅/, "🗣️"],
  [/커밋|브랜치|git/i, "🌿"],
  [/문서|기록/, "📝"],
];
const TODO_ICONS = [
  [/organization|조직/i, "✨"],
  [/프로젝트|코드/, "💻"],
  [/공모전|대회/, "🏆"],
  [/인스타|sns/i, "📸"],
];
const pick = (list, text, fallback) => (list.find(([re]) => re.test(text)) || [null, fallback])[1];

function parse(text) {
  const rules = [];
  const todos = [];
  let section = null;
  for (const raw of text.split(/\r?\n/)) {
    const h = raw.match(/^#{1,6}\s*(.+?)\s*$/);
    if (h) {
      section = /함께\s*할\s*일/.test(h[1]) ? "todo" : "rule";
      continue;
    }
    const b = raw.match(/^(\s*)[-*]\s+(?:\[[ xX]\]\s*)?(.+?)\s*$/);
    if (!b || !section) continue;
    const nested = b[1].replace(/\t/g, "  ").length >= 2;
    const item = b[2];
    if (section === "todo") {
      if (!nested) todos.push(item);
    } else if (nested && rules.length) {
      rules[rules.length - 1].subs.push(item);
    } else {
      rules.push({ text: item, subs: [] });
    }
  }
  return { rules, todos };
}

const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const inline = (s) =>
  esc(s.replace(/^\*\*(.+)\*\*$/, "$1")).replace(/\*\*(.+?)\*\*/g, '<span class="hl">$1</span>');
const dataUri = (f) => `data:image/png;base64,${fs.readFileSync(path.join(here, f)).toString("base64")}`;

const { rules, todos } = parse(md);
const COLORS = ["#ffe0e6", "#fff0d9", "#e8f5e1", "#efe4ff", "#ffe8ee", "#fff4dc", "#e3efff", "#eaf6e3", "#f1e6ff"];
const NUM = ["#ff8fa3", "#ffb35c", "#7cc46a", "#a98bff", "#ff7f9a", "#ffbf47", "#7aa7ff", "#6cc08c", "#b38bff"];

const ruleRows = rules
  .map(
    (r, i) => `
    <div class="row" style="background:${COLORS[i % COLORS.length]}">
      <div class="num" style="background:${NUM[i % NUM.length]}">${i + 1}</div>
      <div class="icon">${pick(ICONS, r.text, "⭐")}</div>
      <div class="txt">${inline(r.text)}${r.subs.map((s) => `<div class="sub">${inline(s)}</div>`).join("")}</div>
    </div>`,
  )
  .join("");

const todoCol = todos.length
  ? `<div class="card side">
      <div class="pill">함께 할 일</div>
      ${todos.map((t) => `<div class="todo"><span class="box"></span><span>${inline(t)}</span><span class="ti">${pick(TODO_ICONS, t, "⭐")}</span></div>`).join("")}
      <img class="potato" src="${dataUri("potato.png")}">
    </div>`
  : "";

const html = `<!doctype html><html><head><meta charset="utf-8">
<link href="https://fonts.googleapis.com/css2?family=Jua&display=swap" rel="stylesheet">
<style>
  * { box-sizing: border-box; margin: 0; }
  body { width: 880px; word-break: keep-all; font-family: "Jua", sans-serif; color: #3b2a20;
         background: linear-gradient(#f6f1ea 0, #eef6e4 60%, #dcedc8 100%); }
  .head, .foot { display: block; width: 880px; }
  .main { display: flex; gap: 18px; padding: 0 16px 10px; align-items: stretch; }
  .card { background: #fffaf5; border: 3px solid #4a3426; border-radius: 22px; padding: 18px 16px;
          box-shadow: 3px 4px 0 rgba(74,52,38,.18); }
  .rules { flex: 1; }
  .side { width: 290px; display: flex; flex-direction: column; align-items: stretch; }
  .pill { align-self: center; background: #e7d6ff; border-radius: 40px; padding: 10px 26px;
          font-size: 38px; margin: 4px 0 18px; }
  .row { display: flex; align-items: center; gap: 12px; border-radius: 16px; padding: 12px 14px; margin-bottom: 9px; }
  .num { flex: none; width: 40px; height: 40px; border-radius: 50%; color: #fff; font-size: 26px;
         display: flex; align-items: center; justify-content: center; border: 2px solid #4a3426; }
  .icon { flex: none; width: 60px; font-size: 40px; text-align: center; }
  .txt { border-left: 2px solid #c9b8a8; padding-left: 14px; font-size: 25px; line-height: 1.35; }
  .sub { font-size: 16px; color: #6b5547; margin-top: 2px; }
  .hl { background: linear-gradient(transparent 60%, #ffe066 60%); }
  .todo { display: flex; align-items: center; gap: 10px; font-size: 25px; padding: 14px 4px;
          border-bottom: 2px dashed #f3b8c4; }
  .box { flex: none; width: 26px; height: 26px; border: 3px solid #4a3426; border-radius: 6px; }
  .ti { margin-left: auto; font-size: 30px; }
  .potato { width: 100%; margin-top: auto; padding-top: 16px; }
</style></head><body>
  <img class="head" src="${dataUri("header.png")}">
  <div class="main">
    <div class="card rules">
      <div class="pill" style="display:table;margin:0 auto 16px;background:#e9dcff">📋 팀 규칙 Rule ✏️</div>
      ${ruleRows}
    </div>
    ${todoCol}
  </div>
  <img class="foot" src="${dataUri("footer.png")}">
</body></html>`;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 880, height: 800 }, deviceScaleFactor: 2 });
await page.setContent(html, { waitUntil: "networkidle" });
await page.evaluate(() => document.fonts.ready);
await page.screenshot({ path: output, fullPage: true });
await browser.close();
console.log(`rendered ${rules.length} rules, ${todos.length} todos -> ${output}`);
