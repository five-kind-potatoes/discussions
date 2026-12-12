// 지각비 디스커션 자동 정산 스크립트
// - 최상위 댓글만 집계함 (답글·정산 댓글은 제외함)
// - 정산 댓글은 1개만 두고, 댓글이 추가·수정·삭제될 때마다 그 댓글을 고쳐 씀
// - "이름: 1000원" 형식 줄을 우선 인식함. 없으면 "1000원"만 찾아 작성자 계정으로 집계함

const LINE_RE = /^[\s>#*\-]*\**\s*([^:：\n*]+?)\s*\**\s*[:：]\s*\**\s*([\d,]+)\s*원/;
const MARKER = "<!-- late-fee-settlement -->";
const AMOUNT_RE = /([\d,]+)\s*원/;

function toNumber(text) {
  return Number(String(text).replace(/,/g, ""));
}

function parseComment(body, authorLogin) {
  const entries = [];
  for (const line of String(body || "").split(/\r?\n/)) {
    const m = line.match(LINE_RE);
    if (m) entries.push({ name: m[1].trim(), amount: toNumber(m[2]) });
  }
  if (entries.length === 0) {
    const m = String(body || "").match(AMOUNT_RE);
    if (m) entries.push({ name: authorLogin || "알 수 없음", amount: toNumber(m[1]) });
  }
  return entries.filter((e) => Number.isFinite(e.amount) && e.amount > 0);
}

function settle(comments) {
  const people = new Map();
  let unparsed = 0;
  for (const c of comments) {
    if (c.replyTo || c.isMinimized) continue;
    if (String(c.body || "").includes(MARKER)) continue;
    if (!c.author || c.author.login.endsWith("[bot]")) continue;
    const entries = parseComment(c.body, c.author.login);
    if (entries.length === 0) {
      unparsed += 1;
      continue;
    }
    for (const e of entries) {
      const p = people.get(e.name) || { name: e.name, count: 0, amount: 0 };
      p.count += 1;
      p.amount += e.amount;
      people.set(e.name, p);
    }
  }
  const rows = [...people.values()].sort(
    (a, b) => b.amount - a.amount || a.name.localeCompare(b.name, "ko"),
  );
  const total = rows.reduce((s, r) => s + r.amount, 0);
  return { rows, total, unparsed };
}

function won(n) {
  return `${n.toLocaleString("ko-KR")}원`;
}

function render({ rows, total, unparsed }, now = new Date()) {
  const kst = new Date(now.getTime() + 9 * 3600 * 1000)
    .toISOString()
    .replace("T", " ")
    .slice(0, 16);
  const lines = [
    MARKER,
    "### 💰 지각비 정산 현황",
    "",
    "| 이름 | 건수 | 금액 |",
    "| --- | ---: | ---: |",
    ...rows.map((r) => `| ${r.name} | ${r.count}건 | ${won(r.amount)} |`),
    `| **총계** | **${rows.reduce((s, r) => s + r.count, 0)}건** | **${won(total)}** |`,
    "",
    `<sub>${kst} KST 기준 자동 정산임. 이 댓글은 봇이 계속 고쳐 씀. "이름: 1000원" 형식으로 적어야 정확히 집계됨.` +
      (unparsed ? ` 금액을 찾지 못한 댓글 ${unparsed}개는 제외함.` : "") +
      "</sub>",
  ];
  return lines.join("\n");
}

async function run({ github, context, core }) {
  const number = Number(process.env.LATE_FEE_DISCUSSION || 4);
  const { owner, repo } = context.repo;
  const query = `query($owner:String!,$repo:String!,$number:Int!,$after:String){
    repository(owner:$owner,name:$repo){
      discussion(number:$number){
        id
        comments(first:100, after:$after){
          pageInfo{hasNextPage endCursor}
          nodes{ id body isMinimized author{login} replyTo{id} }
        }
      }
    }
  }`;
  let after = null;
  let discussionId = null;
  const comments = [];
  do {
    const res = await github.graphql(query, { owner, repo, number, after });
    const d = res.repository.discussion;
    discussionId = d.id;
    comments.push(...d.comments.nodes);
    after = d.comments.pageInfo.hasNextPage ? d.comments.pageInfo.endCursor : null;
  } while (after);

  const body = render(settle(comments));
  core.info(body);

  const existing = comments
    .filter((c) => !c.replyTo && String(c.body || "").includes(MARKER))
    .pop();
  const add = () =>
    github.graphql(
      `mutation($id:ID!,$body:String!){
        addDiscussionComment(input:{discussionId:$id, body:$body}){ comment{ url } }
      }`,
      { id: discussionId, body },
    );

  if (!existing) return add();
  try {
    await github.graphql(
      `mutation($id:ID!,$body:String!){
        updateDiscussionComment(input:{commentId:$id, body:$body}){ comment{ url } }
      }`,
      { id: existing.id, body },
    );
  } catch (e) {
    // 다른 계정(예: 앱 설정 전 github-actions)이 쓴 정산 댓글은 고칠 수 없으니 새로 만듦
    core.warning(`기존 정산 댓글 수정 실패, 새로 작성함: ${e.message}`);
    await add();
  }
}

module.exports = { run, settle, render, parseComment };
