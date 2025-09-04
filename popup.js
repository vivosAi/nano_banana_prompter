// popup.js — minimal, defensive, and loud about errors

// No baked-in prompts or tokens; CSV upload is required.

// ==== helpers ====
const CONTENT_FILE = 'content.js';
const statusEl = document.getElementById('status');   // safe: script loaded last
const btnEl = document.getElementById('startButton'); // safe: script loaded last
const csvInput = document.getElementById('csvInput');

function setStatus(msg) {
  if (statusEl) statusEl.textContent = msg;
  console.log('[popup]', msg);
}
function addStatus(msg) {
  if (statusEl) statusEl.textContent += `\n${msg}`;
  console.log('[popup]', msg);
}

function isGeminiUrl(url = '') {
  return /^https:\/\/(gemini|aistudio)\.google\.com(\/|$)/.test(url);
}

function ping(tabId) {
  return new Promise((resolve) => {
    try {
      chrome.tabs.sendMessage(tabId, { action: 'PING' }, (resp) => {
        if (chrome.runtime.lastError) {
          return resolve({ ok: false, err: chrome.runtime.lastError.message });
        }
        resolve(resp || { ok: false });
      });
    } catch (e) {
      resolve({ ok: false, err: e.message || String(e) });
    }
  });
}

async function ensureContentInjected(tabId) {
  // 1) Already present?
  const p1 = await ping(tabId);
  if (p1.ok) return true;

  // 2) Inject content.js
  try {
    await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: [CONTENT_FILE] });
  } catch (e) {
    console.error('executeScript failed:', e);
    setStatus(`Status: Could not inject.\nDetail: ${e?.message || e}`);
    return false;
  }

  // 3) Verify again
  const p2 = await ping(tabId);
  if (!p2.ok) {
    setStatus(`Status: Injected but content did not respond.${p2.err ? `\nDetail: ${p2.err}` : ''}`);
  }
  return !!p2.ok;
}

// ==== CSV handling (no external libs) ====
function parseCsvTwoCols(text) {
  // Parses CSV with 2 columns: aspect_ratio,prompt (prompt may be quoted with commas and newlines)
  // Minimal state machine to support quoted fields
  const rows = [];
  let field = '';
  let row = [];
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } // escaped quote
        else { inQuotes = false; }
      } else {
        field += c;
      }
    } else {
      if (c === '"') { inQuotes = true; }
      else if (c === ',') { row.push(field); field = ''; }
      else if (c === '\n' || c === '\r') {
        // finish row on newline; handle CRLF as a single break
        if (c === '\r' && text[i + 1] === '\n') { i++; }
        row.push(field); field = '';
        if (row.length > 1 || row.some(v => v.trim().length)) rows.push(row);
        row = [];
      } else { field += c; }
    }
  }
  // last field
  if (field.length || row.length) { row.push(field); rows.push(row); }
  return rows;
}

function csvToTargets(csvText) {
  const rows = parseCsvTwoCols(csvText).filter(r => r.length >= 2);
  if (!rows.length) return [];
  // If first row looks like headers, skip
  const header = rows[0].map(s => s.trim().toLowerCase());
  const startIdx = (header[0] === 'aspect_ratio' && header[1] === 'prompt') ? 1 : 0;
  const out = [];
  for (let i = startIdx; i < rows.length; i++) {
    const [aspect_ratio, prompt] = rows[i];
    const ar = (aspect_ratio || '').trim();
    const pr = (prompt || '').trim();
    if (!ar || !pr) continue;
    out.push({ aspect_ratio: ar, prompt: pr });
  }
  return out;
}

let sessionTargets = [];
csvInput?.addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    const targets = csvToTargets(text);
    sessionTargets = targets;
    setStatus(`Status: CSV loaded • ${targets.length} targets`);
    btnEl && (btnEl.disabled = targets.length === 0);
  } catch (err) {
    console.error('CSV parse failed:', err);
    setStatus('Status: Failed to parse CSV.');
    btnEl && (btnEl.disabled = true);
  }
});

async function loadSettings() {
  try {
    const url = chrome.runtime.getURL('data/nbp_settings.json');
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } catch (e) {
    console.warn('Failed to load packaged settings, using defaults:', e);
    return {
      context: {
        target_usage: 'placeholder app usage',
        visual_style: 'minimal with soft-grain textures, calm ambient shadows, generous whitespace',
        color_tokens: {},
        color_usage: 'use background neutrals for base; use secondary accents for emphasis; warm accents sparingly',
        negative_prompting: 'no on-image text unless requested; no clutter; no neon'
      },
      run: { iterations_per_combo: 1 }
    };
  }
}

async function startFlow() {
  try {
    const settings = await loadSettings();
    if (!sessionTargets || sessionTargets.length === 0) {
      setStatus('Status: Please upload a CSV (aspect_ratio,prompt) before starting.');
      btnEl && (btnEl.disabled = true);
      return;
    }
    setStatus('Status: Checking active tab…');
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !tab.id) {
      setStatus('Status: No active tab.');
      return;
    }

    // URL check is soft — proceed even if Chrome doesn't expose URL (no tabs perm),
    // but we included "tabs" permission to be safe.
    if (tab.url && !isGeminiUrl(tab.url)) {
      setStatus('Status: Open https://gemini.google.com/app first.');
      return;
    }

    setStatus('Status: Injecting/Verifying content script…');
    const ok = await ensureContentInjected(tab.id);
    if (!ok) {
      setStatus('Status: Could not load content script.\nChecks:\n• content.js at extension root?\n• Reloaded extension?\n• Host permissions for gemini.google.com?');
      return;
    }

    setStatus('Status: Starting…');
    chrome.tabs.sendMessage(tab.id, { action: 'START_AUTOMATION', targets: sessionTargets, settings }, (resp) => {
      const err = chrome.runtime.lastError;
      if (err) {
        setStatus(`Status: Failed to start.\nDetail: ${err.message}`);
        return;
      }
      if (!resp || !resp.ok) {
        setStatus(`Status: Failed to start.\nReason: ${resp?.reason || 'Unknown'}`);
        return;
      }
      setStatus('Status: Running… (you can close this popup)');
    });
  } catch (e) {
    console.error('Fatal in startFlow:', e);
    setStatus(`Status: Error.\n${e?.message || e}`);
  }
}

// wire UI
btnEl?.addEventListener('click', () => { startFlow(); });
