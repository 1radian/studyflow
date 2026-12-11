const NOTION_VERSION = "2025-09-03";
const TASKS_DS = "42a60586-8a29-8009-9cf8-000bf01c35a6";
const AVAIL_DS = "42a60586-8a29-80a7-adcb-000b9849d16e";
const PLANS_DS = "42c60586-8a29-819c-8704-000bbddeb7da";
const USER_AGENT = "DiscordBot (https://github.com/1radian/studyflow, 0.5)";
const PRIORITY = { 높음: 0, 보통: 1, 낮음: 2 };
const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];
const NOTION_CALL_LIMIT = 45; // 무료 플랜 subrequest 50회 제한 대비
const WRITE_LIMIT = 34; // 한 번에 만들거나 폐기할 계획 행 수 상한

const text = (name, description, extra = {}) => ({ type: 3, name, description, ...extra });
const choices = (...values) => values.map((v) => ({ name: v, value: v }));
const taskOption = (description) => text("task", description, { required: true, autocomplete: true });

// /add와 /edit이 함께 쓰는 선택 항목
const DETAIL_OPTIONS = [
  text("due", "마감일 8자리 (예: 20261215)"),
  text("priority", "우선순위", { choices: choices("높음", "보통", "낮음") }),
  { type: 10, name: "hours", description: "예상 소요 시간 (hour, 30분 = 0.5)", min_value: 0.5, max_value: 100 },
  text("presentation", "발표일 8자리"),
  text("exam", "평가일 8자리"),
  text("materials", "준비물", { max_length: 1000 }),
  text("criteria", "평가 기준", { max_length: 2000 }),
  { type: 5, name: "splittable", description: "여러 날로 분할 가능 여부" },
];

const COMMANDS = [
  { name: "ping", description: "연결 확인 및 명령어 동기화" },
  { name: "help", description: "명령어 안내" },
  { name: "tasks", description: "미완료 과제 조회" },
  {
    name: "add",
    description: "새 과제 등록",
    options: [
      text("title", "과제명", { required: true, max_length: 100 }),
      text("subject", "과목", { required: true, autocomplete: true }),
      ...DETAIL_OPTIONS,
    ],
  },
  {
    name: "edit",
    description: "과제 수정 (바꿀 항목만 입력)",
    options: [
      taskOption("수정할 과제"),
      text("title", "새 과제명", { max_length: 100 }),
      text("subject", "과목", { autocomplete: true }),
      text("status", "상태", { choices: choices("시작 전", "진행 중", "완료") }),
      { type: 10, name: "remaining", description: "남은 작업 시간 (hour)", min_value: 0, max_value: 100 },
      ...DETAIL_OPTIONS,
    ],
  },
  { name: "done", description: "과제 완료 처리", options: [taskOption("완료한 과제")] },
  {
    name: "schedule",
    description: "공부 가능 시간 조회/설정 (옵션 없이 쓰면 조회)",
    options: [
      text("day", "요일별 기본 시간 설정", { choices: choices("월", "화", "수", "목", "금", "토", "일") }),
      text("date", "특정 날짜 예외 설정 8자리 (예: 20261225)"),
      { type: 10, name: "hours", description: "가능 시간 (hour, 0 = 공부 안 함)", min_value: 0, max_value: 24 },
    ],
  },
  { name: "today", description: "오늘 학습 계획" },
  { name: "weekly", description: "오늘부터 7일 학습 계획 초안 생성" },
  { name: "replan", description: "오늘부터 계획 다시 생성" },
  {
    name: "report",
    description: "보고서를 지정 채널로 전송 (자동 보고 테스트용)",
    options: [text("kind", "종류", { required: true, choices: choices("일일", "주간") })],
  },
];

const HELP_TEXT = [
  "**StudyFlow 명령어**",
  "`/add` 과제 등록 | `/edit` 과제 수정 | `/done` 완료 처리 | `/tasks` 미완료 목록",
  "`/schedule` 공부 가능 시간 조회. `day:월 hours:2` 기본 설정, `date:20261225 hours:0` 예외 설정",
  "`/weekly` 7일 계획 초안 | `/replan` 오늘부터 재생성 | `/today` 오늘 계획 (완료 버튼 포함)",
  "`/report` 일일/주간 보고를 채널로 전송 (테스트용)",
  "날짜는 8자리(20261215), 시간 단위는 hour(30분 = 0.5). `/edit`에서 `없음`을 쓰면 해당 항목 삭제.",
  "계획은 초안이며 [승인]을 눌러야 `/today`에 반영됨. 매일 07:00 일일 보고, 일요일 20:00 주간 초안이 자동 전송됨.",
].join("\n");

function hexToBytes(hex) {
  if (!/^(?:[0-9a-f]{2})+$/i.test(hex)) return null;
  return new Uint8Array(hex.match(/../g).map((b) => parseInt(b, 16)));
}

async function verifyDiscord(request, body, publicKey) {
  const signature = hexToBytes(request.headers.get("x-signature-ed25519") || "");
  const timestamp = request.headers.get("x-signature-timestamp");
  const keyBytes = hexToBytes((publicKey || "").trim());
  if (!signature || !timestamp || !keyBytes) return false;

  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "Ed25519" }, false, ["verify"]);
  return crypto.subtle.verify("Ed25519", key, signature, new TextEncoder().encode(timestamp + body));
}

