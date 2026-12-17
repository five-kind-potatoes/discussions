// 🥔📅 감자비서 일정관리 스크립트
// - 원본: 디스커션 #1(팀원 일정 공유) 본문 + 최상위 댓글
// - 날짜가 들어간 "- 항목" 줄을 일정으로 인식함 (예: "- 12/25(금) ~ 12/27(일)", "- [ ] 1/1(금): Ron, Lee")
// - "- [x]"로 체크한 줄은 끝난 일정으로 보고 뺌
// - 본문의 "## 제목"이 일정 구분이 됨 (예: 팀 전체 휴일, 개인 부재 일정)
// - 감자비서 댓글 1개(마커)를 계속 고쳐 씀. 매일 아침 실행 때 오늘 일정이 있으면 그 댓글에 답글로 알림
// - Claude를 쓰지 않아 비용이 들지 않음

const MARKER = "<!-- potato-secretary -->";
const DAILY_MARKER = "<!-- potato-secretary-daily -->";
const DAY_MS = 24 * 3600 * 1000;
const WEEK = ["일", "월", "화", "수", "목", "금", "토"];
const HORIZON_DAYS = Number(process.env.SECRETARY_HORIZON_DAYS || 30);

// 2026-12-25, 2026.12.25, 12/25, 12.25, 12월 25일
const DATE_SRC =
  String.raw`(?:(\d{4})[-./]\s*)?(\d{1,2})\s*(?:[/.]|월\s*)\s*(\d{1,2})\s*일?(?:\s*\(\s*[월화수목금토일]\s*\))?`;
const RANGE_RE = new RegExp(`${DATE_SRC}\\s*(?:~|-|–|부터)\\s*(?:${DATE_SRC})`);
const SINGLE_RE = new RegExp(DATE_SRC);
const TIME_RE = /(오후|저녁|밤|오전|아침|새벽)?\s*(?:(\d{1,2}):(\d{2})|(\d{1,2})\s*시(?:\s*(\d{1,2})\s*분|\s*반)?)/;
const ITEM_RE = /^\s*[-*+]\s+(?:\[( |x|X)\]\s*)?(.+)$/;

// KST 기준 "오늘" (UTC 자정 Date로 표현)
function kstToday(now = new Date()) {
  const k = new Date(now.getTime() + 9 * 3600 * 1000);
  return new Date(Date.UTC(k.getUTCFullYear(), k.getUTCMonth(), k.getUTCDate()));
}

// 연도가 없으면 오늘 기준 -6개월~+6개월 안에 드는 해로 정함
function makeDate(y, m, d, today) {
  const mm = Number(m);
  const dd = Number(d);
  if (!(mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31)) return null;
  if (y) return new Date(Date.UTC(Number(y), mm - 1, dd));
  const base = today.getUTCFullYear();
  let best = null;
  for (const yy of [base - 1, base, base + 1]) {
    const c = new Date(Date.UTC(yy, mm - 1, dd));
    if (!best || Math.abs(c - today) < Math.abs(best - today)) best = c;
  }
  return best;
}

function parseLine(text, today) {
  let start;
  let end;
  let rest;
  const r = text.match(RANGE_RE);
  if (r) {
    start = makeDate(r[1], r[2], r[3], today);
    end = makeDate(r[4] || r[1], r[5], r[6], start || today);
    if (end && start && end < start) end = makeDate(String(start.getUTCFullYear() + 1), r[5], r[6], today);
    rest = text.replace(r[0], " ");
  } else {
    const s = text.match(SINGLE_RE);
    if (!s) return null;
    start = makeDate(s[1], s[2], s[3], today);
    end = start;
    rest = text.replace(s[0], " ");
  }
  if (!start) return null;
  let time = "";
  const t = rest.match(TIME_RE);
  if (t) {
    let hh = Number(t[2] ?? t[4]);
    const mi = t[5] != null ? Number(t[5]) : /반$/.test(t[0]) ? 30 : Number(t[3] ?? 0);
    if (/오후|저녁|밤/.test(t[1] || "") && hh < 12) hh += 12;
    if (hh < 24 && mi < 60) {
      time = `${String(hh).padStart(2, "0")}:${String(mi).padStart(2, "0")}`;
      rest = rest.replace(t[0], " ");
    }
  }
  const title = rest
    .replace(/^[\s:：,\-–~]+/, "")
    .replace(/\s+/g, " ")
    .replace(/[\s:：,]+$/, "")
    .trim();
  return { start, end, time, title };
}

