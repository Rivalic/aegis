import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRepository, retryTarget, analyzeRepository, demoAnalysis, AegisError, API_VERSION, MAX_REQUESTS } from '../engine.mjs';

const SHA_GITHUB = 'a'.repeat(40);
const SHA_DOCS = 'b'.repeat(40);
const NOW = '2026-03-06T12:34:56.000Z';
const API = 'https://api.github.com';
const BASE = '/repos/Owner/Repo';
const ROOT = BASE + '/contents?ref=main';
const RELEASE = BASE + '/releases/latest';

function metadata(overrides = {}) {
  return {
    full_name: 'Owner/Repo', private: false, visibility: 'public',
    archived: false, disabled: false, default_branch: 'main',
    description: 'A fictional repository for tests.', license: { spdx_id: 'MIT' },
    owner: { login: 'Owner', email: 'PRIVATE_TEST_MARKER' },
    html_url: 'https://foreign.example/PRIVATE_TEST_MARKER',
    ...overrides,
  };
}

function json(value, status = 200, headers = {}) {
  return new Response(JSON.stringify(value), {
    status, headers: { 'content-type': 'application/json; charset=utf-8', ...headers },
  });
}
function file(name) { return { name, type: 'file', download_url: 'https://foreign.example/PRIVATE_TEST_MARKER' }; }
function folder(name, sha) { return { name, type: 'dir', sha, url: 'https://foreign.example/PRIVATE_TEST_MARKER' }; }
function tree(sha, entries, truncated = false) {
  return { sha, truncated, tree: entries.map(([path,type,mode]) => ({ path, type, mode, url: 'https://foreign.example/PRIVATE_TEST_MARKER' })) };
}
function release(overrides = {}) {
  return { tag_name: 'v1.0.0', published_at: '2026-03-01T09:00:00Z', draft: false, prerelease: false,
    body: 'PRIVATE_TEST_MARKER', assets: [{ browser_download_url: 'https://foreign.example/PRIVATE_TEST_MARKER' }],
    html_url: 'https://foreign.example/PRIVATE_TEST_MARKER', ...overrides };
}
function mock(entries) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    const path = url.slice(API.length);
    assert.equal(url, API + path);
    assert.ok(entries.has(path), 'Unexpected endpoint: ' + path);
    const value = entries.get(path);
    return typeof value === 'function' ? value(url, options) : value;
  };
  return { calls, fetchImpl };
}
function basic(overrides = {}) {
  return new Map([
    [BASE, json(metadata(overrides))],
    [ROOT, json([])],
    [RELEASE, json({ message: 'PRIVATE_TEST_MARKER' }, 404)],
  ]);
}
const run = (entries, options = {}) => {
  const m = mock(entries);
  return analyzeRepository('Owner/Repo', { fetchImpl: m.fetchImpl, now: NOW, ...options }).then(result => ({ result, calls: m.calls }));
};
const status = (result, id) => result.checks.find(check => check.id === id)?.status;
const rule = (result, id) => result.checks.find(check => check.id === id);
function errorCode(code) {
  return error => error instanceof AegisError && error.code === code && !error.message.includes('PRIVATE_TEST_MARKER');
}

test('parse accepts exact owner/repo and HTTPS GitHub repository URL', () => {
  for (const input of ['Owner/Repo',' https://github.com/Owner/Repo/ ','HTTPS://GITHUB.COM/Owner/Repo']) {
    assert.deepEqual(parseRepository(input), { owner:'Owner',repo:'Repo',fullName:'Owner/Repo' });
  }
  assert.deepEqual(parseRepository('org-name/.github'),{owner:'org-name',repo:'.github',fullName:'org-name/.github'});
});