async function syncCommands(env) {
  const url = `https://discord.com/api/v10/applications/${env.DISCORD_APP_ID.trim()}/guilds/${env.DISCORD_GUILD_ID.trim()}/commands`;
  const res = await fetch(url, {
    method: "PUT",
    headers: {
      Authorization: `Bot ${env.DISCORD_BOT_TOKEN.trim()}`,
      "Content-Type": "application/json",
      "User-Agent": USER_AGENT,
    },
    body: JSON.stringify(COMMANDS),
  });
  if (!res.ok) throw new Error(`명령어 동기화 실패 (${res.status})`);
  return `pong. 명령어 ${COMMANDS.length}개 동기화 완료.`;
}

async function notion(env, path, method = "GET", body) {
  if (env.budget && ++env.budget.n > NOTION_CALL_LIMIT) {
    throw new Error("Notion 호출 한도 초과 (무료 플랜 제한). 작업을 나눠서 하십시오.");
  }
  const res = await fetch(`https://api.notion.com/v1/${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${env.NOTION_TOKEN.trim()}`,
      "Notion-Version": NOTION_VERSION,
      "Content-Type": "application/json",
    },
    body: body && JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`Notion 요청 실패 (${res.status} ${data.code})`);
  return data;
}

const queryDS = (env, ds, body) => notion(env, `data_sources/${ds}/query`, "POST", body);

async function inBatches(items, fn, size = 5) {
  for (let i = 0; i < items.length; i += size) await Promise.all(items.slice(i, i + size).map(fn));
}

function queryTasks(env, { titleQuery, openOnly }) {
  const filters = [];
  if (openOnly) filters.push({ property: "상태", status: { does_not_equal: "완료" } });
  if (titleQuery) filters.push({ property: "과제명", title: { contains: titleQuery } });
  return queryDS(env, TASKS_DS, {
    filter: filters.length ? { and: filters } : undefined,
    sorts: [openOnly ? { property: "마감일", direction: "ascending" } : { timestamp: "last_edited_time", direction: "descending" }],
    page_size: 100,
  });
}

async function listTasks(env) {
  const data = await queryTasks(env, { openOnly: true });
  return formatTasks(data.results, data.has_more);
}

const titleOf = (page) => page.properties["과제명"]?.title?.map((t) => t.plain_text).join("") || "(제목 없음)";

async function subjectNames(env) {
  const source = await notion(env, `data_sources/${TASKS_DS}`);
  return source.properties["과목"].select.options.map((o) => o.name);
}

function isValidDate(text) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const date = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(text);
}

const normalizeDate = (text) => text.trim().replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3");
const todayKST = () => new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
const addDays = (date, n) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const weekdayOf = (date) => WEEKDAYS[new Date(`${date}T00:00:00Z`).getUTCDay()];
const fmtDate = (date) => `${date.slice(5)}(${weekdayOf(date)})`;
const fmtHours = (h) => (Number.isInteger(h) ? String(h) : h.toFixed(1));

const DATE_FIELDS = { due: "마감일", presentation: "발표일", exam: "평가일" };
const TEXT_FIELDS = { materials: "준비물", criteria: "평가기준" };
const isClear = (value) => value.trim() === "없음";

// 입력값을 Notion 속성으로 변환한다. 입력하지 않은 항목은 건드리지 않는다.
async function buildProperties(env, input, { allowClear }) {
  const properties = {};
  const changes = [];

  if (input.title != null) {
    const title = input.title.trim();
    if (!title) return { error: "과제명이 비었습니다." };
    properties["과제명"] = { title: [{ text: { content: title } }] };
    changes.push(`과제명 ${title}`);
  }
  if (input.subject != null) {
    const subjects = await subjectNames(env);
    if (!subjects.includes(input.subject)) return { error: `존재하지 않는 과목입니다. 목록에서 고르십시오: ${subjects.join(", ")}` };
    properties["과목"] = { select: { name: input.subject } };
    changes.push(`과목 ${input.subject}`);
  }
  for (const [key, name] of Object.entries(DATE_FIELDS)) {
    if (input[key] == null) continue;
    if (allowClear && isClear(input[key])) {
      properties[name] = { date: null };
      changes.push(`${name} 삭제`);
      continue;
    }
    const date = normalizeDate(input[key]);
    if (!isValidDate(date)) return { error: `${name}은 20261215처럼 연도까지 8자리로 작성하십시오.` };
    if (date < todayKST()) return { error: `${name} ${date}는 지난 날짜입니다. 연도를 확인하십시오.` };
    properties[name] = { date: { start: date } };
    changes.push(`${name} ${date}`);
  }
  for (const [key, name] of Object.entries(TEXT_FIELDS)) {
    if (input[key] == null) continue;
    const value = allowClear && isClear(input[key]) ? "" : input[key].trim();
    properties[name] = { rich_text: value ? [{ text: { content: value } }] : [] };
    const preview = value.length > 100 ? `${value.slice(0, 100)}...` : value;
    changes.push(value ? `${name} ${preview}` : `${name} 삭제`);
  }
  if (input.priority != null) {
    properties["우선순위"] = { select: { name: input.priority } };
    changes.push(`우선순위 ${input.priority}`);
  }
  if (input.status != null) {
    properties["상태"] = { status: { name: input.status } };
    changes.push(`상태 ${input.status}`);
  }
  if (input.hours != null) {
    properties["예상 소요 시간"] = { number: input.hours };
    changes.push(`예상 ${input.hours}h`);
  }
  const remaining = input.remaining ?? (input.status === "완료" ? 0 : undefined);
  if (remaining != null) {
    properties["남은 작업 시간"] = { number: remaining };
    changes.push(`남은 ${remaining}h`);
  }
  if (input.splittable != null) {
    properties["분할 가능"] = { checkbox: input.splittable };
    changes.push(`분할 ${input.splittable ? "가능" : "불가"}`);
  }
  return { properties, changes };
}

