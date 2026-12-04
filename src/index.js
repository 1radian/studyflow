const NOTION_VERSION = "2025-09-03";
const TASKS_DS = "42a60586-8a29-8009-9cf8-000bf01c35a6";
const USER_AGENT = "DiscordBot (https://github.com/1radian/studyflow, 0.3)";
const PRIORITY = { 높음: 0, 보통: 1, 낮음: 2 };

const COMMANDS = [
  { name: "ping", description: "연결 확인 및 명령어 동기화" },
  { name: "tasks", description: "미완료 과제 조회" },
  {
    name: "add",
    description: "새 과제 등록",
    options: [
      { type: 3, name: "title", description: "과제명", required: true, max_length: 100 },
      { type: 3, name: "subject", description: "과목", required: true, autocomplete: true },
      { type: 3, name: "due", description: "마감일 8자리 (예: 20261215)" },
      { type: 3, name: "priority", description: "우선순위 (기본: 보통)", choices: ["높음", "보통", "낮음"].map((v) => ({ name: v, value: v })) },
      { type: 10, name: "hours", description: "예상 소요 시간 (hour, 30분 = 0.5)", min_value: 0.5, max_value: 100 },
    ],
  },
  {
    name: "done",
    description: "과제 완료 처리",
    options: [{ type: 3, name: "task", description: "완료한 과제", required: true, autocomplete: true }],
  },
];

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

function queryOpenTasks(env, titleQuery) {
  const notDone = { property: "상태", status: { does_not_equal: "완료" } };
  return notion(env, `data_sources/${TASKS_DS}/query`, "POST", {
    filter: titleQuery ? { and: [notDone, { property: "과제명", title: { contains: titleQuery } }] } : notDone,
    sorts: [{ property: "마감일", direction: "ascending" }],
    page_size: 100,
  });
}

async function listTasks(env) {
  const data = await queryOpenTasks(env);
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

const todayKST = () => new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);

async function addTask(env, input) {
  const title = input.title.trim();
  const due = input.due?.trim().replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3");
  const priority = input.priority || "보통";
  if (!title) return "과제명이 비었습니다. 등록 실패.";
  if (due && !isValidDate(due)) return "마감일은 20261215처럼 연도까지 8자리로 작성하십시오. 등록 실패.";
  if (due && due < todayKST()) return `${due}는 지난 날짜입니다. 연도를 확인하십시오. 등록 실패.`;

  const subjects = await subjectNames(env);
  if (!subjects.includes(input.subject)) return `존재하지 않는 과목입니다. 목록에서 고르십시오.: ${subjects.join(", ")}`;

  const properties = {
    과제명: { title: [{ text: { content: title } }] },
    과목: { select: { name: input.subject } },
    우선순위: { select: { name: priority } },
  };
  if (due) properties["마감일"] = { date: { start: due } };
  if (input.hours != null) {
    properties["예상 소요 시간"] = { number: input.hours };
    properties["남은 작업 시간"] = { number: input.hours };
  }
  await notion(env, "pages", "POST", { parent: { type: "data_source_id", data_source_id: TASKS_DS }, properties });

  const info = [due ? `마감 ${due}` : "마감일 없음", `우선순위 ${priority}`, input.hours != null && `예상 ${input.hours}h`];
  return `등록 완료: [${input.subject}] ${title} | ${info.filter(Boolean).join(" | ")}`;
}

async function completeTask(env, input) {
  const id = input.task;
  if (!/^[0-9a-f]{8}-?(?:[0-9a-f]{4}-?){3}[0-9a-f]{12}$/i.test(id)) return "자동완성 목록에서 과제를 고르십시오.";

  const page = await notion(env, `pages/${id}`);
  if (page.parent?.data_source_id?.replaceAll("-", "") !== TASKS_DS.replaceAll("-", "")) {
    return "과제 관리 DB의 항목이 아님.";
  }
  await notion(env, `pages/${id}`, "PATCH", {
    properties: { 상태: { status: { name: "완료" } }, "남은 작업 시간": { number: 0 } },
  });
  return `완료 처리: ${titleOf(page)}`;
}

async function autocomplete(env, interaction) {
  const focused = interaction.data.options.find((o) => o.focused);
  const query = String(focused?.value ?? "").trim();
  if (interaction.data.name === "add") {
    return (await subjectNames(env)).filter((n) => n.includes(query)).map((n) => ({ name: n, value: n }));
  }
  const data = await queryOpenTasks(env, query);
  return data.results.map((page) => {
    const subject = page.properties["과목"]?.select?.name;
    const due = page.properties["마감일"]?.date?.start?.slice(0, 10);
    const name = `${subject ? `[${subject}] ` : ""}${titleOf(page)}${due ? ` (${due})` : ""}`;
    return { name: name.slice(0, 100), value: page.id };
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

async function runAndReply(interaction, job) {
  let content;
  try {
    content = await job();
  } catch (error) {
    console.error(error);
    content = `에러: ${error.message}`;
  }
  const url = `https://discord.com/api/v10/webhooks/${interaction.application_id}/${interaction.token}/messages/@original`;
  const res = await fetch(url, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", "User-Agent": USER_AGENT },
    body: JSON.stringify({ content, allowed_mentions: { parse: [] } }),
  });
  if (!res.ok) console.error("Discord reply failed", res.status);
}

const privateReply = (content) => Response.json({ type: 4, data: { content, flags: 64 } });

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
        choices = (await autocomplete(env, interaction)).slice(0, 25);
      } catch (error) {
        console.error(error);
      }
    }
    return Response.json({ type: 8, data: { choices } });
  }

  if (!allowed) return privateReply("권한 없음.");

  const input = Object.fromEntries((interaction.data?.options ?? []).map((o) => [o.name, o.value]));
  const jobs = {
    ping: () => syncCommands(env),
    tasks: () => listTasks(env),
    add: () => addTask(env, input),
    done: () => completeTask(env, input),
  };
  const job = interaction.type === 2 && jobs[interaction.data.name];
  if (!job) return privateReply("알 수 없는 명령어입니다.");

  // 먼저 "처리 중"을 보내고(3초 제한), 결과는 나중에 채운다. flags 64 = 나만 보기
  ctx.waitUntil(runAndReply(interaction, job));
  return Response.json({ type: 5, data: { flags: 64 } });
}

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (pathname === "/interactions" && request.method === "POST") {
      return handleInteraction(request, env, ctx);
    }
    return new Response("StudyFlow Worker is running!");
  },
};