test('parse rejects other origins, credentials, extra paths, dot paths, and controls', () => {
  for (const input of [
    '',null,'owner','/owner/repo','owner/repo/extra','owner/repo.git',
    'http://github.com/owner/repo','https://github.com:443/owner/repo',
    'https://user@github.com/owner/repo','https://github.com.evil.example/owner/repo',
    'https://github.com/owner/repo?x=1','https://github.com/owner/repo#x',
    'https://github.com/owner/repo/tree/main','https://github.com/owner/%2E%2E',
    'owner/..','owner/.','-owner/repo','owner-/repo','owner--name/repo',
    'owner/re\\po','owner/re po','owner/repo\n','owner/repo\u202E','a'.repeat(40)+'/repo',
  ]) assert.throws(() => parseRepository(input), errorCode('invalid_input'));
});

test('retry target requires the same repository currently entered, not a stale previous request', () => {
  assert.equal(retryTarget('owner/repo', 'owner/repo'), 'owner/repo');
  assert.equal(retryTarget('Owner/Repo', 'https://github.com/owner/repo/'), 'owner/repo');
  for (const value of ['owner/another', 'another/repo', '', 'https://example.invalid/owner/repo', 'owner/repo/issues']) {
    assert.equal(retryTarget('owner/repo', value), null);
  }
  assert.equal(retryTarget('', 'owner/repo'), null);
  assert.equal(retryTarget('invalid previous', 'owner/repo'), null);
});

test('full public review uses at most five exact unauthenticated endpoints with safe evidence', async () => {
  const entries = basic();
  entries.set(ROOT, json([file('README.md'),file('LICENSE'),folder('tests','c'.repeat(40)),
    folder('.github',SHA_GITHUB),folder('docs',SHA_DOCS)]));
  entries.set(BASE+'/git/trees/'+SHA_GITHUB, json(tree(SHA_GITHUB,[['SECURITY.md','blob','100644'],['workflows','tree','040000']])));
  entries.set(BASE+'/git/trees/'+SHA_DOCS, json(tree(SHA_DOCS,[['CONTRIBUTING.md','blob','100644']])));
  entries.set(RELEASE, json(release(),200,{'x-ratelimit-remaining':'55','x-ratelimit-limit':'60','x-ratelimit-reset':'1772802000'}));
  const { result, calls } = await run(entries);
  assert.equal(calls.length,MAX_REQUESTS);
  assert.deepEqual(calls.map(c=>c.url),[
    API+BASE, API+ROOT, API+BASE+'/git/trees/'+SHA_GITHUB,
    API+BASE+'/git/trees/'+SHA_DOCS, API+RELEASE,
  ]);
  for (const call of calls) {
    assert.equal(call.options.method,'GET');
    assert.equal(call.options.credentials,'omit');
    assert.equal(call.options.redirect,'error');
    assert.equal(call.options.cache,'no-store');
    assert.equal(call.options.referrerPolicy,'no-referrer');
    assert.equal(call.options.headers['X-GitHub-Api-Version'],API_VERSION);
    assert.equal(call.options.headers.Accept,'application/vnd.github+json');
    assert.equal(Object.keys(call.options.headers).length,2);
    assert.ok(call.options.signal instanceof AbortSignal);
  }
  assert.deepEqual(result.checks.map(c=>c.status),Array(8).fill('observed'));
  assert.equal(result.repository.fullName,'Owner/Repo');
  assert.equal(result.repository.license,'MIT');
  assert.equal(result.source,'live');
  assert.equal(result.retrievedAt,NOW);
  assert.equal(result.rateLimit.remaining,55);
  assert.equal(result.rateLimit.limit,60);
  assert.equal(result.rateLimit.resetAt,new Date(1772802000*1000).toISOString());
  assert.deepEqual(result.release,{status:'observed',tag:'v1.0.0',publishedAt:'2026-03-01T09:00:00.000Z',url:'https://github.com/Owner/Repo/releases/tag/v1.0.0'});
  assert.match(rule(result,'workflows').evidence,/not inspected/);
  assert.match(rule(result,'tests').evidence,/not read or executed/);
  assert.ok(!JSON.stringify(result).includes('PRIVATE_TEST_MARKER'));
  for (const c of result.checks) assert.ok(c.sourceUrl.startsWith('https://github.com/Owner/Repo'));
});