async function addTask(env, input) {
  const values = { ...input, priority: input.priority ?? "보통", splittable: input.splittable ?? false };
  if (input.hours != null) values.remaining = input.hours;

  const { error, properties, changes } = await buildProperties(env, values, { allowClear: false });
  if (error) return `${error} 등록 실패.`;

  await notion(env, "pages", "POST", { parent: { type: "data_source_id", data_source_id: TASKS_DS }, properties });
  return `등록 완료: ${changes.join(" | ")}`;
}

const sameId = (a, b) => String(a ?? "").replaceAll("-", "") === String(b ?? "").replaceAll("-", "");
const UUID_RE = /^[0-9a-f]{8}-?(?:[0-9a-f]{4}-?){3}[0-9a-f]{12}$/i;

async function findTask(env, id) {
  if (!UUID_RE.test(id)) return { error: "자동완성 목록에서 과제를 고르십시오." };
  const page = await notion(env, `pages/${id}`);
  if (!sameId(page.parent?.data_source_id, TASKS_DS)) return { error: "과제 관리 DB의 항목이 아님." };
  return { page };
}

// 과제가 완료되면 아직 하지 않은 계획 행(오늘 이후)을 폐기한다.
async function dropFuturePlans(env, taskId, from = todayKST()) {
  const data = await queryDS(env, PLANS_DS, {
    filter: {
      and: [
        { property: "과제", relation: { contains: taskId } },
        { property: "날짜", date: { on_or_after: from } },
        { property: "완료", checkbox: { equals: false } },
        { property: "승인 상태", select: { does_not_equal: "폐기" } },
      ],
    },
    page_size: WRITE_LIMIT,
  });
  await inBatches(data.results, (page) =>
    notion(env, `pages/${page.id}`, "PATCH", { properties: { "승인 상태": { select: { name: "폐기" } } } }),
  );
  return data.results.length;
}

async function dropPlansNote(env, taskId) {
  try {
    const n = await dropFuturePlans(env, taskId);
    return n ? `\n남은 계획 ${n}건 폐기.` : "";
  } catch (error) {
    console.error(error);
    return "\n남은 계획 정리 실패. /replan 으로 다시 만드십시오.";
  }
}

async function editTask(env, { task, ...input }) {
  if (Object.keys(input).length === 0) return "바꿀 항목을 하나 이상 입력하십시오.";
  const found = await findTask(env, task);
  if (found.error) return found.error;

  const { error, properties, changes } = await buildProperties(env, input, { allowClear: true });
  if (error) return `${error} 수정 실패.`;

  await notion(env, `pages/${task}`, "PATCH", { properties });
  let reply = `수정 완료: ${titleOf(found.page)}\n${changes.join(" | ")}`;
  if (input.status === "완료") reply += await dropPlansNote(env, task);
  else if (["due", "presentation", "exam", "hours", "remaining", "splittable"].some((k) => input[k] != null)) {
    reply += "\n계획에 반영하려면 /replan 을 실행하십시오.";
  }
  return reply;
}

async function completeTask(env, { task }) {
  const found = await findTask(env, task);
  if (found.error) return found.error;
  await notion(env, `pages/${task}`, "PATCH", {
    properties: { 상태: { status: { name: "완료" } }, "남은 작업 시간": { number: 0 } },
  });
  return `완료 처리: ${titleOf(found.page)}${await dropPlansNote(env, task)}`;
}

async function autocomplete(env, interaction) {
  const focused = interaction.data.options.find((o) => o.focused);
  const query = String(focused?.value ?? "").trim();
  if (focused?.name === "subject") {
    return (await subjectNames(env)).filter((n) => n.includes(query)).map((n) => ({ name: n, value: n }));
  }
  // /done은 미완료만, /edit은 완료된 과제도 보여준다.
  const openOnly = interaction.data.name === "done";
  const data = await queryTasks(env, { titleQuery: query, openOnly });
  return data.results.map((page) => {
    const subject = page.properties["과목"]?.select?.name;
    const due = page.properties["마감일"]?.date?.start?.slice(0, 10);
    const done = page.properties["상태"]?.status?.name === "완료" ? " - 완료" : "";
    const name = `${subject ? `[${subject}] ` : ""}${titleOf(page)}${due ? ` (${due})` : ""}`;
    return { name: name.slice(0, 100 - done.length) + done, value: page.id };
  });
}

function formatTasks(pages, hasMore) {
  const tasks = pages.map((page) => {
    const p = page.properties;
    return {
      title: titleOf(page),
      subject: p["과목"]?.select?.name,
      status: p["상태"]?.status?.name,
      due: p["마감일"]?.date?.start,
      priority: p["우선순위"]?.select?.name,
      presentation: p["발표일"]?.date?.start,
      exam: p["평가일"]?.date?.start,
      remaining: p["남은 작업 시간"]?.number,
    };
  });

  if (tasks.length === 0) return "미완료 과제 없음.";

  // 마감 임박 순, 같으면 우선순위 순. 마감일 없는 과제는 뒤로.
  tasks.sort(
    (a, b) =>
      (a.due || "9999").slice(0, 10).localeCompare((b.due || "9999").slice(0, 10)) ||
      (PRIORITY[a.priority] ?? 3) - (PRIORITY[b.priority] ?? 3),
  );

  let text = `**미완료 과제 ${tasks.length}${hasMore ? "+" : ""}건**`;
  let shown = 0;
  for (const t of tasks) {
    const info = [
      t.due ? `마감 ${t.due.slice(0, 10)}` : "마감일 없음",
      t.presentation && `발표 ${t.presentation.slice(0, 10)}`,
      t.exam && `평가 ${t.exam.slice(0, 10)}`,
      t.status,
      t.priority && `우선순위 ${t.priority}`,
      t.remaining != null && `남은 ${t.remaining}h`,
    ].filter(Boolean);
    const line = `\n${shown + 1}. ${t.subject ? `[${t.subject}] ` : ""}${t.title} | ${info.join(" | ")}`;
    if (text.length + line.length > 1900) break;
    text += line;
    shown++;
  }
  if (shown < tasks.length) text += `\n외 ${tasks.length - shown}건`;
  return text;
}

