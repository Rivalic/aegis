import { parseRepository, retryTarget, analyzeRepository, demoAnalysis, AegisError } from './engine.mjs';

const ids = ['repo-form','repo-input','analyze-btn','cancel-btn','demo-btn','retry-btn','request-status','error-message','loading-indicator','rate-limit','result-mode','repo-name','repo-description','repo-branch','repo-license','repo-state','repo-link','retrieved-at','release-status','release-tag','release-date','release-link','observed-count','missing-count','unknown-count','na-count','check-search','status-filter','check-list','check-result-count','export-btn','checklist-list','review-progress','reset-review'];
const el = Object.fromEntries(ids.map(id => [id, document.getElementById(id)]));
if (ids.some(id => !el[id])) throw new Error('AEGIS interface is incomplete.');

const STATUS_LABELS = Object.freeze({observed:'Observed',not_observed:'Not observed',unknown:'Unknown',not_applicable:'Not applicable'});
const countsFor = Object.freeze({observed:'observed-count',not_observed:'missing-count',unknown:'unknown-count',not_applicable:'na-count'});
let result = null, controller = null, sequence = 0, lastInput = '', reviewed = new Set();

function node(tag, className = '', text = null) {
  const out = document.createElement(tag);
  if (className) out.className = className;
  if (text !== null) out.textContent = String(text);
  return out;
}
function text(id, value) { el[id].textContent = String(value ?? '—'); }
function status(id, value) {
  const normalized = Object.hasOwn(STATUS_LABELS,value) ? value : 'unknown';
  el[id].dataset.status = normalized;
  text(id, STATUS_LABELS[normalized]);
}
function badge(value) {
  const normalized = Object.hasOwn(STATUS_LABELS,value) ? value : 'unknown';
  const item = node('span','status-chip',STATUS_LABELS[normalized]);
  item.dataset.status = normalized;
  return item;
}
// Only web evidence on the exact GitHub HTTPS origin is clickable. API or
// external URLs, embedded credentials, control characters and altered hosts are discarded.
export function safeGithubUrl(value) {
  if (typeof value !== 'string' || value.length > 2048 || !value.startsWith('https://github.com/') || /[\u0000-\u001F\u007F]/u.test(value)) return null;
  try {
    const parsed = new URL(value);
    return parsed.origin === 'https://github.com' && parsed.protocol === 'https:' && !parsed.username && !parsed.password && !parsed.port && !parsed.search ? parsed.href : null;
  } catch { return null; }
}
function setLink(id, raw, enabled = result?.source === 'live') {
  const link = enabled ? safeGithubUrl(raw) : null;
  if (link) {
    el[id].setAttribute('href',link);
    el[id].hidden = false;
  } else {
    el[id].removeAttribute('href');
    el[id].hidden = true;
  }
}
function evidenceLink(raw) {
  const link = result?.source === 'live' ? safeGithubUrl(raw) : null;
  if (!link) return node('span','source-unavailable',result?.source === 'demo' ? 'Fictional evidence — no external source' : 'No specific source URL available');
  const a = node('a','text-link','View source evidence ↗');
  a.href = link; a.target = '_blank'; a.rel = 'noopener noreferrer';
  return a;
}
function dateLabel(value) {
  if (!value) return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  return date.toISOString().slice(0,16).replace('T',' ') + ' UTC';
}
function showRate(rate) {
  const {remaining,limit,resetAt} = rate ?? {};
  if (Number.isInteger(remaining) && Number.isInteger(limit) && remaining >= 0 && limit > 0) {
    const reset = dateLabel(resetAt);
    text('rate-limit','GitHub rate limit: '+remaining+' / '+limit+' remaining'+(reset ? ' · reset '+reset : ''));
  } else text('rate-limit','GitHub rate limit: not reported.');
}
function setBusy(busy) {
  el['analyze-btn'].disabled = busy; el['repo-input'].disabled = busy;
  el['loading-indicator'].hidden = !busy; el['cancel-btn'].hidden = !busy;
  el['repo-form'].setAttribute('aria-busy',String(busy));
  el['retry-btn'].disabled = busy;
}
function setError(message = '') {
  text('error-message',message); el['error-message'].hidden = !message;
}
function resultIsLive() { return result?.source === 'live'; }
function showOverview() {
  if (!result) return;
  const repo = result.repository, release = result.release;
  el['result-mode'].dataset.mode = resultIsLive() ? 'live' : 'demo';
  text('result-mode',resultIsLive() ? 'LIVE PUBLIC METADATA' : 'FICTIONAL DEMO');
  text('repo-name',repo.fullName); text('repo-description',repo.description || 'No description supplied.');
  text('repo-branch',repo.defaultBranch || 'Unknown');
  text('repo-license',repo.license || 'Not reported');
  text('repo-state',repo.archived ? 'Archived' : repo.disabled ? 'Disabled' : 'Not archived or disabled');
  text('retrieved-at',(resultIsLive()?'Retrieved: ':'Fictional observation: ')+(dateLabel(result.retrievedAt) || 'Date unavailable'));
  setLink('repo-link',repo.url);
  status('release-status',release.status);
  text('release-tag',release.tag || (release.status === 'not_observed' ? 'No published release observed' : 'Not known'));
  text('release-date',dateLabel(release.publishedAt) || (release.status === 'unknown' ? 'Release date could not be established.' : 'No date shown in returned metadata.'));
  setLink('release-link',release.url);
  for (const [state,id] of Object.entries(countsFor)) text(id,result.checks.filter(item=>item.status===state).length);
  if (resultIsLive()) showRate(result.rateLimit); else text('rate-limit','GitHub rate limit: not queried.');
  el['export-btn'].disabled = false;
}