// 마크다운 텍스트에서 일정·반복 일정 추출
function parseText(body, { source = "", today, defaultSection = "일정" } = {}) {
  const events = [];
  const recurring = [];
  let section = defaultSection;
  for (const raw of String(body || "").split(/\r?\n/)) {
    const h = raw.match(/^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/);
    if (h) {
      section = h[1].replace(/[*_`]/g, "").trim();
      continue;
    }
    const it = raw.match(ITEM_RE);
    const line = (it ? it[2] : raw).replace(/[*_`]/g, "").trim();
    if (!line) continue;
    const done = !!(it && it[1] && it[1].toLowerCase() === "x");
    const ev = parseLine(line, today);
    if (ev) {
      if (!done) events.push({ ...ev, title: ev.title || section, section, source });
    } else if (it && /매\s*(?:주|일|월)|매주|격주|평일|주말/.test(line)) {
      recurring.push({ text: line, section, source });
    }
  }
  return { events, recurring };
}

function fmtDate(d) {
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()}(${WEEK[d.getUTCDay()]})`;
}

function fmtRange(e) {
  return e.end - e.start > 0 ? `${fmtDate(e.start)} ~ ${fmtDate(e.end)}` : fmtDate(e.start);
}

function dday(e, today) {
  if (e.start <= today && today <= e.end) return e.end > e.start ? "진행 중" : "D-DAY";
  const n = Math.round((e.start - today) / DAY_MS);
  return n === 0 ? "D-DAY" : `D-${n}`;
}

function sectionIcon(section, title = "") {
  const text = `${section} ${title}`;
  if (/휴일|휴무|쉬는/.test(text)) return "🏖";
  if (/부재|휴가|외출/.test(text)) return "🙋";
  if (/마감|제출|발표/.test(text)) return "⏰";
  if (/회의|코어|스크럼/.test(text)) return "🗂";
  return "📌";
}

// 오늘 이후(진행 중 포함) 일정만 남기고 날짜순 정렬
function upcoming(events, today, horizon = HORIZON_DAYS) {
  const limit = new Date(today.getTime() + horizon * DAY_MS);
  return events
    .filter((e) => e.end >= today && e.start <= limit)
    .sort((a, b) => a.start - b.start || a.time.localeCompare(b.time) || a.title.localeCompare(b.title, "ko"));
}

function row(e, today) {
  const when = e.time ? `${fmtRange(e)} ${e.time}` : fmtRange(e);
  return `| ${when} | ${dday(e, today)} | ${sectionIcon(e.section, e.title)} ${e.section} | ${e.title.replace(/\|/g, "\\|")} |`;
}

function render({ events, recurring }, now = new Date()) {
  const today = kstToday(now);
  const list = upcoming(events, today);
  const tomorrow = new Date(today.getTime() + DAY_MS);
  const soon = list.filter((e) => e.start <= tomorrow);
  const later = list.filter((e) => e.start > tomorrow);
  const kst = new Date(now.getTime() + 9 * 3600 * 1000).toISOString().replace("T", " ").slice(0, 16);
  const head = "| 날짜 | D-day | 구분 | 내용 |\n| --- | :---: | --- | --- |";
  const lines = [
    MARKER,
    "### 🥔📅 감자비서 일정 브리핑",
    "",
    `> 오늘은 **${fmtDate(today)}**이에요. 앞으로 ${HORIZON_DAYS}일 안의 일정 ${list.length}개를 정리했어요.`,
    "",
    "#### 🔔 오늘·내일",
    soon.length ? `${head}\n${soon.map((e) => row(e, today)).join("\n")}` : "오늘·내일은 잡힌 일정이 없어요. 집중하기 좋은 날이에요! 💪",
    "",
    "#### 🗓 다가오는 일정",
    later.length ? `${head}\n${later.map((e) => row(e, today)).join("\n")}` : "아직 없어요.",
  ];
  if (recurring.length) {
    lines.push("", "#### 🔁 반복 일정", ...recurring.map((r) => `- ${sectionIcon(r.section, r.text)} ${r.text} <sub>(${r.section})</sub>`));
  }
  lines.push(
    "",
    "<details><summary>📝 일정 등록 방법</summary>",
    "",
    "- 이 글 본문이나 댓글에 `- 날짜 내용` 형식으로 한 줄씩 적으면 돼요",
    "- 예: `- 12/20(일) 14:00 코어타임 회의`, `- 12/25 ~ 12/27 팀 휴일`, `- [ ] 1/2(토): Lee 부재`",
    "- 끝난 일정은 `- [x]`로 체크하거나 지우면 목록에서 빠져요",
    "- 본문의 `## 제목`이 구분(휴일·부재·회의·마감 등)이 돼요",
    "",
    "</details>",
    "",
    `<sub>${kst} KST 기준. 감자비서가 이 댓글을 계속 고쳐 써요. 매일 아침 8시 반에 D-day를 새로 계산하고, 오늘 일정이 있으면 답글로 알려 드려요.</sub>`,
  );
  return lines.join("\n");
}

