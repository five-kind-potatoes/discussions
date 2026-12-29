// 디스코드 멘토링 공지 점검: node .github/scripts/secretary.test.js
const assert = require("node:assert");
const { parseText, kstToday, planDiscord, readDiscordMark, writeDiscordMark } = require("./secretary.js");

const at = (hhmm) => new Date(`2026-12-29T${hhmm}:00+09:00`);
const plan = (md, saved, hhmm, partial) =>
  planDiscord({ events: parseText(md, { today: kstToday(at(hhmm)) }).events, partial }, saved, at(hhmm));

const morning = plan("- 12/29 21:00 조정민 멘토님 미팅 【33:38】\n- 12/29 멘토링 일지 제출\n- 12/30 멘토링", null, "08:30");
assert.equal(morning.post, "📢 오늘 멘토링이 있습니다.\n12/29(화) 21:00 조정민 멘토님 미팅");
const saved = readDiscordMark(`브리핑${writeDiscordMark({ date: morning.date, id: "1", items: morning.items })}`);
assert.deepEqual(saved.items, morning.items);

assert.equal(plan("- 12/29 21시 멘토링", null, "07:00"), null); // 이른 시각
assert.equal(plan("- 12/29 화면 붙이기", null, "08:30"), null); // 멘토링 없음
assert.equal(plan("- 12/29 21시 조정민 멘토님 미팅", saved, "11:00"), null); // 그대로
assert.equal(plan("", saved, "11:00", true), null); // 일부만 읽음
assert.equal(plan("", saved, "22:00"), null); // 끝난 뒤 줄을 지움

const moved = plan("- 12/29 20시 조정민 멘토님 미팅", saved, "11:00");
assert.match(moved.post, /이전: 21:00 .*\n변경: 20:00 /);
assert.match(moved.edit, /12\/29\(화\) 20:00 /);
const cancelled = plan("- 12/30 21시 조정민 멘토님 미팅", saved, "11:00");
assert.match(cancelled.post, /취소되거나 다른 날로/);
assert.match(cancelled.edit, /~~21:00 /);
assert.match(plan("- 12/29 21시 조정민 멘토님 미팅\n- 12/29 16시 커피챗", saved, "11:00").post, /새로 잡혔습니다.\n16:00 커피챗/);
assert.match(plan("- 12/29 10시 조정민 멘토님 미팅", saved, "11:00").post, /변경: 10:00 /); // 앞당겨짐
assert.match(plan("- 12/29 21시 조정민 멘토님 미팅 (장표 리뷰)", saved, "11:00").post, /바뀌었습니다/);
assert.match(plan("- 12/29 21시 멘토링", null, "08:30", true).post, /21:00 멘토링/); // 일부만 읽어도 공지는 함
console.log("ok");