test('complete empty root triggers only three requests and no invented presence', async () => {
  const {result,calls}=await run(basic({license:null}));
  assert.equal(calls.length,3);
  for (const id of ['readme','license','security','contributing','tests','workflows','release']) {
    assert.equal(status(result,id),'not_observed');
  }
  assert.equal(status(result,'archived'),'observed');
  assert.match(rule(result,'release').evidence,/does not establish that there are no tags or prereleases/);
});

test('root directory paths that are files do not trigger child API requests', async () => {
  const entries=basic();
  entries.set(ROOT,json([{name:'.github',type:'file',sha:SHA_GITHUB},{name:'docs',type:'file',sha:SHA_DOCS}]));
  const {result,calls}=await run(entries);
  assert.equal(calls.length,3);
  assert.equal(status(result,'security'),'not_observed');
  assert.equal(status(result,'workflows'),'not_observed');
});

test('directory SHA must be exactly 40 hex characters; malformed SHA is unknown, never requested', async () => {
  for(const bad of [null,'not-a-sha','a'.repeat(39),'a'.repeat(41),'a'.repeat(40)+'\n','g'.repeat(40)]) {
    const entries=basic();
    entries.set(ROOT,json([folder('.github',bad)]));
    const {result,calls}=await run(entries);
    assert.equal(calls.length,3);
    assert.equal(status(result,'workflows'),'unknown');
    assert.equal(status(result,'security'),'unknown');
  }
});

test('root listing at its documented 1000-entry limit cannot prove missing paths', async () => {
  const entries=basic({license:null});
  entries.set(ROOT,json([file('README.md'),...Array.from({length:999},(_,i)=>file('dummy'+i))]));
  const {result,calls}=await run(entries);
  assert.equal(calls.length,3);
  assert.equal(status(result,'readme'),'observed');
  for (const id of ['license','security','contributing','tests','workflows']) assert.equal(status(result,id),'unknown');
});

test('malformed root listing entries turn absent checks unknown, but valid evidence is retained', async () => {
  const entries=basic({license:null});
  entries.set(ROOT,json([file('README.md'),{name:'broken',type:'mystery'}]));
  const {result}=await run(entries);
  assert.equal(status(result,'readme'),'observed');
  assert.equal(status(result,'security'),'unknown');
});

test('root response shaped like a file rather than directory is not read into report', async () => {
  const entries=basic({license:null});
  entries.set(ROOT,json({type:'file',content:'PRIVATE_TEST_MARKER'}));
  const {result,calls}=await run(entries);
  assert.equal(calls.length,3);
  assert.equal(status(result,'readme'),'unknown');
  assert.ok(!JSON.stringify(result).includes('PRIVATE_TEST_MARKER'));
});

test('truncated directory tree can establish visible evidence, not absence', async () => {
  const entries=basic();
  entries.set(ROOT,json([folder('.github',SHA_GITHUB)]));
  entries.set(BASE+'/git/trees/'+SHA_GITHUB,json(tree(SHA_GITHUB,[['SECURITY.md','blob','100644']],true)));
  const {result}=await run(entries);
  assert.equal(status(result,'security'),'observed');
  assert.equal(status(result,'workflows'),'unknown');
  assert.equal(status(result,'contributing'),'unknown');
});

test('tree SHA mismatch is not evidence for the requested directory', async () => {
  const entries=basic();
  entries.set(ROOT,json([folder('.github',SHA_GITHUB)]));
  entries.set(BASE+'/git/trees/'+SHA_GITHUB,json(tree(SHA_DOCS,[['SECURITY.md','blob','100644']])));
  const {result}=await run(entries);
  assert.equal(status(result,'security'),'unknown');
  assert.equal(status(result,'workflows'),'unknown');
});