// ---------------------------------------------------------------- 공부 가능 시간

async function loadAvailability(env) {
  const data = await queryDS(env, AVAIL_DS, { page_size: 100 });
  const base = {};
  const exceptions = {};
  const ids = { base: {}, exc: {} };
  for (const page of data.results) {
    const p = page.properties;
    const hours = p["가능 시간"]?.number ?? null;
    if (p["구분"]?.select?.name === "예외") {
      const date = p["날짜"]?.date?.start?.slice(0, 10);
      if (date) {
        exceptions[date] = hours;
        ids.exc[date] = page.id;
      }
    } else {
      const day = p["요일"]?.select?.name;
      if (day) {
        base[day] = hours;
        ids.base[day] = page.id;
      }
    }
  }
  return { base, exceptions, ids };
}

function capacityOn(avail, date) {
  const exception = avail.exceptions[date];
  if (exception != null) return exception;
  return avail.base[weekdayOf(date)] ?? 0;
}

async function showSchedule(env) {
  const avail = await loadAvailability(env);
  const days = ["월", "화", "수", "목", "금", "토", "일"].map((d) => `${d} ${avail.base[d] == null ? "미설정" : `${fmtHours(avail.base[d])}h`}`);
  let out = `**공부 가능 시간 (기본)**\n${days.join(" | ")}`;
  const today = todayKST();
  const exc = Object.entries(avail.exceptions)
    .filter(([date]) => date >= today)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, h]) => `${fmtDate(date)} ${h == null ? "미설정" : `${fmtHours(h)}h`}`);
  out += exc.length ? `\n**예외**\n${exc.join(" | ")}` : "\n예외 없음.";
  if (Object.values(avail.base).some((h) => h == null)) out += "\n미설정 요일은 0시간으로 계산됩니다. `/schedule day:월 hours:2` 로 설정하십시오.";
  return out;
}

async function setSchedule(env, { day, date, hours }) {
  if (day == null && date == null && hours == null) return showSchedule(env);
  if (hours == null) return "hours(시간)를 입력하십시오. 조회는 옵션 없이 /schedule.";
  if ((day == null) === (date == null)) return "day(요일) 또는 date(날짜) 중 하나만 입력하십시오.";

  const avail = await loadAvailability(env);
  if (day != null) {
    const id = avail.ids.base[day];
    if (id) {
      await notion(env, `pages/${id}`, "PATCH", { properties: { "가능 시간": { number: hours } } });
    } else {
      await notion(env, "pages", "POST", {
        parent: { type: "data_source_id", data_source_id: AVAIL_DS },
        properties: {
          이름: { title: [{ text: { content: `${day}요일 기본` } }] },
          구분: { select: { name: "기본" } },
          요일: { select: { name: day } },
          "가능 시간": { number: hours },
        },
      });
    }
    return `설정 완료: ${day}요일 기본 ${fmtHours(hours)}h`;
  }

  const normalized = normalizeDate(date);
  if (!isValidDate(normalized)) return "date는 20261225처럼 연도까지 8자리로 작성하십시오.";
  if (normalized < todayKST()) return `${normalized}는 지난 날짜입니다. 연도를 확인하십시오.`;
  const id = avail.ids.exc[normalized];
  if (id) {
    await notion(env, `pages/${id}`, "PATCH", { properties: { "가능 시간": { number: hours } } });
  } else {
    await notion(env, "pages", "POST", {
      parent: { type: "data_source_id", data_source_id: AVAIL_DS },
      properties: {
        이름: { title: [{ text: { content: `예외 ${normalized}` } }] },
        구분: { select: { name: "예외" } },
        날짜: { date: { start: normalized } },
        "가능 시간": { number: hours },
      },
    });
  }
  return `설정 완료: ${fmtDate(normalized)} 예외 ${fmtHours(hours)}h`;
}

// ---------------------------------------------------------------- 학습 계획 행

function parsePlanRow(page) {
  const p = page.properties;
  return {
    id: page.id,
    title: p["계획명"]?.title?.map((t) => t.plain_text).join("") || "(제목 없음)",
    date: p["날짜"]?.date?.start?.slice(0, 10),
    hours: p["배정 시간"]?.number ?? 0,
    status: p["승인 상태"]?.select?.name,
    done: p["완료"]?.checkbox === true,
    memo: p["메모"]?.rich_text?.map((t) => t.plain_text).join("") || "",
    taskId: p["과제"]?.relation?.[0]?.id,
  };
}

