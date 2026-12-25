/**
 * AEGIS public repository evidence review. All API requests are unauthenticated
 * and restricted to fixed GitHub REST endpoints; no file bodies are requested.
 */
export const API_VERSION = '2026-03-10';
export const MAX_REQUESTS = 5;
const API = 'https://api.github.com';
const WEB = 'https://github.com';
const MAX_DIRECTORY_ENTRIES = 1000;
const LIMITS = Object.freeze({ metadata: 160 * 1024, directory: 2 * 1024 * 1024, release: 512 * 1024 });
const unsafe = /[\u0000-\u001F\u007F-\u009F\u061C\u200E\u200F\u2028-\u202E\u2066-\u206F\uD800-\uDFFF]/u;
const ownerPattern = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const repoPattern = /^[A-Za-z0-9._-]{1,100}$/;
const shaPattern = /^[a-f0-9]{40}$/i;

const messages = Object.freeze({
  invalid_input: 'Enter a GitHub owner/repository or exact HTTPS GitHub repository URL.',
  not_found: 'GitHub did not return this public repository. Check its name and public visibility.',
  not_public: 'This review supports public repositories only.',
  rate_limited: 'GitHub rate limited this review. Wait for the available quota to reset; no request was retried.',
  forbidden: 'GitHub denied the public request. Review permissions or try again later.',
  offline: 'The GitHub request could not be completed. Check connectivity and browser access.',
  aborted: 'The review was cancelled.',
  timeout: 'A GitHub request exceeded its time limit.',
  invalid_response: 'GitHub returned an unexpected or oversized response.',
  http_error: 'GitHub could not return the requested public metadata.',
});

export class AegisError extends Error {
  constructor(code, rateLimit = null) {
    super(messages[code] ?? messages.http_error);
    this.name = 'AegisError';
    this.code = Object.hasOwn(messages, code) ? code : 'http_error';
    if (rateLimit) this.rateLimit = { ...rateLimit };
  }
}

export function parseRepository(input) {
  if (typeof input !== 'string' || input.length > 220 || unsafe.test(input)) {
    throw new AegisError('invalid_input');
  }
  let text = input.trim();
  if (/^https:/i.test(text)) {
    const match = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/?$/i.exec(text);
    if (!match || match[0].length !== text.length) throw new AegisError('invalid_input');
    text = match[1] + '/' + match[2];
  }
  const parts = text.split('/');
  if (parts.length !== 2) throw new AegisError('invalid_input');
  const [owner, repo] = parts;
  if (!ownerPattern.test(owner) || owner.includes('--') || /[^A-Za-z0-9-]/.test(owner) ||
      !repoPattern.test(repo) || /[^A-Za-z0-9._-]/.test(repo) || repo === '.' || repo === '..' ||
      repo.toLowerCase().endsWith('.git')) {
    throw new AegisError('invalid_input');
  }
  return { owner, repo, fullName: owner + '/' + repo };
}

/** A retry must refer to the same repository currently visible in the input. */
export function retryTarget(previous, visible) {
  try {
    const prior = parseRepository(previous).fullName;
    const entered = parseRepository(visible).fullName;
    return prior.toLowerCase() === entered.toLowerCase() ? entered : null;
  } catch {
    return null;
  }
}

function validObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function displayText(value, max) {
  if (typeof value !== 'string' || unsafe.test(value)) return null;
  const clean = value.trim();
  if (!clean) return null;
  // Slice by Unicode code points so an astral character cannot be split.
  return [...clean].slice(0, max).join('');
}
function fileName(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 255 &&
    !unsafe.test(value) && !/[\\/]/.test(value) && value !== '.' && value !== '..' ? value : null;
}
function refName(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 255 ||
      unsafe.test(value) || /[ ~^:?*\[\\]/.test(value) ||
      value.startsWith('/') || value.endsWith('/') || value.includes('//') ||
      value.includes('..') || value.includes('@{') || value === '@' || value.endsWith('.') ||
      value.split('/').some((part) => part.startsWith('.') || part.endsWith('.lock'))) return null;
  return value;
}
const emptyRate = () => ({ remaining: null, limit: null, resetAt: null });
function unsignedInteger(value) {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}
function updateRate(headers, state) {
  const remaining = unsignedInteger(headers.get('x-ratelimit-remaining'));
  const limit = unsignedInteger(headers.get('x-ratelimit-limit'));
  const reset = unsignedInteger(headers.get('x-ratelimit-reset'));
  if (remaining !== null) state.remaining = remaining;
  if (limit !== null) state.limit = limit;
  if (reset !== null && reset <= 8_640_000_000_000) {
    const date = new Date(reset * 1000);
    if (Number.isFinite(date.getTime())) state.resetAt = date.toISOString();
  }
}
function statusError(response, state) {
  const status = response.status;
  if (status === 404) return new AegisError('not_found', state);
  if (status === 429 || (status === 403 &&
      (response.headers.get('x-ratelimit-remaining') === '0' || response.headers.has('retry-after')))) {
    return new AegisError('rate_limited', state);
  }
  if (status === 403) return new AegisError('forbidden', state);
  if (status >= 300 && status < 400) return new AegisError('invalid_response', state);
  return new AegisError('http_error', state);
}
function quietlyCancel(body) {
  try { Promise.resolve(body?.cancel()).catch(() => {}); } catch { /* no response body exposed */ }
}
function ensureNotAborted(signal, rate) {
  if (signal?.aborted) throw new AegisError('aborted', rate);
}
function utcTimestamp(value) {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?Z$/.exec(value);
  if (!match || match[0].length !== value.length) return null;
  const canonical = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}.${(match[7] ?? '').padEnd(3, '0')}Z`;
  const ms = Date.parse(canonical);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString() === canonical ? canonical : null;
}

async function readBoundedJson(response, maxBytes, race, rate) {
  const contentType = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  if (!['application/json', 'application/vnd.github+json', 'application/vnd.github.v3+json'].includes(contentType)) {
    quietlyCancel(response.body);
    throw new AegisError('invalid_response', rate);
  }
  const contentLength = response.headers.get('content-length');
  if (contentLength !== null) {
    const declared = unsignedInteger(contentLength);
    if (declared === null || declared > maxBytes) {
      quietlyCancel(response.body);
      throw new AegisError('invalid_response', rate);
    }
  }
  if (!response.body || typeof response.body.getReader !== 'function') {
    throw new AegisError('invalid_response', rate);
  }
  const reader = response.body.getReader();
  const chunks = [];
  let bytes = 0;
  let finished = false;
  try {
    for (;;) {
      const { value, done } = await race(reader.read());
      if (done) break;
      if (!(value instanceof Uint8Array)) throw new AegisError('invalid_response', rate);
      bytes += value.byteLength;
      if (bytes > maxBytes) throw new AegisError('invalid_response', rate);
      chunks.push(value);
    }
    finished = true;
    const buffer = new Uint8Array(bytes);
    let offset = 0;
    for (const chunk of chunks) { buffer.set(chunk, offset); offset += chunk.byteLength; }
    try {
      return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer));
    } catch {
      throw new AegisError('invalid_response', rate);
    }
  } finally {
    if (!finished) {
      try { Promise.resolve(reader.cancel()).catch(() => {}); } catch { /* cancel only */ }
    }
    try { reader.releaseLock(); } catch { /* abort may still be settling */ }
  }
}

function createClient(fetchImpl, outerSignal, rate, timeoutMs) {
  let requestCount = 0;
  let stopped = false;
  return async (path, limit) => {
    ensureNotAborted(outerSignal, rate);
    if (stopped || rate.remaining === 0) throw new AegisError('rate_limited', rate);
    if (++requestCount > MAX_REQUESTS) throw new AegisError('invalid_response', rate);
    const url = API + path;
    const controller = new AbortController();
    let didTimeout = false;
    const abortFromCaller = () => controller.abort();
    outerSignal?.addEventListener('abort', abortFromCaller, { once: true });
    if (outerSignal?.aborted) controller.abort();
    const timer = setTimeout(() => { didTimeout = true; controller.abort(); }, timeoutMs);
    let rejectAbort;
    const aborted = new Promise((_, reject) => { rejectAbort = reject; });
    // Register a handler on the shared promise even if a caller aborts before fetch.
    aborted.catch(() => {});
    const onAbort = () => rejectAbort(new AegisError(didTimeout ? 'timeout' : 'aborted', rate));
    controller.signal.addEventListener('abort', onAbort, { once: true });
    if (controller.signal.aborted) onAbort();
    const race = (promise) => Promise.race([promise, aborted]);
    try {
      const response = await race(fetchImpl(url, {
        method: 'GET',
        headers: {
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': API_VERSION,
        },
        credentials: 'omit',
        redirect: 'error',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        signal: controller.signal,
      }));
      if (!response || !response.headers || typeof response.headers.get !== 'function' ||
          !Number.isInteger(response.status) || response.redirected ||
          (response.url && response.url !== url)) {
        quietlyCancel(response?.body);
        throw new AegisError('invalid_response', rate);
      }
      updateRate(response.headers, rate);
      if (response.status !== 200) {
        quietlyCancel(response.body);
        const error = statusError(response, rate);
        if (error.code === 'rate_limited') stopped = true;
        throw error;
      }
      return await readBoundedJson(response, limit, race, rate);
    } catch (error) {
      if (outerSignal?.aborted) throw new AegisError('aborted', rate);
      if (didTimeout) throw new AegisError('timeout', rate);
      if (error instanceof AegisError) throw error;
      throw new AegisError('offline', rate);
    } finally {
      clearTimeout(timer);
      outerSignal?.removeEventListener('abort', abortFromCaller);
      controller.signal.removeEventListener('abort', onAbort);
    }
  };
}

function repositoryMetadata(raw, requested, rate) {
  if (!validObject(raw) || typeof raw.full_name !== 'string' ||
      typeof raw.private !== 'boolean' || typeof raw.archived !== 'boolean' ||
      typeof raw.disabled !== 'boolean') throw new AegisError('invalid_response', rate);
  if (raw.private || (raw.visibility != null && raw.visibility !== 'public')) {
    throw new AegisError('not_public', rate);
  }
  let canonical;
  try { canonical = parseRepository(raw.full_name); }
  catch { throw new AegisError('invalid_response', rate); }
  if (raw.full_name !== canonical.fullName || canonical.fullName.toLowerCase() !== requested.fullName.toLowerCase()) {
    throw new AegisError('invalid_response', rate);
  }
  const defaultBranch = refName(raw.default_branch);
  if (!defaultBranch) throw new AegisError('invalid_response', rate);
  const spdx = validObject(raw.license) ? displayText(raw.license.spdx_id, 80) : null;
  const license = spdx && spdx !== 'NOASSERTION' ? spdx : null;
  return {
    fullName: canonical.fullName,
    description: displayText(raw.description, 280),
    defaultBranch,
    archived: raw.archived,
    disabled: raw.disabled,
    license,
    url: WEB + '/' + canonical.fullName,
  };
}

// The root endpoint is a directory by definition. Its listing provides only
// names/types here; all other fields (URLs, owner info, etc.) are discarded.
function rootListing(raw) {
  if (!Array.isArray(raw)) return { status: 'unknown', entries: [], complete: false };
  let complete = raw.length < MAX_DIRECTORY_ENTRIES;
  const entries = [];
  for (const row of raw.slice(0, MAX_DIRECTORY_ENTRIES)) {
    const name = validObject(row) ? fileName(row.name) : null;
    if (!name || !['file', 'dir', 'symlink', 'submodule'].includes(row.type)) {
      complete = false; continue;
    }
    entries.push({ name, type: row.type, sha: typeof row.sha === 'string' && row.sha.length === 40 && shaPattern.test(row.sha) ? row.sha.toLowerCase() : null });
  }
  return { status: 'listed', entries, complete };
}

// Child directories are inspected by immutable tree SHA from the root listing.
// This nonrecursive Git Trees endpoint cannot return a file/blob body even if
// the branch changes after the initial lookup.
function treeListing(raw, expectedSha) {
  if (!validObject(raw) || raw.sha !== expectedSha || !Array.isArray(raw.tree) ||
      typeof raw.truncated !== 'boolean') {
    return { status: 'unknown', entries: [], complete: false };
  }
  let complete = raw.tree.length < MAX_DIRECTORY_ENTRIES && !raw.truncated;
  const entries = [];
  for (const row of raw.tree.slice(0, MAX_DIRECTORY_ENTRIES)) {
    const name = validObject(row) ? fileName(row.path) : null;
    if (!name || !['blob', 'tree', 'commit'].includes(row.type)) { complete = false; continue; }
    entries.push({ name, type: row.type === 'tree' ? 'dir' : row.type === 'blob' ? (row.mode === '120000' ? 'symlink' : 'file') : 'submodule' });
  }
  return { status: 'listed', entries, complete };
}
const unknownListing = () => ({ status: 'unknown', entries: [], complete: false });
function listingMissing() { return { status: 'absent', entries: [], complete: true }; }

async function optional(request, path, limit, convert, signal, rate) {
  try { return { data: convert(await request(path, limit)), code: null }; }
  catch (error) {
    ensureNotAborted(signal, rate);
    if (error instanceof AegisError && error.code === 'aborted') throw error;
    return { data: null, code: error instanceof AegisError ? error.code : 'invalid_response' };
  }
}

const branchUrl = (repo) => repo.url + '/tree/' + encodeURIComponent(repo.defaultBranch);
const directoryUrl = (repo, directory) => directory ? branchUrl(repo) + '/' + encodeURIComponent(directory) : branchUrl(repo);
function check(id, label, status, evidence, sourceUrl, recommendation) {
  return { id, label, status, evidence, sourceUrl, recommendation };
}

const community = [
  { id: 'readme', label: 'README', pattern: /^readme(?:\.[a-z0-9]+)?$/i, recommendation: 'Describe the project purpose, setup and usage in a README.' },
  { id: 'license', label: 'License', pattern: /^(?:licen[sc]e|copying|unlicense)(?:[._-][a-z0-9]+)?$/i, recommendation: 'If appropriate, add an explicit license after reviewing your rights and intended use.' },
  { id: 'security', label: 'Security policy', pattern: /^security(?:\.[a-z0-9]+)?$/i, recommendation: 'Consider documenting a responsible way to report security concerns.' },
  { id: 'contributing', label: 'Contribution guide', pattern: /^contributing(?:\.[a-z0-9]+)?$/i, recommendation: 'Describe the contribution process if outside contributions are welcome.' },
];

function communityCheck(item, repo, listings) {
  for (const [directory, listing] of listings) {
    const match = listing.entries.find((entry) => entry.type === 'file' && item.pattern.test(entry.name));
    if (match) {
      return check(item.id, item.label, 'observed',
        `A matching filename was listed: ${directory ? directory + '/' : ''}${match.name}. File contents were not read.`,
        directoryUrl(repo, directory), 'Review the document for accuracy and usefulness; presence alone does not establish quality.');
    }
  }
  if (item.id === 'license' && repo.license) {
    return check(item.id, item.label, 'observed',
      `GitHub metadata identifies a license as ${repo.license}; no matching file was found in the inspected listings. License text was not read.`,
      repo.url, 'Review the actual license terms separately; this is not a legal determination.');
  }
  if (listings.every(([, listing]) => listing.complete)) {
    return check(item.id, item.label, 'not_observed',
      'No matching filename was observed in the complete inspected root, .github and docs directory listings.',
      branchUrl(repo), item.recommendation);
  }
  return check(item.id, item.label, 'unknown',
    'No matching filename was observed, but at least one directory listing was unavailable, incomplete or truncated.',
    branchUrl(repo), 'Review the repository directly or retry after GitHub access is available.');
}

function testCheck(repo, root) {
  const found = root.entries.find(({ name, type }) =>
    (type === 'dir' && /^(test|tests|__tests__|spec|specs)$/i.test(name)) ||
    (type === 'file' && /(?:^test_[a-z0-9_.-]+|\.(?:test|spec)\.[a-z0-9]+$)/i.test(name)));
  if (found) return check('tests', 'Test paths', 'observed',
    `A conventional root-level test path was listed: ${found.name}. Tests were not read or executed.`,
    branchUrl(repo), 'Confirm the tests exercise relevant behavior and run in your build process.');
  return check('tests', 'Test paths', root.complete ? 'not_observed' : 'unknown',
    root.complete ? 'No conventional test filename or directory was observed at the root; tests may exist elsewhere.'
      : 'The root listing was unavailable or incomplete, so test path presence is unknown.',
    branchUrl(repo), 'Consider organizing tests in a discoverable location; review nested paths manually.');
}

function workflowsCheck(repo, github) {
  const found = github.entries.some((entry) => entry.type === 'dir' && entry.name === 'workflows');
  return check('workflows', 'GitHub Actions paths', found ? 'observed' : github.complete ? 'not_observed' : 'unknown',
    found ? 'The .github/workflows directory was observed. Workflow files, runs and results were not inspected.'
      : github.complete ? 'No .github/workflows directory was observed in the inspected paths; other CI systems may be present.'
        : 'The .github directory could not be checked completely; workflow presence is unknown.',
    github.status === 'listed' ? directoryUrl(repo, '.github') : branchUrl(repo), 'Review actual workflows, runs and other CI configuration separately.');
}

function releaseMetadata(raw, repo) {
  if (!validObject(raw) || raw.draft !== false || raw.prerelease !== false) return null;
  const tag = refName(raw.tag_name);
  const publishedAt = utcTimestamp(raw.published_at);
  if (!tag || !publishedAt) return null;
  return { status: 'observed', tag, publishedAt, url: repo.url + '/releases/tag/' + encodeURIComponent(tag) };
}
const noRelease = (status) => ({ status, tag: null, publishedAt: null, url: null });

function releaseCheck(repo, release) {
  return check('release', 'Latest published release', release.status,
    release.status === 'observed' ? `GitHub returned a latest published release tagged ${release.tag}.`
      : release.status === 'not_observed' ? 'GitHub returned 404 for the latest-release endpoint. This does not establish that there are no tags or prereleases.'
        : 'The latest-release endpoint was unavailable, incomplete or returned an unexpected response.',
    release.url ?? repo.url + '/releases', 'Publish a release when versioned distribution is appropriate; tags and prereleases may serve different purposes.');
}
function archivedCheck(repo) {
  return check('archived', 'Repository flags', repo.archived || repo.disabled ? 'not_observed' : 'observed',
    repo.disabled ? 'GitHub metadata marks this repository disabled.' :
      repo.archived ? 'GitHub metadata marks this repository archived.' :
        'GitHub metadata does not mark this repository archived or disabled. This does not establish maintenance activity.',
    repo.url, 'Check whether the repository status matches your intended maintenance model.');
}
function retrievedTime(now) {
  const value = typeof now === 'function' ? now() : now;
  const date = value === undefined ? new Date() : new Date(value);
  if (!Number.isFinite(date.getTime())) throw new AegisError('invalid_response');
  return date.toISOString();
}

/**
 * Explicitly invoked analysis: metadata + root contents + up to 2 nonrecursive
 * immutable directory tree listings + latest release. No retries. Each partial
 * failure is evidence uncertainty, not proof of absence.
 */
export async function analyzeRepository(input, {
  fetchImpl = globalThis.fetch, signal, now, timeoutMs = 8000,
} = {}) {
  const requested = parseRepository(input);
  if (typeof fetchImpl !== 'function') throw new AegisError('offline');
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30_000) throw new AegisError('invalid_input');
  const rate = emptyRate();
  const request = createClient(fetchImpl, signal, rate, timeoutMs);
  const path = '/repos/' + encodeURIComponent(requested.owner) + '/' + encodeURIComponent(requested.repo);
  const rawRepo = await request(path, LIMITS.metadata);
  const repo = repositoryMetadata(rawRepo, requested, rate);
  const canonicalPath = '/repos/' + repo.fullName.split('/').map(encodeURIComponent).join('/');
  const rootResponse = await optional(
    request, canonicalPath + '/contents?ref=' + encodeURIComponent(repo.defaultBranch),
    LIMITS.directory, rootListing, signal, rate);
  const root = rootResponse.data ?? unknownListing();

  async function child(directory) {
    const entry = root.entries.find((item) => item.name === directory && item.type === 'dir');
    if (!entry) return root.complete ? listingMissing() : unknownListing();
    if (!entry.sha) return unknownListing();
    const result = await optional(request,
      canonicalPath + '/git/trees/' + entry.sha, LIMITS.directory,
      (raw) => treeListing(raw, entry.sha), signal, rate);
    return result.data ?? unknownListing();
  }
  const github = await child('.github');
  const docs = await child('docs');
  const releaseResult = await optional(request, canonicalPath + '/releases/latest',
    LIMITS.release, (raw) => releaseMetadata(raw, repo), signal, rate);
  const release = releaseResult.data ?? noRelease(releaseResult.code === 'not_found' ? 'not_observed' : 'unknown');

  ensureNotAborted(signal, rate);
  const listings = [['', root], ['.github', github], ['docs', docs]];
  const checks = community.map((item) => communityCheck(item, repo, listings));
  checks.push(testCheck(repo, root), workflowsCheck(repo, github), releaseCheck(repo, release), archivedCheck(repo));
  return { repository: repo, checks, release, rateLimit: { ...rate }, retrievedAt: retrievedTime(now), source: 'live' };
}

/** Fictional, deterministic review; no GitHub calls or real source URLs. */
export function demoAnalysis() {
  const repository = { fullName: 'fictional-demo/example-project', description: 'Illustrative public repository review, not a live GitHub result.', defaultBranch: 'main', archived: false, disabled: false, license: 'MIT', url: null };
  const release = { status: 'observed', tag: 'v1.0.0', publishedAt: '2026-03-01T12:00:00.000Z', url: null };
  const checks = [
    check('readme', 'README', 'observed', 'Demo fixture lists README.md.', null, 'Review the document for clarity and accuracy.'),
    check('license', 'License', 'observed', 'Demo fixture lists LICENSE and reports MIT.', null, 'Confirm terms independently.'),
    check('security', 'Security policy', 'not_observed', 'No security-policy filename appears in the demo listings.', null, 'Consider a responsible reporting process.'),
    check('contributing', 'Contribution guide', 'unknown', 'The demo illustrates an unavailable directory listing.', null, 'Inspect the actual repository before drawing a conclusion.'),
    check('tests', 'Test paths', 'observed', 'The demo root lists tests/. No tests were executed.', null, 'Review and run tests separately.'),
    check('workflows', 'GitHub Actions paths', 'observed', 'The demo lists .github/workflows/. No runs were evaluated.', null, 'Review actual CI separately.'),
    check('release', 'Latest published release', 'observed', 'The demo fixture supplies v1.0.0.', null, 'Publish releases when appropriate.'),
    check('archived', 'Repository flags', 'observed', 'The demo metadata flags are not archived or disabled.', null, 'Check maintenance expectations.'),
  ];
  return { repository, checks, release, rateLimit: emptyRate(), retrievedAt: '2026-03-06T12:00:00.000Z', source: 'demo' };
}