test('symlink and submodule paths are not treated as ordinary community files', async () => {
  const entries=basic({license:null});
  entries.set(ROOT,json([folder('.github',SHA_GITHUB),{name:'LICENSE',type:'submodule'}]));
  entries.set(BASE+'/git/trees/'+SHA_GITHUB,json(tree(SHA_GITHUB,[['SECURITY.md','blob','120000']])));
  const {result}=await run(entries);
  assert.equal(status(result,'license'),'not_observed');
  assert.equal(status(result,'security'),'not_observed');
});

test('recognized license metadata establishes only observed metadata, even without a listed filename', async () => {
  const {result}=await run(basic());
  assert.equal(status(result,'license'),'observed');
  assert.match(rule(result,'license').evidence,/metadata identifies/);
  assert.match(rule(result,'license').evidence,/License text was not read/);
});

test('public archived/disabled flags do not imply maintenance activity', async () => {
  for(const flags of [{archived:true},{disabled:true}]) {
    const {result}=await run(basic(flags));
    assert.equal(status(result,'archived'),'not_observed');
  }
});

test('private or internal repo metadata stops immediately, without reading contents', async () => {
  for(const overrides of [{private:true},{visibility:'internal'}]) {
    const m=mock(basic(overrides));
    await assert.rejects(analyzeRepository('Owner/Repo',{fetchImpl:m.fetchImpl}), errorCode('not_public'));
    assert.equal(m.calls.length,1);
  }
});

test('canonical full_name must correspond to requested repo; mismatched or URL-shaped names reject', async () => {
  for(const full_name of ['Other/Repo','Owner/Other','https://github.com/Owner/Repo',' Owner/Repo ']) {
    const m=mock(basic({full_name}));
    await assert.rejects(analyzeRepository('Owner/Repo',{fetchImpl:m.fetchImpl}),errorCode('invalid_response'));
    assert.equal(m.calls.length,1);
  }
});

test('case-insensitive input accepts canonical casing and uses encoded default branch', async () => {
  const entries=new Map([
    ['/repos/owner/repo',json(metadata({default_branch:'feature/review'}))],
    [BASE+'/contents?ref=feature%2Freview',json([file('README.md')])],
    [RELEASE,json(release({tag_name:'release/v1'}))],
  ]);
  const m=mock(entries);
  const result=await analyzeRepository('owner/repo',{fetchImpl:m.fetchImpl,now:()=>new Date(NOW)});
  assert.equal(result.repository.fullName,'Owner/Repo');
  assert.equal(result.repository.defaultBranch,'feature/review');
  assert.equal(result.release.url,'https://github.com/Owner/Repo/releases/tag/release%2Fv1');
});

test('invalid branch metadata rejects before child requests; unsafe description is discarded', async () => {
  for(const default_branch of ['','../main','/other','main\n','main\u202e']) {
    const m=mock(basic({default_branch}));
    await assert.rejects(analyzeRepository('Owner/Repo',{fetchImpl:m.fetchImpl}),errorCode('invalid_response'));
    assert.equal(m.calls.length,1);
  }
  const {result}=await run(basic({description:'unsafe\u202emark'}));
  assert.equal(result.repository.description,null);
});

test('public metadata 404 is safe not_found and does not expose upstream body', async () => {
  const entries=basic();
  entries.set(BASE,json({message:'PRIVATE_TEST_MARKER'},404));
  const m=mock(entries);
  await assert.rejects(analyzeRepository('Owner/Repo',{fetchImpl:m.fetchImpl}),errorCode('not_found'));
  assert.equal(m.calls.length,1);
});