// 폐기된 행은 제외하고 조회한다.
async function queryPlanRows(env, { from, on, status }) {
  const filters = [{ property: "승인 상태", select: { does_not_equal: "폐기" } }];
  if (from) filters.push({ property: "날짜", date: { on_or_after: from } });
  if (on) filters.push({ property: "날짜", date: { equals: on } });
  if (status) filters.push({ property: "승인 상태", select: { equals: status } });
  const data = await queryDS(env, PLANS_DS, {
    filter: { and: filters },
    sorts: [{ property: "날짜", direction: "ascending" }],
    page_size: 100,
  });
  return { rows: data.results.map(parsePlanRow), hasMore: data.has_more };
}

const setPlanStatus = (env, id, name) =>
  notion(env, `pages/${id}`, "PATCH", { properties: { "승인 상태": { select: { name } } } });

// ---------------------------------------------------------------- 과제 분석과 배정

function taskInfo(page, today) {
  const p = page.properties;
  const date = (name) => p[name]?.date?.start?.slice(0, 10) || null;
  const dates = [["마감", date("마감일")], ["발표", date("발표일")], ["평가", date("평가일")]].filter(([, d]) => d);
  const upcoming = dates.filter(([, d]) => d >= today).sort((a, b) => a[1].localeCompare(b[1]))[0];
  const remaining = p["남은 작업 시간"]?.number;
  const estimate = p["예상 소요 시간"]?.number;
  const subject = p["과목"]?.select?.name;
  const title = titleOf(page);
  return {
    id: page.id,
    title,
    subject,
    label: `${subject ? `[${subject}] ` : ""}${title}`,
    priority: p["우선순위"]?.select?.name,
    splittable: p["분할 가능"]?.checkbox === true,
    hours: remaining ?? estimate ?? null,
    hasDates: dates.length > 0,
    keyDate: upcoming?.[1] ?? null,
    keyKind: upcoming?.[0] ?? null,
    overdue: dates.length > 0 && !upcoming,
  };
}

const prio = (t) => PRIORITY[t.priority] ?? 3;

// 날짜별 가능 시간 안에서 마감 임박 순으로 채운다. 마감 하루 전까지 끝내는 것을 목표로 한다.
function buildPlan({ tasks, capacity, dates, mode }) {
  const cap = { ...capacity };
  const left = new Map(tasks.map((t) => [t.id, t.hours]));
  const added = new Map(); // "date|id" -> { date, task, hours, over }
  const put = (date, task, hours, over = false) => {
    const key = `${date}|${task.id}`;
    const cur = added.get(key);
    if (cur) {
      cur.hours += hours;
      cur.over = cur.over || over;
    } else added.set(key, { date, task, hours, over });
  };

  const order = [...tasks].sort((a, b) =>
    mode === "priority"
      ? prio(a) - prio(b) || a.lastDay.localeCompare(b.lastDay)
      : a.lastDay.localeCompare(b.lastDay) || prio(a) - prio(b),
  );

  for (const date of dates) {
    for (const task of order) {
      const rest = left.get(task.id);
      if (rest <= 0 || date > task.lastDay) continue;
      const room = cap[date];
      let amount = 0;
      if (rest <= room) amount = rest;
      else if (task.splittable) amount = Math.floor(room * 2) / 2;
      if (amount <= 0) continue;
      put(date, task, amount);
      cap[date] -= amount;
      left.set(task.id, rest - amount);
    }
  }

  const windowEnd = dates[dates.length - 1];
  let shortages = tasks
    .filter((t) => t.lastDay <= windowEnd && left.get(t.id) > 0)
    .map((t) => ({ task: t, hours: left.get(t.id) }));

  if (mode === "overload") {
    for (const { task, hours } of shortages) {
      const last = [...dates].reverse().find((d) => d <= task.lastDay) ?? dates[0];
      if (!task.splittable) {
        put(last, task, hours, true);
        continue;
      }
      let rest = hours;
      for (const d of dates.filter((x) => x <= last).reverse()) {
        if (rest <= 0) break;
        const chunk = Math.min(rest, Math.max(2, capacity[d] ?? 0));
        put(d, task, chunk, true);
        rest -= chunk;
      }
      if (rest > 0) put(last, task, rest, true);
    }
    shortages = [];
  }

  const entries = [...added.values()].sort((a, b) => a.date.localeCompare(b.date) || prio(a.task) - prio(b.task));
  return { entries, shortages };
}

// ---------------------------------------------------------------- 디스코드 컴포넌트

const button = (label, custom_id, style = 2) => ({ type: 2, style, label, custom_id });
const actionRows = (buttons) => {
  const rows = [];
  for (let i = 0; i < buttons.length && rows.length < 5; i += 5) rows.push({ type: 1, components: buttons.slice(i, i + 5) });
  return rows;
};

const clip = (content, max = 1990) => (content.length > max ? `${content.slice(0, max - 4)}\n...` : content);

// ---------------------------------------------------------------- 주간 계획 생성

function renderWeekly({ title, dates, capacity, entries, shortages, doneHours, notes }) {
  const lines = [`**${title}**`];
  for (const date of dates) {
    const day = entries.filter((e) => e.date === date);
    const used = day.reduce((s, e) => s + e.hours, 0);
    const extra = doneHours[date] ? ` | 기완료 ${fmtHours(doneHours[date])}h` : "";
    lines.push(`**${fmtDate(date)}** 가용 ${fmtHours(capacity[date])}h | 배정 ${fmtHours(used)}h${extra}`);
    for (const e of day) lines.push(`- ${e.task.label} ${fmtHours(e.hours)}h${e.over ? " (초과 배정)" : ""}`);
  }
  for (const s of shortages) {
    lines.push(`부족: ${s.task.label} - 마감 전 ${fmtHours(s.hours)}h 배정 불가 (기준일 ${s.task.keyDate} ${s.task.keyKind})`);
  }
  lines.push(...notes);
  return lines.join("\n");
}

