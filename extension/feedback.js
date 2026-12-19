import { api, send, showMessage } from "./lib/platform.js";
const status = document.querySelector("#feedback-status");
const list = document.querySelector("#feedback-list");
let reports = [];
async function load() {
  try {
    reports = await send("GET_YOUTUBE_FEEDBACK"); list.replaceChildren();
    showMessage(status, reports.length ? `${reports.length} saved report${reports.length === 1 ? "" : "s"}.` : "No reports yet. Use Feedback on a video or its reminder page.");
    document.querySelector("#export-feedback").disabled = !reports.length;
    for (const report of reports) {
      const article = document.createElement("article"); article.className = "intention-card";
      const title = document.createElement("h2"); title.textContent = report.title || report.videoId;
      const description = document.createElement("p");
      description.textContent = `${report.verdict === "correct" ? "Right decision" : "Correction"}: ${report.originalDecision.action} → ${report.correctedAction}. ${report.appliedOverride ? `Applied an individual ${report.appliedOverride} exception.` : "Report only."}`;
      const detail = document.createElement("p"); detail.className = "field-help";
      detail.textContent = `${new Date(report.createdAt).toLocaleString()} · ${report.originalDecision.source} · ${report.reason}${report.note ? " · " + report.note : ""}`;
      const link = document.createElement("a"); link.href = report.videoURL; link.textContent = "Open video";
      const undo = document.createElement("button"); undo.type = "button"; undo.className = "text-button"; undo.textContent = "Undo report & exception";
      undo.addEventListener("click", async () => {
        undo.disabled = true;
        try { await send("REMOVE_YOUTUBE_FEEDBACK", { id: report.id }); await load(); }
        catch (error) { showMessage(status, error.message, true); undo.disabled = false; }
      });
      article.append(title, description, detail, link, undo); list.append(article);
    }
  } catch (error) { showMessage(status, error.message, true); }
}
document.querySelector("#export-feedback").addEventListener("click", async () => {
  try {
    const current = await send("GET_YOUTUBE_FEEDBACK");
    const exported = current.map(({ priorOverride, ...report }) => report);
    const blob = new Blob([JSON.stringify({ schemaVersion: 1, exportedAt: new Date().toISOString(), reports: exported }, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob); const link = document.createElement("a"); link.href = url;
    link.download = `stay-focused-video-feedback-${new Date().toISOString().slice(0, 10)}.json`; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    showMessage(status, "Feedback exported. Your saved reports and video exceptions are unchanged.");
  } catch (error) { showMessage(status, error.message, true); }
});
api.storage.onChanged.addListener((changes, area) => { if (area === "local" && Object.keys(changes).some(key => key.startsWith("youtube-feedback:"))) load(); });
load();
