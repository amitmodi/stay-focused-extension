export const DEFAULT_APPROVED_YOUTUBE_VIDEOS = Object.freeze(["U9mJuUkhUzk", "hS1YqcewH0c"]);
export const MAX_APPROVED_YOUTUBE_VIDEOS = 100;
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const YOUTUBE_HOSTS = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be", "www.youtu.be"]);

export function youtubeVideo(value) {
  try {
    const url = new URL(value);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password ||
        (url.port && !["80", "443"].includes(url.port)) || !YOUTUBE_HOSTS.has(url.hostname.toLowerCase())) return null;
    const path = url.pathname.split("/").filter(Boolean);
    let id;
    if (url.hostname.endsWith("youtu.be") && path.length === 1) id = path[0];
    else if (url.pathname === "/watch" && url.searchParams.getAll("v").length === 1) id = url.searchParams.get("v");
    else if (["live", "embed"].includes(path[0]) && path.length === 2) id = path[1];
    if (!VIDEO_ID.test(id || "")) return null;
    return { id, url: `https://www.youtube.com/watch?v=${id}` };
  } catch { return null; }
}

export function parseApprovedVideo(value) {
  if (typeof value !== "string") throw new Error("Use a YouTube video link or its 11-character video ID.");
  const input = value.trim();
  const id = VIDEO_ID.test(input) ? input : youtubeVideo(input)?.id;
  if (!id) throw new Error("Use a YouTube watch, live, or short-link URL. Shorts and playlists are not supported.");
  return id;
}

export function isYouTubePage(value) {
  try {
    const url = new URL(value);
    return ["https:", "http:"].includes(url.protocol) && YOUTUBE_HOSTS.has(url.hostname.toLowerCase());
  } catch { return false; }
}

export function shortsSignal(metadata, hints = {}) {
  return hints.isShort === true || (Number.isFinite(hints.durationSeconds) && hints.durationSeconds > 0 && hints.durationSeconds < 60) ||
    /(?:^|\s)#shorts?\b/i.test(metadata?.title || "");
}

const ENTERTAINMENT = /\b(stand[ -]?up|comedy|comedian|funny|pranks?|mukbang|recipes?|cooking|food|street food|restaurant|vlogs?|music video|reaction video|roast battle)\b/i;
const DEVELOPER_TOPICS = /\b(devday|developers?|programming|coding|software engineering|machine learning|deep learning|neural networks?|language models?|llms?|api|sdk|pytorch|tensorflow|javascript|typescript|python|rust|kubernetes|sql|databases?|algorithms?|distributed systems|system design|prompt engineering|retrieval augmented generation|fine[ -]?tuning)\b/i;

export function classifyYouTubeVideo(videoId, metadata, settings) {
  if (settings.youtubeApprovedVideos.includes(videoId)) return { allowed: true, reason: "approved-video" };
  if (!metadata || typeof metadata.title !== "string" || !metadata.title.trim()) return { allowed: false, reason: "unverified-video" };
  const title = metadata.title.slice(0, 500);
  if (ENTERTAINMENT.test(title)) return { allowed: false, reason: "entertainment-video" };
  let official = false;
  try {
    const channel = new URL(metadata.author_url);
    official = channel.protocol === "https:" && ["youtube.com", "www.youtube.com"].includes(channel.hostname) &&
      channel.pathname.replace(/\/$/, "").toLowerCase() === "/@openai";
  } catch { /* Missing channel identity is not an approval. */ }
  if (official) return { allowed: true, reason: "official-openai" };
  if (settings.youtubeScope === "developer" && DEVELOPER_TOPICS.test(title)) return { allowed: true, reason: "developer-topic" };
  return { allowed: false, reason: "unapproved-video" };
}

// Metadata comes only from YouTube, with no cookies and no third-party service.
// Cache is bounded and lives only in this worker; viewing history is not saved.
export function createYouTubeChecker(fetchMetadata = (url, options) => globalThis.fetch(url, options)) {
  const cache = new Map();
  return async (videoId, settings) => {
    const explicit = classifyYouTubeVideo(videoId, null, settings);
    if (explicit.allowed) return explicit;
    const cached = cache.get(videoId);
    let metadata = cached?.expires > Date.now() ? cached.metadata : null;
    if (!metadata) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 6000);
      try {
        const endpoint = new URL("https://www.youtube.com/oembed");
        endpoint.searchParams.set("url", `https://www.youtube.com/watch?v=${videoId}`);
        endpoint.searchParams.set("format", "json");
        const response = await fetchMetadata(endpoint.href, { credentials: "omit", redirect: "error", signal: controller.signal });
        if (!response.ok) return { allowed: false, reason: "unverified-video" };
        metadata = await response.json();
        if (cache.size >= 100) cache.delete(cache.keys().next().value);
        cache.set(videoId, { metadata, expires: Date.now() + 5 * 60 * 1000 });
      } catch { return { allowed: false, reason: "unverified-video" }; }
      finally { clearTimeout(timeout); }
    }
    return { ...classifyYouTubeVideo(videoId, metadata, settings), metadata: {
      title: typeof metadata.title === "string" ? metadata.title.slice(0, 500) : "",
      channel: typeof metadata.author_name === "string" ? metadata.author_name.slice(0, 200) : "",
    } };
  };
}
