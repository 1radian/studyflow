const NOTION_VERSION = "2025-09-03";

const DATA_SOURCES = {
  tasks: "42a60586-8a29-8009-9cf8-000bf01c35a6",
  availability: "42a60586-8a29-80a7-adcb-000b9849d16e",
  plans: "42c60586-8a29-819c-8704-000bbddeb7da",
};

async function queryDataSource(env, id) {
  const res = await fetch(`https://api.notion.com/v1/data_sources/${id}/query`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.NOTION_TOKEN}`,
      "Notion-Version": NOTION_VERSION,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ page_size: 100 }),
  });

  const data = await res.json();

  if (!res.ok) {
    return { ok: false, status: res.status, code: data.code };
  }

  return { ok: true, count: data.results.length, hasMore: data.has_more };
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);

    if (pathname === "/notion-test") {
      if (!env.NOTION_TOKEN) {
        return Response.json({ ok: false, error: "NOTION_TOKEN missing" }, { status: 500 });
      }

      const result = {};
      for (const [name, id] of Object.entries(DATA_SOURCES)) {
        result[name] = await queryDataSource(env, id);
      }
      return Response.json(result);
    }

    return new Response("StudyFlow Worker is running!");
  },
};
