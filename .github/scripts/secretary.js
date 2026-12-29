// 🥔📅 감자비서 일정관리 스크립트
// - 원본: 디스커션 #1(팀원 일정 공유) 본문 + 최상위 댓글
// - 날짜가 들어간 "- 항목" 줄을 일정으로 인식함 (예: "- 12/25(금) ~ 12/27(일)", "- [ ] 1/1(금): Ron, Lee")
// - "- [x]"로 체크한 줄은 끝난 일정으로 보고 뺌
// - 본문의 "## 제목"이 일정 구분이 됨 (예: 팀 전체 휴일, 개인 부재 일정)
// - 감자비서 댓글 1개(마커)를 계속 고쳐 씀. 매일 아침 실행 때 오늘 일정이 있으면 그 댓글에 답글로 알림
// - Claude를 쓰지 않아 비용이 들지 않음

const MARKER = "<!-- potato-secretary -->";
const DAILY_MARKER = "<!-- potato-secretary-daily -->";
const FOUND_MARKER = "<!-- potato-secretary-found -->";
// 일정을 찾지 않는 디스커션: #1은 따로 읽고, #4(지각비)는 뺌
const SKIP_SCAN = (process.env.SECRETARY_SKIP_SCAN || "1,4").split(/\s*,\s*/).map(Number);
const DAY_MS = 24 * 3600 * 1000;
const WEEK = ["일", "월", "화", "수", "목", "금", "토"];
const HORIZON_DAYS = Number(process.env.SECRETARY_HORIZON_DAYS || 45);

// 2026-12-25, 2026.12.25, 12/25, 12.25, 12월 25일
const DATE_SRC =
  String.raw`(?:(\d{4})[-./]\s*)?(\d{1,2})\s*(?:[-/.]|월\s*)\s*(\d{1,2})\s*일?(?:\s*\(\s*[월화수목금토일]\s*\))?`;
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
  // 꼬리표: "// 비고", "[구분]", "@담당", "(추정)·(확정)·(진행중)"
  let note = "";
  const ni = rest.indexOf("//");
  if (ni >= 0) {
    note = rest.slice(ni + 2).trim();
    rest = rest.slice(0, ni);
  }
  let kind = "";
  rest = rest.replace(/\[([^\]]{1,10})\]/, (_, k) => ((kind = k.trim()), " "));
  let owner = "";
  rest = rest.replace(/(?:^|\s)@(\S+)/, (_, o) => ((owner = o.trim()), " "));
  let status = "";
  rest = rest.replace(/\(\s*(추정|확정|진행\s*중|미정)\s*\)/, (_, st) => ((status = st.replace(/\s/g, "")), " "));
  let time = "";
  // 시간은 날짜 바로 뒤에 올 때만 인식함 (내용 속 "13~18시" 같은 말은 그대로 둠)
  const t = rest.match(new RegExp(`^[\\s:：,]*${TIME_RE.source}`));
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
    .replace(/[\s:：,\-–—~·|]+$/, "")
    .trim();
  return { start, end, time, title, kind, owner, status, note };
}

// 꼬리표 없이 적은 줄에서 담당·확정 여부를 알아서 붙임
// - 담당: "팀장", 팀원 이름(SECRETARY_MEMBERS), "다 같이/전원/팀" → 팀
// - 추정: "쯤", "아마", "미정", "?", "추정", "예정인 듯", "들림"
const MEMBERS = (process.env.SECRETARY_MEMBERS || "Lee,Brian,Hailey,Jay,Ron").split(/\s*,\s*/).filter(Boolean);
function autoTag(ev) {
  const text = `${ev.title} ${ev.note || ""}`;
  if (!ev.owner) {
    const names = MEMBERS.filter((m) => new RegExp(`(^|[^A-Za-z])${m}([^A-Za-z]|$)`, "i").test(text));
    if (/팀장/.test(text)) ev.owner = "팀장";
    else if (names.length) ev.owner = names.join(", ");
    else if (/다\s*같이|전원|모두|팀\s*전체/.test(text)) ev.owner = "팀";
  }
  if (!ev.status) {
    if (/쯤|아마|미정|\?|추정|인\s*듯|들림|예상/.test(text)) ev.status = "추정";
    else if (/진행\s*중/.test(text)) ev.status = "진행중";
  }
  return ev;
}

