// Playwright reporter: report/index.html with every check, passed or failed,
// grouped by stage, each with its screenshot. Reads the attachments written
// by lib/checks.js. Stages that never ran (a hard check failed earlier) are
// listed as "not run".
const fs = require('fs');
const path = require('path');

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ANSI = /\u001b\[[0-9;]*m/g;

class SummaryReporter {
  constructor(options = {}) {
    this.outDir = path.resolve(options.outputFolder || 'report');
    this.title = options.title || 'Story contribution';
    this.envName = options.env || 'local';
    this.envUrl = options.url || '';
    this.tests = [];
    this.startedAt = new Date();
  }

  onTestEnd(test, result) {
    this.tests.push({ test, result });
  }

  async onEnd(fullResult) {
    // Nothing ran (e.g. --list): keep the last report.
    if (!this.tests.length) return;
    fs.rmSync(this.outDir, { recursive: true, force: true });
    fs.mkdirSync(path.join(this.outDir, 'shots'), { recursive: true });

    const sections = this.tests.map(({ test, result }) => this.renderTest(test, result)).join('\n');
    const all = this.tests.flatMap(({ result }) => this.checksOf(result));
    const passed = all.filter((c) => c.pass).length;
    const failed = all.length - passed;
    const ok = fullResult.status === 'passed' && failed === 0;
    const minutes = ((Date.now() - this.startedAt.getTime()) / 60000).toFixed(1);

    const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(this.title)} E2E (${esc(this.envName)}): ${ok ? 'passed' : 'failed'}</title>
<style>
  :root { --ok:#0f8a5f; --ok-bg:#e7f6ef; --bad:#c0362c; --bad-bg:#fdecea; --muted:#6b7280; --line:#e5e7eb; --skip:#9ca3af; }
  * { box-sizing:border-box; }
  body { margin:0; font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; color:#111827; background:#f8fafc; }
  header { padding:28px 32px 20px; background:#fff; border-bottom:1px solid var(--line); }
  h1 { margin:0 0 4px; font-size:22px; }
  .env { display:inline-block; padding:1px 8px; border-radius:6px; background:#111827; color:#fff; font-size:12px; text-transform:uppercase; letter-spacing:.04em; }
  .sub { color:var(--muted); font-size:13px; }
  .tiles { display:flex; gap:12px; margin-top:16px; flex-wrap:wrap; }
  .tile { padding:10px 16px; border-radius:10px; background:#f1f5f9; min-width:110px; }
  .tile b { display:block; font-size:22px; }
  .tile.ok { background:var(--ok-bg); color:var(--ok); } .tile.bad { background:var(--bad-bg); color:var(--bad); }
  .info { margin-top:14px; display:grid; grid-template-columns:max-content 1fr; gap:2px 14px; font-size:13px; }
  .info dt { color:var(--muted); } .info dd { margin:0; font-family:ui-monospace,Menlo,monospace; word-break:break-all; }
  main { padding:20px 32px 60px; max-width:1200px; }
  .filters { margin:0 0 14px; display:flex; gap:8px; }
  .filters button { border:1px solid var(--line); background:#fff; border-radius:999px; padding:5px 14px; cursor:pointer; font:inherit; font-size:13px; }
  .filters button.on { background:#111827; color:#fff; border-color:#111827; }
  .stage { background:#fff; border:1px solid var(--line); border-radius:12px; margin-bottom:16px; overflow:hidden; }
  .stage > summary { list-style:none; cursor:pointer; user-select:none; }
  .stage > summary::-webkit-details-marker { display:none; }
  .stage h2 { margin:0; padding:14px 18px; font-size:16px; display:flex; gap:10px; align-items:center; }
  .stage h2 .title { flex:1; }
  .stage h2::before { content:'▶'; color:var(--muted); font-size:11px; width:14px; text-align:center; transition:transform .15s; }
  .stage[open] > summary h2::before { transform:rotate(90deg); }
  .stage[open] > summary h2 { border-bottom:1px solid var(--line); }
  .stage.skipped h2 { color:var(--skip); cursor:default; }
  .stage.skipped h2::before { content:''; }
  .num { color:var(--muted); font:600 12px ui-monospace,Menlo,monospace; margin-right:6px; }
  .toggles { margin-left:auto; display:flex; gap:8px; }
  .count { font-size:12px; font-weight:500; padding:2px 10px; border-radius:999px; }
  .count.ok { background:var(--ok-bg); color:var(--ok); } .count.bad { background:var(--bad-bg); color:var(--bad); } .count.skip { background:#f3f4f6; color:var(--skip); }
  .check { display:grid; grid-template-columns:28px 1fr 220px; gap:14px; padding:12px 18px; border-top:1px solid var(--line); align-items:start; }
  .check:first-of-type { border-top:0; }
  .check.fail { background:#fffafa; }
  .mark { width:24px; height:24px; border-radius:50%; display:grid; place-items:center; color:#fff; font-size:14px; font-weight:700; }
  .pass .mark { background:var(--ok); } .fail .mark { background:var(--bad); }
  .name { font-weight:600; } .note { color:var(--muted); font-size:13px; }
  .detail { margin:6px 0 0; padding:8px 10px; background:#f8fafc; border-radius:6px; font:12px/1.45 ui-monospace,Menlo,monospace; white-space:pre-wrap; word-break:break-word; }
  .fail .detail { background:var(--bad-bg); color:#7f1d1d; }
  .shot img { width:220px; border:1px solid var(--line); border-radius:6px; cursor:zoom-in; display:block; }
  .error { margin:16px 0; padding:14px 18px; border-radius:12px; background:var(--bad-bg); color:#7f1d1d; white-space:pre-wrap; font:12px/1.5 ui-monospace,Menlo,monospace; }
  dialog { border:0; padding:0; max-width:95vw; max-height:95vh; background:transparent; }
  dialog img { max-width:95vw; max-height:92vh; display:block; border-radius:8px; }
  dialog::backdrop { background:rgba(15,23,42,.8); }
  body.only-fail .check.pass, body.only-fail .stage.allpass { display:none; }
</style></head>
<body>
<header>
  <h1>${ok ? '✅' : '❌'} ${esc(this.title)} end-to-end test</h1>
  <div class="sub"><b class="env">${esc(this.envName)}</b> ${esc(this.envUrl)} · ${esc(this.startedAt.toLocaleString())} · ${minutes} min · Playwright report: <code>npx playwright show-report</code> (trace with <code>TRACE=1 npm test</code>)</div>
  <div class="tiles">
    <div class="tile ${ok ? 'ok' : 'bad'}"><b>${ok ? 'Passed' : 'Failed'}</b>result</div>
    <div class="tile ok"><b>${passed}</b>checks passed</div>
    <div class="tile ${failed ? 'bad' : ''}"><b>${failed}</b>checks failed</div>
    <div class="tile"><b>${all.length}</b>checks run</div>
  </div>
  ${this.renderInfo()}
</header>
<main>
  <div class="filters"><button class="on" data-f="all">All checks</button><button data-f="fail">Failed only</button>
    <span class="toggles"><button data-t="open">Expand all</button><button data-t="close">Collapse all</button></span></div>
  ${sections}
</main>
<dialog id="zoom"><img alt=""></dialog>
<script>
  const dlg = document.getElementById('zoom');
  document.querySelectorAll('.shot img').forEach(i => i.addEventListener('click', () => { dlg.querySelector('img').src = i.src; dlg.showModal(); }));
  dlg.addEventListener('click', () => dlg.close());
  const stages = [...document.querySelectorAll('details.stage:not(.skipped)')];
  document.querySelectorAll('.filters button[data-f]').forEach(b => b.addEventListener('click', () => {
    document.querySelectorAll('.filters button[data-f]').forEach(x => x.classList.toggle('on', x === b));
    const onlyFail = b.dataset.f === 'fail';
    document.body.classList.toggle('only-fail', onlyFail);
    if (onlyFail) stages.forEach(d => { if (!d.classList.contains('allpass')) d.open = true; });
  }));
  document.querySelectorAll('.filters button[data-t]').forEach(b => b.addEventListener('click', () => {
    stages.forEach(d => { d.open = b.dataset.t === 'open'; });
  }));
  // A skipped stage has nothing to open.
  document.querySelectorAll('details.stage.skipped > summary').forEach(s => s.addEventListener('click', e => e.preventDefault()));
</script>
</body></html>`;
    fs.writeFileSync(path.join(this.outDir, 'index.html'), html);
    console.log(`\nSummary report: ${path.join(this.outDir, 'index.html')}  (${passed} passed, ${failed} failed)`);
  }

  json(result, name) {
    return result.attachments.filter((a) => a.name === name && a.body).map((a) => JSON.parse(a.body.toString()));
  }

  checksOf(result) {
    return this.json(result, 'check');
  }

  renderInfo() {
    const rows = this.tests.flatMap(({ result }) => this.json(result, 'info'));
    if (!rows.length) return '';
    return `<dl class="info">${rows.map((r) => `<dt>${esc(r.key)}</dt><dd>${esc(r.value)}</dd>`).join('')}</dl>`;
  }

  copyShot(file) {
    if (!file || !fs.existsSync(file)) return null;
    const name = path.basename(path.dirname(file)).slice(-12) + '-' + path.basename(file);
    fs.copyFileSync(file, path.join(this.outDir, 'shots', name));
    return `shots/${name}`;
  }

  renderTest(test, result) {
    const plan = (this.json(result, 'plan')[0]) || [];
    const ran = this.json(result, 'stage').map((s) => s.title);
    const checks = this.checksOf(result);
    const titles = [...new Set([...plan, ...ran])];

    const stages = titles.map((title, stageIndex) => {
      const items = checks.filter((c) => c.stage === title);
      // Stage titles start with their number ("3. Guest ..."); checks are numbered under it (3.1, 3.2, ...).
      const stageNo = (title.match(/^(\d+)\./) || [])[1] || String(stageIndex + 1);
      if (!ran.includes(title)) {
        return `<details class="stage skipped"><summary><h2><span class="title">${esc(title)}</span><span class="count skip">not run</span></h2></summary></details>`;
      }
      const bad = items.filter((c) => !c.pass).length;
      const rows = items.map((c, i) => {
        const src = this.copyShot(c.shot);
        return `<div class="check ${c.pass ? 'pass' : 'fail'}" id="check-${stageNo}-${i + 1}">
          <div class="mark">${c.pass ? '✓' : '✕'}</div>
          <div><div class="name"><span class="num">${stageNo}.${i + 1}</span>${esc(c.name)}</div>${c.note ? `<div class="note">${esc(c.note)}</div>` : ''}${c.detail ? `<pre class="detail">${esc(c.detail)}</pre>` : ''}</div>
          <div class="shot">${src ? `<img loading="lazy" src="${src}" alt="screenshot: ${esc(c.name)}">` : ''}</div>
        </div>`;
      }).join('');
      // Stages with a failure start open; passed ones start collapsed.
      return `<details class="stage ${bad ? '' : 'allpass'}"${bad ? ' open' : ''}><summary><h2><span class="title">${esc(title)}</span><span class="count ${bad ? 'bad' : 'ok'}">${items.length - bad}/${items.length} passed</span></h2></summary>${rows}</details>`;
    }).join('\n');

    // A crash outside a check (or a hard check) ends the run: show it with
    // Playwright's failure screenshot.
    let crash = '';
    if (result.status !== 'passed' && result.error && !checks.some((c) => !c.pass && c.hard)) {
      const soft = checks.some((c) => !c.pass);
      if (!soft || result.status === 'timedOut') {
        const failShot = result.attachments.find((a) => a.name === 'screenshot' && a.path);
        const src = failShot ? this.copyShot(failShot.path) : null;
        crash = `<div class="error"><b>The test stopped: ${esc(result.status)}</b>\n${esc(String(result.error.message || '').replace(ANSI, '').slice(0, 2000))}${src ? `\n\n<img src="${src}" style="max-width:100%;border-radius:6px">` : ''}</div>`;
      }
    }
    return crash + stages;
  }
}

module.exports = SummaryReporter;
