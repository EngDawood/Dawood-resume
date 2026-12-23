// Live MCP console: calls Dawood's public MCP servers from the visitor's browser.
import { McpClient } from './mcp';
import { highlightJson, interleave } from './highlight';
import { jobUrl, saudiJobUrl } from './job-url.mjs';

type Author = string | { fullname?: string; name?: string; username?: string };
type Paper = { title: string; authors?: Author[]; published_date?: string; source: string; url?: string; pdf_url?: string };
type PaperResult = { sources: { source: string; count: number; ms: number; error?: string }[]; papers: Paper[] };
type Story = { title: string; style: string; preview_url: string };

const PAPERS = new McpClient('https://paper-search-mcp.engdawood.com/mcp', false);
const STORY = new McpClient('https://storyset-mcp.engdawood.com/mcp', true);
const JOBS = new McpClient('https://jobs.engdawood.com/mcp', false);
const SAUDI = new McpClient('https://saudi-jobs.engdawood.com/mcp', false);
type Tab = 'papers' | 'storyset' | 'jobs' | 'saudi' | 'downloader';
type JobRow = { title: string; href: string; company?: string | null; place?: string | null; deadline?: string | null; source?: string };
const HOSTS: Record<Tab, string> = { papers: 'paper-search-mcp.engdawood.com', storyset: 'storyset-mcp.engdawood.com', jobs: 'jobs.engdawood.com', saudi: 'saudi-jobs.engdawood.com', downloader: 'dl.engdawood.com' };
/** Empty: no public code. */
const REPOS: Record<Tab, string> = { papers: 'https://github.com/EngDawood/paper-search-mcp-server', storyset: 'https://github.com/EngDawood/MCP-STORYSET', jobs: '', saudi: '', downloader: 'https://github.com/EngDawood/download-media' };

// Sources disagree on author shape: OpenReview sometimes sends {fullname, username} objects.
const authorName = (a: Author) => (typeof a === 'string' ? a : a?.fullname || a?.name || a?.username?.replace(/^~|\d+$/g, '').replace(/_/g, ' ') || '');

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> & { dir?: string } = {}, ...kids: (Node | string)[]) => {
  const n = document.createElement(tag);
  Object.assign(n, props);
  if (props.dir) n.setAttribute('dir', props.dir);
  n.append(...kids);
  return n;
};