async function weeklyFlow(env, { mode = "edf", start, force }) {
  const today = todayKST();
  const dates = Array.from({ length: 7 }, (_, i) => addDays(start, i));

  const [taskData, avail, plans] = await Promise.all([
    queryTasks(env, { openOnly: true }),
    loadAvailability(env),
    queryPlanRows(env, { from: start }),
  ]);
  if (plans.hasMore) return "계획 행이 너무 많습니다. 노션에서 오래된 계획을 정리하십시오.";

  const active = plans.rows.filter((r) => !r.done);
  if (!force && active.some((r) => r.status === "승인")) {
    return {
      content: `${fmtDate(start)}부터 이미 승인된 계획이 있습니다. 덮어쓰면 승인된 계획과 초안이 폐기되고 새 초안이 만들어집니다. (완료한 항목은 유지)`,
      components: actionRows([button("덮어쓰기", `gen:${mode}:${start}:1`, 4), button("취소", "cancel")]),
    };
  }

  const capacity = Object.fromEntries(dates.map((d) => [d, capacityOn(avail, d)]));
  if (dates.every((d) => capacity[d] <= 0)) {
    return "이번 기간 공부 가능 시간이 모두 0입니다. `/schedule day:월 hours:2` 로 설정하십시오. 계획을 만들지 않았습니다.";
  }
  const doneHours = {};
  for (const r of plans.rows) if (r.done) doneHours[r.date] = (doneHours[r.date] ?? 0) + r.hours;
  for (const d of dates) capacity[d] = Math.max(0, capacity[d] - (doneHours[d] ?? 0));

  const notes = [];
  const tasks = [];
  let noDate = 0;
  let noHours = 0;
  for (const page of taskData.results) {
    const t = taskInfo(page, today);
    if (!t.hasDates) noDate++;
    else if (t.hours == null) noHours++;
    else if (t.hours > 0) {
      t.lastDay = t.keyDate ? (addDays(t.keyDate, -1) > start ? addDays(t.keyDate, -1) : start) : start;
      tasks.push(t);
    }
  }
  if (taskData.has_more) notes.push("과제가 100건을 넘어 일부만 반영했습니다.");
  if (noDate) notes.push(`제외 ${noDate}건: 마감/발표/평가일 없음`);
  if (noHours) notes.push(`제외 ${noHours}건: 소요 시간 없음`);
  const overdue = tasks.filter((t) => t.overdue);
  if (overdue.length) notes.push(`기한 지난 과제 ${overdue.length}건은 첫날부터 배정함: ${overdue.map((t) => t.label).join(", ")}`);

  const { entries, shortages } = buildPlan({ tasks, capacity, dates, mode });
  if (entries.length + active.length > WRITE_LIMIT) {
    return `계획 행이 ${entries.length}건 생성되고 ${active.length}건이 폐기되어야 하는데 무료 플랜 호출 제한을 넘습니다. 아무것도 변경하지 않았습니다. 완료 처리 안 된 과제를 정리한 뒤 다시 시도하십시오.`;
  }

  // 새 초안을 먼저 만들고, 성공한 뒤에 이전 행을 폐기한다.
  await inBatches(entries, (e) =>
    notion(env, "pages", "POST", {
      parent: { type: "data_source_id", data_source_id: PLANS_DS },
      properties: {
        계획명: { title: [{ text: { content: e.task.label.slice(0, 200) } }] },
        날짜: { date: { start: e.date } },
        과제: { relation: [{ id: e.task.id }] },
        "배정 시간": { number: e.hours },
        "승인 상태": { select: { name: "초안" } },
        ...(e.over ? { 메모: { rich_text: [{ text: { content: "초과 배정" } }] } } : {}),
      },
    }),
  );
  await inBatches(active, (r) => setPlanStatus(env, r.id, "폐기"));

  const modeLabel = { edf: "마감 임박순", priority: "우선순위 우선", overload: "초과 배정 적용" }[mode];
  const content = clip(
    renderWeekly({
      title: `학습 계획 초안 ${fmtDate(dates[0])} ~ ${fmtDate(dates[6])} (${modeLabel})`,
      dates,
      capacity,
      entries,
      shortages,
      doneHours,
      notes,
    }),
  );
  if (entries.length === 0) return `${content}\n배정할 항목이 없습니다.`;

  const buttons = shortages.length
    ? [
        button("초과 배정", `gen:overload:${start}:1`, 1),
        button("우선순위 우선", `gen:priority:${start}:1`, 1),
        button("그대로 승인", "ok", 3),
        button("폐기", "no", 4),
      ]
    : [button("승인", "ok", 3), button("폐기", "no", 4)];
  return { content, components: actionRows(buttons) };
}

async function approveDrafts(env, interaction) {
  const { rows, hasMore } = await queryPlanRows(env, { from: todayKST(), status: "초안" });
  if (hasMore || rows.length > WRITE_LIMIT) return { content: "처리할 초안이 너무 많습니다. /replan 으로 다시 생성하십시오." };
  await inBatches(rows, (r) => setPlanStatus(env, r.id, "승인"));
  return appendNote(interaction, `승인 완료: ${rows.length}건. /today 로 오늘 계획을 확인하십시오.`);
}