function renderChecks() {
  const list = el['check-list']; const filter = el['status-filter'].value;
  const query = el['check-search'].value.trim().toLocaleLowerCase();
  const all = result?.checks ?? [];
  const filtered = all.filter(item => (!filter || item.status === filter) && (!query || [item.label,item.evidence,item.recommendation,item.status,STATUS_LABELS[item.status]].some(value => String(value ?? '').toLocaleLowerCase().includes(query))));
  text('check-result-count',filtered.length+' of '+all.length+' checks');
  list.replaceChildren();
  if (!filtered.length) { list.append(node('p','empty-state','No checks match these filters.')); return; }
  const fragment = document.createDocumentFragment();
  for (const check of filtered) {
    const card = node('article','check-card'); card.dataset.status = check.status;
    const head = node('div','check-card-head'); head.append(node('h4','',check.label),badge(check.status));
    card.append(head,node('p','check-evidence',check.evidence));
    card.append(evidenceLink(check.sourceUrl));
    const next = node('div','check-recommendation');
    next.append(node('strong','','NEXT STEP'),node('p','',check.recommendation || 'Review this signal in context.'));
    card.append(next); fragment.append(card);
  }
  list.append(fragment);
}
function reviewKey(check) { return String(check.id); }
function updateReviewProgress() {
  const total = result?.checks.length ?? 0;
  const count = result?.checks.filter(item => reviewed.has(reviewKey(item))).length ?? 0;
  text('review-progress',count+' / '+total+' reviewed');
  el['reset-review'].disabled = count === 0;
}
function renderChecklist() {
  const list = el['checklist-list']; list.replaceChildren();
  const recommendations = result?.checks ?? [];
  if (!recommendations.length) list.append(node('p','empty-state','No recommendations are available.'));
  else for (const item of recommendations) {
    const label = node('label','review-item');
    const check = node('input'); check.type = 'checkbox'; check.checked = reviewed.has(reviewKey(item));
    check.addEventListener('change',() => { if(check.checked) reviewed.add(reviewKey(item)); else reviewed.delete(reviewKey(item)); updateReviewProgress(); });
    const description = node('span'); description.append(node('strong','',item.label),node('small','',item.recommendation || 'Review this signal manually.'));
    label.append(check,description); list.append(label);
  }
  updateReviewProgress();
}
function loadResult(value) {
  result = value; reviewed = new Set();
  el['status-filter'].value = ''; el['check-search'].value = '';
  showOverview(); renderChecks(); renderChecklist();
}
function invalidateRetry() {
  lastInput = '';
  el['retry-btn'].hidden = true;
  setError();
  text('request-status','Repository input changed. Press Analyze to inspect this target. No request was sent.');
}
function stopRequest() {
  if (controller) controller.abort();
  controller = null; sequence++; setBusy(false);
}
function loadDemo() {
  if (controller) stopRequest();
  setError(); el['retry-btn'].hidden = true;
  el['repo-input'].removeAttribute('aria-invalid'); lastInput = '';
  loadResult(demoAnalysis());
  text('request-status','Fictional demonstration loaded locally. No GitHub request was sent.');
}
async function analyze(input) {
  if (controller) return;
  let repo;
  try { repo = parseRepository(input); }
  catch (error) {
    el['repo-input'].setAttribute('aria-invalid','true'); setError(error instanceof AegisError ? error.message : 'Enter a valid GitHub owner/repository identifier.');
    text('request-status','Input not accepted. No request was sent.');
    el['retry-btn'].hidden = true; el['repo-input'].focus(); return;
  }
  el['repo-input'].removeAttribute('aria-invalid'); el['repo-input'].value = repo.fullName;
  lastInput = repo.fullName; const own = ++sequence; const request = new AbortController(); controller = request;
  setError(); el['retry-btn'].hidden = true; setBusy(true);
  text('request-status','Inspecting '+repo.fullName+' using GitHub public metadata. The previous result remains visible until this request completes.');
  try {
    const data = await analyzeRepository(repo.fullName,{signal:request.signal});
    if (own !== sequence || request.signal.aborted) return;
    loadResult(data);
    text('request-status','Analysis complete for '+data.repository.fullName+'. Review unknown signals and evidence limits before drawing conclusions.');
  } catch (error) {
    if (own!==sequence || request.signal.aborted) return;
    if (error instanceof AegisError && error.rateLimit) showRate(error.rateLimit);
    setError(error instanceof AegisError ? error.message : 'Public metadata review could not be completed. No automatic retry was made.');
    text('request-status','Analysis did not complete. The previous result remains visible.');
    el['retry-btn'].hidden = false;
  } finally {
    if (own===sequence) { controller=null; setBusy(false); }
  }
}
// Local user-initiated export of only the displayed fields (never the raw API
// payload, request headers, credentials, IP, or additional user metadata).
function exportResult() {
  if (!result) return;
  const cleanUrl = value => resultIsLive() ? safeGithubUrl(value) : null;
  const data = {
    schema:1, application:'AEGIS', source:result.source, retrievedAt:result.retrievedAt,
    limitation:'Metadata and filename presence are indicators, not proof of code quality or security.',
    repository:{
      fullName:result.repository.fullName, description:result.repository.description,
      defaultBranch:result.repository.defaultBranch, license:result.repository.license,
      archived:result.repository.archived, disabled:result.repository.disabled,
      url:cleanUrl(result.repository.url)
    },
    release:{
      status:result.release.status,tag:result.release.tag,publishedAt:result.release.publishedAt,url:cleanUrl(result.release.url)
    },
    checks:result.checks.map(item=>({
      id:item.id,label:item.label,status:item.status,evidence:item.evidence,
      sourceUrl:cleanUrl(item.sourceUrl),recommendation:item.recommendation,reviewed:reviewed.has(reviewKey(item))
    })),
    rateLimit:resultIsLive()?{remaining:result.rateLimit?.remaining??null,limit:result.rateLimit?.limit??null,resetAt:result.rateLimit?.resetAt??null}:null
  };
  const blob = new Blob([JSON.stringify(data,null,2)+'\n'],{type:'application/json;charset=utf-8'});
  const url = URL.createObjectURL(blob); const a = node('a');
  a.href = url; a.download = 'aegis-repository-health.json'; a.hidden = true;
  document.body.append(a); a.click(); a.remove();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}