export function initConsole() {
  const root = document.querySelector<HTMLElement>('[data-console]');
  if (!root) return;
  const S: Record<string, string> = JSON.parse(root.dataset.strings || '{}');
  const saved = root.dataset.saved || '';
  const paperSources: string[] = JSON.parse(root.dataset.sources || '[]');
  const status = root.querySelector<HTMLElement>('[data-status]')!;
  const dot = root.querySelector<HTMLElement>('[data-dot]')!;
  const host = root.querySelector<HTMLElement>('[data-host]')!;
  const repo = root.querySelector<HTMLAnchorElement>('[data-repo]')!;
  const fmtSec = (ms: number) => `${(ms / 1000).toLocaleString(document.documentElement.lang === 'ar' ? 'ar-EG' : 'en-US', { maximumFractionDigits: 2 })} ${S.sec}`;
  // Each tab keeps its own status, so that a slow answer of one server never shows under another
  type Status = { kind: 'idle' | 'busy' | 'ok' | 'fail'; text: string };
  const statuses: Partial<Record<Tab, Status>> = {};
  let openTab: Tab = 'papers';
  const showStatus = () => {
    const { kind, text } = statuses[openTab] ?? { kind: 'idle', text: `${S.saved} ${saved}` };
    status.textContent = text;
    root.dataset.state = kind;
    dot.dataset.state = kind;
  };
  const setStatus = (tab: Tab, kind: Status['kind'], text: string) => {
    statuses[tab] = { kind, text };
    if (tab === openTab) showStatus();
  };

  /* ---------- tabs ---------- */
  const tabs = [...root.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  const select = (t: HTMLButtonElement, focus = false) => {
    for (const x of tabs) {
      const on = x === t;
      x.setAttribute('aria-selected', String(on));
      x.tabIndex = on ? 0 : -1;
      root.querySelector<HTMLElement>(`#${x.getAttribute('aria-controls')}`)!.hidden = !on;
    }
    const key = t.dataset.tab as Tab;
    openTab = key;
    showStatus();
    host.textContent = HOSTS[key];
    repo.href = REPOS[key];
    repo.hidden = !REPOS[key];
    root.querySelectorAll<HTMLElement>('[data-site]').forEach((a) => { a.hidden = a.dataset.site !== key; });
    if (focus) t.focus();
    // On phones the tabs scroll sideways: bring the chosen one into view without moving the page
    const row = t.parentElement!;
    row.scrollBy({ left: t.getBoundingClientRect().left + t.offsetWidth / 2 - row.getBoundingClientRect().left - row.clientWidth / 2, behavior: 'smooth' });
    if (key === 'storyset' && !storyLoaded) { storyLoaded = true; runStory(storyInput.value); }
    if (key === 'jobs' || key === 'saudi') openJobs[key]();
    if (key === 'downloader') setStatus('downloader', 'idle', S.dlNote);
  };
  tabs.forEach((t, i) => {
    t.addEventListener('click', () => select(t));
    t.addEventListener('keydown', (e) => {
      const rtl = document.documentElement.dir === 'rtl';
      let next = 0;
      if (e.key === 'ArrowRight') next = rtl ? -1 : 1;
      else if (e.key === 'ArrowLeft') next = rtl ? 1 : -1;
      if (!next) return;
      e.preventDefault();
      select(tabs[(i + next + tabs.length) % tabs.length], true);
    });
  });

  /* ---------- papers ---------- */
  const pForm = root.querySelector<HTMLFormElement>('[data-form="papers"]')!;
  const pInput = pForm.querySelector<HTMLInputElement>('input')!;
  const pReq = root.querySelector<HTMLElement>('#panel-papers [data-req]')!;
  const pSources = root.querySelector<HTMLElement>('[data-sources-list]')!;
  const pResults = root.querySelector<HTMLElement>('[data-results]')!;
  let busyPapers = false;

  const renderSources = (sources: PaperResult['sources']) => {
    const max = Math.max(1, ...sources.map((s) => s.ms));
    pSources.replaceChildren(...sources.map((s) => {
      const li = el('li', {}, el('span', { className: 's-name' }, s.source), el('span', { className: 's-bar' }, el('i')), el('span', { className: 's-ms' }, `${s.ms} ms`), el('span', { className: 's-n' }, s.error ? '×' : String(s.count)));
      if (s.error) li.classList.add('err');
      li.style.setProperty('--w', `${Math.max(4, (s.ms / max) * 100).toFixed(1)}%`);
      return li;
    }));
    pSources.classList.remove('grow'); void pSources.offsetWidth; pSources.classList.add('grow');
  };
  const renderPapers = (papers: Paper[]) => {
    const list = interleave(papers, 6);
    if (!list.length) { pResults.replaceChildren(el('li', { className: 'r-empty' }, S.empty)); return; }
    pResults.replaceChildren(...list.map((r) => {
      const year = (r.published_date || '').slice(0, 4);
      const authors = (r.authors || []).slice(0, 3).map(authorName).filter(Boolean).join(', ');
      return el('li', {},
        el('a', { className: 'r-title', href: r.url || r.pdf_url || '#', target: '_blank', rel: 'noopener', dir: 'ltr' }, r.title),
        el('span', { className: 'r-meta', dir: 'ltr' }, `${authors}${year ? ` · ${year}` : ''}`),
        el('span', { className: 'r-src', dir: 'ltr' }, r.source));
    }));
  };

  async function runPapers(query: string) {
    query = query.trim();
    if (!query || busyPapers) return;
    busyPapers = true;
    const args = { query, sources: paperSources, max_results_per_source: 3 };
    pReq.innerHTML = highlightJson(PAPERS.describe('search_papers', args));
    root.querySelector('#panel-papers')!.classList.add('busy');
    setStatus('papers', 'busy', S.loading);
    try {
      const { result, ms } = await PAPERS.call<PaperResult>('search_papers', args);
      renderSources(result.sources);
      renderPapers(result.papers);
      setStatus('papers', 'ok', `${S.live} ${fmtSec(ms)}`);
    } catch {
      setStatus('papers', 'fail', S.failed);
    } finally {
      busyPapers = false;
      root.querySelector('#panel-papers')!.classList.remove('busy');
    }
  }
  pForm.addEventListener('submit', (e) => { e.preventDefault(); runPapers(pInput.value); });
  pForm.querySelectorAll<HTMLButtonElement>('[data-q]').forEach((b) => b.addEventListener('click', () => { pInput.value = b.dataset.q!; runPapers(b.dataset.q!); }));

  /* ---------- storyset ---------- */
  const sForm = root.querySelector<HTMLFormElement>('[data-form="storyset"]')!;
  const storyInput = sForm.querySelector<HTMLInputElement>('input')!;
  const sReq = root.querySelector<HTMLElement>('#panel-storyset [data-req]')!;
  const grid = root.querySelector<HTMLElement>('[data-grid]')!;
  const big = root.querySelector<HTMLImageElement>('[data-big]')!;
  let storyLoaded = false, busyStory = false, current = big.getAttribute('src') || '';
  const palettes = new Map<string, string>();

  const pick = (btn: HTMLButtonElement) => {
    grid.querySelectorAll('.c-thumb').forEach((b) => { b.classList.toggle('on', b === btn); b.setAttribute('aria-pressed', String(b === btn)); });
    current = btn.dataset.src!;
    big.src = current;
    big.alt = btn.dataset.title || '';
  };
  const bindThumbs = () => grid.querySelectorAll<HTMLButtonElement>('.c-thumb').forEach((b) => b.addEventListener('click', () => pick(b)));
  bindThumbs();

  async function runStory(query: string) {
    query = query.trim();
    if (!query || busyStory) return;
    busyStory = true;
    const args = { query, limit: 6 };
    sReq.innerHTML = highlightJson(STORY.describe('search', args));
    setStatus('storyset', 'busy', S.loading);
    try {
      const { result, ms } = await STORY.call<{ results: Story[] }>('search', args);
      const items = result.results || [];
      if (!items.length) { grid.replaceChildren(el('li', { className: 'r-empty' }, S.empty)); setStatus('storyset', 'ok', `${S.live} ${fmtSec(ms)}`); return; }
      grid.replaceChildren(...items.map((r, i) => {
        const img = el('img', { src: r.preview_url, alt: `${r.title} (${r.style})`, loading: 'lazy', width: 160, height: 120 });
        const btn = el('button', { type: 'button', className: `c-thumb${i === 0 ? ' on' : ''}` }, img);
        btn.dataset.src = r.preview_url; btn.dataset.title = r.title;
        btn.setAttribute('aria-pressed', String(i === 0));
        return el('li', {}, btn);
      }));
      bindThumbs();
      pick(grid.querySelector<HTMLButtonElement>('.c-thumb')!);
      setStatus('storyset', 'ok', `${S.live} ${fmtSec(ms)}`);
    } catch {
      setStatus('storyset', 'fail', S.failed);
    } finally { busyStory = false; }
  }
  sForm.addEventListener('submit', (e) => { e.preventDefault(); runStory(storyInput.value); });
  sForm.querySelectorAll<HTMLButtonElement>('[data-q]').forEach((b) => b.addEventListener('click', () => { storyInput.value = b.dataset.q!; runStory(b.dataset.q!); }));

  // recolor: find the illustration's main colour (extract_palette), then swap it (recolor_svg)
  const neutral = (hex: string) => {
    const n = parseInt(hex.slice(1), 16), r = n >> 16, g = (n >> 8) & 255, b = n & 255;
    return Math.max(r, g, b) - Math.min(r, g, b) < 40; // greys, white, near-black
  };
  root.querySelectorAll<HTMLButtonElement>('.sw').forEach((sw) => sw.addEventListener('click', async () => {
    if (busyStory || !current) return;
    busyStory = true;
    root.querySelectorAll('.sw').forEach((x) => x.classList.toggle('on', x === sw));
    const source = current.startsWith('https://stories.freepiklabs.com') ? current : decodeURIComponent(new URL(current).searchParams.get('src') || '');
    setStatus('storyset', 'busy', S.loading);
    const t0 = performance.now();
    try {
      let main = palettes.get(source);
      if (!main) {
        sReq.innerHTML = highlightJson(STORY.describe('extract_palette', { source, top: 6 }));
        const { result } = await STORY.call<{ palette: { color: string }[] }>('extract_palette', { source, top: 6 });
        main = (result.palette.find((p) => !neutral(p.color)) || result.palette[0]).color;
        palettes.set(source, main);
      }
      const args = { source, mapping: { [main]: sw.dataset.color! } };
      sReq.innerHTML = highlightJson(STORY.describe('recolor_svg', args));
      const { result } = await STORY.call<{ url: string }>('recolor_svg', args);
      big.src = result.url;
      current = result.url;
      setStatus('storyset', 'ok', `${S.live} ${fmtSec(Math.round(performance.now() - t0))}`);
    } catch {
      setStatus('storyset', 'fail', S.recolorFailed);
    } finally { busyStory = false; }
  }));

  /* ---------- jobs: one panel per country ---------- */
  const locale = document.documentElement.lang === 'ar' ? 'ar-EG' : 'en-US';
  const jobsPanel = (key: 'jobs' | 'saudi', client: McpClient, read: (result: any) => { total: number; jobs: JobRow[] }) => {
    const panel = root.querySelector<HTMLElement>(`#panel-${key}`)!;
    const form = panel.querySelector<HTMLFormElement>('form')!;
    const input = form.querySelector<HTMLInputElement>('input')!;
    const list = panel.querySelector<HTMLElement>('[data-jobs-results]')!;
    let loaded = false, busy = false;

    async function run(query: string) {
      query = query.trim();
      if (!query || busy) return;
      busy = true;
      const args = { query, limit: 6 };
      panel.querySelector('[data-req]')!.innerHTML = highlightJson(client.describe('search_jobs', args));
      panel.classList.add('busy');
      setStatus(key, 'busy', S.loading);
      try {
        const { result, ms } = await client.call('search_jobs', args);
        const { total, jobs } = read(result);
        panel.querySelector('[data-jobs-total]')!.textContent = total.toLocaleString(locale);
        if (!jobs.length) list.replaceChildren(el('li', { className: 'r-empty' }, S.empty));
        else list.replaceChildren(...jobs.map((j) => el('li', {},
          el('a', { className: 'r-title', href: j.href, target: '_blank', rel: 'noopener', dir: 'auto' }, j.title),
          el('span', { className: 'r-meta', dir: 'auto' }, [j.company, j.place, j.deadline && `${S.deadline} ${j.deadline}`].filter(Boolean).join(' · ')),
          ...(j.source ? [el('span', { className: 'r-src', dir: 'ltr' }, j.source)] : []))));
        setStatus(key, 'ok', `${S.live} ${fmtSec(ms)}`);
      } catch {
        setStatus(key, 'fail', S.failed);
      } finally {
        busy = false;
        panel.classList.remove('busy');
      }
    }
    form.addEventListener('submit', (e) => { e.preventDefault(); run(input.value); });
    form.querySelectorAll<HTMLButtonElement>('[data-q]').forEach((b) => b.addEventListener('click', () => { input.value = b.dataset.q!; run(b.dataset.q!); }));
    return () => { if (!loaded) { loaded = true; run(input.value); } };
  };
  const openJobs = {
    jobs: jobsPanel('jobs', JOBS, (r) => ({
      total: r.meta?.total ?? r.jobs.length,
      jobs: r.jobs.map((j: any) => ({ title: j.title, company: j.company, place: j.location, deadline: j.deadline, source: j.source, href: jobUrl(j.id) })),
    })),
    saudi: jobsPanel('saudi', SAUDI, (r) => ({
      total: r.total ?? r.jobs.length,
      jobs: r.jobs.map((j: any) => ({ title: j.title, company: j.company, place: j.city, href: saudiJobUrl(j.id, document.documentElement.lang) })),
    })),
  };

  /* ---------- first live call when the console comes into view ---------- */
  showStatus();
  const io = new IntersectionObserver(([e]) => {
    if (!e.isIntersecting) return;
    io.disconnect();
    runPapers(pInput.value);
  }, { threshold: 0.3 });
  io.observe(root);
}