async function discardDrafts(env, interaction) {
  const { rows, hasMore } = await queryPlanRows(env, { from: todayKST(), status: "초안" });
  if (hasMore || rows.length > WRITE_LIMIT) return { content: "처리할 초안이 너무 많습니다. /replan 으로 다시 생성하십시오." };
  await inBatches(rows, (r) => setPlanStatus(env, r.id, "폐기"));
  return appendNote(interaction, `폐기 완료: 초안 ${rows.length}건.`);
}

// 버튼이 달린 원래 메시지 내용은 남기고 결과를 덧붙인다.
function appendNote(interaction, note) {
  const original = interaction?.message?.content ?? "";
  const room = 1990 - note.length - 2;
  return { content: `${original.length > room ? `${original.slice(0, room - 4)}\n...` : original}\n\n**${note}**`, components: [] };
}

// ---------------------------------------------------------------- 오늘 계획과 완료 처리

function renderToday(rows, date, drafts) {
  if (rows.length === 0) {
    return { content: drafts ? `오늘 계획은 아직 미승인 상태입니다. /weekly 로 만든 초안을 승인하십시오.` : "오늘 배정된 계획 없음. /weekly 로 계획을 만드십시오." };
  }
  const total = rows.reduce((s, r) => s + r.hours, 0);
  const done = rows.filter((r) => r.done).reduce((s, r) => s + r.hours, 0);
  const lines = [`**오늘 계획 ${fmtDate(date)}**`];
  rows.forEach((r, i) => lines.push(`${i + 1}. ${r.title} | ${fmtHours(r.hours)}h${r.memo ? ` | ${r.memo}` : ""}${r.done ? " | 완료" : ""}`));
  lines.push(`합계 ${fmtHours(total)}h | 완료 ${fmtHours(done)}h`);
  if (drafts) lines.push("미승인 초안이 더 있습니다.");
  const buttons = rows.map((r, i) => (r.done ? null : button(`완료 ${i + 1}`, `pd:${r.id}`, 3))).filter(Boolean);
  return { content: clip(lines.join("\n")), components: actionRows(buttons) };
}

async function todayView(env) {
  const today = todayKST();
  const { rows } = await queryPlanRows(env, { on: today });
  const approved = rows.filter((r) => r.status === "승인");
  return renderToday(approved, today, rows.some((r) => r.status === "초안"));
}

async function completePlanEntry(env, planId) {
  if (!UUID_RE.test(planId)) return "잘못된 버튼입니다.";
  const page = await notion(env, `pages/${planId}`);
  if (!sameId(page.parent?.data_source_id, PLANS_DS)) return "학습 계획 DB의 항목이 아님.";
  const row = parsePlanRow(page);

  let note = "";
  if (!row.done) {
    await notion(env, `pages/${planId}`, "PATCH", { properties: { 완료: { checkbox: true } } });
    if (row.taskId) {
      const task = await notion(env, `pages/${row.taskId}`);
      const info = taskInfo(task, todayKST());
      const status = task.properties["상태"]?.status?.name;
      if (info.hours != null) {
        const next = Math.max(0, info.hours - row.hours);
        const properties = { "남은 작업 시간": { number: next } };
        if (next === 0) properties["상태"] = { status: { name: "완료" } };
        else if (status === "시작 전") properties["상태"] = { status: { name: "진행 중" } };
        await notion(env, `pages/${row.taskId}`, "PATCH", { properties });
        note = next === 0 ? `${info.label} 전체 완료.` : `${info.label} 남은 ${fmtHours(next)}h.`;
        if (next === 0) note += await dropPlansNote(env, row.taskId);
      }
    }
  }
  const view = await todayView(env);
  return { ...view, content: clip(`${note ? `${note}\n\n` : ""}${view.content}`) };
}

// ---------------------------------------------------------------- 일일/주간 자동 보고

async function dailyReport(env) {
  const today = todayKST();
  const [taskData, plans] = await Promise.all([queryTasks(env, { openOnly: true }), queryPlanRows(env, { on: today })]);
  const approved = plans.rows.filter((r) => r.status === "승인");
  const view = renderToday(approved, today, plans.rows.some((r) => r.status === "초안"));

  const soon = addDays(today, 3);
  const tasks = taskData.results.map((p) => taskInfo(p, today));
  const upcoming = tasks.filter((t) => t.keyDate && t.keyDate <= soon).sort((a, b) => a.keyDate.localeCompare(b.keyDate));
  const overdue = tasks.filter((t) => t.overdue);

  let content = `**일일 보고 ${fmtDate(today)}**\n${view.content}`;
  if (upcoming.length) content += `\n\n**3일 내 일정**\n${upcoming.map((t) => `- ${t.label} | ${t.keyKind} ${fmtDate(t.keyDate)}`).join("\n")}`;
  if (overdue.length) content += `\n\n**기한 지난 과제**\n${overdue.map((t) => `- ${t.label}`).join("\n")}`;
  return { content: clip(content), components: view.components ?? [] };
}

async function postToChannel(env, { content, components = [] }) {
  const channel = env.DISCORD_CHANNEL_ID?.trim();
  if (!channel) throw new Error("DISCORD_CHANNEL_ID 시크릿이 설정되지 않았습니다.");
  const res = await fetch(`https://discord.com/api/v10/channels/${channel}/messages`, {
    method: "POST",
    headers: {
      Authorization: `Bot ${env.DISCORD_BOT_TOKEN.trim()}`,
      "Content-Type": "application/json",
      "User-Agent": USER_AGENT,
    },
    body: JSON.stringify({ content: clip(content), components, allowed_mentions: { parse: [] } }),
  });
  if (!res.ok) throw new Error(`채널 전송 실패 (${res.status}). 채널 ID와 봇 권한을 확인하십시오.`);
}

