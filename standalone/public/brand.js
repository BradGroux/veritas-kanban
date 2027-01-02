// Personal boards open at /personal/, so find the logo beside this script.
// The Mac app puts the script and logo inside its page, where a script has no address.
const logoAddress = new URL("veritas.png", document.currentScript.src || location.href).href;
const justice = `<img src="${logoAddress}" alt="" width="36" height="36">`;
const wordmark = `<span class="wordmark"><b>${[..."VERITAS"].map((letter) => `<span>${letter}</span>`).join("")}</b> <small><span>From </span><span>Digital Meld</span></small></span>`;
const brand = `<span class="brand" role="img" aria-label="VERITAS from Digital Meld">${justice}${wordmark}</span>`;
const aboutButton = `<button type="button" class="brand-link" data-about aria-label="About VERITAS from Digital Meld">${brand}</button>`;
const creatorLinks = [
  ["Digital Meld", "https://digitalmeld.io/"],
  ["X", "https://x.com/BradGroux"],
  ["GitHub", "https://github.com/BradGroux"],
  ["YouTube", "https://www.youtube.com/@BradGroux"],
  ["LinkedIn", "https://www.linkedin.com/in/bradgroux"],
  ["Buy me a coffee", "https://buymeacoffee.com/bradgroux"],
];
const socialMarks = {
  X: '<path d="M2 2h6.2l5.25 7.05L19.5 2H22l-7.36 8.6L22.6 22h-6.15l-5.87-8.04L3.7 22H1.2l8.22-9.6L2 2Zm3.39 1.78 11.96 16.44h1.91L7.29 3.78Z" fill-rule="evenodd"/>',
  GitHub:
    '<path d="M12 .9a11.4 11.4 0 0 0-3.6 22.2c.57.1.78-.25.78-.55v-2.2c-3.17.68-3.85-1.34-3.85-1.34-.52-1.31-1.27-1.66-1.27-1.66-1.03-.71.08-.69.08-.69 1.15.08 1.75 1.18 1.75 1.18 1.02 1.75 2.68 1.24 3.33.95.1-.74.4-1.24.73-1.52-2.53-.28-5.19-1.26-5.19-5.62 0-1.24.45-2.26 1.17-3.05-.11-.29-.49-1.45.11-3.01 0 0 .96-.31 3.14 1.16a10.75 10.75 0 0 1 5.7 0c2.18-1.47 3.14-1.16 3.14-1.16.6 1.56.22 2.72.11 3.01.73.79 1.17 1.81 1.17 3.05 0 4.37-2.66 5.33-5.2 5.62.41.35.78 1.04.78 2.1v3.18c0 .3.21.65.79.55A11.4 11.4 0 0 0 12 .9Z"/>',
  YouTube:
    '<path fill-rule="evenodd" d="M12 4c2.2 0 7.45.03 9.03.5a3 3 0 0 1 2.08 2.08c.65 2.46.65 8.38 0 10.84a3 3 0 0 1-2.08 2.08c-3.16.75-14.9.75-18.06 0a3 3 0 0 1-2.08-2.08c-.65-2.46-.65-8.38 0-10.84A3 3 0 0 1 2.97 4.5C4.55 4.03 9.8 4 12 4Zm-2.4 4.35v7.3L16 12Z"/>',
  LinkedIn:
    '<path fill-rule="evenodd" d="M3 1h18q2 0 2 2v18q0 2-2 2H3q-2 0-2-2V3q0-2 2-2Zm2.95 3a1.95 1.95 0 1 0 0 3.9 1.95 1.95 0 0 0 0-3.9ZM4.3 9.3V20h3.3V9.3Zm5.45 0V20h3.32v-5.3c0-1.45.3-2.82 2.05-2.82s1.78 1.62 1.78 2.92V20h3.31v-5.87c0-2.89-.62-5.1-3.96-5.1-1.61 0-2.7.88-3.14 1.72H13V9.3Z"/>',
};
function creatorLink(i, icon) {
  const [label, url] = creatorLinks[i];
  return `<a href="${url}" aria-label="${label === "X" ? "@BradGroux on X" : label}" target="_blank" rel="noopener noreferrer">${icon ? icons[icon] : `<svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="currentColor">${socialMarks[label]}</svg>`}${label === "X" ? "@BradGroux" : label}</a>`;
}
const clientVersion = "7.0.0";
function clientBuild() {
  const build = window.veritasBuild;
  const channels = {store: "Mac App Store", direct: "Developer ID", development: "Mac development"};
  return Number.isSafeInteger(build?.number) && build.number > 0 && Object.hasOwn(channels,build.channel)
    ? channels[build.channel] + " · Build " + build.number : "Web";
}
const offlineFixes = {
  "SETUP-01": ["Coding setup", "setup", "The agent or test tool is unavailable. Your task stays on the board. Install the matching veritas-run action and the selected tools, then choose Check setup in Run. Sign in separately if needed."],
  "GIT-01": ["Repository access", "setup", "Git could not verify the selected checkout. Your files stay in place. Check the folder, commit and worktree registration. Save local edits before checking again."],
  "SPACE-01": ["Temporary storage", "checkout", "There is no space for a temporary checkout. Existing results stay on the board. Free space on the Mac and check setup again."],
  "SPACE-02": ["Result storage", "results", "The patch or test output did not fit. Existing files stay on the board. Check Run limits and split the task before assigning more work."],
  "SYNC-01": ["Workspace disconnected", "connection", "Recent edits may still be local. Keep this window open. Confirm the server address and workspace, reconnect to Tailscale, then check save status. Disconnecting leaves server data intact. Revoking a session ends its access."],
  "RESTORE-01": ["Backup verification", "restore", "Keep the original board and backup. Choose Check a backup and compare the date and counts. Restore a trusted file on a fresh board, then check the tasks and play any recordings."],
  "RUN-01": ["Interrupted assignment", "execution", "The last attempt has no confirmed result. Check Results and the agent’s own history before assigning again. A retry can incur another charge."],
};
function recoveryTopic(code) {
  return Object.hasOwn(offlineFixes,code) ? offlineFixes[code] :
    ["Recovery help unavailable", "unknown", "Keep your current work and backup. Check Help in the latest compatible version before trying again."];
}
function helpCodeLink(code, label = `View ${code} in Troubleshooting`) {
  if (!Object.hasOwn(offlineFixes, code)) return "";
  return `<button type="button" class="help-code-link" data-a="helpCode:${code}" data-help-link="${code}">${label}</button>`;
}
function setupHelp() {
  return `<section id="help-setup" data-help-section="setup"><h2>Setup and recovery</h2><p>${clientBuild()} · Guide ${clientVersion}</p>
    <ol class="steps">
      <li><b>Choose a board.</b> A personal board stays in this browser or Mac app. For shared work, connect to your team’s server over Tailscale. Verify the address and workspace name before signing in.</li>
      <li><b>Create a task.</b> Give it a title and save it. Check that it appears on your board. You can stop here.</li>
      <li><b>Optional Mac coding setup.</b> On a Personal Board task, choose More → Run → Assign coding work. If Run is missing, choose Agent ready under Settings → Find settings → General → Product mode. Select an agent and test, then choose Check setup. Approve only the repository you want to use. The check runs outside the app and sends no task text. Assigning work requires separate confirmation.</li>
    </ol>
    <p>Disconnecting leaves the server copy in place. Revoking a browser ends its access. Before deleting data, verify the workspace and restore a backup in a separate location.</p></section>`;
}
function troubleshootingHelp(openCode = "") {
  return `<section id="help-troubleshooting" data-help-section="troubleshooting"><h2>Troubleshooting</h2>
    <p class="muted">Match a support code from an error message to see what is safe and what to check next.</p>
    ${Object.entries(offlineFixes).map(([code,[label,,help]])=>`<details id="help-code-${code}" data-help-code="${code}"${openCode===code?" open class=\"help-target\"":""}><summary>${label} · ${code}</summary><p>${help}</p></details>`).join("")}</section>`;
}
function about(showHistory = false) {
  return `<div class="about">
          ${brand}
          <div><p>Verifiable Execution, Reasoning, Intelligence, Task Automation &amp; Strategy</p>
          <p class="muted"><i>Veritas in actis.</i> Truth in action.</p></div>
          <p class="muted">${clientBuild()} · Guide ${clientVersion}</p>
          ${showHistory ? `<details class="stack" data-history>
            <summary>Version ${clientVersion} · Release history</summary>
            <h3>7.0 · Personal and team boards</h3>
            <p>Work offline on a personal board or sign in to a shared server. Review conflicting edits, reuse Library skills and references, and inspect task history.</p>
            <h3>Upgrading from 6.4</h3>
            <p>Keep the 6.4 app and data. Create and verify a workspace export in 6.4. Preview it on a fresh board and review every exception before importing. Compare tasks and links against the report.</p>
            <p>Accounts, credentials and running agents need separate review. Keep the original archive and update scripts before switching.</p>
            <h3>Recovery</h3>
            <p>Open Backups &amp; maintenance. Check a saved personal backup and restore only in a fresh profile. For a server, have the operator restore to a new directory and recover the owner account. Compare both boards before resuming work.</p>
          </details>` : ""}
          <div class="creator"><h2>Created by Brad Groux</h2>${creatorLink(0, "Globe")}</div>
          <nav class="social" aria-label="Brad Groux on social media">${[1, 2, 3, 4].map((i) => creatorLink(i)).join("")}</nav>
          ${creatorLink(5, "Coffee")}
        </div>`;
}

// Keep the current editor, selection and scroll position under the dialog.
document.addEventListener("click", (event) => {
  if (!event.target.closest("[data-about]")) return;
  const dialog = document.createElement("dialog");
  dialog.className = "sync-warning about-dialog";
  dialog.setAttribute("aria-label", "About VERITAS");
  dialog.innerHTML = `<button type="button" class="icon" aria-label="Close About" autofocus>${icons.X}</button>${about()}`;
  dialog.querySelector("button").onclick = () => dialog.close();
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  openReview(dialog);
});
