// ==UserScript==
// @name         Codeforces Problem Insights
// @namespace    https://github.com/AvAkanksh
// @version      1.5.1
// @description  Hide/reveal problem tags and rating individually, sort tags by how many you have solved in each tag, and show the estimated rating from Clist before Codeforces publishes an official one.
// @author       AvAkanksh
// @match        https://codeforces.com/problemset/problem/*
// @match        https://codeforces.com/contest/*/problem/*
// @match        https://codeforces.com/gym/*/problem/*
// @match        https://m1.codeforces.com/problemset/problem/*
// @match        https://m1.codeforces.com/contest/*/problem/*
// @match        https://m2.codeforces.com/problemset/problem/*
// @match        https://m2.codeforces.com/contest/*/problem/*
// @match        https://m3.codeforces.com/problemset/problem/*
// @match        https://m3.codeforces.com/contest/*/problem/*
// @match        https://clist.by/problems*
// @icon         https://codeforces.org/s/0/favicon-96x96.png
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_openInTab
// @connect      clist.by
// @run-at       document-end
// ==/UserScript==

(function () {
  'use strict';

  const LOG = '[CF Insights]';
  const toggleables = []; // every maskable chip; the estimate joins once it has loaded
  let barSync = null; // set by addControls; declared here so makeToggleable can call it
  // Optional "username:api_key" from https://clist.by/api/v4/doc/. Leave blank in any copy
  // you share or commit: the Tampermonkey menu stores a key privately and wins over this.
  const CLIST_AUTH = '';
  const CLIST_TTL_MS = 7 * 24 * 60 * 60 * 1000; // estimates barely move once a contest is over
  const SOLVED_TTL_MS = 6 * 60 * 60 * 1000;
  const AUTO_RETRY_MS = 10 * 60 * 1000; // back off before opening another tab for a contest

  const cfg = Object.assign(
    {
      hideTags: true,
      hideRating: true,
      hideEstimate: true,
      autoFetch: true, // open clist in a background tab when there is no API key
      sortTags: true,
      showEstimate: true,
      handle: '', // blank = read the logged-in handle off the page
      clistAuth: '', // set from the menu; overrides CLIST_AUTH
    },
    GM_getValue('cfpi_config', {})
  );

  registerMenu();
  injectStyle();
  main();

  function clistAuth() {
    return cfg.clistAuth || CLIST_AUTH;
  }

  function main() {
    if (location.hostname === 'clist.by') return harvestClist();

    const problem = parseProblemUrl(location.pathname);
    if (!problem) return;

    const box = findTagsBox();
    if (!box) return;

    const tags = collectTags(box);
    tags.forEach((tag) => makeToggleable(tag.wrap, tag.span, tag.isRating ? 'rating' : 'tag'));
    addControls(box);
    if (cfg.sortTags) sortTagsBySolved(tags).catch((e) => console.warn(LOG, 'sorting failed', e));
    if (cfg.showEstimate) showEstimatedRating(box, problem).catch((e) => console.warn(LOG, 'estimate failed', e));
  }

  function parseProblemUrl(path) {
    let m = path.match(/^\/problemset\/problem\/(\d+)\/([A-Za-z]\d*)/);
    if (!m) m = path.match(/^\/(?:contest|gym)\/(\d+)\/problem\/([A-Za-z]\d*)/);
    if (!m) return null;
    return { contestId: m[1], index: m[2].toUpperCase(), isGym: path.startsWith('/gym/') };
  }

  function findTagsBox() {
    for (const b of document.querySelectorAll('div.roundbox.sidebox')) {
      const caption = b.querySelector('.caption');
      if (caption && /problem tags|теги задачи/i.test(caption.textContent)) return b;
    }
    const tag = document.querySelector('span.tag-box');
    return tag ? tag.closest('div.roundbox.sidebox') : null;
  }

  function collectTags(box) {
    return Array.from(box.querySelectorAll('span.tag-box')).map((span) => {
      const name = span.textContent.trim();
      let wrap = span.closest('div.roundbox');
      if (!wrap || wrap.classList.contains('sidebox')) wrap = span;
      return {
        span,
        wrap,
        name,
        isRating: span.getAttribute('title') === 'Difficulty' || /^\*\d+$/.test(name),
      };
    });
  }

  // Clicking a chip toggles only that chip, so tags can be revealed one at a time.
  // kind is 'tag', 'rating' or 'estimate', which is what the mask switches act on.
  function makeToggleable(wrap, span, kind) {
    const title = span.getAttribute('title');
    wrap.classList.add('cfpi-chip');
    const apply = (hide) => {
      wrap.classList.toggle('cfpi-hidden', hide);
      // the tooltip would leak a tag that is supposed to be covered
      if (hide) span.removeAttribute('title');
      else if (title) span.setAttribute('title', title);
    };
    apply(cfg[maskKey(kind)]);
    wrap.addEventListener('click', () => apply(!wrap.classList.contains('cfpi-hidden')));
    toggleables.push({ kind, wrap, apply });
    syncBar();
  }

  function maskKey(kind) {
    return kind === 'tag' ? 'hideTags' : kind === 'rating' ? 'hideRating' : 'hideEstimate';
  }

  function syncBar() {
    if (barSync) barSync();
  }

  function addControls(box) {
    const bar = document.createElement('div');
    bar.className = 'cfpi-bar';
    box.appendChild(bar);

    const reveal = document.createElement('a');
    bar.appendChild(reveal);
    reveal.addEventListener('click', () => {
      const hide = !toggleables.some((t) => t.wrap.classList.contains('cfpi-hidden'));
      // Also persist it, otherwise the switches below keep reporting the old setting
      // while nothing on the page is actually masked.
      ['tag', 'rating', 'estimate'].forEach((kind) => {
        cfg[maskKey(kind)] = hide;
      });
      GM_setValue('cfpi_config', cfg);
      toggleables.forEach((t) => t.apply(hide));
      syncBar();
    });

    // Persistent per-category switches, so "mask the rating or not" is a page
    // control rather than something buried in the Tampermonkey menu.
    const switches = [
      ['tag', 'tags'],
      ['rating', 'rating'],
      ['estimate', 'estimate'],
    ].map(([kind, label]) => {
      const el = document.createElement('a');
      el.className = 'cfpi-switch';
      bar.appendChild(document.createTextNode(' '));
      bar.appendChild(el);
      el.addEventListener('click', () => {
        const key = maskKey(kind);
        cfg[key] = !cfg[key];
        GM_setValue('cfpi_config', cfg);
        toggleables.filter((t) => t.kind === kind).forEach((t) => t.apply(cfg[key]));
        syncBar();
      });
      return { kind, label, el };
    });

    barSync = () => {
      reveal.textContent = toggleables.some((t) => t.wrap.classList.contains('cfpi-hidden'))
        ? 'reveal all'
        : 'hide all';
      switches.forEach((sw) => {
        const present = toggleables.some((t) => t.kind === sw.kind);
        sw.el.style.display = present ? '' : 'none';
        sw.el.textContent = (cfg[maskKey(sw.kind)] ? '\u2611' : '\u2610') + ' mask ' + sw.label;
      });
    };
    // a click on an individual chip changes what "reveal all" should say
    box.addEventListener('click', () => setTimeout(syncBar, 0));
    syncBar();
  }

  async function sortTagsBySolved(tags) {
    const handle = cfg.handle || detectHandle();
    if (!handle) return;

    const counts = await getSolvedTagCounts(handle);
    if (!counts) return;

    const items = tags.filter((t) => !t.isRating);
    if (items.length < 1) return;

    items.forEach((t) => {
      const n = counts[t.name] || 0;
      const badge = document.createElement('span');
      badge.className = 'cfpi-count';
      badge.textContent = ' (' + n + ')';
      t.span.appendChild(badge);
      t.count = n;
    });

    const parent = items[0].wrap.parentNode;
    if (!parent) return;
    const marker = document.createComment('cfpi-sort');
    parent.insertBefore(marker, items[0].wrap);
    items
      .slice()
      .sort((a, b) => b.count - a.count)
      .forEach((t) => parent.insertBefore(t.wrap, marker));
    marker.remove();
  }

  function detectHandle() {
    const a =
      document.querySelector('.lang-chooser a[href^="/profile/"]') ||
      document.querySelector('#header a[href^="/profile/"]');
    return a ? a.textContent.trim() : '';
  }

  async function getSolvedTagCounts(handle) {
    const key = 'cfpi_solved_' + handle.toLowerCase();
    const cached = GM_getValue(key, null);
    if (cached && Date.now() - cached.ts < SOLVED_TTL_MS) return cached.counts;

    try {
      const res = await fetch('https://codeforces.com/api/user.status?handle=' + encodeURIComponent(handle));
      const json = await res.json();
      if (json.status !== 'OK') throw new Error(json.comment || 'user.status failed');

      const counts = {};
      const seen = new Set();
      for (const sub of json.result) {
        if (sub.verdict !== 'OK' || !sub.problem) continue;
        const id = (sub.problem.contestId || '?') + sub.problem.index + '|' + (sub.problem.name || '');
        if (seen.has(id)) continue; // count each problem once, not once per AC
        seen.add(id);
        (sub.problem.tags || []).forEach((t) => (counts[t] = (counts[t] || 0) + 1));
      }
      GM_setValue(key, { ts: Date.now(), counts });
      return counts;
    } catch (e) {
      console.warn(LOG, 'could not read solved problems for', handle, e);
      return cached ? cached.counts : null; // stale counts beat none
    }
  }

  async function showEstimatedRating(box, problem) {
    const search = 'https://clist.by/problems/?search=' + problem.contestId + '&resource=1';

    const row = document.createElement('div');
    row.className = 'cfpi-est';
    row.innerHTML =
      '<span class="cfpi-est-label">estimated: </span>' +
      '<span class="cfpi-est-val">\u2026</span> ' +
      '<a class="cfpi-est-src" target="_blank" rel="noopener">clist</a>';
    row.querySelector('.cfpi-est-src').href = search;
    box.appendChild(row);

    const value = row.querySelector('.cfpi-est-val');
    const result = await getClistRating(problem, search);

    if (result.rating) {
      value.textContent = result.rating;
      makeToggleable(value, value, 'estimate');
      return;
    }
    if (result.note === 'blocked' && cfg.autoFetch) {
      // No API key, and Cloudflare will not answer a background request. Do what the
      // manual link did, without the click: load the contest in a background tab, read
      // every rating off it at once, and close it again.
      value.textContent = 'fetching\u2026';
      const rating = await autoLoadFromClist(problem, search);
      if (rating) {
        value.textContent = rating;
        makeToggleable(value, value, 'estimate');
        return;
      }
    }

    value.textContent = result.note;
    row.title = result.detail || '';
    if (result.note === 'blocked') {
      offerTabFallback(value, problem, search);
      if (!clistAuth()) offerKeyPrompt(row);
    }
  }

  // One background tab per contest at most, and not again for a while if it fails, so a
  // clist outage cannot turn every problem page into a tab that opens and never resolves.
  async function autoLoadFromClist(problem, search) {
    const tryKey = 'cfpi_try_' + problem.contestId;
    if (Date.now() - GM_getValue(tryKey, 0) < AUTO_RETRY_MS) return null;
    GM_setValue(tryKey, Date.now());

    const rating = await loadContestInTab(problem, search);
    if (rating) {
      GM_setValue('cfpi_clist_' + problem.contestId + problem.index, { ts: Date.now(), rating });
    }
    return rating;
  }

  function offerKeyPrompt(row) {
    const link = document.createElement('a');
    link.className = 'cfpi-est-src';
    link.href = '#';
    link.textContent = 'add API key';
    link.addEventListener('click', (e) => {
      e.preventDefault();
      askForClistKey();
    });
    row.appendChild(document.createTextNode(' '));
    row.appendChild(link);
  }

  async function getClistRating(problem, search) {
    const key = 'cfpi_clist_' + problem.contestId + problem.index;
    const cached = GM_getValue(key, null);
    if (cached && cached.rating && Date.now() - cached.ts < CLIST_TTL_MS) return { rating: cached.rating };

    const harvested = harvestedRating(problem);
    if (harvested) return { rating: harvested };

    // The API is the reliable route: Cloudflare challenges cross-site requests for
    // /problems/ but lets /api/ through, so a key makes the lookup work everywhere.
    if (clistAuth()) {
      const api = await getClistRatingViaApi(problem);
      if (api.rating) GM_setValue(key, { ts: Date.now(), rating: api.rating });
      if (api.rating || api.note === 'not listed') return api;
      console.warn(LOG, 'clist API failed, falling back to the problems page:', api.note);
    }

    const res = await httpGet(search);

    if (!res.ok) {
      console.warn(LOG, 'clist request failed:', res.status, res.error || '');
      if (cached && cached.rating) return { rating: cached.rating };
      // Cloudflare sits in front of clist and challenges requests that do not come
      // from a normal tab; a single manual visit usually clears it for a while.
      if (res.status === 403 || res.status === 503 || /just a moment|attention required|cf-browser-verification/i.test(res.text)) {
        return {
          note: 'blocked',
          detail:
            'Cloudflare challenges background requests to clist (HTTP ' + res.status + '). ' +
            'Click to let the browser load the page itself, or add a Clist API key from the Tampermonkey menu.',
        };
      }
      return {
        note: res.status ? 'HTTP ' + res.status : res.error || 'unreachable',
        detail: 'Could not reach ' + search,
      };
    }

    const rating = parseClistRating(res.text, problem);
    if (!rating) return { note: 'not listed', detail: 'Clist has no rating for this problem yet.' };

    GM_setValue(key, { ts: Date.now(), rating });
    return { rating };
  }

  // Cloudflare serves a managed challenge to anything that is not a real page view,
  // so GM_xmlhttpRequest can never get through. Letting the browser open the page in a
  // background tab does work: this instance of the script runs there, reads the whole
  // contest off the table, and the Codeforces tab picks the numbers up from storage.
  function harvestClist() {
    const m = /[?&]search=(\d+)/.exec(location.search);
    if (!m) return;

    const ratings = {};
    for (const tr of document.querySelectorAll('tr')) {
      const link = Array.from(tr.querySelectorAll('a[href]'))
        .map((a) => /codeforces\.com\/(?:contest|gym)\/(\d+)\/problem\/([A-Za-z]\d*)/i.exec(a.href))
        .find(Boolean);
      if (!link || link[1] !== m[1]) continue;

      const colored = tr.querySelector('.coder-color');
      const text = colored ? colored.textContent.trim() : '';
      if (/^\d{3,4}$/.test(text)) ratings[link[2].toUpperCase()] = text;
    }

    if (Object.keys(ratings).length) {
      GM_setValue('cfpi_contest_' + m[1], { ts: Date.now(), ratings });
      console.log(LOG, 'harvested', Object.keys(ratings).length, 'ratings for contest', m[1]);
    }
  }

  function harvestedRating(problem) {
    const entry = GM_getValue('cfpi_contest_' + problem.contestId, null);
    if (!entry || Date.now() - entry.ts > CLIST_TTL_MS) return null;
    return entry.ratings[problem.index] || null;
  }

  function offerTabFallback(value, problem, search) {
    const link = document.createElement('a');
    link.className = 'cfpi-est-load';
    link.textContent = 'load from clist';
    value.textContent = '';
    value.appendChild(link);

    link.addEventListener(
      'click',
      async () => {
        link.textContent = 'loading\u2026';
        const rating = await loadContestInTab(problem, search);
        if (!rating) {
          value.textContent = 'not listed';
          return;
        }
        GM_setValue('cfpi_clist_' + problem.contestId + problem.index, { ts: Date.now(), rating });
        value.textContent = rating;
        makeToggleable(value, value, 'estimate');
      },
      { once: true }
    );
  }

  async function loadContestInTab(problem, search) {
    const stamp = (GM_getValue('cfpi_contest_' + problem.contestId, null) || {}).ts || 0;
    const tab = GM_openInTab(search, { active: false, insert: true, setParent: true });

    for (let i = 0; i < 60; i++) {
      await new Promise((r) => setTimeout(r, 500));
      const entry = GM_getValue('cfpi_contest_' + problem.contestId, null);
      if (entry && entry.ts !== stamp) {
        try {
          tab.close();
        } catch (e) {
          /* the tab may already be gone */
        }
        return entry.ratings[problem.index] || null;
      }
    }
    // Still nothing after 30s: a challenge is probably waiting, so leave the tab for
    // the user to answer by hand instead of silently closing it.
    return null;
  }

  async function getClistRatingViaApi(problem) {
    const url =
      'https://clist.by/api/v4/problem/?format=json&limit=1&url=' +
      encodeURIComponent(
        'https://codeforces.com/' +
          (problem.isGym ? 'gym/' : 'contest/') +
          problem.contestId +
          '/problem/' +
          problem.index
      );

    // Sent as a header, never as a query parameter, so the key stays out of URLs.
    const res = await httpGet(url, { Authorization: 'ApiKey ' + clistAuth() });
    if (!res.ok) {
      console.warn(LOG, 'clist API failed:', res.status, res.error || '');
      return { note: res.status === 401 ? 'bad clist key' : 'HTTP ' + (res.status || res.error) };
    }

    let json;
    try {
      json = JSON.parse(res.text);
    } catch (e) {
      return { note: 'bad clist reply' };
    }

    const hit = json && json.objects && json.objects[0];
    if (!hit) return { note: 'not listed', detail: 'Clist has no entry for this problem yet.' };
    if (!hit.rating) return { note: 'not listed', detail: 'Clist has no rating for this problem yet.' };
    return { rating: String(hit.rating) };
  }

  function parseClistRating(html, problem) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const wanted = new RegExp(
      '(?:contest|gym)/' + problem.contestId + '/problem/' + problem.index + '$' +
        '|problemset/problem/' + problem.contestId + '/' + problem.index + '$',
      'i'
    );

    for (const tr of doc.querySelectorAll('tr')) {
      const match = Array.from(tr.querySelectorAll('a[href]')).some((a) =>
        wanted.test(a.getAttribute('href').replace(/[?#].*$/, '').replace(/\/+$/, ''))
      );
      if (!match) continue;

      const colored = tr.querySelector('.coder-color');
      if (colored && /^\d{3,4}$/.test(colored.textContent.trim())) return colored.textContent.trim();

      const cell = Array.from(tr.querySelectorAll('td'))
        .map((td) => td.textContent.trim())
        .find((t) => /^\d{3,4}$/.test(t));
      return cell || null;
    }
    return null;
  }

  // Resolves for every outcome, so the caller can tell a Cloudflare block (403/503)
  // apart from a timeout or a page that simply has no rating yet.
  function httpGet(url, headers) {
    return new Promise((resolve) => {
      GM_xmlhttpRequest({
        method: 'GET',
        url,
        timeout: 20000,
        anonymous: false, // send clist cookies, like a normal tab would
        headers: Object.assign(
          {
            Accept: 'text/html,application/xhtml+xml,application/json',
            'Accept-Language': 'en-US,en;q=0.9',
          },
          headers
        ),
        onload: (r) =>
          resolve({
            ok: r.status >= 200 && r.status < 300,
            status: r.status,
            text: r.responseText || '',
            headers: r.responseHeaders || '',
          }),
        onerror: (r) => resolve({ ok: false, status: (r && r.status) || 0, text: '', error: 'network error' }),
        ontimeout: () => resolve({ ok: false, status: 0, text: '', error: 'timeout' }),
      });
    });
  }

  // Kept in Tampermonkey's own storage rather than in the script, so the key never
  // ends up in a copy of the file that gets shared or committed.
  function askForClistKey() {
    const v = prompt(
      'Clist credentials as "username:api_key" (get one at https://clist.by/api/v4/doc/):',
      cfg.clistAuth
    );
    if (v === null) return;
    cfg.clistAuth = v.trim();
    GM_setValue('cfpi_config', cfg);
    location.reload();
  }

  function registerMenu() {
    const flag = (k, label) =>
      GM_registerMenuCommand((cfg[k] ? '☑' : '☐') + ' ' + label, () => {
        cfg[k] = !cfg[k];
        GM_setValue('cfpi_config', cfg);
        location.reload();
      });

    flag('hideTags', 'Hide tags');
    flag('hideRating', 'Hide rating');
    flag('sortTags', 'Sort tags by solved count');
    flag('showEstimate', 'Show estimated rating (Clist)');
    flag('autoFetch', 'Auto-load estimate from clist (opens a background tab)');
    GM_registerMenuCommand('Set Clist API key…', askForClistKey);
    GM_registerMenuCommand('Set Codeforces handle…', () => {
      const v = prompt('Codeforces handle (leave blank to use the logged-in one):', cfg.handle);
      if (v === null) return;
      cfg.handle = v.trim();
      GM_setValue('cfpi_config', cfg);
      location.reload();
    });
  }

  function injectStyle() {
    const style = document.createElement('style');
    style.textContent = `
      .cfpi-chip {
        cursor: pointer;
      }
      .cfpi-hidden,
      .cfpi-hidden * {
        background-color: #b4b4b4 !important;
        color: transparent !important;
        text-shadow: none !important;
        user-select: none;
      }
      .cfpi-hidden {
        border-radius: 3px;
      }
      .cfpi-count {
        font-size: 0.9em;
        color: #777;
      }
      .cfpi-switch {
        margin-left: 6px;
        white-space: nowrap;
      }
      .cfpi-bar {
        clear: both;
        text-align: right;
        font-size: 1.1rem;
        padding: 2px 6px 4px;
      }
      .cfpi-bar a {
        cursor: pointer;
      }
      .cfpi-est {
        clear: both;
        padding: 4px 6px 6px;
        font-size: 1.2rem;
        border-top: 1px solid #ddd;
      }
      .cfpi-est-val {
        font-weight: bold;
        padding: 0 3px;
      }
      .cfpi-est-load {
        cursor: pointer;
        font-weight: normal;
      }
      .cfpi-est-src {
        font-size: 0.9em;
        color: #777 !important;
      }
    `;
    document.head.appendChild(style);
  }
})();
