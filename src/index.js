const COMMANDS = [{ name: "ping", description: "StudyFlow 연결 확인" }];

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

async function handleInteraction(request, env) {
  const body = await request.text();
  if (!(await verifyDiscord(request, body, env.DISCORD_PUBLIC_KEY))) {
    return new Response("invalid request signature", { status: 401 });
  }

  const interaction = JSON.parse(body);

  // Discord의 엔드포인트 확인 요청
  if (interaction.type === 1) {
    return Response.json({ type: 1 });
  }

  if (interaction.type === 2 && interaction.data.name === "ping") {
    return Response.json({ type: 4, data: { content: "pong. StudyFlow 작동 중." } });
  }

  return Response.json({ type: 4, data: { content: "알 수 없는 명령어다." } });
}

async function registerCommands(env) {
  const url = `https://discord.com/api/v10/applications/${env.DISCORD_APP_ID.trim()}/guilds/${env.DISCORD_GUILD_ID.trim()}/commands`;
  const res = await fetch(url, {
    method: "PUT",
    headers: {
      Authorization: `Bot ${env.DISCORD_BOT_TOKEN.trim()}`,
      "Content-Type": "application/json",
      "User-Agent": "DiscordBot (https://github.com/1radian/studyflow, 0.1)",
    },
    body: JSON.stringify(COMMANDS),
  });
  const data = await res.json().catch(() => null);
  return Response.json(
    res.ok ? { ok: true, registered: data.map((c) => c.name) } : { ok: false, status: res.status, message: data?.message },
  );
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);

    if (pathname === "/interactions" && request.method === "POST") {
      return handleInteraction(request, env);
    }

    // 임시 경로: 명령어 등록 후 삭제
    if (pathname === "/register") {
      return registerCommands(env);
    }

    return new Response("StudyFlow Worker is running!");
  },
};
