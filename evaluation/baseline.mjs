// Evaluate the real installed-rule implementation without touching browser settings.
import { readFileSync } from 'node:fs';
import { classifyYouTubeVideo, youtubeVideo } from '../extension/lib/youtube.js';
const cases = JSON.parse(readFileSync(0, 'utf8'));
const settings = {youtubeApprovedVideos: ['U9mJuUkhUzk', 'hS1YqcewH0c'], youtubeScope: 'developer'};
process.stdout.write(JSON.stringify(cases.map(c => {
  const started = performance.now();
  const parsed = youtubeVideo(c.source_url || `https://www.youtube.com/watch?v=${c.video_id}`);
  const result = parsed ? classifyYouTubeVideo(parsed.id, {
    title:c.input.title, author_name:c.input.channel, author_url:c.author_url || ''
  }, settings) : {allowed:false, reason:'unsupported-page'};
  return {case_id:c.id, action:result.allowed?'allow':'block', reason:result.reason,
    duration_ms:performance.now()-started, model:'current-rules-developer', cost_usd:0, error:null};
})));
