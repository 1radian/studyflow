const NOTION_VERSION = "2025-09-03";
const TASKS_DS = "42a60586-8a29-8009-9cf8-000bf01c35a6";
const USER_AGENT = "DiscordBot (https://github.com/1radian/studyflow, 0.2)";
const PRIORITY = { 높음: 0, 보통: 1, 낮음: 2 };

const COMMANDS = [
  { name: "ping", description: "연결 확인 및 명령어 동기화" },
  { name: "tasks", description: "미완료 과제 조회" },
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

async function listTasks(env) {
  const res = await fetch(`https://api.notion.com/v1/data_sources/${TASKS_DS}/query`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.NOTION_TOKEN.trim()}`,
      "Notion-Version": NOTION_VERSION,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      filter: { property: "상태", status: { does_not_equal: "완료" } },
      sorts: [{ property: "마감일", direction: "ascending" }],
      page_size: 100,
    }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`Notion 조회 실패 (${res.status} ${data.code})`);
  return formatTasks(data.results, data.has_more);
}

function formatTasks(pages, hasMore) {
  const tasks = pages.map((page) => {
    const p = page.properties;
    return {
      title: p["과제명"]?.title?.map((t) => t.plain_text).join("") || "(제목 없음)",
      subject: p["과목"]?.select?.name,
      status: p["상태"]?.status?.name,
      due: p["마감일"]?.date?.start,
      priority: p["우선순위"]?.select?.name,
      remaining: p["남은 작업 시간"]?.number,
    };
  });

  if (tasks.length === 0) return "미완료 과제 없다.";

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
  if (!userId || userId !== env.DISCORD_USER_ID?.trim()) {
    return privateReply("권한 없다.");
  }

  const jobs = { ping: () => syncCommands(env), tasks: () => listTasks(env) };
  const job = interaction.type === 2 && jobs[interaction.data.name];
  if (!job) return privateReply("알 수 없는 명령어다.");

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
