// content.js — Gemini automation (MV3)
// Order: Target → Variation (includes base as variation 0) → Iteration (default 3)
// Appends CONTEXT to each prompt. Merges incoming targets with defaults.
//
//------ BUP 3
//

console.log('Gemini Automation content script loaded.');

// ====== CONFIG ======
let ITERATIONS_PER_COMBO = 1; // can be overridden via START_AUTOMATION

const DEFAULT_TARGETS = {};

const DEFAULT_CONTEXT = '';


// ====== RUNTIME STATE ======
let automationTargets = null;   // merged set used at runtime
let automationContext = null;
let onlyKeys = null;            // optional subset to run
// New settings-based model
let settings = null;            // structured settings (context + run)
let flatTargets = [];           // array of { aspect_ratio, prompt }
let isRunning = false;

let targetKeys = [];
let currentTargetIndex = 0;
let currentVariationIndex = 0;  // 0 = base
let currentIteration = 1;       // 1..ITERATIONS_PER_COMBO

const downloadedSrcs = new Set();

// ====== SELECTORS ======
const PROMPT_TEXTAREA_SELECTOR = 'div[contenteditable="true"][role="textbox"]';
const SUBMIT_BUTTON_SELECTOR = [
  'button[type="submit"]',
  'button[data-testid="send-button"]',
  '[aria-label^="Send"]',
  'button[aria-label*="Send"]',
  'button.send-button'
].join(',');
const IMAGE_RESULT_SELECTOR = [
  '.image-container img',
  'img[data-mime-type^="image/"]',
  'img[src^="blob:"]',
  'img[src^="data:image/"]',
  'img[src^="https://"]'
].join(',');

// ====== UTILS ======
const delay = (ms) => new Promise(r => setTimeout(r, ms));
const getContext = () => (automationContext || DEFAULT_CONTEXT);
const getSettingsContext = () => (settings?.context || null);

async function waitForElement(selector, timeout = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const el = document.querySelector(selector);
    if (el) return el;
    await delay(250);
  }
  return null;
}

// ====== DOWNLOAD HELPERS ======
function sanitizeForFilename(s) {
  return String(s || '')
    .replace(/[^a-z0-9._-]+/gi, '-')
    .replace(/^-+|-+$/g, '');
}
function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    try {
      const fr = new FileReader();
      fr.onerror = () => reject(fr.error || new Error('FileReader error'));
      fr.onload = () => resolve(fr.result);
      fr.readAsDataURL(blob);
    } catch (e) { reject(e); }
  });
}
async function resolveDownloadUrl(src) {
  if (!src) return null;
  if (src.startsWith('blob:')) {
    try {
      const resp = await fetch(src);
      const blob = await resp.blob();
      return await blobToDataUrl(blob);
    } catch (e) {
      console.warn('Failed to convert blob URL to data URL:', e);
      return null;
    }
  }
  return src;
}

function mergeTargets(incoming) {
  // Shallow merge is fine: default keys + incoming overrides/new keys
  if (incoming && typeof incoming === 'object') {
    return { ...DEFAULT_TARGETS, ...incoming };
  }
  return { ...DEFAULT_TARGETS };
}

function getVariationsForTarget(targetObj) {
  return [targetObj.base, ...(targetObj.variations || [])];
}

// ====== NEW MODEL HELPERS ======
function inferAspectRatioFromKey(key = '') {
  if (/1[_:]?1/.test(key)) return '1:1';
  if (/4[_:]?5/.test(key)) return '4:5';
  if (/16[_:]?9/.test(key)) return '16:9';
  return '1:1';
}
function flattenLegacyTargets(obj) {
  if (!obj || typeof obj !== 'object') return [];
  const out = [];
  for (const [key, val] of Object.entries(obj)) {
    if (!val || typeof val !== 'object') continue;
    const ar = inferAspectRatioFromKey(key);
    if (val.base) out.push({ aspect_ratio: ar, prompt: val.base });
    if (Array.isArray(val.variations)) {
      for (const p of val.variations) out.push({ aspect_ratio: ar, prompt: p });
    }
  }
  return out;
}
function normalizeTargets(incoming) {
  if (Array.isArray(incoming)) return incoming.filter(t => t && t.aspect_ratio && t.prompt);
  if (incoming && typeof incoming === 'object') return flattenLegacyTargets(incoming);
  return [];
}

