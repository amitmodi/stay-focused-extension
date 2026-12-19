// Shared small control for the player and reminder. No remote assets or inline HTML.
(() => {
  globalThis.StayFocusedFeedback = function ({ container, decision, submit, undo, navigate, compact = false }) {
    const host = document.createElement("div");
    host.id = "stay-focused-feedback";
    host.style.cssText = compact ? "position:absolute!important;top:16px!important;right:16px!important;z-index:2147483600!important;visibility:visible!important;" : "margin-top:24px;";
    const root = host.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = ':host{font:14px system-ui,sans-serif;color:#f5f3e9;visibility:visible}*{box-sizing:border-box}button,input,select,textarea{font:inherit}button{cursor:pointer;border:1px solid #65796d;border-radius:7px;padding:9px 12px;background:#243b30;color:#f5f3e9}button:hover,button:focus-visible{background:#375545;outline:2px solid #c4dca0;outline-offset:2px}button:disabled{opacity:.5;cursor:wait}.panel{background:#14241eee;border:1px solid #607468;border-radius:12px;padding:16px;width:min(360px,calc(100vw - 40px));text-align:left;box-shadow:0 8px 35px #0005}.row{display:flex;flex-wrap:wrap;gap:8px;margin:12px 0}.title{font-weight:650;margin:0 0 4px;overflow-wrap:anywhere}.muted{color:#bbc9bf;font-size:12px;line-height:1.5}label{display:block;margin:10px 0 5px}select,textarea{width:100%;background:#0f1c15;color:#f5f3e9;border:1px solid #607468;border-radius:5px;padding:8px}textarea{min-height:55px;resize:vertical}[hidden]{display:none!important}summary{cursor:pointer}p{line-height:1.5}a{color:#dcebbd}';
    const element = (tag, text, cls) => { const el = document.createElement(tag); if (text) el.textContent = text; if (cls) el.className = cls; return el; };
    const toggle = element("button", "Feedback");
    toggle.type = "button"; toggle.setAttribute("aria-expanded", String(!compact));
    const panel = element("section", "", "panel"); panel.hidden = compact; panel.setAttribute("aria-label", "Video classification feedback");
    panel.append(element("p", decision.metadata?.title || "This video", "title"));
    panel.append(element("p", decision.allowed ? "Was allowing this video right for work?" : "Was blocking this video right for work?"));
    const row = element("div", "", "row");
    const good = element("button", "Right decision"); good.type = "button";
    const wrong = element("button", decision.allowed ? "Wrong—block this video" : "Allow this video"); wrong.type = "button";
    if (decision.strictShort) { wrong.disabled = true; wrong.textContent = "Shorts stay blocked"; }
    row.append(good, wrong); panel.append(row);
    const reportOnly = element("button", "Report mistake only"); reportOnly.type = "button"; panel.append(reportOnly);
    const details = element("details"); details.append(element("summary", "Add a reason (optional)"));
    const label = element("label", "Reason");
    const reason = element("select"); reason.setAttribute("aria-label", "Feedback reason");
    for (const [value, text] of [["unspecified", "No reason needed"], ["work-session", "Technical talk or conference session"], ["tutorial", "Practical tutorial"], ["launch", "Original product launch"], ["news", "News or commentary"], ["entertainment", "Entertainment"], ["podcast", "Podcast or interview"], ["shorts", "Short or reel"], ["not-for-work", "Not useful for my work"]]) {
      const option = element("option", text); option.value = value; reason.append(option);
    }
    label.append(reason); details.append(label);
    const notesLabel = element("label", "Optional note"); const note = element("textarea"); note.maxLength = 500; note.setAttribute("aria-label", "Feedback note"); notesLabel.append(note); details.append(notesLabel); panel.append(details);
    panel.append(element("p", "The video link and decision are included automatically. Reports are saved on this device for review and export.", "muted"));
    const status = element("p"); status.setAttribute("role", "status"); status.setAttribute("aria-live", "polite"); panel.append(status);
    const undoButton = element("button", "Undo report"); undoButton.type = "button"; undoButton.hidden = true; panel.append(undoButton);
    let saved, busy = false;
    if (decision.overrideReportId) {
      const removeOverride = element("button", "Undo this video exception"); removeOverride.type = "button";
      removeOverride.addEventListener("click", async event => {
        if (!event.isTrusted || busy) return;
        busy = true; removeOverride.disabled = true;
        try { await undo(decision.overrideReportId); status.textContent = "Video exception removed."; removeOverride.remove(); }
        catch (error) { status.textContent = error.message; removeOverride.disabled = false; }
        finally { busy = false; }
      });
      panel.append(removeOverride);
    }
    const buttons = [good, wrong, reportOnly];
    async function record(verdict, apply) {
      if (busy || saved) return;
      busy = true; buttons.forEach(b => { b.disabled = true; }); status.textContent = "Saving…";
      try {
        const response = await submit({ decisionId: decision.decisionId, verdict, apply, reason: reason.value, note: note.value });
        saved = response.report; undoButton.hidden = false;
        status.textContent = apply ? "Report saved. Updating this video…" : "Report saved. Thank you.";
        if (response.navigate) navigate(response.navigate);
      } catch (error) {
        status.textContent = error.message || "Couldn’t save. Try again.";
        buttons.forEach(b => { b.disabled = false; }); wrong.disabled = !!decision.strictShort;
      } finally { busy = false; }
    }
    good.addEventListener("click", event => { if (event.isTrusted) record("correct", false); });
    wrong.addEventListener("click", event => { if (event.isTrusted) record("incorrect", true); });
    reportOnly.addEventListener("click", event => { if (event.isTrusted) record("incorrect", false); });
    undoButton.addEventListener("click", async event => {
      if (!event.isTrusted || !saved || busy) return;
      busy = true;
      try { await undo(saved.id); saved = null; undoButton.hidden = true; buttons.forEach(b => { b.disabled = false; }); wrong.disabled = !!decision.strictShort; status.textContent = "Report undone."; }
      catch (error) { status.textContent = error.message; }
      finally { busy = false; }
    });
    toggle.addEventListener("click", () => { panel.hidden = !panel.hidden; toggle.setAttribute("aria-expanded", String(!panel.hidden)); });
    panel.addEventListener("keydown", event => { event.stopPropagation(); if (event.key === "Escape" && compact) { panel.hidden = true; toggle.setAttribute("aria-expanded", "false"); toggle.focus(); } });
    root.append(style); if (compact) root.append(toggle); root.append(panel); container.append(host);
    return host;
  };
})();