async function runScheduled(env, kind) {
  const result = kind === "weekly" ? await weeklyFlow(env, { start: addDays(todayKST(), 1), force: false }) : await dailyReport(env);
  await postToChannel(env, typeof result === "string" ? { content: result } : result);
}

const withBudget = (env) => ({ ...env, budget: { n: 0 } });

// ---------------------------------------------------------------- 디스코드 응답

async function runAndReply(interaction, job, { component = false } = {}) {
  let result;
  try {
    result = await job();
  } catch (error) {
    console.error(error);
    result = component
      ? { content: clip(`${interaction.message?.content ?? ""}\n\n에러: ${error.message}`), components: interaction.message?.components ?? [] }
      : `에러: ${error.message}`;
  }
  const { content, components = [] } = typeof result === "string" ? { content: result } : result;
  const url = `https://discord.com/api/v10/webhooks/${interaction.application_id}/${interaction.token}/messages/@original`;
  const res = await fetch(url, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", "User-Agent": USER_AGENT },
    body: JSON.stringify({ content: clip(content), components, allowed_mentions: { parse: [] } }),
  });
  if (!res.ok) console.error("Discord reply failed", res.status);
}

const privateReply = (content) => Response.json({ type: 4, data: { content, flags: 64 } });

function componentJob(env, interaction) {
  const [kind, ...rest] = String(interaction.data?.custom_id ?? "").split(":");
  const today = todayKST();
  if (kind === "ok") return () => approveDrafts(env, interaction);
  if (kind === "no") return () => discardDrafts(env, interaction);
  if (kind === "cancel") return () => appendNote(interaction, "취소했습니다.");
  if (kind === "pd") return () => completePlanEntry(env, rest[0]);
  if (kind === "gen") {
    const [mode, start, force] = rest;
    if (!["edf", "priority", "overload"].includes(mode) || !isValidDate(start)) return null;
    return () => weeklyFlow(env, { mode, start: start < today ? today : start, force: force === "1" });
  }
  return null;
}

async function handleInteraction(request, env, ctx) {
  const body = await request.text();
  if (!(await verifyDiscord(request, body, env.DISCORD_PUBLIC_KEY))) {
    return new Response("invalid request signature", { status: 401 });
  }

  const interaction = JSON.parse(body);
  if (interaction.type === 1) return Response.json({ type: 1 });

  const userId = interaction.member?.user?.id ?? interaction.user?.id;
  const allowed = Boolean(userId) && userId === env.DISCORD_USER_ID?.trim();

  // 입력 중 자동완성
  if (interaction.type === 4) {
    let choices = [];
    if (allowed) {
      try {
        choices = (await autocomplete(withBudget(env), interaction)).slice(0, 25);
      } catch (error) {
        console.error(error);
      }
    }
    return Response.json({ type: 8, data: { choices } });
  }

  if (!allowed) return privateReply("권한 없음.");
  const jobEnv = withBudget(env);

  // 버튼 클릭: 원래 메시지를 갱신한다.
  if (interaction.type === 3) {
    const job = componentJob(jobEnv, interaction);
    if (!job) return privateReply("알 수 없는 버튼입니다.");
    ctx.waitUntil(runAndReply(interaction, job, { component: true }));
    return Response.json({ type: 6 });
  }

  const input = Object.fromEntries((interaction.data?.options ?? []).map((o) => [o.name, o.value]));
  const today = todayKST();
  const jobs = {
    ping: () => syncCommands(jobEnv),
    help: () => HELP_TEXT,
    tasks: () => listTasks(jobEnv),
    add: () => addTask(jobEnv, input),
    edit: () => editTask(jobEnv, input),
    done: () => completeTask(jobEnv, input),
    schedule: () => setSchedule(jobEnv, input),
    today: () => todayView(jobEnv),
    weekly: () => weeklyFlow(jobEnv, { start: today, force: false }),
    replan: () => weeklyFlow(jobEnv, { start: today, force: true }),
    report: async () => {
      await runScheduled(jobEnv, input.kind === "주간" ? "weekly" : "daily");
      return `${input.kind} 보고를 채널로 전송했습니다.`;
    },
  };
  const job = interaction.type === 2 && jobs[interaction.data.name];
  if (!job) return privateReply("알 수 없는 명령어입니다.");

  // 먼저 "처리 중"을 보내고(3초 제한), 결과는 나중에 채운다. 결과는 채널에 남아 모든 기기에서 보인다.
  ctx.waitUntil(runAndReply(interaction, job));
  return Response.json({ type: 5 });
}

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (pathname === "/interactions" && request.method === "POST") {
      return handleInteraction(request, env, ctx);
    }
    return new Response("StudyFlow Worker is running!");
  },

  // wrangler.jsonc의 cron 설정에 따라 실행된다. (UTC 기준)
  async scheduled(event, env, ctx) {
    const kind = event.cron === "0 11 * * 0" ? "weekly" : "daily";
    ctx.waitUntil(
      runScheduled(withBudget(env), kind).catch(async (error) => {
        console.error(error);
        try {
          await postToChannel(env, { content: `자동 ${kind === "weekly" ? "주간" : "일일"} 보고 실패: ${error.message}` });
        } catch (inner) {
          console.error(inner);
        }
      }),
    );
  },
};