function getAllImages() {
  return Array.from(document.querySelectorAll(IMAGE_RESULT_SELECTOR))
    .filter(img => {
      const w = img.naturalWidth || img.width || 0;
      const h = img.naturalHeight || img.height || 0;
      return (w >= 128 && h >= 128);
    });
}
function getLatestImage() {
  const imgs = getAllImages();
  return imgs.length ? imgs[imgs.length - 1] : null;
}
function getSrc(img) { return (img && (img.currentSrc || img.src)) || null; }

async function waitForNewImage(prevSrc, timeout = 120000) {
  return new Promise((resolve, reject) => {
    let done = false;
    const finish = (img) => { if (done) return; done = true; clearTimeout(t); obs.disconnect(); clearInterval(p); resolve(img); };
    const check = () => {
      const latest = getLatestImage();
      const s = getSrc(latest);
      if (latest && s && s !== prevSrc) finish(latest);
    };
    const obs = new MutationObserver(check);
    obs.observe(document.body, { childList: true, subtree: true });
    const p = setInterval(check, 500);
    const t = setTimeout(() => { if (done) return; obs.disconnect(); clearInterval(p); reject(new Error('Timed out waiting for new image')); }, timeout);
    check();
  });
}

function typeIntoTextarea(selector, text) {
  const el = document.querySelector(selector);
  if (!el) { console.error("Prompt textarea not found!"); return false; }
  el.focus();
  try {
    el.innerHTML = text;
    el.dispatchEvent(new InputEvent('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  } catch {
    try {
      const sel = window.getSelection(); sel.removeAllRanges();
      const range = document.createRange(); range.selectNodeContents(el);
      sel.addRange(range); document.execCommand('insertText', false, text);
    } catch (e2) { console.error('Typing failed:', e2); return false; }
  }
  return true;
}

function clickButton(selector) {
  const btns = Array.from(document.querySelectorAll(selector));
  const btn = btns.at(-1);
  if (!btn) { console.warn(`Submit button not found with ${selector}`); return false; }
  btn.click();
  return true;
}
function pressEnterOnFocusedEditable() {
  const el = document.activeElement;
  if (!el || el.getAttribute('contenteditable') !== 'true') return false;
  const evt = new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', which: 13, keyCode: 13, bubbles: true });
  el.dispatchEvent(evt);
  return true;
}
async function submitPrompt() {
  if (clickButton(SUBMIT_BUTTON_SELECTOR)) return true;
  await delay(100);
  if (pressEnterOnFocusedEditable()) return true;
  console.error('Failed to submit prompt'); return false;
}

// ====== PROMPT BUILDER ======
function generatePromptText(targetKey, variationIndex, iterationIndex) {

  const TOKENS = {
    neutrals: ['Oat', 'Parchment', 'Ivory'],
    trust: ['Denim Blue', 'Slate Blue'],
    warm: ['Amber', 'Marigold'],
    info: 'Sky Blue'
  };
  const t = automationTargets[targetKey];
  const variations = getVariationsForTarget(t);
  const variationText = variations[variationIndex] || '';

  const parts = [];
  parts.push("Generate a minimal, clean image suitable for a modern app interface.");
  parts.push(t.base);
  if (variationText) parts.push(variationText);
  parts.push("The visual style should be clean, with soft-grain paper textures, gentle ambient shadows, and plenty of whitespace.");
  parts.push(
    `Use neutral tones like ${TOKENS.neutrals[0]} and ${TOKENS.neutrals[1]} as the primary background. ` +
    `Use secondary accents like ${TOKENS.trust[0]} and ${TOKENS.trust[1]} for emphasis and positive cues. ` +
    `Use accent colors like ${TOKENS.warm[0]} very sparingly as micro-accents. Avoid other colors.`
  );
  parts.push("Crucially, there should be no text (except if specifically requested), and no literal icons like forks or hands");
  parts.push(`Context: ${getContext()}`);
  parts.push(`This is iteration ${iterationIndex} for target "${targetKey}" and variation index ${variationIndex}. Provide a distinct composition while staying faithful to the constraints.`);
  return parts.join(' ');
}

function generatePromptTextFlat(target, iterationIndex) {
  const ctx = getSettingsContext();
  const parts = [];
  parts.push(target.prompt);
  if (ctx?.target_usage) parts.push(`Use-case: ${ctx.target_usage}.`);
  if (ctx?.visual_style) parts.push(`Visual style: ${ctx.visual_style}.`);
  if (ctx?.color_usage) parts.push(`Color guidance: ${ctx.color_usage}.`);
  if (ctx?.negative_prompting) parts.push(`Constraints: ${ctx.negative_prompting}.`);
  parts.push(`Aspect ratio: ${target.aspect_ratio}.`);
  parts.push(`This is iteration ${iterationIndex}. Provide a distinct composition while staying faithful to the constraints.`);
  return parts.join(' ');
}

// ====== MAIN LOOP ======
async function runAutomationCycle() {
  if (!isRunning) return;

  // New flow: flat targets when present
  if (flatTargets && flatTargets.length) {
    if (currentTargetIndex >= flatTargets.length) {
      console.log("Automation Complete!");
      isRunning = false;
      alert("Automation has finished!");
      return;
    }
    const t = flatTargets[currentTargetIndex];
    if (currentIteration > ITERATIONS_PER_COMBO) {
      currentIteration = 1;
      currentTargetIndex++;
      return runAutomationCycle();
    }
    const baselineSrc = getSrc(getLatestImage());
    const promptText = generatePromptTextFlat(t, currentIteration);
    const box = await waitForElement(PROMPT_TEXTAREA_SELECTOR, 15000);
    if (!box) { console.error('Prompt box did not appear. Stopping.'); isRunning = false; return; }
    if (!typeIntoTextarea(PROMPT_TEXTAREA_SELECTOR, promptText)) { isRunning = false; return; }
    await delay(250);
    const submitted = await submitPrompt();
    if (!submitted) { isRunning = false; return; }
    let newImgEl;
    try {
      newImgEl = await waitForNewImage(baselineSrc, 120000);
    } catch (e) {
      console.warn("No new image appeared, skipping to next iteration:", e.message);
      currentIteration++;
      await delay(2000);
      return runAutomationCycle();
    }
    let url = getSrc(newImgEl);
    if (!url) { await delay(1000); url = getSrc(newImgEl); }
    if (url && !downloadedSrcs.has(url)) {
      const safeKey = sanitizeForFilename(`${t.aspect_ratio}`);
      const downloadUrl = await resolveDownloadUrl(url);
      if (!downloadUrl) {
        console.warn('Skip download: could not resolve URL');
      } else {
        downloadedSrcs.add(url);
        chrome.runtime.sendMessage({ action: "downloadImage", imageUrl: downloadUrl, targetKey: safeKey, variationIndex: 1, version: currentIteration });
        console.log(`Downloaded: ${safeKey} iter#${currentIteration}`);
      }
    } else {
      console.log('Duplicate or missing URL, skipping download.');
    }
    currentIteration++;
    await delay(4000);
    return runAutomationCycle();
  }

  // Legacy flow below
  if (currentTargetIndex >= targetKeys.length) {
    console.log("Automation Complete!");
    isRunning = false;
    alert("Automation has finished!");
    return;
  }
  const targetKey = targetKeys[currentTargetIndex];
  const targetObj = automationTargets[targetKey];
  const variations = getVariationsForTarget(targetObj); // base + variations
  if (currentVariationIndex >= variations.length) {
    currentVariationIndex = 0;
    currentIteration = 1;
    currentTargetIndex++;
    return runAutomationCycle();
  }
  if (currentIteration > ITERATIONS_PER_COMBO) {
    currentIteration = 1;
    currentVariationIndex++;
    return runAutomationCycle();
  }
  console.log(`▶ target=${targetKey} • variation=${currentVariationIndex} (0=base) • iter=${currentIteration}/${ITERATIONS_PER_COMBO}`);
  const baselineSrc = getSrc(getLatestImage());
  const promptText = generatePromptText(targetKey, currentVariationIndex, currentIteration);
  if (!typeIntoTextarea(PROMPT_TEXTAREA_SELECTOR, promptText)) { isRunning = false; return; }
  await delay(250);
  const submitted = await submitPrompt();
  if (!submitted) { isRunning = false; return; }
  let newImgEl;
  try {
    newImgEl = await waitForNewImage(baselineSrc, 120000);
  } catch (e) {
    console.warn("No new image appeared, skipping to next iteration:", e.message);
    currentIteration++;
    await delay(2000);
    return runAutomationCycle();
  }
  let url = getSrc(newImgEl);
  if (!url) { await delay(1000); url = getSrc(newImgEl); }
  if (url && !downloadedSrcs.has(url)) {
    const safeKey = sanitizeForFilename(targetKey);
    const downloadUrl = await resolveDownloadUrl(url);
    if (!downloadUrl) {
      console.warn('Skip download: could not resolve URL');
    } else {
      downloadedSrcs.add(url);
      chrome.runtime.sendMessage({ action: "downloadImage", imageUrl: downloadUrl, targetKey: safeKey, variationIndex: currentVariationIndex + 1, version: currentIteration });
      console.log(`Downloaded: ${safeKey} var#${currentVariationIndex + 1} iter#${currentIteration}`);
    }
  } else {
    console.log('Duplicate or missing URL, skipping download.');
  }
  currentIteration++;
  await delay(4000);
  runAutomationCycle();
}

// ====== MESSAGE BRIDGE ======
chrome.runtime.onMessage.addListener((req, sender, sendResponse) => {
  if (req.action === "PING") {
    sendResponse({ ok: true, who: "content", v: "merge-2.1" });
    return;
  }
  if (req.action === "START_AUTOMATION") {
    if (isRunning) { sendResponse({ ok: false, reason: 'Already running' }); return; }

    // New flow: array of flat targets passed in
    const isArrayTargets = Array.isArray(req.targets);
    if (isArrayTargets && req.targets.length > 0) {
      settings = (req.settings && typeof req.settings === 'object') ? req.settings : null;
      if (settings?.run?.iterations_per_combo > 0) {
        ITERATIONS_PER_COMBO = Math.floor(settings.run.iterations_per_combo);
      } else if (typeof req.iterationsPerCombo === 'number' && req.iterationsPerCombo > 0) {
        ITERATIONS_PER_COMBO = Math.floor(req.iterationsPerCombo);
      }
      flatTargets = normalizeTargets(req.targets);
      currentTargetIndex = 0;
      currentVariationIndex = 0;
      currentIteration = 1;
      isRunning = true;
      console.log(`Starting (flat) with ${flatTargets.length} targets • ${ITERATIONS_PER_COMBO} iterations.`);
      runAutomationCycle();
      sendResponse({ ok: true, targets: flatTargets.length, iter: ITERATIONS_PER_COMBO });
      return;
    }
    // Reject when no flat targets provided
    sendResponse({ ok: false, reason: 'No targets provided. Upload a CSV in the popup.' });
    return;
  }
});