test('403 and 429 rate limits have safe codes and header-derived quota metadata', async () => {
  for(const [httpStatus,headers] of [
    [403,{'x-ratelimit-remaining':'0','x-ratelimit-limit':'60','x-ratelimit-reset':'1772802000'}],
    [403,{'retry-after':'30'}],
    [429,{}],
  ]) {
    const entries=basic();
    entries.set(BASE,json({message:'PRIVATE_TEST_MARKER'},httpStatus,headers));
    const m=mock(entries);
    await assert.rejects(analyzeRepository('Owner/Repo',{fetchImpl:m.fetchImpl}),error=>{
      assert.ok(errorCode('rate_limited')(error));
      assert.ok(Object.hasOwn(error,'rateLimit'));
      return true;
    });
    assert.equal(m.calls.length,1);
  }
});

test('403 without quota indicators is forbidden; other non-success statuses are generic', async () => {
  for(const [httpStatus,code] of [[403,'forbidden'],[500,'http_error'],[301,'invalid_response']]) {
    const entries=basic();
    entries.set(BASE,json({message:'PRIVATE_TEST_MARKER'},httpStatus));
    const m=mock(entries);
    await assert.rejects(analyzeRepository('Owner/Repo',{fetchImpl:m.fetchImpl}),errorCode(code));
    assert.equal(m.calls.length,1);
  }
});

test('zero remaining quota on successful metadata stops further requests and preserves uncertainty', async () => {
  const entries=basic();
  entries.set(BASE,json(metadata(),200,{'x-ratelimit-remaining':'0','x-ratelimit-limit':'60'}));
  const {result,calls}=await run(entries);
  assert.equal(calls.length,1);
  assert.equal(result.rateLimit.remaining,0);
  assert.equal(status(result,'readme'),'unknown');
  assert.equal(status(result,'release'),'unknown');
  assert.equal(status(result,'license'),'observed');
});

test('rate limit encountered on optional directory suppresses later calls, retains observed metadata', async () => {
  const entries=basic();
  entries.set(ROOT,json([file('README.md'),folder('.github',SHA_GITHUB),folder('docs',SHA_DOCS)]));
  entries.set(BASE+'/git/trees/'+SHA_GITHUB,json({},429));
  const {result,calls}=await run(entries);
  assert.equal(calls.length,3);
  assert.equal(status(result,'readme'),'observed');
  assert.equal(status(result,'security'),'unknown');
  assert.equal(status(result,'release'),'unknown');
});

test('rejects unexpected response origin or a followed redirect', async () => {
  for(const property of ['url','redirected']) {
    const response=json(metadata());
    Object.defineProperty(response,property,{value:property==='url'?'https://foreign.example/':true});
    const entries=new Map([[BASE,response]]);
    const m=mock(entries);
    await assert.rejects(analyzeRepository('Owner/Repo',{fetchImpl:m.fetchImpl}),errorCode('invalid_response'));
  }
});

test('rejects HTML, malformed JSON and invalid UTF-8 without disclosing contents', async () => {
  for(const response of [
    new Response('<p>PRIVATE_TEST_MARKER</p>',{headers:{'content-type':'text/html'}}),
    new Response('{"PRIVATE_TEST_MARKER"',{headers:{'content-type':'application/json'}}),
    new Response(new Uint8Array([0xC3,0x28]),{headers:{'content-type':'application/json'}}),
  ]) {
    const m=mock(new Map([[BASE,response]]));
    await assert.rejects(analyzeRepository('Owner/Repo',{fetchImpl:m.fetchImpl}),errorCode('invalid_response'));
  }
});

test('declared oversized metadata response is rejected before consuming body', async () => {
  let cancelled=false;
  const stream=new ReadableStream({cancel(){cancelled=true;}});
  const response=new Response(stream,{headers:{'content-type':'application/json','content-length':String(10*1024*1024)}});
  const m=mock(new Map([[BASE,response]]));
  await assert.rejects(analyzeRepository('Owner/Repo',{fetchImpl:m.fetchImpl}),errorCode('invalid_response'));
  assert.equal(cancelled,true);
});

