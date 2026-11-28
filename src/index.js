export default {
  async fetch(request, env) {
    return new Response("StudyFlow Worker is running!", {
      status: 200,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
      },
    });
  },
};