function renderDaily({ events }, now = new Date()) {
  const today = kstToday(now);
  const todays = upcoming(events, today, 0);
  if (!todays.length) return null;
  const items = todays.map((e) => `- ${sectionIcon(e.section, e.title)} ${e.time ? `**${e.time}** ` : ""}${e.title} <sub>(${e.section}${e.end > e.start ? `, ${fmtRange(e)}` : ""})</sub>`);
  return [
    DAILY_MARKER,
    `☀️ 좋은 아침이에요! 감자비서가 **${fmtDate(today)}** 오늘 일정을 알려 드려요.`,
    "",
    ...items,
    "",
    "오늘도 화이팅이에요 🥔✨",
  ].join("\n");
}

function collect(discussion, comments, today) {
  const all = { events: [], recurring: [] };
  const add = (r) => {
    all.events.push(...r.events);
    all.recurring.push(...r.recurring);
  };
  add(parseText(discussion.body, { source: "본문", today }));
  for (const c of comments) {
    if (c.replyTo || c.isMinimized) continue;
    const body = String(c.body || "");
    if (body.includes(MARKER) || body.includes(DAILY_MARKER)) continue;
    if (!c.author || c.author.login.endsWith("[bot]")) continue;
    add(parseText(body, { source: c.author.login, today, defaultSection: `${c.author.login} 등록` }));
  }
  return all;
}

async function run({ github, context, core }) {
  const number = Number(process.env.SECRETARY_DISCUSSION || 1);
  const daily = process.env.SECRETARY_DAILY === "true";
  const { owner, repo } = context.repo;
  const query = `query($owner:String!,$repo:String!,$number:Int!,$after:String){
    repository(owner:$owner,name:$repo){
      discussion(number:$number){
        id body
        comments(first:100, after:$after){
          pageInfo{hasNextPage endCursor}
          nodes{ id body isMinimized author{login} replyTo{id} }
        }
      }
    }
  }`;
  let after = null;
  let discussion = null;
  const comments = [];
  do {
    const res = await github.graphql(query, { owner, repo, number, after });
    discussion = res.repository.discussion;
    comments.push(...discussion.comments.nodes);
    after = discussion.comments.pageInfo.hasNextPage ? discussion.comments.pageInfo.endCursor : null;
  } while (after);

  const now = new Date();
  const data = collect(discussion, comments, kstToday(now));
  const body = render(data, now);
  core.info(body);

  const addComment = (b, replyToId) =>
    github.graphql(
      `mutation($id:ID!,$body:String!,$reply:ID){
        addDiscussionComment(input:{discussionId:$id, body:$body, replyToId:$reply}){ comment{ id url } }
      }`,
      { id: discussion.id, body: b, reply: replyToId || null },
    );

  let existing = comments.filter((c) => !c.replyTo && String(c.body || "").includes(MARKER)).pop();
  let statusId = existing && existing.id;
  if (!existing) {
    statusId = (await addComment(body)).addDiscussionComment.comment.id;
  } else {
    try {
      await github.graphql(
        `mutation($id:ID!,$body:String!){
          updateDiscussionComment(input:{commentId:$id, body:$body}){ comment{ url } }
        }`,
        { id: existing.id, body },
      );
    } catch (e) {
      // 다른 계정이 쓴 브리핑 댓글은 고칠 수 없으니 새로 만듦
      core.warning(`기존 브리핑 댓글 수정 실패, 새로 작성함: ${e.message}`);
      statusId = (await addComment(body)).addDiscussionComment.comment.id;
    }
  }

  if (daily) {
    const msg = renderDaily(data, now);
    if (msg) {
      core.info(msg);
      await addComment(msg, statusId);
    } else {
      core.info("오늘 일정이 없어 아침 알림은 건너뜀");
    }
  }
}

module.exports = { run, parseText, parseLine, render, renderDaily, collect, kstToday, upcoming };