el['repo-form'].addEventListener('submit',event=>{event.preventDefault();void analyze(el['repo-input'].value);});
el['demo-btn'].addEventListener('click',loadDemo);
el['cancel-btn'].addEventListener('click',()=>{
  if (!controller) return;
  stopRequest(); setError();
  text('request-status','Request cancelled. The previous result remains visible.');
  el['retry-btn'].hidden = false; el['repo-input'].focus();
});
el['retry-btn'].addEventListener('click',()=>{
  if (controller || el['retry-btn'].hidden) return;
  const target = retryTarget(lastInput,el['repo-input'].value);
  if (!target) { invalidateRetry(); return; }
  void analyze(target);
});
el['check-search'].addEventListener('input',renderChecks);
el['status-filter'].addEventListener('change',renderChecks);
el['export-btn'].addEventListener('click',exportResult);
el['reset-review'].addEventListener('click',()=>{reviewed=new Set();renderChecklist();});
el['repo-input'].addEventListener('input',()=>{
  el['repo-input'].removeAttribute('aria-invalid');
  if (controller) return;
  // Invalidate the previous attempt immediately when the intended target
  // changes. Retry also rechecks the actual field for programmatic edits.
  if (!el['retry-btn'].hidden && !retryTarget(lastInput,el['repo-input'].value)) {
    invalidateRetry();
  } else if (el['retry-btn'].hidden && !el['error-message'].hidden) {
    invalidateRetry();
  }
});
window.addEventListener('pagehide',()=>{if(controller)controller.abort();});
loadDemo();