test('streaming byte limit rejects oversized body without requiring Content-Length', async () => {
  let cancelled=false;
  const stream=new ReadableStream({start(controller){controller.enqueue(new Uint8Array(170*1024));},cancel(){cancelled=true;}});
  const response=new Response(stream,{headers:{'content-type':'application/json'}});
  const m=mock(new Map([[BASE,response]]));
  await assert.rejects(analyzeRepository('Owner/Repo',{fetchImpl:m.fetchImpl}),errorCode('invalid_response'));
  assert.equal(cancelled,true);
});

test('network failure and timeout are safely classified, no retries', async () => {
  let calls=0;
  await assert.rejects(analyzeRepository('Owner/Repo',{fetchImpl:async()=>{calls++;throw Error('PRIVATE_TEST_MARKER');}}),errorCode('offline'));
  assert.equal(calls,1);
  let usedSignal;
  await assert.rejects(analyzeRepository('Owner/Repo',{timeoutMs:8, fetchImpl:async(_,options)=>{usedSignal=options.signal;return new Promise(()=>{});}}),errorCode('timeout'));
  assert.equal(usedSignal.aborted,true);
});

test('abort before analysis makes no calls; abort during fetch stops immediately', async () => {
  const before=new AbortController();before.abort();
  let calls=0;
  await assert.rejects(analyzeRepository('Owner/Repo',{signal:before.signal,fetchImpl:async()=>{calls++;}}),errorCode('aborted'));
  assert.equal(calls,0);
  const during=new AbortController();
  await assert.rejects(analyzeRepository('Owner/Repo',{signal:during.signal,fetchImpl:async()=>{calls++;during.abort();return new Promise(()=>{});}}),errorCode('aborted'));
  assert.equal(calls,1);
});

test('abort during optional body read cancels analysis rather than returning partial success', async () => {
  const ctl=new AbortController();
  const entries=basic();
  entries.set(ROOT,()=> {
    const stream=new ReadableStream({start(){setTimeout(()=>ctl.abort(),5);}});
    return new Response(stream,{headers:{'content-type':'application/json'}});
  });
  const m=mock(entries);
  await assert.rejects(analyzeRepository('Owner/Repo',{fetchImpl:m.fetchImpl,signal:ctl.signal}),errorCode('aborted'));
  assert.equal(m.calls.length,2);
});

test('root failure is unknown, not absent, and optional release can remain observed', async () => {
  const entries=basic({license:null});
  entries.set(ROOT,json({},404));
  entries.set(RELEASE,json(release()));
  const {result,calls}=await run(entries);
  assert.equal(calls.length,3);
  for (const id of ['readme','license','security','contributing','tests','workflows']) assert.equal(status(result,id),'unknown');
  assert.equal(status(result,'release'),'observed');
});

test('latest release 403 is unknown while observed root evidence remains usable', async () => {
  const entries=basic();
  entries.set(ROOT,json([file('README.md')]));
  entries.set(RELEASE,json({},403));
  const {result}=await run(entries);
  assert.equal(status(result,'readme'),'observed');
  assert.equal(result.release.status,'unknown');
  assert.equal(result.release.tag,null);
});

test('malformed latest-release metadata never becomes invented release evidence', async () => {
  for(const overrides of [
    {tag_name:'../private'}, {tag_name:'tag\u202e'}, {published_at:'2026-02-30T00:00:00Z'},
    {draft:true}, {prerelease:true}, {published_at:null},
  ]) {
    const entries=basic();
    entries.set(RELEASE,json(release(overrides)));
    const {result}=await run(entries);
    assert.deepEqual(result.release,{status:'unknown',tag:null,publishedAt:null,url:null});
  }
});

test('demo fixture is deterministic, clearly labelled and has no real external links', () => {
  const result=demoAnalysis();
  assert.deepEqual(result,demoAnalysis());
  assert.equal(result.source,'demo');
  assert.equal(result.repository.url,null);
  assert.equal(result.release.url,null);
  assert.equal(result.checks.length,8);
  assert.ok(result.checks.every(c=>c.sourceUrl===null));
  assert.deepEqual(result.rateLimit,{remaining:null,limit:null,resetAt:null});
});