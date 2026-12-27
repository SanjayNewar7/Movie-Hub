import { getStore } from "@netlify/blobs";

const headers = {
  "Content-Type": "application/json", "Cache-Control": "no-store",
  "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
};
const json = (status, body) => new Response(JSON.stringify(body), { status, headers });
const idPattern = /^[a-zA-Z0-9_-]{16,80}$/;
const moviePattern = /^movie_[a-zA-Z0-9_-]{1,80}$/;
const dayKey = date => date.toISOString().slice(0, 10);
const safeDays = value => value === "all" ? "all" : [1, 2, 7, 28].includes(Number(value)) ? Number(value) : 28;
const keepRecent = (ids, id) => [...ids.filter(item => item !== id), id].slice(-120);

export default async req => {
  if (req.method === "OPTIONS") return new Response("", { status: 204, headers });
  const url = new URL(req.url);
  const store = getStore({ name: "app-activity", consistency: "strong" });
  const installationStore = getStore({ name: "app-installations", consistency: "strong" });
  try {
    if (req.method === "POST") {
      if (Number(req.headers.get("content-length")) > 2048) return json(413, { error: "Too large" });
      const body = await req.json();
      const { installationId, eventId, event, movieId } = body;
      if (!idPattern.test(installationId || "") || !idPattern.test(eventId || "") ||
          !["heartbeat", "watch"].includes(event) ||
          (event === "watch" && !moviePattern.test(movieId || ""))) {
        return json(400, { error: "Invalid event" });
      }
      const seconds = event === "heartbeat" ? Number(body.seconds) : 0;
      if (event === "heartbeat" && (!Number.isInteger(seconds) || seconds < 1 || seconds > 120)) {
        return json(400, { error: "Invalid duration" });
      }
      const now = new Date();
      const day = dayKey(now); // Server time prevents client-created future dates.
      const key = `${day}/${installationId}`;
      const existing = await store.get(key, { type: "json" });
      const previous = existing || {
        installationId, day, firstSeenAt: now.toISOString(), seconds: 0,
        recentEventIds: [], watches: {},
      };
      if (!previous.recentEventIds.includes(eventId)) {
        if (!existing && !await installationStore.get(installationId, { type: "json" })) {
          await installationStore.setJSON(installationId, { firstSeenAt: now.toISOString() });
        }
        previous.recentEventIds = keepRecent(previous.recentEventIds, eventId);
        if (event === "heartbeat") previous.seconds = Math.min(previous.seconds + seconds, 86400);
        else previous.watches[movieId] = (previous.watches[movieId] || 0) + 1;
        previous.lastSeenAt = now.toISOString();
        await store.setJSON(key, previous);
      }
      if (event === "heartbeat") {
        const summaryStore = getStore({ name: "audience-activity", consistency: "strong" });
        const summary = await summaryStore.get(installationId, { type: "json" }) || { days: {} };
        const cutoff = dayKey(new Date(now.getTime() - 27 * 86400000));
        summary.days = Object.fromEntries(Object.entries(summary.days || {})
          .filter(([date]) => date >= cutoff));
        summary.days[day] = previous.seconds;
        await summaryStore.setJSON(installationId, summary);
      }
      return json(200, { success: true });
    }

    if (req.method === "GET") {
      const password = process.env.ADMIN_PASSWORD;
      if (!password || req.headers.get("authorization") !== `Bearer ${password}`) return json(401, { error: "Unauthorized" });
      const days = safeDays(url.searchParams.get("days"));
      const likesDays = ["all", "1", "2", "28"].includes(url.searchParams.get("likesDays"))
        ? url.searchParams.get("likesDays") : "all";
      const today = new Date();
      const dates = days === "all"
        ? [...new Set((await store.list()).blobs.map(({ key }) => key.slice(0, 10)))].filter(day => /^\d{4}-\d{2}-\d{2}$/.test(day)).sort()
        : Array.from({ length: days }, (_, i) => dayKey(new Date(Date.UTC(
          today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - (days - 1 - i)))));
      const pages = await Promise.all(dates.map(async day => {
        const { blobs } = await store.list({ prefix: `${day}/` });
        return Promise.all(blobs.map(({ key }) => store.get(key, { type: "json" })));
      }));
      const movieIndex = await getStore({ name: "movies", consistency: "strong" }).get("movies_index", { type: "json" }) || [];
      const movieMap = new Map(movieIndex.map(movie => [movie.id, movie]));
      const likesStore = getStore({ name: "movie-likes", consistency: "strong" });
      const { blobs: likeBlobs } = await likesStore.list();
      const likes = await Promise.all(likeBlobs.map(({ key }) => likesStore.get(key, { type: "json" })));
      const counts = new Map();
      const genres = new Map();
      const unique = new Set();
      let seconds = 0, watchStarts = 0;
      const series = dates.map((day, index) => {
        const items = pages[index].filter(Boolean);
        for (const item of items) {
          unique.add(item.installationId);
          seconds += Number(item.seconds) || 0;
          for (const [movieId, count] of Object.entries(item.watches || {})) {
            if (!movieMap.has(movieId)) continue;
            watchStarts += count;
            const genre = movieMap.get(movieId).genre || "Other";
            genres.set(genre, (genres.get(genre) || 0) + count);
          }
        }
        return { day, active: items.length, hours: Math.round(items.reduce((sum, item) => sum + (item.seconds || 0), 0) / 360) / 10 };
      });
      const cutoff = dates[0] || dayKey(today);
      const likedCutoff = dayKey(new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(),
        today.getUTCDate() - (Number(likesDays) - 1 || 0))));
      for (const item of likes.filter(Boolean)) {
        for (const movieId of item.movieIds || []) {
          if (!movieMap.has(movieId)) continue;
          const likedAt = item.likedAt?.[movieId];
          if (likesDays !== "all" && (!likedAt || likedAt.slice(0, 10) < likedCutoff)) continue;
          counts.set(movieId, (counts.get(movieId) || 0) + 1);
        }
      }
      const { blobs: installationBlobs } = await installationStore.list();
      const installs = (await Promise.all(installationBlobs.map(({ key }) => installationStore.get(key, { type: "json" })))).filter(Boolean);
      const firstSeenDays = installs.map(item => item.firstSeenAt?.slice(0, 10)).filter(Boolean);
      let cumulative = firstSeenDays.filter(day => day < cutoff).length;
      for (const point of series) {
        point.new = firstSeenDays.filter(day => day === point.day).length;
        cumulative += point.new;
        point.cumulative = cumulative;
      }
      return json(200, {
        days, activeInstalls: unique.size, totalHours: Math.round(seconds / 360) / 10,
        watchStarts, series,
        topGenres: [...genres].map(([title, count]) => ({ title, count })).sort((a, b) => b.count - a.count).slice(0, 10),
        mostLiked: [...counts].map(([movieId, count]) => ({ movieId, title: movieMap.get(movieId).title, count }))
          .sort((a, b) => b.count - a.count).slice(0, 10),
        newInstalls: firstSeenDays.filter(day => day >= cutoff).length,
        note: "Active installs are distinct anonymous installations seen in the selected window, not Play Store download or uninstall totals. Watch counts are playback starts, not completed movies. Counts begin when this app version reaches users.",
      });
    }
    return json(405, { error: "Method not allowed" });
  } catch (error) {
    console.error("Analytics error", error);
    return json(500, { error: "Analytics unavailable" });
  }
};

export const config = { path: "/api/analytics" };