// 마크다운 텍스트에서 일정·반복 일정 추출
function parseText(body, { source = "", today, defaultSection = "일정", itemsOnly = false } = {}) {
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
    if (itemsOnly && !it) continue; // 다른 디스커션은 "- " 목록 줄만 일정으로 봄 (본문 속 날짜 언급은 무시)
    const line = (it ? it[2] : raw).replace(/[*_`]/g, "").trim();
    if (!line) continue;
    // 다른 디스커션은 날짜로 시작하는 줄만 봄 ("- 12/20 회의"는 O, "- 발표 장소: 12/20 …"처럼 설명 속 날짜는 X)
    if (itemsOnly && !new RegExp(`^${DATE_SRC}`).test(line)) continue;
    const done = !!(it && it[1] && it[1].toLowerCase() === "x");
    const ev = parseLine(line, today);
    if (ev) {
      if (!done) events.push(autoTag({ ...ev, title: ev.title || section, section: ev.kind || (itemsOnly ? "일정" : section), source }));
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

// 구분은 5개로 묶음: 휴일·마감·멘토·발표·공통 (나머지는 모두 공통)
const CATEGORIES = [
  [/참고|공휴일|휴일|휴무|쉬는|쉼|부재|휴가|외출|연차|불참|결석|빠짐|병원|여행/, "휴일", "🏖"],
  [/마감|제출|업로드|발송|기한|데드라인|deadline/i, "마감", "⏰"],
  [/멘토|멘토링|코치|커피챗/, "멘토", "🤝"],
  [/발표|리허설|평가|리뷰|시연|데모|demo/i, "발표", "🎤"],
];
function category(section, title = "") {
  // 구분이 따로 없을 때(댓글 등록·프로젝트 기본값)만 제목으로 추측함
  const generic = /등록$|^일정$|^프로젝트$|^$/.test(section || "");
  for (const t of generic ? [section, title] : [section]) {
    const c = CATEGORIES.find(([re]) => re.test(t));
    if (c) return { name: c[1], icon: c[2] };
  }
  return { name: "공통", icon: "🚀" };
}
function sectionIcon(section, title = "") {
  return category(section, title).icon;
}

// 오늘 이후(진행 중 포함) 일정만 남기고 날짜순 정렬
function upcoming(events, today, horizon = HORIZON_DAYS) {
  const limit = new Date(today.getTime() + horizon * DAY_MS);
  return events
    .filter((e) => e.end >= today && e.start <= limit)
    .sort((a, b) => a.start - b.start || a.time.localeCompare(b.time) || a.title.localeCompare(b.title, "ko"));
}

const esc = (t) => String(t).replace(/\|/g, "\\|");

function badge(e) {
  if (e.status === "추정") return " 🟠<sub>추정</sub>";
  if (e.status === "진행중") return " 🔵<sub>진행 중</sub>";
  if (e.status === "미정") return " ⚪<sub>미정</sub>";
  return "";
}

function row(e, today) {
  const when = e.time ? `${fmtRange(e)} ${e.time}` : fmtRange(e);
  const what = `${esc(e.title)}${badge(e)}${e.note ? `<br><sub>💬 ${esc(e.note)}</sub>` : ""}`;
  return `| ${when} | ${dday(e, today)} | ${sectionIcon(e.section, e.title)} ${category(e.section, e.title).name} | ${what} | ${esc(e.owner || "-")} |`;
}

function render({ events, recurring }, now = new Date(), calendarUrl = "") {
  const today = kstToday(now);
  const list = upcoming(events, today);
  const tomorrow = new Date(today.getTime() + DAY_MS);
  const soon = list.filter((e) => e.start <= tomorrow);
  const later = list.filter((e) => e.start > tomorrow);
  const kst = new Date(now.getTime() + 9 * 3600 * 1000).toISOString().replace("T", " ").slice(0, 16);
  const head = "| 날짜 | D-day | 구분 | 내용 | 담당 |\n| --- | :---: | --- | --- | :---: |";
  const lines = [
    MARKER,
    "### 🥔📅 감자비서 일정 브리핑",
    "",
    `> 오늘은 **${fmtDate(today)}**이에요. 앞으로 ${HORIZON_DAYS}일 안의 일정 ${list.length}개를 정리했어요.` +
      (list.some((e) => e.status === "추정") ? " 🟠는 아직 확정되지 않은 일정이에요." : ""),
    "",
    ...(calendarUrl ? [`![감자비서 팀 캘린더](${calendarUrl})`, ""] : []),
    "#### 🔔 오늘·내일",
    soon.length ? `${head}\n${soon.map((e) => row(e, today)).join("\n")}` : "오늘·내일은 잡힌 일정이 없어요. 집중하기 좋은 날이에요! 💪",
    "",
    ...(calendarUrl ? ["<details><summary>🗓 다가오는 일정 목록으로 보기</summary>", ""] : ["#### 🗓 다가오는 일정"]),
    later.length ? `${head}\n${later.map((e) => row(e, today)).join("\n")}` : "아직 없어요.",
    ...(calendarUrl ? ["", "</details>"] : []),
  ];
  if (recurring.length) {
    lines.push("", "#### 🔁 반복 일정", ...recurring.map((r) => `- ${sectionIcon(r.section, r.text)} ${r.text} <sub>(${category(r.section, r.text).name})</sub>`));
  }
  lines.push(
    "",
    "<details><summary>📝 일정 등록 방법</summary>",
    "",
    "- 이 글 댓글에 `- 날짜 내용`만 한 줄씩 적으면 돼요. 구분·담당·추정은 감자비서가 알아서 붙여요",
    "- 예: `- 12/20 14시 코어타임 회의`, `- 12/25 ~ 12/27 팀 휴일`, `- 1/2 Lee 부재`, `- 12/21 멘토 미팅 월요일쯤?`",
    "- 끝난 일정은 줄을 지우거나 `- [x]`로 체크하면 빠져요",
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
  const items = todays.map((e) => `- ${sectionIcon(e.section, e.title)} ${e.time ? `**${e.time}** ` : ""}${e.title}${badge(e)} <sub>(${category(e.section, e.title).name}${e.owner ? ` · ${e.owner}` : ""}${e.end > e.start ? ` · ${fmtRange(e)}` : ""})</sub>${e.note ? `\n  - 💬 ${e.note}` : ""}`);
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

// 다른 디스커션(최근 수정 순 50개)의 본문·댓글에서 "- 날짜 내용" 목록 줄을 찾음
async function scanDiscussions(github, owner, repo, today, core) {
  const res = await github.graphql(`query($owner:String!,$repo:String!){
    repository(owner:$owner,name:$repo){
      discussions(first:50, orderBy:{field:UPDATED_AT, direction:DESC}){
        nodes{ number title url body author{login}
          comments(first:50){ nodes{ body isMinimized author{login} } } }
      }
    }
  }`, { owner, repo });
  const events = [];
  for (const d of res.repository.discussions.nodes) {
    if (SKIP_SCAN.includes(d.number)) continue;
    const opt = { source: `#${d.number}`, today, defaultSection: d.title, itemsOnly: true };
    const found = [];
    if (!(d.author && d.author.login.endsWith("[bot]"))) found.push(...parseText(d.body, opt).events);
    for (const c of d.comments.nodes) {
      const b = String(c.body || "");
      if (c.isMinimized || !c.author || c.author.login.endsWith("[bot]") || b.includes("<!-- potato-")) continue;
      found.push(...parseText(b, opt).events);
    }
    for (const e of found) e.url = d.url;
    events.push(...found);
  }
  core.info(`다른 디스커션에서 일정 ${events.length}개 찾음`);
  return events;
}

// 같은 날짜·같은 내용(공백·기호 무시)이면 하나만 남김 (먼저 읽은 쪽 우선: #1 → schedule.md → 보드 → 다른 디스커션)
function dedupe(events) {
  const seen = new Set();
  const key = (e) => `${new Date(e.start).toISOString().slice(0, 10)}|${String(e.title).replace(/[\s\p{P}\p{S}]/gu, "").toLowerCase()}`;
  return events.filter((e) => (seen.has(key(e)) ? false : (seen.add(key(e)), true)));
}

// 새 글·댓글에서 찾은 일정을 그 디스커션에 답글 1개로 알려 줌 (글이 바뀌면 같은 답글을 고쳐 씀)
async function noteFound({ github, core, context, events, today }) {
  const d = context.payload && context.payload.discussion;
  if (!d || SKIP_SCAN.includes(d.number)) return;
  const mine = events.filter((e) => e.source === `#${d.number}` && e.end >= today);
  const res = await github.graphql(`query($id:ID!){ node(id:$id){ ... on Discussion { comments(first:100){ nodes{ id body } } } } }`, { id: d.node_id });
  const existing = res.node.comments.nodes.find((c) => String(c.body || "").includes(FOUND_MARKER));
  if (!mine.length && !existing) return;
  const list = mine.map((e) => `- ${fmtRange(e)}${e.time ? ` ${e.time}` : ""} · ${sectionIcon(e.section, e.title)} ${e.title}${e.owner ? ` · @${e.owner}` : ""}${e.status === "추정" ? " (추정)" : ""}`);
  const briefing = `https://github.com/orgs/${context.repo.owner}/discussions/${process.env.SECRETARY_DISCUSSION || 1}`;
  const body = mine.length
    ? `${FOUND_MARKER}\n🥔📅 이 글에서 일정 ${mine.length}개를 찾아 감자비서 달력에 넣었어요.\n\n${list.join("\n")}\n\n잘못 들어갔으면 글의 줄을 고치거나 \`- [x]\`로 체크하면 빠져요. 전체 일정은 [감자비서 브리핑](${briefing})에서 볼 수 있어요.`
    : `${FOUND_MARKER}\n🥔📅 이 글에는 이제 달력에 넣을 일정이 없어요.`;
  if (existing) {
    if (existing.body.trim() === body.trim()) return;
    await github.graphql(`mutation($id:ID!,$body:String!){ updateDiscussionComment(input:{commentId:$id, body:$body}){ comment{ id } } }`, { id: existing.id, body });
  } else {
    await github.graphql(`mutation($id:ID!,$body:String!){ addDiscussionComment(input:{discussionId:$id, body:$body}){ comment{ id } } }`, { id: d.node_id, body });
  }
  core.info(`#${d.number}에 찾은 일정 ${mine.length}개 알림`);
}

// 조직 Projects(v2) 보드 항목 → 일정
// 필드 이름으로 역할을 찾음: 날짜형 필드(또는 "날짜"·"일자"), "구분", "담당", "상태"/Status, "확정"/"추정", "비고"/"메모"
// 상태가 완료·취소인 항목, 날짜가 없는 항목은 뺌
function fieldRole(name) {
  const n = String(name || "").toLowerCase();
  if (/구분|분류|type|category/.test(n)) return "kind";
  if (/담당|assignee|owner/.test(n)) return "owner";
  if (/확정|추정|confirm/.test(n)) return "status";
  if (/상태|status|진행/.test(n)) return "progress";
  if (/비고|메모|note|memo/.test(n)) return "note";
  if (/날짜|일자|date|일정|마감|due/.test(n)) return "date";
  return "";
}

function projectItemToEvent(item, today) {
  const f = { kind: "", owner: "", status: "", progress: "", note: "", date: "", end: "" };
  for (const v of item.fieldValues.nodes) {
    if (!v || !v.field) continue;
    const role = fieldRole(v.field.name);
    const val = v.date ?? v.name ?? v.text ?? (v.number != null ? String(v.number) : "");
    if (!val) continue;
    if (v.date) {
      if (!f.date) f.date = v.date;
      else if (/끝|종료|end/i.test(v.field.name)) f.end = v.date;
      continue;
    }
    if (role === "date" && !f.date) f.date = val;
    else if (role && role !== "date" && !f[role]) f[role] = val;
    // 값으로도 확정/추정 판별 (필드 이름이 달라도 동작하게)
    if (!f.status && /^(확정|추정|미정)$/.test(val)) f.status = val;
  }
  const title = (item.content && item.content.title) || "";
  if (/완료|취소|done|closed/i.test(f.progress)) return null;
  // 날짜 필드가 없으면 제목 속 날짜를 씀 (예: "기획리뷰 1차: 12/18(금)")
  const ev = f.date ? parseLine(`${f.date}${f.end ? ` ~ ${f.end}` : ""} ${title}`, today) : parseLine(title, today);
  if (!ev) return null;
  const status = /진행|in\s*progress/i.test(f.progress) && f.status !== "추정" ? "진행중" : f.status.replace(/\s/g, "");
  return autoTag({
    ...ev,
    title: ev.title || title || "(제목 없음)",
    section: f.kind || "프로젝트",
    owner: f.owner && f.owner !== "-" ? f.owner : "",
    status,
    note: f.note,
    source: "project",
  });
}

async function fetchProject(github, org, number, today, core) {
  const q = `query($org:String!,$n:Int!,$after:String){
    organization(login:$org){ projectV2(number:$n){
      title
      items(first:100, after:$after){
        pageInfo{hasNextPage endCursor}
        nodes{
          isArchived
          content{ ... on DraftIssue{title} ... on Issue{title} ... on PullRequest{title} }
          fieldValues(first:30){ nodes{
            ... on ProjectV2ItemFieldDateValue{ date field{ ... on ProjectV2FieldCommon{name} } }
            ... on ProjectV2ItemFieldTextValue{ text field{ ... on ProjectV2FieldCommon{name} } }
            ... on ProjectV2ItemFieldSingleSelectValue{ name field{ ... on ProjectV2FieldCommon{name} } }
            ... on ProjectV2ItemFieldNumberValue{ number field{ ... on ProjectV2FieldCommon{name} } }
          } }
        }
      }
    } }
  }`;
  const events = [];
  let debugCount = 0;
  let total = 0;
  let after = null;
  do {
    const r = await github.graphql(q, { org, n: number, after });
    total += r.organization.projectV2.items.nodes.length;
    const items = r.organization.projectV2.items;
    for (const it of items.nodes) {
      if (it.isArchived) continue;
      // 진단: 첫 항목들의 필드 이름·값을 로그에 남김 (필드 이름이 예상과 다를 때 원인 파악용)
      if (events.length + debugCount < 3) {
        debugCount += 1;
        core.info(`보드 항목 예시: ${JSON.stringify({ title: it.content && it.content.title, fields: it.fieldValues.nodes.filter((v) => v && v.field).map((v) => [v.field.name, v.date ?? v.name ?? v.text ?? v.number]) })}`);
      }
      const ev = projectItemToEvent(it, today);
      if (ev) events.push(ev);
    }
    after = items.pageInfo.hasNextPage ? items.pageInfo.endCursor : null;
  } while (after);
  core.info(`프로젝트 보드 항목 ${total}개 중 일정 ${events.length}개 읽음`);
  return events;
}

async function run({ github, context, core, getOctokit }) {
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
  const mode = process.env.SECRETARY_MODE || "all"; // collect: 일정만 모아 파일로 / post: 파일 일정으로 댓글만 / all: 둘 다
  const file = process.env.SECRETARY_EVENTS_FILE || "/tmp/secretary-events.json";
  if (mode === "slack") {
    const saved = JSON.parse(require("fs").readFileSync(file, "utf8"));
    const revive = (e) => ({ ...e, start: new Date(e.start), end: new Date(e.end) });
    return sendSlack({ core, now, data: { events: saved.events.map(revive), recurring: saved.recurring } });
  }
  if (mode === "post") {
    const saved = JSON.parse(require("fs").readFileSync(file, "utf8"));
    const revive = (e) => ({ ...e, start: new Date(e.start), end: new Date(e.end) });
    try {
      await noteFound({ github, core, context, events: saved.events.map(revive), today: kstToday(now) });
    } catch (e) {
      core.warning(`찾은 일정 답글을 못 담: ${e.message}`);
    }
    return publish({ github, core, discussion, comments, now, daily,
      data: { events: saved.events.map(revive), recurring: saved.recurring, partial: saved.partial } });
  }
  const data = collect(discussion, comments, kstToday(now));
  // 리포의 일정 파일(.github/secretary/schedule.md)도 함께 읽음
  const extra = process.env.SECRETARY_SCHEDULE_FILE || `${process.env.GITHUB_WORKSPACE || "."}/.github/secretary/schedule.md`;
  try {
    const fs = require("fs");
    if (fs.existsSync(extra)) {
      const r = parseText(fs.readFileSync(extra, "utf8"), { source: "schedule.md", today: kstToday(now), defaultSection: "일정" });
      data.events.push(...r.events);
      core.info(`일정 파일에서 ${r.events.length}개 읽음`);
    }
  } catch (e) {
    data.partial = true;
    core.warning(`일정 파일을 읽지 못함: ${e.message}`);
  }
  const projectNo = Number(process.env.SECRETARY_PROJECT || 0);
  if (projectNo) {
    try {
      // SECRETARY_PROJECT_TOKEN(read:project 권한 토큰)이 있으면 보드는 그 토큰으로 읽음
      const pg = process.env.PROJECT_TOKEN && getOctokit ? getOctokit(process.env.PROJECT_TOKEN) : github;
      data.events.push(...(await fetchProject(pg, process.env.SECRETARY_ORG || owner, projectNo, kstToday(now), core)));
    } catch (e) {
      // 앱에 조직 Projects 읽기 권한이 없으면 #1 일정만으로 브리핑함
      data.partial = true;
      core.warning(`프로젝트 보드를 읽지 못해 #1 일정만 씀: ${e.message}`);
      // 진단: 이 토큰으로 보이는 조직 프로젝트 목록을 남김 (번호가 다르거나 권한이 없을 때 원인 파악용)
      try {
        const pg = process.env.PROJECT_TOKEN && getOctokit ? getOctokit(process.env.PROJECT_TOKEN) : github;
        const r = await pg.graphql(`query($org:String!){ organization(login:$org){ projectsV2(first:20){ nodes{ number title } } } }`,
          { org: process.env.SECRETARY_ORG || owner });
        core.warning(`이 토큰으로 보이는 프로젝트: ${JSON.stringify(r.organization.projectsV2.nodes)}`);
      } catch (e2) {
        core.warning(`프로젝트 목록도 못 읽음: ${e2.message}`);
      }
    }
  }
  try {
    data.events.push(...(await scanDiscussions(github, owner, repo, kstToday(now), core)));
  } catch (e) {
    data.partial = true;
    core.warning(`다른 디스커션을 읽지 못함: ${e.message}`);
  }
  data.events = dedupe(data.events);
  if (mode === "collect") {
    require("fs").writeFileSync(file, JSON.stringify({ today: kstToday(now).toISOString().slice(0, 10), ...data }));
    core.info(`일정 ${data.events.length}개를 ${file}에 저장함`);
    return;
  }
  return publish({ github, core, discussion, comments, now, daily, data });
}

// 슬랙 DM 브리핑: 오늘·내일·7일 안 일정 + 달력 그림
function slackLine(e, today) {
  const when = e.time ? `${fmtRange(e)} ${e.time}` : fmtRange(e);
  const tag = e.status === "추정" ? " _(추정)_" : e.status === "진행중" ? " _(진행 중)_" : "";
  const owner = e.owner ? ` · ${e.owner}` : "";
  return `${sectionIcon(e.section, e.title)} *${dday(e, today)}* ${when}  ${e.title}${tag}${owner}`;
}

function renderSlack({ events }, now = new Date(), calendarUrl = "", briefingUrl = "") {
  const today = kstToday(now);
  const tomorrow = new Date(today.getTime() + DAY_MS);
  const list = upcoming(events, today, 7);
  const todays = list.filter((e) => e.start <= today);
  const tmr = list.filter((e) => e.start > today && e.start <= tomorrow);
  const week = list.filter((e) => e.start > tomorrow);
  const sec = (title, items, empty) => ({
    type: "section",
    text: { type: "mrkdwn", text: `*${title}*\n${items.length ? items.map((e) => slackLine(e, today)).join("\n") : empty}` },
  });
  const blocks = [
    { type: "header", text: { type: "plain_text", text: `🥔📅 감자비서 ${fmtDate(today)} 아침 브리핑`, emoji: true } },
    sec("🔔 오늘", todays, "오늘은 잡힌 일정이 없어요. 집중하기 좋은 날이에요! 💪"),
    sec("⏭ 내일", tmr, "없어요"),
    sec("🗓 이번 주 남은 일정", week, "없어요"),
  ];
  if (calendarUrl) blocks.push({ type: "image", image_url: calendarUrl, alt_text: "감자비서 팀 캘린더" });
  if (briefingUrl) {
    blocks.push({ type: "context", elements: [{ type: "mrkdwn", text: `<${briefingUrl}|전체 일정·달력 보기> · 일정 추가는 GitHub 디스커션 #1 댓글에 \`- 날짜 내용\`` }] });
  }
  const text = `감자비서 ${fmtDate(today)} 브리핑: 오늘 ${todays.length}개, 내일 ${tmr.length}개`;
  return { text, blocks };
}

// 워크플로 빌더 웹후크용 평문 브리핑 (변수 4개: title, today, week, link)
function renderWorkflow({ events }, now = new Date(), calendarUrl = "", briefingUrl = "") {
  const today = kstToday(now);
  const tomorrow = new Date(today.getTime() + DAY_MS);
  const list = upcoming(events, today, 7);
  const lines = (arr, empty) => (arr.length ? arr.map((e) => slackLine(e, today)).join("\n") : empty);
  return {
    title: `🥔📅 감자비서 ${fmtDate(today)} 아침 브리핑`,
    today: lines(list.filter((e) => e.start <= today), "오늘은 잡힌 일정이 없어요. 집중하기 좋은 날이에요! 💪"),
    tomorrow: lines(list.filter((e) => e.start > today && e.start <= tomorrow), "없어요"),
    week: lines(list.filter((e) => e.start > tomorrow), "없어요"),
    link: [briefingUrl && `전체 일정: ${briefingUrl}`, calendarUrl && `달력 그림: ${calendarUrl}`].filter(Boolean).join("\n") || "-",
  };
}

// 앱 설치가 막힌 워크스페이스용: 워크플로 빌더 "웹후크로 시작" 주소로 보내면 워크플로가 DM을 보냄
async function sendWorkflow({ core, data, now }) {
  const url = process.env.SLACK_WORKFLOW_WEBHOOK;
  if (!url) return;
  const body = renderWorkflow(data, now, process.env.SECRETARY_CALENDAR_URL || "", process.env.SECRETARY_BRIEFING_URL || "");
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (r.ok) core.info("슬랙 워크플로 웹후크 보냄");
  else core.warning(`슬랙 워크플로 웹후크 실패: ${r.status} ${await r.text()}`);
}

async function sendSlack({ core, data, now }) {
  try {
    await sendWorkflow({ core, data, now });
  } catch (e) {
    core.warning(`슬랙 워크플로 웹후크 실패: ${e.message}`);
  }
  if (!process.env.SLACK_BOT_TOKEN && process.env.SLACK_WORKFLOW_WEBHOOK) return;
  const token = process.env.SLACK_BOT_TOKEN;
  const users = String(process.env.SLACK_DM_USERS || "").split(/[\s,]+/).filter(Boolean);
  if (!token || !users.length) {
    core.warning("SLACK_BOT_TOKEN 또는 SLACK_DM_USERS 시크릿이 없어 슬랙 DM을 건너뜀");
    return;
  }
  const msg = renderSlack(data, now, process.env.SECRETARY_CALENDAR_URL || "", process.env.SECRETARY_BRIEFING_URL || "");
  const call = async (method, body) => {
    const r = await fetch(`https://slack.com/api/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8", Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
    const j = await r.json();
    if (!j.ok) throw new Error(`${method}: ${j.error}`);
    return j;
  };
  // 이메일은 users.lookupByEmail(권한 users:read.email)로 U… ID로 바꿈
  const lookup = async (email) => {
    const r = await fetch(`https://slack.com/api/users.lookupByEmail?email=${encodeURIComponent(email)}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const j = await r.json();
    if (!j.ok) throw new Error(`users.lookupByEmail: ${j.error}`);
    return j.user.id;
  };
  const seen = new Set();
  for (const [i, entry] of users.entries()) {
    const label = `${i + 1}번째`; // 공개 로그에 이메일이 남지 않게 순번만 적음
    try {
      const user = entry.includes("@") ? await lookup(entry) : entry;
      if (seen.has(user)) {
        core.info(`슬랙 DM 건너뜀(${label}): 앞 사람과 같은 계정`);
        continue;
      }
      seen.add(user);
      const im = await call("conversations.open", { users: user });
      await call("chat.postMessage", { channel: im.channel.id, text: msg.text, blocks: msg.blocks, unfurl_links: false });
      core.info(`슬랙 DM 보냄(${label})`);
    } catch (e) {
      core.warning(`슬랙 DM 실패(${label}): ${e.message}`);
    }
  }
}

// 디스코드 #공지사항: 오늘 멘토링 공지와 변경 알림 (시크릿 DISCORD_NOTICE_WEBHOOK 필요)
// 무엇을 알렸는지는 브리핑 댓글 끝의 숨은 표시(potato-discord)에 남겨 다음 실행 때 비교함
const DISCORD_FROM = "08:00"; // 이 시각(KST) 전에는 보내지 않음
const DISCORD_MARK_RE = /<!-- potato-discord (\S+) -->/;

function readDiscordMark(body) {
  const m = String(body || "").match(DISCORD_MARK_RE);
  if (!m) return null;
  try {
    return JSON.parse(decodeURIComponent(m[1]));
  } catch {
    return null;
  }
}
const writeDiscordMark = (mark) => (mark ? `\n<!-- potato-discord ${encodeURIComponent(JSON.stringify(mark))} -->` : "");

// 멘토 미팅·면담·커피챗만 고르고 "멘토링 일지 제출" 같은 할 일은 뺌. 같은 시각은 같은 자리로 봄
function mentoringToday(events, today) {
  const seen = new Set();
  return upcoming(events, today, 0)
    .filter((e) => +e.start === +today)
    .filter((e) => /멘토링|커피챗|멘토.*(미팅|면담|상담|회의|만남)/.test(e.title))
    .filter((e) => !/일지|자료|장표|제출|작성|업로드|발송|마감|매칭|준비|정리|사전 공유/.test(e.title.replace(/\([^)]*\)/g, "")))
    .map((e) => ({ time: e.time, text: `${e.title.replace(/【[^】]*】/g, "").trim()}${e.status === "추정" ? " (추정)" : ""}` }))
    .filter((i) => !i.time || (!seen.has(i.time) && seen.add(i.time)));
}

// 보낼 글(post)·고칠 공지(edit)·다음에 비교할 일정(items)을 정함. 할 일이 없으면 null
function planDiscord({ events, partial }, saved, now) {
  const today = kstToday(now);
  const date = today.toISOString().slice(0, 10);
  const clock = new Date(now.getTime() + 9 * 3600 * 1000).toISOString().slice(11, 16);
  if (clock < DISCORD_FROM) return null;
  const past = (i) => !!i.time && i.time <= clock;
  const line = (i) => `${i.time ? `${i.time} ` : ""}${i.text}`;
  const notice = (list) => `📢 오늘 멘토링이 있습니다.\n${list.map((i) => `${fmtDate(today)} ${line(i)}`).join("\n")}`;
  const current = mentoringToday(events, today);

  if (!saved || saved.date !== date) {
    return current.some((i) => !past(i)) ? { date, items: current, post: notice(current) } : null;
  }
  const has = (list, i) => list.some((x) => line(x) === line(i));
  const fresh = current.filter((i) => !has(saved.items, i));
  const missing = saved.items.filter((i) => !has(current, i));
  // 끝난 일정은 줄을 지우거나 체크하는 규칙이라, 시각이 지났거나 시각이 없는 줄이 사라진 것은 취소로 보지 않음
  // 일정을 일부만 읽었을 때도 멀쩡한 일정이 취소된 것처럼 보이므로 뺌
  const removed = partial ? [] : missing.filter((i) => (i.time ? !past(i) : fresh.length > 0));
  // 이미 지난 시각의 새 줄은 다른 일정을 대신할 때만 알림 (늦게 적은 기록은 알리지 않음)
  const added = removed.length ? fresh : fresh.filter((i) => !past(i));
  if (!added.length && !removed.length) return null;
  const items = [...current, ...missing.filter((i) => !removed.includes(i))];
  const lines = (list) => list.map(line).join(", ");
  let post = `📢 오늘 멘토링이 새로 잡혔습니다.\n${lines(added)}`;
  if (removed.length) {
    post = added.length
      ? `🔄 오늘 멘토링 일정이 바뀌었습니다.\n이전: ${lines(removed)}\n변경: ${lines(added)}`
      : `❌ 오늘 멘토링이 취소되거나 다른 날로 옮겨졌습니다.\n${lines(removed)}`;
  }
  const edit = items.length ? notice(items) : `📢 오늘 멘토링은 취소되거나 다른 날로 옮겨졌습니다.\n~~${lines(removed)}~~`;
  return { date, items, post, edit };
}

async function notifyDiscord({ core, data, now, saved }) {
  const url = process.env.DISCORD_NOTICE_WEBHOOK;
  if (!url) return saved;
  if (data.partial) core.warning("일정을 일부만 읽어 디스코드 취소 알림은 건너뜀");
  try {
    const plan = planDiscord(data, saved, now);
    if (!plan) return saved;
    const send = async (method, path, content) => {
      const r = await fetch(`${url}${path}`, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: content.slice(0, 2000), allowed_mentions: { parse: [] } }),
      });
      if (!r.ok) throw new Error(`디스코드 ${method} ${r.status}`);
      return r.json();
    };
    const sent = await send("POST", "?wait=true", plan.post);
    let id = sent.id;
    if (plan.edit) {
      id = saved.id;
      try {
        await send("PATCH", `/messages/${id}`, plan.edit);
      } catch (e) {
        core.warning(`아침 공지를 못 고침: ${e.message}`);
      }
    }
    core.info("디스코드 멘토링 공지 보냄");
    return { date: plan.date, id, items: plan.items };
  } catch (e) {
    core.warning(`디스코드 공지 실패: ${e.message}`);
    return saved;
  }
}

async function publish({ github, core, discussion, comments, now, daily, data }) {
  let existing = comments.filter((c) => !c.replyTo && String(c.body || "").includes(MARKER)).pop();
  const mark = await notifyDiscord({ core, data, now, saved: readDiscordMark(existing && existing.body) });
  const body = render(data, now, process.env.SECRETARY_CALENDAR_URL || "") + writeDiscordMark(mark);
  core.info(body);

  const addComment = (b, replyToId) =>
    github.graphql(
      `mutation($id:ID!,$body:String!,$reply:ID){
        addDiscussionComment(input:{discussionId:$id, body:$body, replyToId:$reply}){ comment{ id url } }
      }`,
      { id: discussion.id, body: b, reply: replyToId || null },
    );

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

module.exports = { planDiscord, readDiscordMark, writeDiscordMark, renderWorkflow, scanDiscussions, noteFound, dedupe, run, renderSlack, projectItemToEvent, fieldRole, parseText, parseLine, render, renderDaily, collect, kstToday, upcoming };
