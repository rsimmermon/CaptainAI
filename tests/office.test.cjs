const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { startHost } = require('../dist/host');
const { commandFor } = require('../dist/runner');
const usage = require('../dist/usage');
// No test may ask a real service for usage. A test that needs a reader supplies its own.
usage.providers.installed = () => false;
for (const engine of ['Claude', 'Codex', 'Antigravity'])
  usage.providers.readers[engine] = () => { throw Error('A test tried to contact ' + engine + '.'); };
function savedInbox(dir) {
  const folder = path.join(dir, 'history');
  return fs.readdirSync(folder).flatMap((name) => {
    const rows = [];
    for (const line of fs.readFileSync(path.join(folder, name), 'utf8').split('\n')) {
      if (line) rows[Number(line.slice(0, line.indexOf('\t')))] = JSON.parse(line.slice(line.indexOf('\t') + 1));
    }
    return rows;
  });
}
function makeOffices(dir, root, runner) {
  const { Offices } = require('../dist/office');
  const host = new Offices(dir, root, runner);
  if (!host.list.length)
    host.change({ Action: 'office', Name: 'Test office', Root: root,
      Lead: { Name: 'Orchestrator', Engine: 'Codex' } });
  return host;
}

test('Version Control checks the selected office folder before invoking GitHub CLI', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-prs-'));
  const host = await startHost({dir: path.join(dir, 'host'), root: dir, port: 0});
  t.after(() => { host.close(); fs.rmSync(dir, {recursive: true, force: true}); });
  const [origin, token] = host.url.split('/#desktop=');
  const headers = {Authorization: 'Bearer ' + token, 'Content-Type': 'application/json'};
  const created = await fetch(origin + '/api/change', {method: 'POST', headers,
    body: JSON.stringify({Action: 'office', Name: 'Local files', Root: dir,
      Lead: {Name: 'Lead', Engine: 'Custom', Command: process.execPath}})});
  const [office] = await created.json();
  const endpoint = origin + '/api/pull-requests?office=' + office.ID;
  assert.equal((await fetch(endpoint)).status, 401);
  assert.equal((await fetch(endpoint + '&state=invalid', {headers})).status, 400);
  assert.equal((await fetch(endpoint + '&page=0', {headers})).status, 400);
  assert.equal((await fetch(endpoint + '&perPage=10', {headers})).status, 400);
  assert.equal((await fetch(endpoint + '&draft=invalid', {headers})).status, 400);
  assert.equal((await fetch(endpoint + '&author=bad%3Afilter', {headers})).status, 400);
  assert.equal((await fetch(origin + '/pager.js', {headers})).status, 200);
  assert.equal((await fetch(origin + '/theme.js', {headers})).status, 200);
  assert.equal((await fetch(origin + '/dark.css', {headers})).status, 200);
  const result = await fetch(endpoint + '&root=' + encodeURIComponent(process.cwd()), {headers});
  assert.deepEqual(await result.json(), {isRepository: false});
});

test('appearance preference switches every view and follows system changes only when selected', () => {
  const vm = require('node:vm');
  const values = new Map(), events = {}, menuEvents = {};
  const radios = ['system', 'light', 'dark'].map(value => ({value,checked:false}));
  const meta = {setAttribute(name,value) { this[name] = value; }};
  const menu = {open:true,contains:()=>false,addEventListener:(name,fn)=>{menuEvents[name]=fn;}};
  const media = {matches:true,addEventListener:(name,fn)=>{events['media:'+name]=fn;}};
  const document = {documentElement:{dataset:{}},
    querySelector:selector=>selector.startsWith('meta') ? meta : menu,
    querySelectorAll:()=>radios,
    addEventListener:(name,fn)=>{events[name]=fn;}};
  const nativeChoices = [];
  const window = {matchMedia:()=>media,addEventListener:(name,fn)=>{events['window:'+name]=fn;},
    captainAppearance:{setTheme:choice=>{nativeChoices.push(choice); return Promise.resolve();}}};
  const localStorage = {getItem:key=>values.get(key)||null,setItem:(key,value)=>values.set(key,value)};
  const ctx = {document,window,localStorage};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../web/theme.js'), 'utf8'), ctx);
  const theme = vm.runInNewContext('CaptainTheme', ctx);
  assert.equal(document.documentElement.dataset.theme, 'dark');
  assert.equal(nativeChoices.at(-1), 'system');
  assert.equal(meta.content, '#111b1b');
  events.DOMContentLoaded();
  assert.equal(radios[0].checked, true);
  menuEvents.change({target:{name:'captain-theme',value:'light'}});
  assert.equal(document.documentElement.dataset.theme, 'light');
  assert.equal(values.get('captain-theme'), 'light');
  assert.equal(nativeChoices.at(-1), 'light');
  assert.equal(menu.open, false);
  media.matches = false;
  events['media:change']();
  assert.equal(document.documentElement.dataset.theme, 'light');
  theme.choose('system');
  media.matches = true;
  events['media:change']();
  assert.equal(document.documentElement.dataset.theme, 'dark');
  values.set('captain-theme', 'light');
  events['window:storage']({key:'captain-theme'});
  assert.equal(document.documentElement.dataset.theme, 'light');
  assert.equal(radios[1].checked, true);
});

test('pull requests page through GitHub results with branches, labels, and exact totals', async (t) => {
  const { execFileSync } = require('node:child_process');
  const catalog = require('../dist/catalog');
  const original = catalog.localExecutable;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-pr-pages-'));
  const gh = path.join(dir, 'gh-mock.js');
  const log = path.join(dir, 'calls.jsonl');
  execFileSync('git', ['init', dir]);
  fs.writeFileSync(gh, `
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n');
if (args[0] === 'repo') console.log(JSON.stringify({nameWithOwner:'captain/demo',url:'https://github.com/captain/demo'}));
else if (args.includes('user')) console.log('rob');
else {
  const first = Number(args.find(a => a.startsWith('first='))?.slice(6));
  const offset = Number(args.find(a => a.startsWith('after='))?.slice(6) || 0);
  const count = Math.min(first, 125 - offset);
  const nodes = Array.from({length:count}, (_, i) => ({number:offset+i+1,title:'PR '+(offset+i+1),
    state:'OPEN',isDraft:false,author:{login:'rob'},createdAt:'2026-01-01T00:00:00Z',
    url:'https://github.com/captain/demo/pull/'+(offset+i+1),headRefName:'feature',baseRefName:'main',
    labels:{nodes:[{name:'needs-human',color:'abcdef'}]}}));
  const pageInfo = {hasNextPage:offset+count<125,endCursor:String(offset+count)};
  const mine = args.some(a => a.startsWith('search='));
  console.log(JSON.stringify({data:mine?{search:{issueCount:125,nodes,pageInfo}}:
    {repository:{pullRequests:{totalCount:125,nodes,pageInfo}}}}));
}
`);
  catalog.localExecutable = (name, ...args) => name === 'gh' ? gh : original(name, ...args);
  t.after(() => { catalog.localExecutable = original; fs.rmSync(dir, {recursive:true,force:true}); });
  // Windows cannot launch a script by its shebang line, so run the mock through Node.
  const childProcess = require('node:child_process');
  const { promisify } = require('node:util');
  const { execFile } = childProcess;
  const viaNode = (file, args) => file === gh ? [process.execPath, [gh, ...args]] : [file, args];
  const mockExecFile = (file, args, ...rest) => execFile(...viaNode(file, args), ...rest);
  mockExecFile[promisify.custom] = (file, args, options) =>
    execFile[promisify.custom](...viaNode(file, args), options);
  // The module keeps the execFile it sees while loading, so load a fresh copy.
  childProcess.execFile = mockExecFile;
  delete require.cache[require.resolve('../dist/pull-requests')];
  const { pullRequests } = require('../dist/pull-requests');
  childProcess.execFile = execFile;
  const second = await pullRequests(dir, 'open', '', 'all', 2, 50);
  assert.equal(second.total, 125);
  assert.equal(second.rows.length, 50);
  assert.equal(second.rows[0].number, 51);
  assert.equal(second.rows[0].headRefName, 'feature');
  assert.equal(second.rows[0].baseRefName, 'main');
  assert.equal(second.rows[0].labels.nodes[0].name, 'needs-human');
  assert.equal(second.rows[0].labels.nodes[0].color, 'abcdef');
  const large = await pullRequests(dir, 'merged', '@me', 'draft', 1, 300);
  assert.equal(large.rows.length, 125);
  await pullRequests(dir, 'closed', 'jarstrong-wisecode', 'ready', 1, 25);
  const calls = fs.readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse);
  assert.ok(calls.some(args => args.some(a => a.includes('states: [OPEN]'))));
  assert.ok(calls.some(args => args.some(a => a.includes('nodes { name color }'))));
  assert.ok(calls.some(args => args.some(a => a.includes('author:rob is:merged draft:true'))));
  assert.ok(calls.some(args => args.some(a => a.includes('author:jarstrong-wisecode is:closed -is:merged draft:false'))));
  await assert.rejects(pullRequests(dir, 'open', 'bad:qualifier'), /GitHub username/);
});

test('shared pager controls PR pages and page size, and PR details escape labels and branches', async () => {
  const vm = require('node:vm');
  const ctx = {
    URLSearchParams,
    location: {hash:''},
    localStorage: {getItem:()=>null},
    document: {querySelector:()=>({}),addEventListener(){}},
    fetch:()=>new Promise(()=>{}),
    setInterval(){},
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../web/pager.js'), 'utf8'), ctx);
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../web/app.js'), 'utf8'), ctx);
  const results = {}, pager = {hidden:true}, context = {}, refresh = {};
  const state = {value:'open'}, author = {value:'',focus(){}}, draft = {value:'all'};
  const filterSummary = {textContent:''}, summary = {};
  const meButton = {}, resetButton = {};
  const fields = new Map([['[name="state"]',state],['[name="author"]',author],['[name="draft"]',draft],
    ['.pr-filter-reset',resetButton],['.pr-author-me',meButton]]);
  const form = {querySelector:s=>fields.get(s)};
  form.requestSubmit = () => form.onsubmit({preventDefault(){}});
  const menu = {open:false,querySelector:s=>s === 'form' ? form : s === 'summary' ? summary : filterSummary};
  const filters = {hidden:false,querySelector:()=>menu};
  const parts = new Map([['.pr-context',context],['.pr-results',results],['.pr-pager',pager],
    ['.pr-filters',filters],['.pr-refresh',refresh]]);
  const panel = {isConnected:true,querySelector:s=>parts.get(s),dataset:{}};
  const urls = [];
  const row = i => ({number:i,title:'PR '+i,state:'OPEN',isDraft:false,
    author:{login:'rob'},createdAt:'2026-01-01T00:00:00Z',url:'https://example.test/pr/'+i,
    headRefName:'<feature>',baseRefName:'main',labels:{nodes:[
      {name:'needs-human <review>',color:'abcdef'}, {name:'agent-cleared',color:'007700'},
      {name:'unsafe',color:'bad;background:red'}]}});
  ctx.loadPrs = async (_,url) => {
    urls.push(url);
    const query = new URLSearchParams(url.split('?')[1]);
    const page = Number(query.get('page')), size = Number(query.get('perPage'));
    const start = (page - 1) * size + 1;
    return {isRepository:true,repository:'captain/demo',login:'rob',total:78,
      rows:Array.from({length:Math.max(0,Math.min(size,79-start))},(_,i)=>row(start+i))};
  };
  vm.runInNewContext('api=loadPrs', ctx);
  ctx.mountPullRequests(panel, {ID:'office',Root:'/repo'});
  await new Promise(setImmediate);
  assert.equal(filterSummary.textContent, 'Open');
  assert.match(results.innerHTML, /<div class="pr-title-line"><a [^>]+>PR 1<\/a> <span class="pr-labels"/);
  assert.match(results.innerHTML, /<span class="pr-branch" title="Source branch">&lt;feature&gt;<\/span><span class="pr-branch-arrow">→<\/span><span class="pr-branch" title="Target branch">main<\/span>/);
  assert.doesNotMatch(results.innerHTML, /Source:|Target:/);
  assert.match(results.innerHTML, /needs-human &lt;review&gt;/);
  assert.match(results.innerHTML, /--pr-label-bg:#abcdef;--pr-label-ink:#000/);
  assert.match(results.innerHTML, /--pr-label-bg:#007700;--pr-label-ink:#fff/);
  assert.doesNotMatch(results.innerHTML, /bad;background:red/);
  assert.match(results.innerHTML, /opened <time datetime=/);
  assert.equal(ctx.relativeAge('2026-01-01T00:00:00Z', Date.parse('2026-01-01T00:25:00Z')), '25 minutes ago');
  assert.equal(ctx.relativeAge('2026-01-01T00:00:00Z', Date.parse('2026-01-03T00:00:00Z')), '2 days ago');
  assert.match(pager.innerHTML, /Showing 1 to 25 of 78 records/);
  assert.match(pager.innerHTML, /value="25" selected/);
  for (const size of [50, 100, 300]) assert.match(pager.innerHTML, new RegExp('value="' + size + '"'));
  pager.onclick({target:{closest:()=>({disabled:false,dataset:{pagerPage:'2'}})}});
  await new Promise(setImmediate);
  assert.match(urls.at(-1), /page=2&perPage=25/);
  assert.match(pager.innerHTML, /Showing 26 to 50 of 78 records/);
  pager.onchange({target:{matches:()=>true,value:'50'}});
  await new Promise(setImmediate);
  assert.match(urls.at(-1), /page=1&perPage=50/);
  assert.match(pager.innerHTML, /Showing 1 to 50 of 78 records/);
  state.value = 'merged';
  author.value = 'jarstrong-wisecode';
  draft.value = 'draft';
  form.onsubmit({preventDefault(){}});
  await new Promise(setImmediate);
  assert.match(urls.at(-1), /state=merged/);
  assert.match(urls.at(-1), /author=jarstrong-wisecode&draft=draft/);
  assert.match(urls.at(-1), /page=1&perPage=50/);
  assert.equal(filterSummary.textContent, 'Merged · @jarstrong-wisecode · Draft');
  meButton.onclick();
  assert.equal(author.value, '@me');
  resetButton.onclick();
  await new Promise(setImmediate);
  assert.match(urls.at(-1), /state=open&author=&draft=all/);
  assert.equal(filterSummary.textContent, 'Open');
  vm.runInNewContext('CaptainPager.mount(emptyPager, {total:0,page:1,perPage:25,onPage(){},onPerPage(){}})',
    Object.assign(ctx, {emptyPager:{}}));
  assert.match(ctx.emptyPager.innerHTML, /Showing 0 to 0 of 0 records/);
});

test('a Git receive hook waits for a phone decision and updates only the approved ref', async (t) => {
  const { execFile, execFileSync } = require('node:child_process');
  const asyncExec = require('node:util').promisify(execFile);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-receiver-'));
  const remote = path.join(dir, 'remote.git'), work = path.join(dir, 'work');
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore','pipe','pipe'] }).trim();
  git('init','--bare',remote);
  git('init','-b','main',work);
  git('-C',work,'-c','user.name=Rob Simmermon','-c','user.email=robsimmtech@gmail.com',
    'commit','--allow-empty','-m','Fixture');
  const sha = git('-C',work,'rev-parse','HEAD');
  const host = await startHost({ dir: path.join(dir,'host'), root: work, port: 0 });
  t.after(() => { host.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const [origin,admin] = host.url.split('/#desktop=');
  const call = async (endpoint, token, data) => {
    const res = await fetch(origin + '/api/' + endpoint, { method: data ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: data ? JSON.stringify(data) : undefined });
    if (!res.ok) throw Error(await res.text());
    return res.json();
  };
  const [office] = await call('change',admin,{Action:'office',Name:'Demo',Root:work,
    Lead:{Name:'Lead',Engine:'Custom',Command:process.execPath}});
  const { token } = await call('pair-receiver',admin,{OfficeID:office.ID});
  await assert.rejects(call('state',token), /pairing/);
  const config = path.join(dir,'receiver.json');
  fs.writeFileSync(config,JSON.stringify({origin,token}), {mode:0o600});
  const quote = s => "'" + s.replaceAll('\\','/').replaceAll("'", "'\"'\"'") + "'";
  for (const [hook,phase] of [['pre-receive','before'],['post-receive','after']])
    fs.writeFileSync(path.join(remote,'hooks',hook), '#!/bin/sh\nexec ' + quote(process.execPath) + ' ' +
      quote(path.resolve(__dirname,'../scripts/git-receiver.cjs')) + ' ' + phase + ' ' + quote(config) + '\n', {mode:0o755});
  const state = async () => (await call('state',admin))[0];
  const policy = { ...require('../dist/guardrails').defaultGuardrails, push:'ask' };
  await call('change',admin,{Action:'guardrails',OfficeID:office.ID,Revision:(await state()).Revision,Guardrails:policy});
  const { code } = await call('pair',admin,{});
  const { token:phone } = await call('redeem','',{code});
  async function attempt(choice) {
    const push = asyncExec('git',['-C',work,'push',remote,'HEAD:refs/heads/main'],{timeout:15000})
      .then(() => true, () => false);
    let question;
    for (let i=0; i<150 && !question; i++) {
      question = (await state()).Questions.find(q => q.State === 'open');
      if (!question) await new Promise(r => setTimeout(r,40));
    }
    assert.ok(question,'receiver opened a question');
    assert.match(question.items[0].question,new RegExp(sha));
    const answer = {Action:'answer',OfficeID:office.ID,ID:question.ID,
      Answers:[{id:'receiver',choices:[choice],text:''}]};
    await call('change',phone,answer);
    await assert.rejects(call('change',admin,answer),/already answered/);
    return push;
  }
  assert.equal(await attempt('deny'),false);
  assert.equal(git('--git-dir',remote,'for-each-ref','refs/heads/main'),'');
  assert.equal(await attempt('approve'),true);
  assert.equal(git('--git-dir',remote,'rev-parse','main'),sha);
  assert.ok((await state()).Inbox.some(m => m.Text.startsWith('Ref updated')));
  assert.equal((await state()).Queue.length,0);
});
async function createOfficeViaApi(origin, headers, root) {
  const response = await fetch(origin + '/api/change', { method: 'POST', headers,
    body: JSON.stringify({ Action: 'office', Name: 'Test office', Root: root,
      Lead: { Name: 'Orchestrator', Engine: 'Custom', Command: process.execPath } }) });
  assert.equal(response.status, 200);
  return (await response.json())[0];
}

test('managed Codex and Claude return a one-time decision on the live tool request', async (t) => {
  const { codexTurn, releaseSession } = require('../dist/codex-server');
  const { claudeTurn, releaseClaude } = require('../dist/claude-session');
  const catalog = require('../dist/catalog');
  const original = catalog.codexServerCommand;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-native-'));
  t.after(async () => {
    catalog.codexServerCommand = original;
    await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  });
  function fixture() {
    const claude = process.argv[2] === 'Claude';
    const send = msg => console.log(JSON.stringify(msg));
    require('node:readline').createInterface({input:process.stdin}).on('line', line => {
      const m = JSON.parse(line);
      if (claude) {
        if (m.type === 'user') {
          send({type:'system',subtype:'init',session_id:'thread'});
          send({type:'control_request',request_id:'request',request:{subtype:'can_use_tool',tool_name:'Edit',input:{file_path:'report.md'},tool_use_id:'tool'}});
        } else if (m.type === 'control_response')
          send({type:'result',session_id:'thread',result:m.response.response.behavior,usage:{input_tokens:13,output_tokens:5}});
      } else if (m.method === 'initialize') send({id:m.id,result:{}});
      else if (m.method === 'thread/start' && m.params.approvalPolicy === 'untrusted')
        send({id:m.id,result:{thread:{id:'thread'}}});
      else if (m.method === 'turn/start' && m.params.approvalsReviewer === 'user') {
        send({id:m.id,result:{turn:{id:'turn'}}});
        setTimeout(() => send({id:100,method:'item/commandExecution/requestApproval',params:{
          threadId:'thread',turnId:'turn',itemId:'tool',kind:'command',cwd:process.cwd(),command:'example'}}),10);
      } else if (m.id === 100) {
        send({method:'thread/tokenUsage/updated',params:{threadId:'thread',turnId:'turn',tokenUsage:{total:{totalTokens:18}}}});
        send({method:'item/completed',params:{threadId:'thread',turnId:'turn',item:{type:'agentMessage',text:m.result.decision}}});
        send({method:'turn/completed',params:{threadId:'thread',turn:{id:'turn',status:'completed'}}});
      }
    });
  }
  const script = path.join(dir,'fixture.cjs');
  fs.writeFileSync(script,'(' + fixture.toString() + ')()');
  catalog.codexServerCommand = () => ({executable:process.execPath,args:[script,'Codex']});
  for (const engine of ['Codex','Claude']) for (const allow of [false,true]) {
    const key = engine + allow, controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    let count = 0, tokens = 0;
    const session = { key, keepWarm:false, native:'ask', record() {}, unavailable() {},
      approve:async description => { count++; assert.match(description,/example|report\.md/); return allow; },
      meter:n => { tokens += n; } };
    try {
      const value = engine === 'Codex' ?
        await codexTurn({Name:'Worker'},dir,'test',true,session,[],controller.signal,()=>{},()=>{}) :
        await claudeTurn('Worker',process.execPath,[script,'Claude'],dir,session,'{"type":"user"}\n',true,controller.signal,{usage(){},activity(){}});
      assert.equal(value,engine === 'Codex' ? (allow ? 'accept' : 'decline') : (allow ? 'allow' : 'deny'));
      assert.equal(count,1);
      assert.equal(tokens,18);
    } finally { clearTimeout(timeout); releaseSession(key); releaseClaude(key); controller.abort(); }
  }
  for (const native of ['default', 'block']) {
    const controller = new AbortController(), key = 'Claude-' + native;
    let requests = 0;
    const session = {key, keepWarm:false, native, record() {}, unavailable() {},
      approve:async () => { requests++; return true; }};
    try {
      const value = await claudeTurn('Worker',process.execPath,[script,'Claude'],dir,session,
        '{"type":"user"}\n',true,controller.signal,{usage(){},activity(){}});
      assert.equal(value,native === 'default' ? 'allow' : 'deny');
      assert.equal(requests,native === 'default' ? 1 : 0);
    } finally { releaseClaude(key); controller.abort(); }
  }
});

test('steering reaches the selected live turn while Send stays queued', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-steer-'));
  const catalog = require('../dist/catalog');
  const original = catalog.codexServerCommand;
  function fixture() {
    require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
      const { id, method, params } = JSON.parse(line);
      if (!id) return;
      if (method === 'turn/steer' && (params.threadId !== 'thread' ||
          params.expectedTurnId !== 'turn' || params.input[0].text !== 'Change direction'))
        return console.log(JSON.stringify({ id, error: { message: 'Unexpected steering request' } }));
      const result = { 'thread/start': { thread: { id: 'thread' } },
        'turn/start': { turn: { id: 'turn' } }, 'turn/steer': { turnId: 'turn' } };
      console.log(JSON.stringify({ id, result: result[method] || {} }));
    });
  }
  const script = path.join(dir, 'fixture.cjs');
  fs.writeFileSync(script, '(' + fixture.toString() + ')()');
  catalog.codexServerCommand = () => ({ executable: process.execPath, args: [script] });
  const host = makeOffices(dir, dir);
  t.after(async () => {
    host.stop();
    catalog.codexServerCommand = original;
    await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  });
  const o = host.list[0];
  const change = action => host.change({ OfficeID: o.ID, AgentID: o.Lead, ...action });
  change({ Action: 'message', Text: 'Start work' });
  for (let n = 0; n < 100 && !host.view()[0].SteerRunID; n++)
    await new Promise(resolve => setTimeout(resolve, 30));
  const run = host.view()[0].SteerRunID;
  assert.ok(run);
  change({ Action: 'message', Text: 'Later' });
  await assert.rejects(change({ Action: 'steer', RunID: 'stale', Text: 'Wrong turn' }), /active turn/);
  await change({ Action: 'steer', RunID: run, Text: 'Change direction' });
  assert.deepEqual(o.Queue.map(j => j.Brief), ['Later']);
  assert.equal(o.Inbox.at(-1).RunID, run);
  assert.equal(o.Inbox.at(-1).Text, 'Change direction');
});

test('office token limits deduplicate usage, survive restart and release queued turns', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-budget-'));
  let calls = 0;
  const runner = async (_a,_cwd,_p,_w,_u,_s,_activity,_files,session) => {
    calls++;
    session.record('thread','turn' + calls);
    session.meter(20,true);
    session.meter(20,true);
    return '{"Reply":"Reviewed"}';
  };
  let host = makeOffices(dir,dir,runner);
  t.after(() => { host.stop(); fs.rmSync(dir,{recursive:true,force:true}); });
  let o = host.list[0];
  const edit = v => host.change({OfficeID:o.ID,Revision:o.Revision,...v});
  const policy = {...require('../dist/guardrails').defaultGuardrails,dailyTokens:18};
  edit({Action:'guardrails',Guardrails:policy});
  edit({Action:'message',Text:'First'});
  edit({Action:'message',Text:'Second'});
  await new Promise(r => setImmediate(r));
  assert.equal(o.DailyUsage.agents[o.Lead],20);
  assert.equal(o.Queue.length,1);
  host.stop();
  host = makeOffices(dir,dir,runner); o = host.list[0];
  await new Promise(r => setImmediate(r));
  assert.equal(calls,1);
  edit({Action:'guardrails',Guardrails:{...policy,dailyTokens:100}});
  await new Promise(r => setImmediate(r));
  assert.equal(calls,2);
  assert.equal(o.DailyUsage.agents[o.Lead],20);
  edit({Action:'guardrails',Guardrails:policy});
  edit({Action:'message',Text:'Tomorrow'});
  await new Promise(r => setImmediate(r));
  assert.equal(calls,2);
  // Advance the daily budget without also advancing the unrelated context automation.
  for (const r of o.Automations) r.Enabled = false;
  host.tick(Date.now() + 86400000);
  await new Promise(r => setImmediate(r));
  assert.equal(calls,3);
});

test('repeated failures pause the task and keep the follow-up queued until resume or cancellation', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'captain-failures-'));
  let dispatch = true;
  const host = makeOffices(dir,dir,async (agent,cwd,prompt,worker,usage,signal,activity,files,session) => {
    if (worker) {
      assert.equal(session.toolResult('test command',true),false);
      assert.equal(session.toolResult('test command',true),true);
      throw Error('Paused after repeated command failures.');
    }
    if (!dispatch) return '{"Reply":"Reviewed blocker"}';
    dispatch = false;
    const snapshot = JSON.parse(prompt.slice(prompt.indexOf('\n{') + 1));
    return JSON.stringify({Task:{Title:'Run tests',Brief:'Verify',Assignee:snapshot.agents[1].ID},Dispatch:true});
  });
  t.after(() => {host.stop(); fs.rmSync(dir,{recursive:true,force:true});});
  const o = host.list[0];
  const edit = v => host.change({OfficeID:o.ID,Revision:o.Revision,...v});
  edit({Action:'guardrails',Guardrails:{...require('../dist/guardrails').defaultGuardrails,failureLimit:2}});
  edit({Action:'agent',Agent:{Name:'Worker',Engine:'Codex'}});
  for (const action of ['resumeGuardrail','cancelTask']) {
    dispatch = true;
    edit({Action:'message',Text:'Verify'});
    for (let i=0; i<30 && !Object.values(o.Failures || {}).some(v => v.paused); i++) await new Promise(r => setImmediate(r));
    const id = o.Tasks.at(-1).ID;
    assert.equal(o.Failures[id].paused,true);
    assert.ok(o.Queue.some(job => job.TaskID === id));
    edit({Action:action,ID:id});
    for (let i=0; i<30 && (o.Queue.length || o.Running); i++) await new Promise(r => setImmediate(r));
    assert.equal(o.Failures[id],undefined);
    assert.equal(o.Queue.length,0);
  }
});

test('receiver disconnect, timeout and host restart invalidate pending decisions', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'captain-expiry-'));
  let host = makeOffices(dir,dir);
  t.after(() => { host.stop(); fs.rmSync(dir,{recursive:true,force:true}); });
  const office = host.list[0], token = host.pairReceiver(office.ID);
  host.change({Action:'guardrails', OfficeID:office.ID, Revision:office.Revision,
    Guardrails:{...require('../dist/guardrails').defaultGuardrails,push:'ask'}});
  const batch = [{old:'0'.repeat(40),next:'1'.repeat(40),ref:'refs/heads/main'}];
  const controller = new AbortController();
  const pending = host.receive(token,'before',batch,controller.signal);
  controller.abort();
  assert.equal(await pending,false);
  t.mock.timers.enable({apis:['setTimeout']});
  const timed = host.receive(token,'before',batch,new AbortController().signal);
  t.mock.timers.tick(120001);
  assert.equal(await timed,false);
  const interrupted = host.receive(token,'before',batch,new AbortController().signal);
  const snapshot = fs.readFileSync(path.join(dir,'offices.json'));
  host.stop();
  assert.equal(await interrupted,false);
  fs.writeFileSync(path.join(dir,'offices.json'),snapshot);
  host = makeOffices(dir,dir);
  for (const q of host.list[0].Questions) {
    assert.equal(q.State,'cancelled');
    assert.throws(() => host.change({Action:'answer',OfficeID:office.ID,ID:q.ID,
      Answers:[{id:'receiver',choices:['approve'],text:''}]}),/expired/);
  }
});

test('an empty host waits for explicit office and orchestrator setup', () => {
  const { Offices } = require('../dist/office');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-empty-'));
  const host = new Offices(dir, dir);
  assert.deepEqual(host.view(), []);
  assert.equal(fs.existsSync(path.join(dir, 'offices.json')), false);
  fs.writeFileSync(path.join(dir, 'offices.json'), '[]');
  const stillEmpty = new Offices(dir, dir);
  assert.deepEqual(stillEmpty.view(), []);
  stillEmpty.stop();
  assert.throws(() => host.change({ Action: 'office', Name: 'Office', Root: dir }), /orchestrator engine/);
  assert.throws(() => host.change({ Action: 'office', Name: 'Office', Root: dir,
    Lead: { Name: 'Captain', Engine: 'Custom', Command: 'missing-captain-executable' } }), /executable installed/);
  assert.equal(host.list.length, 0);
  host.change({ Action: 'office', Name: 'Office', Root: dir,
    Lead: { Name: 'Captain', Engine: 'Custom', Command: process.execPath, Effort: 'low' } });
  assert.equal(host.list[0].Agents[0].Name, 'Captain');
  assert.equal(host.list[0].Agents[0].Engine, 'Custom');
  host.stop();
  const reopened = new Offices(dir, dir);
  assert.equal(reopened.list.length, 1);
  reopened.stop();
});

test('office properties persist and confirmed deletion preserves project files', (t) => {
  const { Offices } = require('../dist/office');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-office-manage-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const repo = path.join(dir, 'repo');
  const worktree = path.join(dir, 'agent-worktree');
  fs.mkdirSync(repo);
  fs.mkdirSync(worktree);
  fs.writeFileSync(path.join(repo, 'project.txt'), 'keep');
  fs.writeFileSync(path.join(worktree, 'changes.txt'), 'keep');
  const host = new Offices(dir, repo);
  host.stop();
  host.change({ Action: 'office', Name: 'Alpha', Root: repo,
    Lead: { Name: 'Captain', Avatar: 9, Engine: 'Custom', Command: process.execPath,
      Model: 'local-model', Effort: 'high', Role: 'Coordinator' } });
  const office = host.list[0];
  assert.equal(office.Agents[0].Avatar, 9);
  assert.equal(office.Agents[0].Model, 'local-model');
  assert.equal(office.Agents[0].Role, 'Coordinator');
  const edit = (values) => host.change({ OfficeID: office.ID, Revision: office.Revision, ...values });
  edit({ Action: 'message', Text: 'Keep this history', Attachments: [
    { name: 'evidence.txt', data: Buffer.from('uploaded').toString('base64') },
  ] });
  const attachment = office.Queue.flatMap((j) => j.Attachments || [])[0];
  assert.ok(fs.existsSync(attachment.path));
  edit({ Action: 'renameOffice', Name: 'Renamed office' });
  assert.equal(office.Name, 'Renamed office');
  assert.ok(office.Inbox.some((m) => m.Text.includes('Renamed office')));
  assert.throws(() => edit({ Action: 'deleteOffice', ConfirmName: 'Alpha' }), /Type the office name/);
  office.Running = { Kind: 'work', AgentID: office.Lead, TaskID: '', Brief: '', Depth: 0 };
  assert.throws(() => edit({ Action: 'deleteOffice', ConfirmName: office.Name }), /current office run/);
  office.Running = null;
  assert.throws(() => host.change({ Action: 'deleteOffice', OfficeID: office.ID,
    Revision: office.Revision - 1, ConfirmName: office.Name }), /office changed/);
  edit({ Action: 'deleteOffice', ConfirmName: office.Name });
  assert.deepEqual(host.list, []);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'offices.json'))), []);
  assert.equal(fs.existsSync(attachment.path), false);
  assert.equal(fs.readFileSync(path.join(repo, 'project.txt'), 'utf8'), 'keep');
  assert.equal(fs.readFileSync(path.join(worktree, 'changes.txt'), 'utf8'), 'keep');
  const reopened = new Offices(dir, repo);
  assert.deepEqual(reopened.list, []);
  reopened.change({ Action: 'office', Name: 'Fresh office', Root: repo,
    Lead: { Name: 'Captain', Engine: 'Custom', Command: process.execPath } });
  assert.equal(reopened.list.length, 1);
  reopened.stop();
});

test('an unavailable last opened office shows the chooser', () => {
  const vm = require('node:vm');
  const elements = new Map();
  const storage = new Map([['captain-office', 'missing']]);
  const ctx = {
    URLSearchParams,
    location: { hash: '' },
    localStorage: { getItem: (key) => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    document: {
      querySelector: (selector) => {
        if (!elements.has(selector)) elements.set(selector, { textContent: '', innerHTML: '' });
        return elements.get(selector);
      },
      addEventListener() {},
    },
    fetch: () => new Promise(() => {}),
    setInterval() {},
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../web/app.js'), 'utf8'), ctx);
  ctx.update([]);
  assert.match(elements.get('#content').innerHTML, /Set up your first office/);
  const available = { ID: 'available', Name: 'Existing office', Root: '/repo', Revision: 1,
    Agents: [], Tasks: [], Queue: [], Inbox: [], Questions: [] };
  ctx.update([available]);
  assert.match(elements.get('#content').innerHTML, /Manage offices/);
  assert.match(elements.get('#content').innerHTML, /Existing office/);
  assert.match(elements.get('#content').innerHTML, /data-office-remove="available"/);
  vm.runInNewContext('render=()=>{}', ctx);
  ctx.chooseOffice('available');
  assert.equal(storage.get('captain-office'), 'available');
  assert.equal(elements.get('#crumb').textContent, 'Existing office');
  let opened = 0, focused = 0;
  ctx.window = { open(url) {
    assert.equal(url, '/?view=manage&office=available');
    opened++;
    return { closed: false, focus: () => focused++ };
  }};
  vm.runInNewContext("page='Conversations'; openOfficeMenu(); openOfficeMenu();", ctx);
  assert.equal(opened, 1);
  assert.equal(focused, 2);
  storage.set('captain-office', 'other-window-selection');
  ctx.update([available]);
  assert.equal(vm.runInNewContext('page', ctx), 'Conversations');
  assert.equal(vm.runInNewContext('office.ID', ctx), 'available');
});

test('the office list shows each orchestrator status and switches in place', () => {
  const vm = require('node:vm');
  const elements = new Map();
  const node = (selector) => {
    if (!elements.has(selector)) elements.set(selector, { textContent: '', innerHTML: '' });
    return elements.get(selector);
  };
  const storage = new Map([['captain-office', 'a']]);
  let click;
  const ctx = {
    URLSearchParams, location: { hash: '' },
    localStorage: { getItem: (key) => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    document: { querySelector: node, addEventListener: (type, fn) => { if (type === 'click') click = fn; } },
    fetch: () => new Promise(() => {}), setInterval() {},
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../web/app.js'), 'utf8'), ctx);
  vm.runInNewContext('render=()=>{}', ctx);
  const make = (ID, Name, extra) => ({ ID, Name, Root: '/' + ID, Lead: ID + '-lead', Revision: 1,
    Agents: [{ ID: ID + '-lead', Name: 'Captain' }, { ID: ID + '-worker', Name: 'Maya' }],
    Tasks: [], Queue: [], Inbox: [], Questions: [], Running: null, ...extra });
  const list = [
    make('a', 'Alpha'),
    make('b', 'Beta', { Running: { Kind: 'work', AgentID: 'b-worker' } }),
    make('c', 'Gamma', { Questions: [{ ID: 'q', State: 'open', AgentID: 'c-worker' }] }),
    make('d', '<Delta>', { Running: { Kind: 'review', AgentID: 'd-lead' } }),
  ];
  ctx.update(list);
  const shown = () => [...node('#office-switcher').innerHTML.matchAll(/data-office-switch="(\w)".*?<span>(.*?)<\/span><\/span>/g)]
    .map((m) => m[1] + ':' + m[2]);
  assert.deepEqual(shown(), ['a:Idle', 'b:Idle · Maya working', 'c:Needs You', 'd:Working']);
  assert.match(node('#office-switcher').innerHTML, /&lt;Delta&gt;/);
  assert.match(node('#office-switcher').innerHTML, /data-office-option="\+"/);
  click({ target: { closest: (selector) => selector === 'button' ? { dataset: { officeSwitch: 'c' } } : null } });
  assert.equal(storage.get('captain-office'), 'c');
  assert.equal(node('#crumb').textContent, 'Gamma');
  assert.match(node('#office-switcher').innerHTML, /data-office-switch="c"[^>]*aria-current="true"/);
  // A change in an office that is not displayed still reaches the list.
  list[1].Running = null;
  ctx.update(list);
  assert.equal(shown()[1], 'b:Idle');
  const press = (id) => click({ target: { closest: (selector) => selector === 'button' ? { id, dataset: {} } : null } });
  click({ target: { closest: (selector) => selector === 'button' ? { dataset: { officeSwitch: 'a' } } : null } });
  press('toggle-offices');
  assert.doesNotMatch(node('#office-switcher').innerHTML, /office-tab|office-new/);
  assert.match(node('#office-switcher').innerHTML, /aria-expanded="false".*1 needs you/);
  assert.equal(storage.get('captain-offices-collapsed'), 'yes');
  press('toggle-offices');
  assert.equal(shown().length, 4);
});

test('new office setup guides the folder, orchestrator, and name before creation', async () => {
  const vm = require('node:vm');
  const elements = new Map();
  const node = (selector) => {
    if (!elements.has(selector)) elements.set(selector, {
      textContent: '', innerHTML: '', open: true,
      showModal() { this.open = true; },
      insertAdjacentHTML(_position, html) { this.innerHTML += html; },
      append() {}, remove() {},
    });
    return elements.get(selector);
  };
  node('[name=LeadEngine]').value = 'Codex';
  const ctx = {
    URLSearchParams, location: { hash: '' }, window: {},
    localStorage: { getItem: () => null },
    document: { querySelector: node, addEventListener() {} },
    fetch: () => new Promise(() => {}), setInterval() {},
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../web/app.js'), 'utf8'), ctx);
  vm.runInNewContext("api=async()=>[{engine:'Codex',models:[{id:'model-x',label:'Model X'}]}]", ctx);
  ctx.openOfficeSetup();
  assert.match(node('#fields').innerHTML, /Absolute project folder/);
  assert.doesNotMatch(node('#fields').innerHTML, /Orchestrator name/);
  await vm.runInNewContext("modalAction({Root:'/repo'})", ctx);
  assert.match(node('#fields').innerHTML, /Orchestrator name/);
  assert.match(node('#fields').innerHTML, /Avatar/);
  assert.match(node('#setup-model').innerHTML, /model-x/);
  node('[name=LeadEngine]').value = 'Custom';
  node('[name=LeadEngine]').onchange();
  assert.match(node('#setup-model').innerHTML, /Model \(optional\)/);
  node('[name=LeadEngine]').value = 'Codex';
  node('[name=LeadEngine]').onchange();
  await vm.runInNewContext("modalAction({Avatar:'5',LeadName:'Captain',LeadEngine:'Codex',LeadModel:'model-x',LeadEffort:'high',LeadCommand:'',LeadArgs:''})", ctx);
  assert.match(node('#fields').innerHTML, /Office name/);
  assert.match(node('#fields').innerHTML, /Captain · Codex · model-x · high/);
  assert.equal(node('#submit').textContent, 'Create office');
  vm.runInNewContext('change=async(v)=>globalThis.created=v', ctx);
  await vm.runInNewContext("modalAction({Name:'Studio'})", ctx);
  assert.equal(ctx.created.Name, 'Studio');
  assert.equal(ctx.created.Root, '/repo');
  assert.equal(ctx.created.Lead.Avatar, 5);
  assert.equal(ctx.created.Lead.Model, 'model-x');
  ctx.confirmOfficeDeletion({ ID: 'office', Name: 'Alpha', Running: null, Revision: 1 });
  assert.match(node('#fields').innerHTML, /permanently removes its CaptainAI task board/);
  assert.match(node('#fields').innerHTML, /project folder, its files, and dedicated agent worktrees stay on disk/);
  assert.match(node('#fields').innerHTML, /Type Alpha to confirm/);
});

test('paired operator drives a custom worker through the board and Inbox', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-test-'));
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(repo);
  const script = path.join(dir, 'adapter.cjs');
  fs.writeFileSync(
    script,
    `
    let input='';process.stdin.on('data',x=>input+=x);process.stdin.on('end',()=>{
      if(input.startsWith('Perform this assignment')){
        require('fs').writeFileSync('result.txt','complete');
        console.log(JSON.stringify({output:'Work completed.',context:'128 / 4096 tokens'}));return;
      }
      const snapshot=JSON.parse(input.slice(input.indexOf('\\n{')+1));
      const worker=snapshot.agents.find(a=>a.Name==='Builder');
      if(!snapshot.board.length)console.log(JSON.stringify({Reply:'Assigned.',Dispatch:true,Task:{Title:'Create result',Brief:'Write result.txt',Status:'To-Do',Assignee:worker.ID}}));
      else console.log(JSON.stringify({Reply:'Reviewed.',Task:{...snapshot.board[0],Status:'Done'}}));
    });
  `,
  );
  // The deterministic runner exercises the same persisted queue and HTTP API.
  // CAPTAIN_TEST_CLI=1 additionally exercises process launch and stdio.
  const fixture = async (agent, root, prompt, worker, usage) => {
    if (worker) {
      assert.match(prompt, /Check the output file/);
      assert.match(prompt, /Owns build changes/);
      fs.writeFileSync(path.join(root, 'result.txt'), 'complete');
      usage('128 / 4096 tokens');
      return 'Work completed.';
    }
    const snapshot = JSON.parse(prompt.slice(prompt.indexOf('\n{') + 1));
    return snapshot.board.length
      ? JSON.stringify({ Reply: 'Reviewed.', Task: { ...snapshot.board[0], Status: 'Done' } })
      : JSON.stringify({
          Reply: 'Assigned.',
          Dispatch: true,
          Task: {
            Title: 'Create result',
            Brief: 'Write result.txt',
            Status: 'To-Do',
            Assignee: snapshot.agents.find((a) => a.Name === 'Builder').ID,
          },
        });
  };
  const h = await startHost(
    { dir, root: repo, port: 0 },
    process.env.CAPTAIN_TEST_CLI === '1' ? undefined : fixture,
  );
  t.after(() => h.close());
  const url = new URL(h.url),
    admin = url.hash.slice('#desktop='.length);
  const api = (route, token, data) =>
    fetch(url.origin + '/api/' + route, {
      method: data ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: data ? JSON.stringify(data) : undefined,
    });
  assert.equal((await api('state', '')).status, 401);
  const { code } = await (await api('pair', admin, {})).json();
  const { token } = await (await api('redeem', '', { code })).json();
  assert.equal((await api('redeem', '', { code })).status, 401);
  assert.deepEqual(await (await api('state', token)).json(), []);
  const created = await api('change', token, { Action: 'office', Name: 'Test office', Root: repo,
    Lead: { Name: 'Orchestrator', Engine: 'Custom', Command: process.execPath } });
  assert.equal(created.status, 200);
  let [o] = await created.json();
  async function edit(change) {
    const res = await api('change', token, { OfficeID: o.ID, Revision: o.Revision, ...change });
    assert.equal(res.status, 200);
    [o] = await res.json();
  }
  assert.equal(
    (
      await api('change', token, {
        OfficeID: o.ID,
        Revision: o.Revision,
        Action: 'delete',
        ID: o.Lead,
      })
    ).status,
    400,
  );
  const config = {
    Engine: 'Custom',
    Command: process.execPath,
    Args: [script],
    Model: 'test',
    Effort: 'low',
  };
  await edit({ Action: 'agent', Agent: { ...config, ID: o.Lead, Name: 'Captain' } });
  await edit({
    Action: 'agent',
    Agent: {
      ...config,
      Name: 'Builder',
      Role: 'Software Engineer',
      Description: 'Owns build changes',
      Goals: 'Check the output file',
    },
  });
  await edit({ Action: 'message', AgentID: o.Agents[1].ID, Text: 'Create the result file.' });
  for (let i = 0; i < 200; i++) {
    [o] = await (await api('state', admin)).json();
    if (o.Tasks[0]?.Status === 'Done' && !o.Running) break;
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.equal(o.Tasks[0]?.Status, 'Done', JSON.stringify(o.Inbox.at(-1)));
  assert.equal(fs.readFileSync(path.join(repo, 'result.txt'), 'utf8'), 'complete');
  assert.equal(o.Agents[1].Context, '128 / 4096 tokens');
  assert.ok(
    o.Inbox.some((e) => e.From === 'Builder' && e.To === 'Captain' && e.Text === 'Work completed.'),
  );
  assert.equal(o.Inbox.at(-1).Text, 'Reviewed.');
  const persisted = JSON.parse(fs.readFileSync(path.join(dir, 'offices.json')))[0];
  assert.deepEqual(persisted.Tasks, o.Tasks);
  assert.equal(persisted.Agents[1].Goals, 'Check the output file');
  const other = path.join(dir, 'other');
  fs.mkdirSync(other);
  await edit({ Action: 'office', Name: 'Second office', Root: other,
    Lead: { Name: 'Orchestrator', Engine: 'Custom', Command: process.execPath } });
  const list = await (await api('state', admin)).json();
  assert.equal(list[1].Tasks.length, 0);
  assert.equal(list[1].Agents.length, 1);
  const removed = await api('change', token, { Action: 'deleteOffice', OfficeID: list[1].ID,
    Revision: list[1].Revision, ConfirmName: 'Second office' });
  assert.equal(removed.status, 200);
  assert.equal((await removed.json()).length, 1);
  assert.equal(fs.existsSync(other), true);
});
test('CLI presets preserve model and effort as individual arguments', () => {
  for (const Engine of ['Claude', 'Codex']) {
    const cmd = commandFor({ Engine, Model: 'model-x', Effort: 'high' }, '.', 'prompt', true);
    assert.ok(cmd.args.includes('model-x'));
    assert.ok(cmd.args.some((v) => v.includes('high')));
  }
  const manager = commandFor({ Engine: 'Claude', Model: '', Effort: '' }, '.', 'prompt', false);
  const worker = commandFor({ Engine: 'Claude', Model: '', Effort: '' }, '.', 'prompt', true);
  assert.ok(manager.args.includes('--strict-mcp-config'));
  assert.equal(worker.args.includes('--strict-mcp-config'), false);
  assert.equal(worker.args[worker.args.indexOf('--permission-mode') + 1], 'auto');
  assert.deepEqual(worker.args.slice(worker.args.indexOf('--permission-prompts'),
    worker.args.indexOf('--permission-prompts') + 4),
    ['--permission-prompts','host','--permission-prompt-tool','stdio']);
  const ask = commandFor({ Engine: 'Claude', Model: '', Effort: '' }, '.', 'prompt', true, [], true, 'ask');
  assert.equal(ask.args[ask.args.indexOf('--permission-mode') + 1], 'manual');
  assert.equal(ask.args.includes('--safe-mode'), false);
  assert.equal(ask.args.includes('--strict-mcp-config'), false);
  assert.equal(ask.args.includes('--tools'), false);
});

test('agent child processes can find Bun installed in the user home', { skip: process.platform === 'win32' }, t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-bun-'));
  t.after(() => fs.rmSync(home,{recursive:true,force:true}));
  const bin = path.join(home,'.bun','bin');
  fs.mkdirSync(bin,{recursive:true});
  fs.writeFileSync(path.join(bin,'bun'),'#!/bin/sh\n', {mode:0o755});
  const found = require('node:child_process').execFileSync(process.execPath,
    ['-e', "const {execFileSync}=require('node:child_process'); const {engineEnv}=require(process.argv[1]); process.stdout.write(execFileSync('sh',['-c','command -v bun'],{env:engineEnv(process.execPath),encoding:'utf8'}));",
      path.resolve(__dirname,'../dist/catalog.js')],
    {env:{...process.env,HOME:home,PATH:'/usr/bin:/bin'},encoding:'utf8'}).trim();
  assert.equal(found,path.join(bin,'bun'));
});

test('Claude orchestrator drops a saved broad-tool session and uses the office checkpoint', async (t) => {
  const { Offices } = require('../dist/office');
  const { fingerprint } = require('../dist/sessions');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-claude-context-'));
  const calls = [];
  const host = new Offices(dir, dir, async (agent, root, prompt, worker, usage, signal, activity, files, session) => {
    calls.push({ sessionID: session?.id, snapshot: JSON.parse(prompt.slice(prompt.indexOf('\n{') + 1)) });
    usage('120 / 1,000,000 tokens');
    return '{"Reply":"Ready."}';
  });
  t.after(() => { host.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  host.change({ Action: 'office', Name: 'Claude office', Root: dir,
    Lead: { Name: 'Orchestrator', Engine: 'Claude' } });
  const office = host.list[0], lead = office.Agents[0];
  lead.Context = '829,376 / 1,000,000 tokens';
  office.Sessions = { [lead.ID + '/office']: {
    scope: fingerprint([lead.Engine, office.Root, lead.Model, lead.Command, lead.Args, lead.Workspace]),
    id: 'old-session',
  } };
  host.change({ Action: 'message', OfficeID: office.ID, Text: 'Start with a clean tool list.' });
  for (let i = 0; i < 100 && (!calls.length || office.Running); i++)
    await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].sessionID, undefined);
  assert.equal(calls[0].snapshot.agents.length, 1);
  assert.equal(lead.Context, '120 / 1,000,000 tokens');
});

test('follow-ups wait in FIFO order, can be withdrawn, and stay attached to a renamed agent', async (t) => {
  const { Offices } = require('../dist/office');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-queue-'));
  const calls = [];
  let release;
  const first = new Promise((resolve) => {
    release = resolve;
  });
  const runner = async (agent, root, prompt) => {
    calls.push(agent.ID);
    if (calls.length === 1) {
      await first;
      return JSON.stringify({ Reply: 'First complete' });
    }
    return JSON.stringify({
      Reply: '## Response\n' + JSON.parse(prompt.slice(prompt.indexOf('\n{') + 1)).trigger.Brief,
    });
  };
  const host = makeOffices(dir, dir, runner);
  t.after(() => {
    host.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const o = host.list[0];
  const send = (c) => host.change({ OfficeID: o.ID, Revision: o.Revision, ...c });
  send({ Action: 'agent', Agent: { Engine: 'Claude', Name: 'Reviewer' } });
  const worker = o.Agents[1].ID;
  send({ Action: 'message', Text: 'Start' });
  await new Promise((resolve) => setImmediate(resolve));
  for (const text of ['One', 'Cancel', 'Two'])
    send({ Action: 'message', AgentID: worker, Text: text });
  assert.equal(o.Running.AgentID, o.Lead);
  assert.equal(o.Queue.length, 3);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'offices.json')))[0].Queue, o.Queue);
  send({ Action: 'withdraw', ID: o.Queue[1].MessageID });
  release();
  for (let i = 0; i < 20 && (o.Running || o.Queue.length); i++)
    await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, [o.Lead, o.Lead, o.Lead]);
  assert.ok(
    o.Inbox.filter((m) => m.From === 'You' && m.AgentIDs?.includes(worker)).every(
      (m) => m.To === o.Agents[0].Name,
    ),
  );
  assert.deepEqual(
    o.Inbox.filter((m) => m.AgentIDs?.includes(worker)).map((m) => m.Text),
    ['One', '## Response\nOne', 'Two', '## Response\nTwo'],
  );
  send({ Action: 'agent', Agent: { ...o.Agents[1], Name: 'Renamed reviewer' } });
  assert.equal(o.Inbox.filter((m) => m.AgentIDs?.includes(worker)).length, 4);
  assert.equal(o.Running, null);
});

test('Sertum Markdown renderer emits structured output and treats raw HTML as text', () => {
  const vm = require('node:vm');
  class Element {
    constructor(tag) {
      this.tag = tag;
      this.children = [];
    }
    append(...nodes) {
      this.children.push(...nodes);
    }
    appendChild(node) {
      this.append(node);
      return node;
    }
    set textContent(text) {
      this.children = [text];
    }
    get textContent() {
      return this.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join('');
    }
  }
  const doc = { createElement: (tag) => new Element(tag), createTextNode: (text) => text };
  const env = { document: doc };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../dist/markdown.js'), 'utf8'), env);
  const root = new Element('div');
  env.Transcript.appendMessageText(
    root,
    '## Heading\n\n**bold** and `inline`\n\n| Name | Value |\n| --- | --- |\n| A | 2 |\n\n```js\nconst x = 1;\n```\n\n<img src=x onerror=alert(1)>',
    true,
  );
  const tags = [];
  function walk(n) {
    if (typeof n === 'object') {
      tags.push(n.tag);
      n.children.forEach(walk);
    }
  }
  walk(root);
  for (const tag of ['h2', 'strong', 'code', 'table', 'td', 'pre'])
    assert.ok(tags.includes(tag), tag);
  assert.ok(root.textContent.includes('<img src=x onerror=alert(1)>'));
  assert.ok(!tags.includes('img'));
});

test('composer Enter submits text and modified Enter replaces the selection with a newline', () => {
  const vm = require('node:vm');
  const context = {
    URLSearchParams,
    location: { hash: '' },
    document: { querySelector: () => ({}), addEventListener() {} },
    localStorage: { getItem: () => null },
    fetch: () => new Promise(() => {}),
    Event,
    setInterval: () => {},
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../web/app.js'), 'utf8'), context);
  const key = (mods = {}, value = 'abc') => {
    let sent = 0,
      prevented = false,
      changed = false;
    const input = {
      value,
      selectionStart: 1,
      selectionEnd: 2,
      setRangeText(s, a, b) {
        this.value = this.value.slice(0, a) + s + this.value.slice(b);
      },
      dispatchEvent() {
        changed = true;
      },
    };
    context.composerKey(
      {
        key: 'Enter',
        preventDefault() {
          prevented = true;
        },
        ...mods,
      },
      input,
      () => sent++,
    );
    return { sent, prevented, changed, value: input.value };
  };
  for (const mod of ['shiftKey', 'ctrlKey', 'metaKey'])
    assert.deepEqual(key({ [mod]: true }), {
      sent: 0,
      prevented: true,
      changed: true,
      value: 'a\nc',
    });
  assert.equal(key().sent, 1);
  assert.equal(key({}, '  ').sent, 0);
  assert.equal(key({ isComposing: true }).prevented, false);
});
test('queued uploads reach the agent and transcript as the original bytes', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-upload-'));
  const png = fs.readFileSync(path.join(__dirname, '../web/icon-192.png'));
  const doc = Buffer.alloc(1024 * 1024 + 3, 65);
  const seen = [];
  const host = await startHost(
    { dir, root: dir, port: 0 },
    async (a, root, prompt, worker, usage, signal, activity, files) => {
      seen.push(...files);
      return JSON.stringify({ Reply: 'Received.' });
    },
  );
  t.after(() => host.close());
  const url = new URL(host.url),
    headers = { Authorization: 'Bearer ' + url.hash.slice(9), 'Content-Type': 'application/json' };
  const office = await createOfficeViaApi(url.origin, headers, dir);
  const send = async (Attachments) =>
    fetch(url.origin + '/api/change', {
      method: 'POST',
      headers,
      body: JSON.stringify({ OfficeID: office.ID, Action: 'message', Text: '', Attachments }),
    });
  assert.equal((await send([{ name: 'bad', data: '?' }])).status, 400);
  const posted = await send([
    { name: 'pasted screenshot.png', data: png.toString('base64') },
    { name: 'notes.txt', data: doc.toString('base64') },
  ]);
  assert.equal(posted.status, 200);
  for (let i = 0; i < 15 && !seen.length; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(seen.length, 2);
  assert.equal(seen[0].image, 'image/png');
  for (const [index, expected] of [png, doc].entries()) {
    const file = seen[index];
    assert.deepEqual(fs.readFileSync(file.path), expected);
    const download = url.origin + '/api/attachment/' + file.id;
    assert.equal((await fetch(download)).status, 401);
    const response = await fetch(download, { headers });
    assert.equal(response.status, 200);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), expected);
  }
  assert.deepEqual(
    savedInbox(dir).find((x) => x.Attachments?.length).Attachments.map((f) => f.name),
    ['pasted screenshot.png', 'notes.txt'],
  );
  const args = commandFor({ Engine: 'Codex' }, dir, 'describe', false, seen).args;
  assert.equal(args[args.indexOf('--image') + 1], seen[0].path);
  assert.ok(
    commandFor({ Engine: 'Claude' }, dir, 'describe', false, seen).args.includes('--input-format'),
  );
});

test('clipboard paste prioritizes the bitmap and leaves browser text editing native', async () => {
  const vm = require('node:vm');
  const input = {
    id: 'message',
    value: 'before old after',
    selectionStart: 7,
    selectionEnd: 10,
    setSelectionRange(a, b) {
      this.selectionStart = a;
      this.selectionEnd = b;
    },
    setRangeText(value, a, b) {
      this.value = this.value.slice(0, a) + value + this.value.slice(b);
    },
    dispatchEvent() {},
  };
  const document = {
    activeElement: input,
    querySelector: () => input,
    addEventListener() {},
    execCommand() {
      return false;
    },
  };
  const ctx = {
    window: {},
    document,
    Event,
    URLSearchParams,
    location: { hash: '' },
    localStorage: { getItem: () => null },
    fetch: () => new Promise(() => {}),
    setInterval: () => {},
    File: require('node:buffer').File,
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../web/app.js'), 'utf8'), ctx);
  vm.runInNewContext(
    "office={ID:'o',Lead:'a',Agents:[{ID:'a'}]}; addFiles=(key,files)=>globalThis.staged={key,files}",
    ctx,
  );
  const image = { name: 'screenshot.png', type: 'image/png' };
  function event(files = [], text = 'some text') {
    return {
      isTrusted: true,
      preventDefault() {
        this.prevented = true;
      },
      clipboardData: { files, items: [], types: ['text/plain'], getData: () => text },
    };
  }
  const mixed = event([image], 'https://example.test/image.png');
  ctx.pasteIntoComposer(mixed, 'o/a', input);
  assert.equal(mixed.prevented, true);
  assert.equal(ctx.staged.files[0], image);
  assert.equal(input.value, 'before old after');
  const plain = event();
  ctx.pasteIntoComposer(plain, 'o/a', input);
  assert.equal(plain.prevented, undefined);
  ctx.window.captainClipboard = { imageForPaste: async () => null };
  await ctx.pasteIntoComposer(event([], 'two\nlines'), 'o/a', input);
  assert.equal(input.value, 'before two\nlines after');
  ctx.window.captainClipboard.imageForPaste = async () => ({
    type: 'image/png',
    bytes: Uint8Array.of(1, 2, 3),
  });
  await ctx.pasteIntoComposer(event([], 'image caption'), 'o/a', input);
  assert.equal(ctx.staged.files[0].type, 'image/png');
  assert.equal(ctx.staged.files[0].size, 3);
  assert.equal(input.value, 'before two\nlines after');
  input.selectionEnd = 10;
  assert.equal(ctx.selectingConversation(), true);
  document.activeElement = null;
  ctx.window.getSelection = () => ({
    isCollapsed: false,
    anchorNode: { nodeType: 3, parentElement: { closest: () => ({}) } },
  });
  assert.equal(ctx.selectingConversation(), true);
  ctx.window.getSelection = () => ({ isCollapsed: true });
  assert.equal(ctx.selectingConversation(), false);
});

test('Home divider adjusts, remembers the office split, and fits a resized viewport', () => {
  const vm = require('node:vm');
  let panelHeight, resize;
  const group = {
    clientHeight: 720,
    getBoundingClientRect: () => ({ bottom: 800 }),
    style: {
      setProperty: (_, v) => {
        panelHeight = parseInt(v);
      },
    },
  };
  const handle = {
    offsetHeight: 18,
    focus() {},
    setPointerCapture(id) {
      this.captured = id;
    },
    hasPointerCapture(id) {
      return this.captured === id;
    },
    setAttribute() {},
  };
  // The conversation pane: its scrolling part, the Needs You button and the composer.
  let card = null;
  const part = (height, border, holdsCard = false) =>
    ({ scrollHeight: height, clientHeight: height, offsetHeight: height + border, contains: () => holdsCard });
  const chat = { offsetHeight: 243, clientHeight: 241, querySelector: () => card,
    children: [part(68, 0, true), part(35, 2), part(135, 1)] };
  const storage = new Map();
  const context = {
    URLSearchParams,
    location: { hash: '' },
    document: {
      querySelector: (q) => (q === '.home-panes' ? group : q === '#home-divider' ? handle : q === '#home-conversation' ? chat : {}),
      addEventListener() {},
    },
    localStorage: { getItem: (k) => storage.get(k), setItem: (k, v) => storage.set(k, v) },
    fetch: () => new Promise(() => {}),
    setInterval() {},
    ResizeObserver: class {
      constructor(cb) {
        resize = cb;
      }
      observe() {}
    },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../web/app.js'), 'utf8'), context);
  vm.runInNewContext("office={ID:'test'};bindHomeDivider()", context);
  const original = panelHeight;
  handle.onpointerdown({ button: 0, isPrimary: true, clientY: 800 - original - 9, pointerId: 1 });
  handle.onpointermove({ pointerId: 1, clientY: 800 - original - 69 });
  assert.equal(panelHeight, original + 60);
  handle.onlostpointercapture();
  context.bindHomeDivider();
  assert.equal(panelHeight, original + 60);
  handle.onkeydown({ key: 'ArrowDown', preventDefault() {} });
  assert.equal(panelHeight, original + 44);
  group.clientHeight = 140;
  resize();
  assert.ok(panelHeight > 0 && panelHeight < group.clientHeight - handle.offsetHeight);
  group.clientHeight = 720;
  resize();
  assert.equal(panelHeight, original + 44);
  // An open question card gets the room it needs, up to the usual limit.
  const saved = storage.get('captain-home-chat-height/test');
  card = { offsetHeight: 300 };
  context.bindHomeDivider();
  assert.equal(panelHeight, 300 + 2 + 37 + 136);
  resize();
  assert.equal(panelHeight, 475);
  card = { offsetHeight: 583 };
  context.bindHomeDivider();
  assert.equal(panelHeight, 702 - 90);
  // The operator can still choose another height. It lasts while a card is open and is not saved.
  handle.onkeydown({ key: 'ArrowDown', shiftKey: true, preventDefault() {} });
  assert.equal(panelHeight, 612 - 64);
  context.bindHomeDivider();
  resize();
  assert.equal(panelHeight, 548);
  assert.equal(storage.get('captain-home-chat-height/test'), saved);
  card = null;
  context.bindHomeDivider();
  assert.equal(panelHeight, original + 44);
  card = { offsetHeight: 583 };
  context.bindHomeDivider();
  assert.equal(panelHeight, 612, 'the next card starts with the room it needs');
});

test('agent cards and navigation share status and measured context percentages', () => {
  const vm = require('node:vm');
  const ctx = {
    URLSearchParams,
    location: { hash: '' },
    document: { querySelector: () => ({}), addEventListener() {} },
    localStorage: { getItem: () => null },
    fetch: () => new Promise(() => {}),
    setInterval() {},
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../web/app.js'), 'utf8'), ctx);
  const a = {
    ID: 'a',
    Name: 'Reviewer',
    Model: 'test',
    Engine: 'Codex',
    Context: '19,197 / 258,400 tokens',
  };
  const o = { Lead: 'lead', Agents: [a], Running: null, Tasks: [], Queue: [], Inbox: [] };
  ctx.fixture = o;
  vm.runInNewContext('office=fixture', ctx);
  for (const [reading, pct] of [
    [a.Context, 7],
    ['0 / 8192 tokens', 0],
    ['57%', 57],
    ['18,000 tokens', null],
    ['0 / 0 tokens', null],
    ['', null],
  ])
    assert.equal(ctx.contextPercent(reading), pct);
  assert.match(ctx.contextMeter({...a,Context:'204,515 tokens'}), /204,515 tokens/);
  assert.doesNotMatch(ctx.contextMeter({...a,Context:'204,515 tokens'}), /Unavailable|role="meter"/);
  assert.equal(ctx.agentStatus(a), 'Idle');
  a.LastTurnEndedAt = Date.now() - 16 * 60_000;
  assert.equal(ctx.agentStatus(a), 'Sleeping');
  o.Queue.push({ AgentID: 'a' });
  assert.equal(ctx.agentStatus(a), 'Queued');
  assert.equal(ctx.statusLabel(a), 'Queued');
  o.Agents.push({ ID: 'other', Name: 'Jeremy <b>' });
  o.Running = { AgentID: 'other', Kind: 'compact' };
  assert.equal(ctx.statusLabel(a), 'Waiting for Jeremy <b>');
  assert.match(ctx.badge(a), /data-state="Queued"><i><\/i>Waiting for Jeremy &lt;b&gt;</);
  o.Running = null;
  o.Agents.pop();
  o.Tasks.push({
    ID: 'ticket',
    Assignee: 'a',
    Title: 'Verify the guide',
    Status: 'Needs-Input',
    Brief: 'Which release?',
  });
  for (const compact of [true, false]) {
    const row = ctx.rosterRow(a, compact);
    assert.match(row, /Awaiting input/);
    assert.match(row, /aria-valuenow="7"/);
    assert.match(row, /Verify the guide/);
    assert.doesNotMatch(row, /258,400/);
  }
  o.Running = { AgentID: 'a' };
  assert.equal(ctx.agentStatus(a), 'Working');
  o.Running = { AgentID: 'a', Kind: 'compact' };
  assert.equal(ctx.agentStatus(a), 'Compacting');
  assert.match(ctx.rosterRow(a, false), /data-state="Compacting"/);
});

test('Agents navigation and disclosure act independently of the saved rail width', () => {
  const vm = require('node:vm'),
    values = new Map(),
    listeners = {};
  let width;
  const divider = {
    setAttribute() {},
    focus() {},
    setPointerCapture(id) {
      this.pointer = id;
    },
    hasPointerCapture(id) {
      return id === this.pointer;
    },
  };
  const ctx = {
    location: { hash: '' },
    URLSearchParams,
    fetch: () => new Promise(() => {}),
    setInterval() {},
    window: { addEventListener() {} },
    localStorage: { getItem: (k) => values.get(k), setItem: (k, v) => values.set(k, v) },
    document: {
      documentElement: { clientWidth: 1100 },
      body: {
        style: {
          setProperty: (k, v) => {
            width = v;
          },
        },
      },
      querySelector: (s) => (s === '#nav-divider' ? divider : { focus() {} }),
      addEventListener: (k, f) => (listeners[k] = f),
    },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../web/app.js'), 'utf8'), ctx);
  const nav = {};
  const query = ctx.document.querySelector;
  ctx.document.querySelector = selector => selector === '#nav' ? nav : query(selector);
  ctx.document.body.classList = { toggle() {} };
  vm.runInNewContext("office={ID:'o'}; paintNavigation()", ctx);
  assert.deepEqual(Array.from(nav.innerHTML.matchAll(/data-page="([^"]+)"/g), match => match[1]),
    ['Home', 'Tasks', 'Conversations', 'Automations', 'Version Control', 'Agents']);
  assert.match(nav.innerHTML, /Version Control<\/button><div class="agents-nav-group">/);
  vm.runInNewContext("paintNavigation=()=>{}; update=()=>{};", ctx);
  ctx.bindNavDivider();
  divider.onpointerdown({
    isPrimary: true,
    button: 0,
    pointerId: 1,
    clientX: 226,
    preventDefault() {},
  });
  divider.onpointermove({ pointerId: 1, clientX: 322 });
  divider.onlostpointercapture();
  assert.equal(width, '320px');
  const click = (btn) => listeners.click({ target: { closest: () => btn } });
  click({ id: 'toggle-roster', dataset: {} });
  assert.equal(vm.runInNewContext('page', ctx), 'Home');
  assert.equal(values.get('captain-agent-tree/o'), 'open');
  click({ dataset: { page: 'Agents' } });
  assert.equal(vm.runInNewContext('page', ctx), 'Agents');
  click({ id: 'toggle-roster', dataset: {} });
  click({ dataset: { page: 'Tasks' } });
  click({ dataset: { page: 'Agents' } });
  assert.equal(values.get('captain-agent-tree/o'), 'closed');
  ctx.bindNavDivider();
  assert.equal(width, '320px');
});

test('worker clarification escalates, survives restart, and resumes once for two devices', async (t) => {
  const { Offices } = require('../dist/office');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-answer-'));
  const turns = [];
  const runner = async (agent, root, prompt, worker) => {
    turns.push({ agent: agent.ID, prompt });
    if (prompt.startsWith('Review this clarification')) return '{"Escalate":true}';
    if (prompt.includes('Resume from these checkpoints')) return 'Completed from checkpoint.';
    if (worker)
      return JSON.stringify({
        Question: {
          kind: 'clarification',
          checkpoint: 'Build prepared',
          requestId: 'req1',
          items: [
            {
              id: 'target',
              question: 'Which release?',
              options: [{ id: 'next', label: 'Next release' }],
            },
          ],
        },
      });
    return '{"Reply":"Reviewed"}';
  };
  let host = makeOffices(dir, dir, runner);
  t.after(() => host.stop());
  let o = host.list[0];
  const edit = (values) => host.change({ OfficeID: o.ID, Revision: o.Revision, ...values });
  edit({ Action: 'agent', Agent: { Name: 'Builder', Engine: 'Codex' } });
  const worker = o.Agents[1].ID;
  edit({ Action: 'task', Task: { Title: 'Build', Status: 'In-Progress', Assignee: worker } });
  const task = o.Tasks[0].ID;
  o.Queue.push({ Kind: 'work', AgentID: worker, TaskID: task, Brief: 'Build release', Depth: 0 });
  const until = async (fn) => {
    for (let i = 0; i < 200 && !fn(); i++) await new Promise((r) => setTimeout(r, 5));
    assert.ok(fn());
  };
  await until(() => o.Questions[0]?.State === 'open' && !o.Running);
  const id = o.Questions[0].ID;
  assert.equal(o.Tasks[0].Status, 'Needs-Input');
  edit({ Action: 'message', AgentID: o.Lead, Text: 'Review other work' });
  await until(() => !o.Queue.length && !o.Running);
  assert.equal(o.Questions[0].State, 'open');
  assert.throws(() => edit({ Action: 'answer', ID: id, Answers: [] }));
  const response = {
    Action: 'answer',
    Revision: -1,
    ID: id,
    Answers: [{ id: 'target', choices: ['next'], text: '' }],
  };
  edit(response);
  edit(response);
  assert.throws(() =>
    edit({ ...response, Answers: [{ id: 'target', choices: [], text: 'Different release' }] }),
  );
  assert.equal(o.Queue.length, 1);
  host.stop();
  host = makeOffices(dir, dir, runner);
  o = host.list[0];
  await until(() => o.Questions[0].Delivery === 'delivered' && !o.Running && !o.Queue.length);
  const resumed = turns.filter((turn) => turn.prompt.includes('Resume from these checkpoints'));
  assert.equal(resumed.length, 1);
  assert.equal(resumed[0].agent, worker);
  assert.match(resumed[0].prompt, /Build prepared/);
  assert.equal(o.Inbox.filter((m) => m.QuestionID === id && m.From === 'You').length, 1);
  assert.equal(o.Tasks[0].Status, 'In-Progress');
});

test('permission cards require a scoped choice and cancellation closes pending input', async (t) => {
  const { Offices } = require('../dist/office');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-permission-'));
  const host = makeOffices(dir, dir, async () =>
    JSON.stringify({
      Question: {
        kind: 'permission',
        blocking: false,
        items: [{ id: 'action', question: 'Publish the draft?' }],
      },
    }),
  );
  t.after(() => host.stop());
  const o = host.list[0];
  const edit = (v) => host.change({ OfficeID: o.ID, Revision: o.Revision, ...v });
  edit({ Action: 'task', Task: { Title: 'Draft', Status: 'To-Do', Assignee: o.Lead } });
  for (let i = 0; i < 100 && !o.Questions.length; i++) await new Promise((r) => setTimeout(r, 5));
  const q = o.Questions[0];
  assert.equal(q.State, 'open');
  assert.equal(q.blocking, true);
  assert.throws(() =>
    edit({ Action: 'answer', ID: q.ID, Answers: [{ id: 'action', choices: [], text: 'okay' }] }),
  );
  edit({ Action: 'cancelTask', ID: q.TaskID });
  assert.equal(q.State, 'cancelled');
  assert.throws(() =>
    edit({
      Action: 'answer',
      ID: q.ID,
      Answers: [{ id: 'action', choices: ['approve'], text: '' }],
    }),
  );
  assert.equal(o.Queue.length, 0);
});

test('agent catalog endpoint scopes choices to the host and rejects unavailable configurations', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-catalog-'));
  const h = await startHost({ dir, root: dir, port: 0 });
  t.after(() => h.close());
  const url = new URL(h.url);
  const headers = {
    Authorization: 'Bearer ' + url.hash.slice('#desktop='.length),
    'Content-Type': 'application/json',
  };
  assert.equal((await fetch(url.origin + '/api/engines')).status, 401);
  const catalog = await (await fetch(url.origin + '/api/engines', { headers })).json();
  for (const engine of catalog) {
    assert.ok(['Codex', 'Claude', 'Antigravity'].includes(engine.engine));
    assert.ok(engine.models.every((m) => typeof m.id === 'string' && typeof m.label === 'string'));
  }
  assert.deepEqual(await (await fetch(url.origin + '/api/state', { headers })).json(), []);
  const invalidSetup = await fetch(url.origin + '/api/change', { method: 'POST', headers,
    body: JSON.stringify({ Action: 'office', Name: 'Bad office', Root: dir,
      Lead: { Name: 'Orchestrator', Engine: 'Codex', Model: 'absent-model-329ac' } }) });
  assert.equal(invalidSetup.status, 400);
  const office = await createOfficeViaApi(url.origin, headers, dir);
  const save = (Agent) =>
    fetch(url.origin + '/api/change', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        Action: 'agent',
        Agent,
        OfficeID: office.ID,
        Revision: office.Revision,
      }),
    });
  const badModel = await save({
    Name: 'Unavailable',
    Engine: 'Codex',
    Model: 'absent-model-329ac',
  });
  assert.equal(badModel.status, 400);
  const badCommand = await save({
    Name: 'Unavailable',
    Engine: 'Custom',
    Command: path.join(dir, 'absent-command'),
  });
  assert.equal(badCommand.status, 400);
  const custom = await save({ Name: 'Local adapter', Engine: 'Custom', Command: process.execPath });
  assert.equal(custom.status, 200);
  const cardScript = await fetch(url.origin + '/question-card.js');
  assert.equal(cardScript.status, 200);
  assert.match(await cardScript.text(), /OfficeQuestionCards/);
});

test('open questions can be answered in place across office views', async () => {
  const vm = require('node:vm');
  const content = {},
    mounted = [],
    changes = [];
  const ctx = {
    URLSearchParams,
    location: { hash: '' },
    localStorage: { getItem: () => null },
    fetch: () => new Promise(() => {}),
    document: {
      querySelector: (s) => (s === '#content' ? content : {}),
      addEventListener() {},
      body: { classList: { toggle() {} } },
      querySelectorAll: (s) =>
        s === '[data-answer-question]'
          ? [...content.innerHTML.matchAll(/data-answer-question="([^"]+)"/g)].map((m) => ({
              dataset: { answerQuestion: m[1] },
            }))
          : [],
    },
    OfficeQuestionCards: {
      mount: (slot, q, agent, task, link, send) => mounted.push({ id: q.ID, send }),
    },
    changes,
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../web/app.js'), 'utf8'), ctx);
  vm.runInNewContext(
    `office={ID:'office',Lead:'lead',Agents:[{ID:'lead',Name:'Lead'},{ID:'worker',Name:'Builder'}],
    Tasks:[{ID:'ticket',Title:'Build',Assignee:'worker',Status:'Needs-Input'}],Queue:[],Inbox:[],
    Questions:[['chat','','lead','open'],['work','ticket','worker','open'],['old','ticket','worker','answered']].map(([ID,TaskID,AgentID,State])=>({ID,TaskID,AgentID,State,OfficeID:'office',items:[{question:ID}]}))};
    paintNavigation=bindSearch=bindHomeDivider=()=>{};
    change=async v=>changes.push(v);
    `,
    ctx,
  );
  const nodes = { '#content': content, '#page': {} };
  ctx.document.querySelector = (s) => nodes[s] || null;
  for (const [mode, expected] of [
    ['Home', ['chat', 'work']],
    ['Tasks', ['work']],
    ['Conversations', ['chat', 'work']],
    ['Needs', ['chat', 'work']],
    ['Agents', ['chat', 'work']],
    ['Session', ['work']],
  ]) {
    mounted.length = 0;
    ctx.mode = mode;
    vm.runInNewContext(
      "needsView=mode==='Needs';page=needsView?'Conversations':mode;sessionID='worker';render()",
      ctx,
    );
    assert.deepEqual(
      mounted.map((m) => m.id),
      expected,
      mode,
    );
    if (mode === 'Conversations' || mode === 'Needs') {
      assert.ok(
        content.innerHTML.includes(
          'data-inbox-mode="all" aria-pressed="' + (mode === 'Conversations') + '"',
        ),
      );
      assert.ok(
        content.innerHTML.includes(
          'data-inbox-mode="needs" aria-pressed="' + (mode === 'Needs') + '"',
        ),
      );
    }
    const values = [{ id: 'item', text: 'Yes', choices: [] }];
    await mounted[0].send(values);
    const action = changes.at(-1);
    assert.equal(action.Action, 'answer');
    assert.equal(action.ID, expected[0]);
    assert.equal(action.OfficeID, 'office');
    assert.equal(action.Answers, values);
  }
});

// A small page for the real question card: enough of the DOM to press its controls.
function questionCardPage() {
  const vm = require('node:vm');
  const page = { focused: null, scrolled: [] };
  class Node {
    constructor(tagName) {
      Object.assign(this, { tagName, children: [], dataset: {}, attributes: {}, text: '', hidden: false, disabled: false });
      const names = new Set();
      this.classList = {
        toggle: (name, on) => (on ? names.add(name) : names.delete(name)),
        contains: (name) => names.has(name),
      };
    }
    set textContent(value) { this.children = []; this.text = String(value); }
    get textContent() { return this.text + this.children.map((child) => child.textContent).join(''); }
    append(...nodes) { this.children.push(...nodes); }
    setAttribute(name, value) { this.attributes[name] = value; }
    all(...tags) { return this.children.flatMap((child) => [...(tags.includes(child.tagName) ? [child] : []), ...child.all(...tags)]); }
    querySelector() { return this.all('input', 'textarea')[0] || null; }
    focus() { page.focused = this; }
    scrollIntoView() { page.scrolled.push(this); }
  }
  const context = {
    document: { createElement: (tag) => new Node(tag) },
    Transcript: { appendMessageText: (node, text) => (node.textContent = text) },
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../dist/question-card.js'), 'utf8'), context);
  page.Error = vm.runInContext('Error', context);
  let count = 0;
  page.mount = (kind, items, send, ID = 'question-' + ++count) => {
    const parent = new Node('div');
    const question = { ID, AgentID: 'lead', kind, blocking: true,
      items: items.map((options, i) => ({ id: 'item-' + i, question: 'Item ' + (i + 1), multiSelect: false,
        options: options.map((id) => ({ id, label: id })) })) };
    context.OfficeQuestionCards.mount(parent, question, 'Lead', 'Build', false, send);
    const form = parent.children[0], groups = form.all('fieldset');
    return {
      ID, form, groups,
      button: form.all('button').find((button) => button.type === 'submit'),
      message: form.all('p').find((p) => p.attributes.role === 'status'),
      error: form.all('p').find((p) => p.attributes.role === 'alert'),
      choose: (i, k = 0) => groups[i].all('input')[k].onchange(),
      type: (i, text) => { const note = groups[i].all('textarea')[0]; note.value = text; note.oninput(); },
      press: () => form.onsubmit({ preventDefault() {} }),
      marked: () => groups.map((group) => group.classList.contains('missing')),
      flagged: () => groups.map((group) => !group.all('small').find((small) => small.className === 'question-flag').hidden),
    };
  };
  return page;
}

test('Send answer stays clickable and names every question that still needs an answer', async () => {
  const page = questionCardPage();
  const sent = [];
  const send = async (values) => sent.push(JSON.parse(JSON.stringify(values)));
  const two = [['yes', 'no'], ['merge', 'wait']];
  const message = (first, second) => 'Still needs an answer: ' + (first && second ? '' : first ? 'question 2 of 2'
    : second ? 'question 1 of 2' : 'questions 1 and 2 of 2');
  for (const [name, first, second] of [['none', false, false], ['first only', true, false], ['second only', false, true], ['both', true, true]]) {
    const card = page.mount('decision', two, send);
    assert.equal(card.button.disabled, false, name);
    assert.equal(card.message.textContent, '', name + ': nothing is reported before the first press');
    assert.deepEqual(card.flagged(), [false, false], name);
    if (first) card.choose(0);
    if (second) card.choose(1, 1);
    sent.length = 0;
    page.focused = null;
    page.scrolled = [];
    await card.press();
    if (first && second) {
      assert.deepEqual(sent, [[{ id: 'item-0', choices: ['yes'], text: '' }, { id: 'item-1', choices: ['wait'], text: '' }]]);
      assert.equal(card.message.textContent, '');
      assert.equal(page.focused, null);
      continue;
    }
    assert.deepEqual(sent, [], name + ': nothing is sent');
    assert.equal(card.message.textContent, message(first, second), name);
    assert.equal(card.message.attributes.role, 'status');
    assert.deepEqual(card.marked(), [!first, !second], name);
    assert.deepEqual(card.flagged(), [!first, !second], name);
    const target = card.groups[first ? 1 : 0];
    assert.deepEqual(page.scrolled, [target], name + ': the first missing question is brought into view');
    assert.equal(page.focused, target.all('input')[0], name + ': and focused');
    assert.equal(card.button.disabled, false, name + ': the button can be pressed again');
    // A redraw of the page keeps the choices and the message.
    const again = page.mount('decision', two, send, card.ID);
    assert.equal(again.message.textContent, message(first, second), name);
    assert.deepEqual(again.marked(), [!first, !second], name);
    assert.deepEqual(again.groups.map((group) => group.all('input').map((input) => input.checked)),
      [[first, false], [false, second]], name);
    // The message follows the answers, then one press sends one request.
    again.choose(first ? 1 : 0);
    if (!first && !second) {
      assert.equal(again.message.textContent, message(true, false));
      assert.deepEqual(again.marked(), [false, true]);
      again.choose(1);
    }
    assert.equal(again.message.textContent, '');
    assert.deepEqual(again.marked(), [false, false]);
    assert.deepEqual(again.flagged(), [false, false]);
    await again.press();
    assert.equal(sent.length, 1, name);
  }
  const three = page.mount('decision', [['a'], ['b'], ['c']], send);
  await three.press();
  assert.equal(three.message.textContent, 'Still needs an answer: questions 1, 2 and 3 of 3');
  three.choose(1);
  assert.equal(three.message.textContent, 'Still needs an answer: questions 1 and 3 of 3');
});

test('a typed answer counts on clarification and decision cards; plan and permission cards need a choice', async () => {
  const page = questionCardPage();
  const sent = [];
  const send = async (values) => sent.push(values.map((value) => [value.choices.join(), value.text]));
  for (const kind of ['clarification', 'decision']) {
    const card = page.mount(kind, [['yes', 'no'], ['merge', 'wait']], send);
    card.type(0, 'Only on Friday');
    card.type(1, '   ');
    await card.press();
    assert.deepEqual(sent, [], kind + ': blank text is not an answer');
    assert.equal(card.message.textContent, 'Still needs an answer: question 2 of 2', kind);
    card.type(1, 'Wait for the builds');
    assert.equal(card.message.textContent, '', kind);
    await card.press();
    assert.deepEqual(sent.splice(0), [[['', 'Only on Friday'], ['', 'Wait for the builds']]], kind);
  }
  for (const kind of ['plan', 'permission']) {
    const card = page.mount(kind, [['approve', 'reject'], ['approve', 'reject']], send);
    card.type(0, 'Looks fine');
    card.type(1, 'Looks fine');
    await card.press();
    assert.deepEqual(sent, [], kind + ': text alone is not a choice');
    assert.equal(card.message.textContent, 'Still needs an answer: questions 1 and 2 of 2', kind);
    card.choose(0);
    card.choose(1, 1);
    await card.press();
    assert.deepEqual(sent.splice(0), [[['approve', 'Looks fine'], ['reject', 'Looks fine']]], kind);
  }
  // A card with one question says what to do instead of numbering it.
  for (const [kind, options, expected] of [['decision', ['yes', 'no'], 'choose an option or write a response'],
    ['clarification', [], 'write an answer'], ['permission', ['approve', 'reject'], 'choose an option']]) {
    const card = page.mount(kind, [options], send);
    assert.equal(card.button.disabled, false, kind);
    await card.press();
    assert.deepEqual(sent, [], kind);
    assert.equal(card.message.textContent, 'Still needs an answer: ' + expected, kind);
    assert.equal(page.focused, card.groups[0].all('input', 'textarea')[0], kind);
    if (options.length) card.choose(0);
    else card.type(0, 'Yes');
    assert.equal(card.message.textContent, '', kind);
    await card.press();
    assert.equal(sent.splice(0).length, 1, kind);
  }
});

test('a complete card sends one request however often it is pressed, and keeps a failure across a redraw', async () => {
  const page = questionCardPage();
  const requests = [];
  const send = () => new Promise((resolve, reject) => requests.push({ resolve, reject }));
  const card = page.mount('decision', [['yes', 'no'], ['merge', 'wait']], send);
  card.choose(0);
  card.choose(1);
  const first = card.press();
  assert.equal(card.button.disabled, true, 'the button is disabled only while the answer is on its way');
  await card.press();
  // The page redraws the card while the request is open.
  const redrawn = page.mount('decision', [['yes', 'no'], ['merge', 'wait']], send, card.ID);
  assert.equal(redrawn.button.disabled, true);
  await redrawn.press();
  assert.equal(requests.length, 1);
  requests[0].reject(page.Error('Failed to fetch'));
  await first;
  assert.equal(redrawn.error.textContent, 'Failed to fetch');
  assert.equal(redrawn.error.attributes.role, 'alert');
  assert.equal(redrawn.button.disabled, false);
  const later = page.mount('decision', [['yes', 'no'], ['merge', 'wait']], send, card.ID);
  assert.equal(later.error.textContent, 'Failed to fetch', 'the failure is still shown after another redraw');
  const retry = later.press();
  assert.equal(later.error.textContent, '');
  assert.equal(requests.length, 2);
  requests[1].resolve();
  await retry;
  // A sent answer leaves nothing behind for a question that reuses the ID.
  const fresh = page.mount('decision', [['yes', 'no'], ['merge', 'wait']], send, card.ID);
  assert.deepEqual(fresh.groups.flatMap((group) => group.all('input').map((input) => input.checked)), [false, false, false, false]);
  assert.equal(fresh.button.disabled, false);
});

test('malformed dispatch is corrected before one worker starts; an exhausted request can be retried', async (t) => {
  const { Offices } = require('../dist/office');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-dispatch-'));
  let workerID,
    attempts = 0,
    runs = 0,
    recover = false;
  const host = makeOffices(dir, dir, async (agent, root, prompt, work) => {
    if (work) {
      runs++;
      assert.equal(agent.ID, workerID);
      return 'Verified.';
    }
    const { trigger } = JSON.parse(prompt.slice(prompt.indexOf('\n{') + 1));
    if (trigger.TaskID) return '{"Reply":"Reviewed."}';
    attempts++;
    if (!recover)
      return trigger.Correction
        ? '{"Reply":"Assigned","Task":{"Title":"Verify checkout","Assignee":"aa6988"},"Dispatch":true}'
        : '{"Task":{"Assignee":"aa6988"?},"Dispatch":true}';
    return JSON.stringify({
      Reply: 'Assigned.',
      Dispatch: true,
      Task: { Title: 'Verify checkout', Brief: 'Check main', Assignee: workerID },
    });
  });
  t.after(() => host.stop());
  const o = host.list[0];
  const edit = (v) => host.change({ OfficeID: o.ID, Revision: o.Revision, ...v });
  const drain = async () => {
    for (let i = 0; i < 40 && (o.Running || o.Queue.length); i++)
      await new Promise((r) => setImmediate(r));
  };
  edit({ Action: 'agent', Agent: { Engine: 'Codex', Name: 'Matt Z' } });
  workerID = o.Agents[1].ID;
  edit({ Action: 'message', Text: 'Verify main' });
  await drain();
  assert.equal(attempts, 2);
  assert.equal(o.Tasks.length, 0);
  assert.equal(runs, 0);
  const failure = o.Inbox.at(-1);
  assert.match(failure.Text, /No work was dispatched/);
  assert.equal(failure.RetryJob.Brief, 'Verify main');
  recover = true;
  const retry = { Action: 'retryDecision', ID: String(o.Inbox.length - 1) };
  edit(retry);
  assert.throws(() => edit(retry));
  await drain();
  assert.equal(o.Tasks.length, 1);
  assert.equal(runs, 1);
});

test('dedicated checkouts retain edits, isolate agents, and reject a changed branch', async (t) => {
  const { agentWorktree } = require('../dist/worktree');
  const { execFileSync } = require('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-worktrees-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let call = 0;
  // File-backed stdout also works on Windows hosts that restrict child-process pipes.
  function git(cwd, ...args) {
    const output = path.join(dir, 'git-' + call++);
    const fd = fs.openSync(output, 'w');
    try {
      execFileSync('git', ['-C', cwd, ...args], {
        stdio: ['ignore', fd, 'inherit'],
        windowsHide: true,
      });
    } finally {
      fs.closeSync(fd);
    }
    return fs.readFileSync(output, 'utf8').trimEnd();
  }
  const repo = path.join(dir, 'project');
  fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'brief.txt'), 'shared');
  git(repo, 'add', 'brief.txt');
  git(
    repo,
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=test@example.invalid',
    '-c',
    'commit.gpgSign=false',
    'commit',
    '-qm',
    'Base',
  );
  const first = await agentWorktree(repo, 'office', 'worker-one', git);
  const other = await agentWorktree(repo, 'office', 'worker-two', git);
  fs.writeFileSync(path.join(first.cwd, 'brief.txt'), 'local changes');
  assert.deepEqual(await agentWorktree(repo, 'office', 'worker-one', git), first);
  assert.equal(fs.readFileSync(path.join(first.cwd, 'brief.txt'), 'utf8'), 'local changes');
  assert.equal(fs.readFileSync(path.join(other.cwd, 'brief.txt'), 'utf8'), 'shared');
  assert.equal(git(repo, 'status', '--porcelain'), '');
  assert.equal(git(repo, 'symbolic-ref', '--short', 'HEAD'), 'main');
  git(first.cwd, 'switch', '-qc', 'changed-by-user');
  await assert.rejects(
    agentWorktree(repo, 'office', 'worker-one', git),
    /registered agent worktree/,
  );
});

test('agent workspace mode and portrait persist through edits and restarts', (t) => {
  const { Offices } = require('../dist/office');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-profile-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const host = makeOffices(dir, dir);
  const office = host.list[0];
  const edit = (agent) =>
    host.change({ Action: 'agent', OfficeID: office.ID, Revision: office.Revision, Agent: agent });
  edit({ Engine: 'Codex', Name: 'Builder', Workspace: 'worktree' });
  const builder = office.Agents[1],
    portrait = builder.Avatar;
  assert.notEqual(portrait, office.Agents[0].Avatar);
  assert.throws(() => edit({ ...builder, Avatar:16 }), /avatar/);
  const chosen = (portrait + 1) % 16;
  edit({ ...builder, Name: 'Renamed', Avatar:chosen });
  edit({ ...office.Agents[0], Avatar:0, Description:'Review release evidence', Goals:'Verify release readiness' });
  edit({ Engine:'Codex', Name:'Designer', Avatar:15 });
  host.stop();
  const reopened = makeOffices(dir, dir);
  const stored = reopened.list[0].Agents[1];
  assert.equal(stored.Workspace, 'worktree');
  assert.equal(stored.Avatar, chosen);
  assert.equal(reopened.list[0].Agents[0].Avatar, 0);
  assert.equal(reopened.list[0].Agents[0].Description, 'Review release evidence');
  assert.equal(reopened.list[0].Agents[0].Goals, 'Verify release readiness');
  assert.equal(reopened.list[0].Agents[2].Avatar, 15);
  assert.equal(reopened.list[0].Agents[0].Workspace, 'shared');
  reopened.stop();
});

test('weekly schedules honor the saved time zone across daylight-saving gaps and repeats', () => {
  const { nextTime } = require('../dist/automations');
  const next = (time, after) =>
    new Date(
      nextTime(
        { When: 'weekly', Zone: 'America/Chicago', Days: [0], Time: time },
        Date.parse(after),
      ),
    ).toISOString();
  assert.equal(next('02:30', '2026-03-07T00:00Z'), '2026-03-15T07:30:00.000Z');
  assert.equal(next('01:30', '2026-10-31T00:00Z'), '2026-11-01T06:30:00.000Z');
  assert.equal(next('01:30', '2026-11-01T06:30Z'), '2026-11-08T07:30:00.000Z');
});

test('schedules catch up once after restart; preview and skipped conditions run without a model', async (t) => {
  const { Offices } = require('../dist/office');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-rules-'));
  const calls = [];
  const runner = async (...args) => {
    calls.push(args);
    return '{"Reply":"OK"}';
  };
  let h = makeOffices(dir, dir, runner);
  t.after(() => {
    h.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  let o = h.list[0];
  const edit = (v) => h.change({ OfficeID: o.ID, Revision: o.Revision, ...v });
  const input = {
    Name: 'Morning check',
    When: 'interval',
    Enabled: true,
    Minutes: 5,
    Message: 'Check main',
    Action: 'notify',
    NoOpenTitle: 'release',
  };
  const revision = o.Revision;
  assert.match(h.preview(o.ID, input).message, /Would post/);
  assert.equal(o.Revision, revision);
  edit({ Action: 'saveRule', Rule: input });
  const file = path.join(dir, 'offices.json');
  h.stop();
  const state = JSON.parse(fs.readFileSync(file));
  state[0].Automations.find(r => r.Name === 'Morning check').Next = Date.now() - 2 * 3600000;
  fs.writeFileSync(file, JSON.stringify(state));
  h = makeOffices(dir, dir, runner);
  o = h.list[0];
  const r = o.Automations.find(r => r.Name === 'Morning check');
  assert.equal(r.History.filter((x) => x.Outcome === 'Missed schedule').length, 1);
  assert.equal(o.Inbox.filter((m) => m.From === 'Automation').length, 1);
  h.tick();
  assert.equal(o.Inbox.filter((m) => m.From === 'Automation').length, 1);
  edit({ Action: 'task', Task: { Title: 'Release QA', Status: 'To-Do' } });
  assert.match(h.preview(o.ID, input).message, /Would skip/);
  h.tick(r.Next);
  assert.equal(r.History[0].Outcome, 'Skipped');
  edit({ Action: 'saveRule', ID: r.ID, Rule: { ...input, Enabled: false } });
  assert.equal(r.Next, 0);
  assert.equal(calls.length, 0);
});

test('report instructions attach to the scheduled worker review and task completion fires once', async (t) => {
  const { Offices } = require('../dist/office');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-hooks-'));
  const calls = [];
  const h = makeOffices(dir, dir, async (agent, _, prompt, worker) => {
    calls.push({ agent: agent.ID, worker, prompt });
    if (worker) return '{"Report":"Fixed and tested","ChangedFiles":["src/worker.ts"]}';
    const s = JSON.parse(prompt.slice(prompt.indexOf('\n{') + 1));
    if (!s.board.length)
      return JSON.stringify({
        Task: { Title: 'Fix worker', Brief: 'Fix it', Assignee: s.agents[1].ID },
        Dispatch: true,
      });
    assert.match(s.trigger.AutomationNotes.join(' '), /Request QA/);
    return JSON.stringify({ Task: { ...s.board[0], Status: 'Done' }, Reply: 'Complete' });
  });
  t.after(() => {
    h.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const o = h.list[0],
    edit = (v) => h.change({ OfficeID: o.ID, Revision: o.Revision, ...v });
  edit({ Action: 'agent', Agent: { Name: 'Jeremy', Engine: 'Codex' } });
  const rule = (Name, When, extra) =>
    edit({
      Action: 'saveRule',
      Rule: { Name, When, Message: Name, Enabled: true, Action: 'notify', ...extra },
    });
  rule('Audit prompt', 'prompt');
  rule('Request QA', 'report', { Action: 'review', ChangedFiles: true, Agent: o.Agents[1].ID });
  rule('Completion notice', 'done');
  edit({ Action: 'message', Text: 'Fix worker' });
  for (let i = 0; i < 30 && (o.Queue.length || o.Running); i++)
    await new Promise((r) => setImmediate(r));
  assert.equal(calls.length, 3);
  assert.equal(o.Tasks[0].Status, 'Done');
  assert.equal(o.Tasks[0].AutomationNotice, 'Completion notice');
  const completed = { ...o.Tasks[0] };
  assert.throws(() => edit({ Action: 'task', Task: { ...completed, Status: 'To-Do' } }), /read-only/);
  assert.throws(() => edit({ Action: 'task', Task: { ...completed, Title: 'Changed' } }), /read-only/);
  assert.throws(() => edit({ Action: 'cancelTask', ID: completed.ID }), /read-only/);
  assert.deepEqual(o.Tasks[0], completed);
  assert.deepEqual(
    o.Automations.filter(r => r.Enabled && r.When !== 'context').map((r) => r.History.map((x) => x.Outcome)),
    [['Posted'], ['Reviewed'], ['Posted']],
  );
});

test('blocked reminders fire once per blocked period and turn rules avoid self-triggering', async (t) => {
  const { Offices } = require('../dist/office');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-blocked-'));
  let calls = 0;
  const h = makeOffices(dir, dir, async () => {
    calls++;
    return '{"Reply":"OK"}';
  });
  t.after(() => {
    h.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const o = h.list[0],
    edit = (v) => h.change({ OfficeID: o.ID, Revision: o.Revision, ...v });
  for (const [When, Action] of [
    ['turn', 'review'],
    ['blocked', 'notify'],
  ])
    edit({
      Action: 'saveRule',
      Rule: { Name: When, When, Action, Minutes: 2, Message: 'Check status', Enabled: true },
    });
  edit({ Action: 'task', Task: { Title: 'Waiting', Status: 'Blocked' } });
  const t0 = o.Tasks[0].BlockedSince;
  h.tick(t0 + 119999);
  assert.equal(o.Automations.find(r => r.When === 'blocked').History.length, 0);
  h.tick(t0 + 120000);
  h.tick(t0 + 130000);
  assert.equal(o.Automations.find(r => r.When === 'blocked').History.length, 1);
  for (let i = 0; i < 20 && (o.Queue.length || o.Running); i++)
    await new Promise((r) => setImmediate(r));
  assert.equal(calls, 2);
  assert.equal(o.Automations.find(r => r.When === 'turn').History[0].Outcome, 'Reviewed');
});

test('paired phone can preview, save, pause and delete a rule in one office', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-rule-api-'));
  const h = await startHost({ dir, root: dir, port: 0 }, async () => '{"Reply":"Reviewed"}');
  t.after(() => {
    h.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const url = new URL(h.url);
  const request = (route, token, data) =>
    fetch(url.origin + '/api/' + route, {
      method: data ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: data ? JSON.stringify(data) : undefined,
    });
  const { code } = await (await request('pair', url.hash.slice(9), {})).json();
  const { token } = await (await request('redeem', '', { code })).json();
  const setup = await request('change', token, { Action: 'office', Name: 'Test office', Root: dir,
    Lead: { Name: 'Orchestrator', Engine: 'Custom', Command: process.execPath } });
  assert.equal(setup.status, 200);
  let [o] = await setup.json();
  const Rule = {
    Name: 'Weekly review',
    When: 'weekly',
    Days: [1, 3, 5],
    Time: '08:00',
    Zone: 'America/Chicago',
    Message: 'Review the board',
    Enabled: true,
    Action: 'review',
  };
  assert.equal((await request('automation-preview', '', { OfficeID: o.ID, Rule })).status, 401);
  const preview = await (
    await request('automation-preview', token, { OfficeID: o.ID, Rule })
  ).json();
  assert.match(preview.message, /Would send to the orchestrator/);
  assert.ok(preview.next > Date.now());
  async function edit(values) {
    const res = await request('change', token, { OfficeID: o.ID, Revision: o.Revision, ...values });
    assert.equal(res.status, 200);
    [o] = await res.json();
  }
  await edit({ Action: 'saveRule', Rule });
  const id = o.Automations.find(r => r.When === 'weekly').ID;
  await edit({ Action: 'saveRule', ID: id, Rule: { ...Rule, Enabled: false } });
  assert.equal(o.Automations.find(r => r.ID === id).Next, 0);
  await edit({ Action: 'deleteRule', ID: id });
  assert.deepEqual(o.Automations.map(r => r.When), ['context','heartbeat','pressure','switch']);
  assert.match(await (await fetch(url.origin + '/automations.js')).text(), /function ruleEditor/);
});

test('process details preserve agent ancestry and exclude the scanner and unrelated processes', () => {
  const { processTree } = require('../dist/process-tree');
  const rows = [
    { pid: 10, parent: 1, name: 'captain' },
    { pid: 11, parent: 10, name: 'node' },
    { pid: 12, parent: 11, name: 'git' },
    { pid: 13, parent: 10, name: 'powershell' },
    { pid: 14, parent: 13, name: 'helper' },
    { pid: 15, parent: 1, name: 'unrelated' },
  ];
  const labels = new Map([[10, 'CaptainAI'], [16, 'Office renderer']]);
  const tree = processTree(10, rows, labels, new Map([[11, 'Matt · Codex']]), 13);
  assert.deepEqual(tree.children.map(child => child.pid), [11, 16]);
  assert.equal(tree.children[0].owner, 'Matt · Codex');
  assert.deepEqual(tree.children[0].children.map(child => child.pid), [12]);
});

test('handoff limit asks for direction on the assigned task and resumes through the orchestrator', async t => {
  const { Offices } = require('../dist/office');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-handoff-'));
  let task;
  const runner = async (_a, _cwd, prompt) => prompt.includes('Resume from these checkpoints')
    ? JSON.stringify({ Task: { ...task, Status: 'Done' }, Reply: 'Closed as requested.' })
    : JSON.stringify({ Task: task, Dispatch: true });
  let host = makeOffices(dir, dir, runner);
  t.after(() => host.stop());
  let office = host.list[0];
  host.change({ Action:'agent', OfficeID:office.ID, Revision:office.Revision, Agent:{Name:'Matt', Engine:'Codex'} });
  task = {ID:'simulation', Title:'Review the simulation', Brief:'QA', Status:'In-Progress', Assignee:office.Agents[1].ID};
  office.Tasks.push(task);
  office.Queue.push({Kind:'review', Depth:8, AgentID:office.Lead, TaskID:task.ID, Brief:'Review'});
  async function idle() {
    for (let i=0;i<100 && (office.Queue.length || office.Running);i++) await new Promise(r=>setTimeout(r,5));
    assert.equal(office.Running,null);
    assert.equal(office.Queue.length,0);
  }
  await idle();
  assert.equal(office.Tasks[0].Status, 'Needs-Input');
  assert.equal(office.Questions[0].SubjectAgentID, task.Assignee);
  assert.equal(office.Questions[0].Source.Depth, 0);
  // Recreate the persisted record written by earlier releases.
  host.stop();
  office.Questions = [];
  office.Inbox.at(-1).Text = 'Handoff limit reached. Send a message to continue.';
  delete office.Inbox.at(-1).QuestionID;
  fs.writeFileSync(path.join(dir,'offices.json'), JSON.stringify([office]));
  for (let i=0;i<2;i++) {
    host = makeOffices(dir,dir,runner);
    office = host.list[0];
    assert.equal(office.Questions.length,1);
    if (i===0) host.stop();
  }
  const q=office.Questions[0];
  assert.equal(q.Source.AgentID, office.Lead);
  host.change({Action:'answer',OfficeID:office.ID,ID:q.ID,Answers:[{id:'next', choices:[], text:'Close the simulation.'}]});
  await idle();
  assert.equal(q.Delivery,'delivered');
  assert.equal(office.Tasks[0].Status,'Done');
});

test('an operator answer renews the handoff allowance once, including after restart', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-directed-handoffs-'));
  let workTurns = 0;
  let ask = true;
  let task;
  const runner = async (_agent, _cwd, _prompt, worker) => {
    if (worker) { workTurns++; return 'Worker report'; }
    if (ask) {
      ask = false;
      return JSON.stringify({Question:{kind:'decision', requiresHuman:true, blocking:true,
        checkpoint:'Review complete', items:[{id:'next', question:'Proceed to the next step?'}]}});
    }
    return JSON.stringify({Task:task, Dispatch:true});
  };
  let host = makeOffices(dir, dir, runner);
  t.after(() => { host.stop(); fs.rmSync(dir, {recursive:true,force:true}); });
  let o = host.list[0];
  task = {ID:'task',Title:'Final review',Brief:'Review it',Assignee:o.Lead,Status:'In-Progress'};
  o.Tasks.push(task);
  o.Queue.push({Kind:'review',AgentID:o.Lead,TaskID:task.ID,Depth:8,Brief:'Review'});
  async function idle() {
    for (let n=0; n<200 && (o.Running || o.Queue.length); n++) await new Promise(r=>setTimeout(r,5));
    assert.equal(o.Running,null);
    assert.equal(o.Queue.length,0);
  }
  await idle();
  const question = o.Questions[0];
  assert.equal(question.Source.Depth,8);
  host.change({Action:'answer',OfficeID:o.ID,ID:question.ID,Answers:[{id:'next',choices:[],text:'Proceed.'}]});
  host.stop();
  host = makeOffices(dir, dir, runner);
  o = host.list[0];
  await idle();
  assert.equal(o.Questions[0].Delivery,'delivered');
  assert.equal(workTurns,4);
  assert.equal(o.Questions.length,2);
  assert.equal(o.Questions[1].State,'open');
  assert.match(o.Questions[1].items[0].question,/handoff limit/);
});

test('resumed office reviews use acknowledged deltas and retain the exact agent session after restart', async t => {
  const {Offices}=require('../dist/office');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'captain-delta-'));
  const calls=[];
  const runner=async (agent,cwd,prompt,worker,usage,signal,activity,files,session)=>{
    calls.push({session:session.id, snapshot:JSON.parse(prompt.slice(prompt.indexOf('\n{')+1))});
    session.record('owned-session','turn-'+calls.length);
    return '{"Reply":"Recorded."}';
  };
  let host=makeOffices(dir,dir,runner);
  t.after(()=>host.stop());
  async function send(text) {
    const o=host.list[0];
    host.change({Action:'message',Text:text,OfficeID:o.ID,Revision:o.Revision});
    for(let n=0;n<100 && (o.Running||o.Queue.length);n++) await new Promise(r=>setTimeout(r,5));
    assert.equal(o.Running,null);
    assert.equal(o.Queue.length,0);
  }
  await send('first-message');
  assert.equal(calls[0].session,undefined);
  assert.equal(calls[0].snapshot.agents.length,1);
  host.stop();
  host=makeOffices(dir,dir,runner);
  await send('second-message');
  assert.equal(calls[1].session,'owned-session');
  assert(!calls[1].snapshot.inbox.some(m=>m.Text==='first-message'));
  assert(calls[1].snapshot.inbox.some(m=>m.Text==='second-message'));
  assert.deepEqual(calls[1].snapshot.agents,[]);
  assert.deepEqual(calls[1].snapshot.board,[]);
  assert.equal(host.view()[0].Sessions,undefined);
});

test('restart applies a recorded result once, resumes unsent work, and asks about uncertain work', async t => {
  const {Offices}=require('../dist/office');
  for(const state of ['recorded','unsent','uncertain']) {
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'captain-recovery-'));
    let executions=0, reconciliations=0;
    const runner=async(a,cwd,prompt,worker)=>{
      if(prompt.startsWith('Reconcile an interrupted run')) {
        reconciliations++;
        const evidence=JSON.parse(prompt.slice(prompt.indexOf('\n{')+1)).history;
        assert.deepEqual(evidence.map(m=>m.Text),['Partial output from this run']);
        return '{"Escalate":true}';
      }
      if(worker) {executions++; return 'completed fixture';}
      return '{"Reply":"Reviewed."}';
    };
    let host=makeOffices(dir,dir,runner);
    let o=host.list[0];
    host.stop();
    const task={ID:'work',Title:'Simulate external action',Brief:'Single execution',Status:'In-Progress',Assignee:o.Lead};
    o.Tasks.push(task);
    if(state==='uncertain') {
      for(const [run,text] of [['older','Completed previous assignment'],['run','Partial output from this run']])
        o.Inbox.push({From:'Worker',To:'Orchestrator',TaskID:task.ID,RunID:run,Text:text,Time:new Date().toISOString()});
    }
    o.Running={Kind:'work',RunID:'run',AgentID:o.Lead,Brief:task.Brief,TaskID:task.ID,Depth:1};
    o.Flight={run:'run',board:'',sent:state!=='unsent',...(state==='recorded'?{reply:'completed fixture'}:{})};
    fs.writeFileSync(path.join(dir,'offices.json'),JSON.stringify([o]));
    for(let pass=0;pass<2;pass++){
      host=makeOffices(dir,dir,runner);
      o=host.list[0];
      for(let n=0;n<100 && (o.Running||o.Queue.length);n++) await new Promise(r=>setTimeout(r,5));
      host.stop();
      assert.equal(o.Running,null);
      assert.equal(o.Queue.length,0);
      assert.equal(o.Flight,undefined);
      assert.equal(executions,state==='unsent'?1:0);
      assert.equal(reconciliations,state==='uncertain'?1:0);
      assert.equal(o.Inbox.filter(m=>m.Text==='completed fixture').length,state==='uncertain'?0:1);
      assert.equal(o.Questions.filter(q=>q.State==='open').length,state==='uncertain'?1:0);
      if(state==='uncertain') assert.equal(o.Tasks[0].Status,'Needs-Input');
    }
  }
});

test('context maintenance migrates each office once and respects deletion after restart', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-compact-migrate-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let host = makeOffices(dir, dir);
  const other = path.join(dir, 'other');
  fs.mkdirSync(other);
  host.change({ Action: 'office', Name: 'Other', Root: other, Lead: { Name: 'Lead', Engine: 'Codex' } });
  host.stop();
  const file = path.join(dir, 'offices.json');
  const offices = JSON.parse(fs.readFileSync(file));
  const existingIds = offices[1].Automations.map(r => r.ID);
  delete offices[0].OfficeRulesSeeded;
  delete offices[0].ContextRuleSeeded;
  offices[0].Automations = [];
  fs.writeFileSync(file, JSON.stringify(offices));
  host = makeOffices(dir, dir);
  const office = host.list[0];
  const [rule] = office.Automations;
  assert.equal(rule.Enabled, true);
  assert.deepEqual([rule.SmallPercent, rule.LargePercent, rule.Minutes], [50, 30, 40]);
  assert.notEqual(rule.ID, existingIds[0]);
  assert.deepEqual(office.Automations.map(r => r.Enabled), [true,false,false,false]);
  host.change({ Action: 'deleteRule', OfficeID: office.ID, Revision: office.Revision, ID: rule.ID });
  host.stop();
  host = makeOffices(dir, dir);
  assert.deepEqual(host.list[0].Automations.map(r => r.When), ['heartbeat','pressure','switch']);
  assert.deepEqual(host.list[1].Automations.map(r => r.ID), existingIds);
  host.stop();
});

test('context maintenance compacts the measured session between turns and deduplicates timer runs', async (t) => {
  const { Offices } = require('../dist/office');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-compact-'));
  let reading = '299,999 / 1,000,000 tokens';
  const compactions = [];
  const host = new Offices(dir, dir, async (agent, cwd, prompt, worker, usage, signal, activity, files, session) => {
    session.record('thread-one');
    if (reading) usage(reading);
    return '{"Reply":"Ready"}';
  }, async (agent, cwd, key, id, focus, signal, meter) => {
    compactions.push([key, id]);
    meter(undefined);
    meter(25);
  });
  t.after(() => { host.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  host.change({ Action: 'office', Name: 'Test', Root: dir, Lead: { Name: 'Lead', Engine: 'Codex' } });
  const [office] = host.list;
  const [rule] = office.Automations;
  async function drain() {
    for (let i = 0; i < 100 && (office.Queue.length || office.Running); i++)
      await new Promise(resolve => setImmediate(resolve));
    assert.equal(office.Queue.length, 0);
    assert.equal(office.Running, null);
  }
  async function turn() {
    host.change({ Action: 'message', OfficeID: office.ID, Text: 'Status?' });
    await drain();
  }
  await turn();
  assert.deepEqual(compactions, []);
  reading = '300,000 / 1,000,000 tokens';
  await turn();
  assert.deepEqual(compactions, [[office.ID + '/' + office.Lead + '/office', 'thread-one']]);
  assert.equal(rule.History[0].Outcome, 'Compacted');
  assert.equal(office.DailyUsage.agents[office.Lead],25);
  host.tick(rule.Next);
  await drain();
  assert.equal(compactions.length, 1);
  reading = '';
  await turn();
  host.tick(rule.Next);
  host.tick(rule.Next);
  await drain();
  assert.equal(compactions.length, 2);
  assert.equal(rule.History.length, 2);
});

test('pressure reset waits for an idle measured session and carries the next instruction across restart', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-reset-'));
  const calls = [];
  const runner = async (agent,cwd,prompt,worker,usage,signal,activity,files,session) => {
    calls.push({ prompt, previous: session.id });
    session.record('thread-' + calls.length);
    usage('800,000 / 1,000,000 tokens');
    return '{"Reply":"Ready"}';
  };
  let host = makeOffices(dir, dir, runner);
  t.after(() => { host.stop(); fs.rmSync(dir, { recursive:true, force:true }); });
  let office = host.list[0];
  const edit = values => host.change({ OfficeID:office.ID, Revision:office.Revision, ...values });
  const compact = office.Automations.find(r => r.When === 'context');
  edit({Action:'saveRule',ID:compact.ID,Rule:{...compact,Enabled:false}});
  const reset = office.Automations.find(r => r.When === 'pressure');
  edit({Action:'saveRule',ID:reset.ID,Rule:{...reset,Enabled:true,Message:'Read the release checklist.'}});
  async function send() {
    edit({Action:'message',Text:'Report status'});
    for(let n=0;n<80 && (office.Running || office.Queue.length);n++) await new Promise(r=>setImmediate(r));
  }
  await send();
  const lane=office.Lead+'/office';
  const due=reset.Next;
  office.Sessions[lane].usage=undefined;
  host.tick(due);
  assert.ok(office.Sessions[lane]);
  office.Sessions[lane].usage='800,000 / 1,000,000 tokens';
  host.tick(reset.Next);
  assert.equal(office.Sessions[lane], undefined);
  assert.equal(reset.History[0].Outcome,'Cleared');
  host.stop();
  host=makeOffices(dir,dir,runner);
  office=host.list[0];
  await send();
  assert.equal(calls[1].previous,undefined);
  assert.match(calls[1].prompt,/Read the release checklist/);
  assert.equal(office.SessionNotes[lane],undefined);
});

test('heartbeat requests one review after the office quiet period with outstanding work', async t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'captain-heartbeat-'));
  let calls=0;
  const host=makeOffices(dir,dir,async()=>{calls++; return '{"Reply":"Reviewed"}';});
  t.after(()=>{host.stop();fs.rmSync(dir,{recursive:true,force:true});});
  const o=host.list[0];
  const rule=o.Automations.find(r=>r.When==='heartbeat');
  const edit=v=>host.change({OfficeID:o.ID,Revision:o.Revision,...v});
  edit({Action:'saveRule',ID:rule.ID,Rule:{...rule,Enabled:true}});
  host.tick(rule.Next);
  assert.match(rule.History[0].Detail,/outstanding/);
  edit({Action:'task',Task:{Title:'QA',Status:'To-Do'}});
  for(let i=0;i<80 && (o.Running || o.Queue.length);i++) await new Promise(r=>setImmediate(r));
  const before=calls;
  host.tick(rule.Next);
  assert.match(rule.History[0].Detail,/quiet/);
  host.tick(rule.Next+600000);
  assert.equal(o.Queue.length,1);
  for(let i=0;i<80 && (o.Running || o.Queue.length);i++) await new Promise(r=>setImmediate(r));
  assert.equal(calls,before+1);
  assert.equal(rule.History[0].Outcome,'Reviewed');
});

test('worker task switch uses the saved report and opens a fresh session only after the age gate', async t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'captain-switch-'));
  let o, assignments=0;
  const sessions=[];
  const runner=async (agent,cwd,prompt,worker,usage,signal,activity,files,session)=>{
    if(worker) {
      sessions.push(session.id);
      session.record(session.id || 'worker-'+sessions.length);
      return JSON.stringify({Report:'Verified task '+assignments+' with its acceptance checks.'});
    }
    session.record('lead-session');
    const snapshot=JSON.parse(prompt.slice(prompt.indexOf('\n{')+1));
    if(snapshot.trigger.MessageID) {
      assignments++;
      return JSON.stringify({Task:{Title:'Task '+assignments, Brief:'Run checks',Assignee:o.Agents[1].ID},Dispatch:true});
    }
    return '{"Reply":"Report reviewed."}';
  };
  const host=makeOffices(dir,dir,runner);
  t.after(()=>{host.stop();fs.rmSync(dir,{recursive:true,force:true});});
  o=host.list[0];
  const edit=v=>host.change({OfficeID:o.ID,Revision:o.Revision,...v});
  edit({Action:'agent',Agent:{Name:'Worker',Engine:'Codex'}});
  const rule=o.Automations.find(r=>r.When==='switch');
  edit({Action:'saveRule',ID:rule.ID,Rule:{...rule,Enabled:true}});
  async function assign() {
    edit({Action:'message',Text:'Assign new work'});
    for(let i=0;i<100 && (o.Queue.length || o.Running);i++) await new Promise(r=>setImmediate(r));
  }
  await assign();
  await assign();
  assert.deepEqual(sessions,[undefined,'worker-1']);
  o.Sessions[o.Agents[1].ID+'/work'].started=Date.now()-61*60000;
  await assign();
  assert.deepEqual(sessions,[undefined,'worker-1',undefined]);
  assert.equal(rule.History[0].Outcome,'Cleared');
  assert.ok(o.Inbox.some(m=>m.Text.includes('Task handoff: Verified task 2')));
});

test('worker outputs reach the operator and resolve only inside the recorded workspace', async t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'captain-outputs-'));
  const root=path.join(dir,'repo');fs.mkdirSync(root);
  fs.writeFileSync(path.join(dir,'private.md'),'private');
  const host=await startHost({dir,root,port:0}, async (agent,cwd,prompt,worker)=>{
    if(worker){
      fs.writeFileSync(path.join(cwd,'review.md'),'# Release review');
      return JSON.stringify({Report:'See `review.md`',Outputs:['review.md','../private.md']});
    }
    const snap=JSON.parse(prompt.slice(prompt.indexOf('\n{')+1));
    return snap.board.length ? '{"Reply":"The review is ready."}' : JSON.stringify({
      Task:{Title:'Write review',Brief:'Create review.md',Assignee:agent.ID},Dispatch:true});
  });
  t.after(()=>{host.close();fs.rmSync(dir,{recursive:true,force:true});});
  const url=new URL(host.url);
  const headers={Authorization:'Bearer '+url.hash.slice(9),'Content-Type':'application/json'};
  let o=await createOfficeViaApi(url.origin,headers,root);
  await fetch(url.origin+'/api/change',{method:'POST',headers,body:JSON.stringify({Action:'message',OfficeID:o.ID,Text:'Create a report'})});
  for(let i=0;i<100;i++){
    [o]=await (await fetch(url.origin+'/api/state',{headers})).json();
    if(!o.Running&&!o.Queue.length)break;
    await new Promise(r=>setTimeout(r,5));
  }
  const handoff=o.Inbox.find(m=>m.Text==='The review is ready.');
  const report=o.Inbox.find(m=>m.Text==='See `review.md`');
  assert.deepEqual(handoff.Outputs,report.Outputs);
  assert.equal(handoff.Outputs.length,1);
  const endpoint=url.origin+'/api/output/'+o.ID+'/';
  assert.equal((await fetch(endpoint+handoff.Outputs[0].id)).status,401);
  assert.equal(await (await fetch(endpoint+handoff.Outputs[0].id,{headers})).text(),'# Release review');
  const ref=endpoint+'reference?message='+o.Inbox.indexOf(report)+'&path=';
  assert.equal(await (await fetch(ref+'review.md',{headers})).text(),'# Release review');
  assert.equal((await fetch(ref+'private.md',{headers})).status,404);
  const failed=o.Inbox.findIndex(m=>m.Text.includes('Reported output unavailable'));
  assert.equal((await fetch(endpoint+'reference?message='+failed+'&path=../private.md',{headers})).status,404);
  fs.unlinkSync(path.join(root,'review.md'));
  assert.equal((await fetch(endpoint+handoff.Outputs[0].id,{headers})).status,404);
});

test('desktop discovery runs NVM clients with their own Node runtime', { skip: process.platform === 'win32' }, async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-nvm-'));
  const original = { ...process.env };
  const nvm = path.join(home, 'custom nvm');
  Object.assign(process.env, { HOME: home, NVM_DIR: nvm, PATH: home });
  t.after(() => {
    delete process.env.NVM_DIR;
    Object.assign(process.env, original);
    fs.rmSync(home, { recursive: true, force: true });
  });
  for (const version of ['v22.9.0', 'v22.10.0', 'v24.0.0']) {
    const bin = path.join(nvm, 'versions/node', version, 'bin');
    fs.mkdirSync(bin, { recursive: true });
    fs.symlinkSync(process.execPath, path.join(bin, 'node'));
    fs.writeFileSync(path.join(bin, 'codex'), `#!/usr/bin/env node
console.log(JSON.stringify({id:2,result:{data:[{model:'${version}',displayName:'Test'}]}}));
`, { mode: 0o755 });
  }
  fs.mkdirSync(path.join(nvm, 'alias'));
  fs.writeFileSync(path.join(nvm, 'alias/default'), '22\n');
  const host = await startHost({ dir: path.join(home, 'host'), root: home, port: 0 });
  t.after(() => host.close());
  const [origin, token] = host.url.split('/#desktop=');
  const response = await fetch(origin + '/api/engines', { headers: { Authorization: 'Bearer ' + token } });
  assert.deepEqual(await response.json(), [{ engine: 'Codex', models: [{ id: 'v22.10.0', label: 'Test' }] }]);
  assert.equal(process.env.PATH, home);
  fs.writeFileSync(path.join(home, 'codex'), '#!/bin/sh\n', { mode: 0o755 });
  assert.equal(require('../dist/catalog').launcher('Codex').executable, path.join(home, 'codex'));
});
test('paired devices survive a host restart until the desktop unpairs them', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-devices-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const call = (h, route, token, data) => fetch(new URL(h.url).origin + '/api/' + route, {
    method: data ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: data ? JSON.stringify(data) : undefined });
  let h = await startHost({ dir, root: dir, port: 0 });
  let admin = new URL(h.url).hash.slice('#desktop='.length);
  const { code } = await (await call(h, 'pair', admin, {})).json();
  const { token } = await (await call(h, 'redeem', '', { code })).json();
  assert.equal((await call(h, 'state', token)).status, 200);
  const saved = fs.readFileSync(path.join(dir, 'devices.json'), 'utf8');
  assert.equal(JSON.parse(saved).length, 1);
  assert.ok(!saved.includes(token));
  h.close();
  h = await startHost({ dir, root: dir, port: 0 });
  t.after(() => h.close());
  assert.equal((await call(h, 'state', token)).status, 200);
  assert.equal((await call(h, 'state', admin)).status, 401);
  admin = new URL(h.url).hash.slice('#desktop='.length);
  assert.equal((await (await call(h, 'pair', admin, {})).json()).devices, 1);
  assert.equal((await call(h, 'unpair', token, {})).status, 404);
  assert.deepEqual(await (await call(h, 'unpair', admin, {})).json(), { devices: 0 });
  assert.equal((await call(h, 'state', token)).status, 401);
  assert.equal(fs.readFileSync(path.join(dir, 'devices.json'), 'utf8'), '[]');
});
test('the office lock is released on close and on process exit without leaving exit listeners', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-lock-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const lock = path.join(dir, 'host.lock'), options = { dir, root: dir, port: 0 };
  const listeners = process.listenerCount('exit');
  for (let cycle = 0; cycle < 4; cycle++) {
    const h = await startHost(options);
    const locked = fs.readFileSync(lock, 'utf8');
    h.close();
    assert.equal(locked, String(process.pid));
    assert.equal(process.listenerCount('exit'), listeners);
    assert.equal(fs.existsSync(lock), false);
  }
  const script = `require(${JSON.stringify(require.resolve('../dist/host'))}).startHost(${JSON.stringify(options)})
    .then(() => { console.log(require('node:fs').readFileSync(${JSON.stringify(lock)}, 'utf8') === String(process.pid)); process.exit(0); })`;
  const child = require('node:child_process').spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', timeout: 30000 });
  assert.equal(child.stdout.trim(), 'true', child.stderr);
  assert.equal(fs.existsSync(lock), false);
  (await startHost(options)).close();
});

test('a change still waiting when its host closes cannot overwrite the next host', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-late-save-'));
  const catalog = require('../dist/catalog'), discoverEngines = catalog.discoverEngines;
  t.after(() => { catalog.discoverEngines = discoverEngines; fs.rmSync(dir, { recursive: true, force: true }); });
  let finishDiscovery;
  const waiting = new Promise((started) => {
    catalog.discoverEngines = () => { started(); return new Promise((resolve) => { finishDiscovery = resolve; }); };
  });
  const connect = (h) => {
    const url = new URL(h.url);
    return [url.origin, { Authorization: 'Bearer ' + url.hash.slice('#desktop='.length), 'Content-Type': 'application/json' }];
  };
  const first = await startHost({ dir, root: dir, port: 0 });
  const [origin, headers] = connect(first);
  const late = fetch(origin + '/api/change', { method: 'POST', headers,
    body: JSON.stringify({ Action: 'office', Name: 'Late office', Root: dir, Lead: { Name: 'Lead', Engine: 'Codex' } }) });
  await Promise.all([waiting, assert.rejects(late), waiting.then(() => first.close())]);

  const second = await startHost({ dir, root: dir, port: 0 });
  t.after(() => second.close());
  await createOfficeViaApi(...connect(second), dir);
  finishDiscovery([{ engine: 'Codex', models: [] }]);
  await new Promise((resolve) => setTimeout(resolve, 50));
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'offices.json'), 'utf8'));
  assert.deepEqual(saved.map((o) => o.Name), ['Test office']);
});

test('an office webhook announces questions, completions and failures once and hides its address', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-webhook-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const posts = [];
  const sink = require('node:http').createServer((req, res) => {
    let raw = '';
    req.on('data', c => raw += c).on('end', () => { posts.push(JSON.parse(raw).text); res.end('ok'); });
  });
  await new Promise(ok => sink.listen(0, '127.0.0.1', ok));
  t.after(() => sink.close());
  const address = 'http://127.0.0.1:' + sink.address().port + '/hooks/secret-path';
  const until = async match => {
    for (let i = 0; i < 100 && !posts.some(p => match.test(p)); i++) await new Promise(ok => setTimeout(ok, 20));
    assert.ok(posts.some(p => match.test(p)), 'expected ' + match + ' in ' + JSON.stringify(posts));
  };
  let fail = false;
  const runner = async () => { if (fail) throw Error('engine crashed'); return '{"Reply":"Reviewed"}'; };
  let host = makeOffices(dir, dir, runner);
  const o = () => host.list[0];
  const change = c => host.change({ OfficeID: o().ID, Revision: o().Revision, ...c });
  await assert.rejects(async () => change({ Action: 'webhook', Url: 'http://example.com/hook' }), /HTTPS/);
  await change({ Action: 'webhook', Url: address });
  await until(/^\[Test office\] Notifications connected\.$/);
  const shown = host.view()[0];
  assert.equal(shown.WebhookHost, '127.0.0.1:' + sink.address().port);
  assert.ok(!JSON.stringify(shown).includes('secret-path'));
  await change({ Action: 'task', Task: { Title: 'Ship the report', Brief: 'Finish it', Status: 'Done', Assignee: '' } });
  await until(/Done: Ship the report/);
  o().Questions.push({ ID: 'q-hook', OfficeID: o().ID, AgentID: o().Lead, TaskID: '', RunID: '', State: 'open',
    Created: new Date().toISOString(), Source: { Kind: 'review', AgentID: o().Lead, TaskID: '', Brief: '', Depth: 0 },
    kind: 'decision', requiresHuman: true, blocking: false, checkpoint: '', requestId: '',
    items: [{ id: 'q1', question: 'Merge the release branch?', multiSelect: false, options: [] }] });
  fail = true;
  await change({ Action: 'message', Text: 'Continue' });
  await until(/Needs you: Merge the release branch\?/);
  await until(/Failed: Orchestrator: engine crashed/);
  for (let i = 0; i < 50 && (o().Running || o().Queue.length); i++) await new Promise(ok => setTimeout(ok, 20));
  assert.match(host.view()[0].WebhookStatus, /^Delivered /);
  host.stop();
  const before = posts.length;
  host = makeOffices(dir, dir, async () => '{"Reply":"Reviewed"}');
  t.after(() => host.stop());
  await change({ Action: 'renameOffice', Name: 'Renamed office' });
  await new Promise(ok => setTimeout(ok, 150));
  assert.deepEqual(posts.slice(before).filter(p => /Needs you|Done:/.test(p)), []);
  await change({ Action: 'webhook', Url: '' });
  assert.equal(host.view()[0].WebhookHost, undefined);
});
test('history moves to an append-only log, survives an interrupted save and compacts on load', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-history-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'offices.json');
  const runner = async () => '{"Reply":"Reviewed"}';
  const idle = async h => { for (let i = 0; i < 100 && (h.list[0].Running || h.list[0].Queue.length); i++) await new Promise(ok => setTimeout(ok, 10)); };
  // An office file from an earlier host keeps its conversation inline.
  let host = makeOffices(dir, dir, runner);
  host.stop();
  const legacy = JSON.parse(fs.readFileSync(file, 'utf8'));
  legacy[0].Inbox = savedInbox(dir);
  delete legacy[0].InboxBytes;
  fs.rmSync(path.join(dir, 'history'), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(legacy));
  host = makeOffices(dir, dir, runner);
  assert.deepEqual(JSON.parse(fs.readFileSync(file + '.pre-history', 'utf8')), legacy);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8'))[0].Inbox, undefined);
  assert.deepEqual(savedInbox(dir), legacy[0].Inbox);
  const o = () => host.list[0];
  for (const text of ['First', 'Second']) {
    host.change({ Action: 'message', OfficeID: o().ID, Revision: o().Revision, Text: text });
    await idle(host);
  }
  const log = path.join(dir, 'history', fs.readdirSync(path.join(dir, 'history'))[0]);
  const lines = () => fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).length;
  const before = lines(), expected = JSON.parse(JSON.stringify(o().Inbox));
  // Each save appends only what changed, and offices.json stays free of messages.
  host.change({ Action: 'renameOffice', OfficeID: o().ID, Revision: o().Revision, Name: 'Renamed' });
  assert.equal(lines(), before + 1);
  assert.ok(!fs.readFileSync(file, 'utf8').includes('"Text":"First"'));
  expected.push(JSON.parse(JSON.stringify(o().Inbox.at(-1))));
  host.stop();
  // A save that appended history but never wrote offices.json is discarded on load.
  fs.appendFileSync(log, expected.length + '\t' + JSON.stringify({ ...expected[0], Text: 'Never committed' }) + '\n{"torn');
  host = makeOffices(dir, dir, runner);
  assert.deepEqual(JSON.parse(JSON.stringify(o().Inbox)), expected);
  assert.equal(lines(), before + 1);
  host.stop();
  // Superseded lines are dropped once they outnumber the messages they replaced.
  const state = JSON.parse(fs.readFileSync(file, 'utf8'));
  const repeat = Array.from({ length: expected.length + 101 }, (_, i) => '0\t' + JSON.stringify({ ...expected[0], Text: 'Edit ' + i }) + '\n').join('');
  fs.appendFileSync(log, repeat);
  state[0].InboxBytes = fs.statSync(log).size;
  fs.writeFileSync(file, JSON.stringify(state));
  host = makeOffices(dir, dir, runner);
  t.after(() => host.stop());
  assert.equal(o().Inbox[0].Text, 'Edit ' + (expected.length + 100));
  assert.equal(lines(), expected.length);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8'))[0].InboxBytes, fs.statSync(log).size);
  host.stop();
  // After a plain restart, a client holding the new cursor is sent nothing again.
  host = makeOffices(dir, dir, runner);
  host.change({ Action: 'task', OfficeID: o().ID, Revision: o().Revision, Task: { Title: 'Kept', Brief: 'b', Status: 'To-Do', Assignee: '' } });
  await idle(host);
  host.stop();
  host = makeOffices(dir, dir, runner);
  const quiet = host.delta(host.delta('').Cursor).Offices[0];
  assert.deepEqual([quiet.InboxChanges, quiet.TaskChanges, quiet.QuestionChanges, quiet.TaskOrder.length], [[], [], [], 1]);
});
test('state polling sends each message once and the client rebuilds the conversation', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-delta-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const h = await startHost({ dir, root: dir, port: 0 }, async () => '{"Reply":"Reviewed"}');
  t.after(() => h.close());
  const url = new URL(h.url), headers = { Authorization: 'Bearer ' + url.hash.slice(9), 'Content-Type': 'application/json' };
  // Run the client's own merge code against the live host.
  const context = { URLSearchParams, location: { hash: '', search: '' }, document: { querySelector: () => ({}), addEventListener() {} },
    localStorage: { getItem: () => null }, fetch: () => new Promise(() => {}), Event, setInterval: () => {} };
  require('node:vm').runInNewContext(fs.readFileSync(path.join(__dirname, '../web/app.js'), 'utf8') +
    ';this.mergeState = mergeState; this.cursor = () => stateCursor;', context);
  let size = 0;
  const poll = async (change) => {
    const res = await fetch(url.origin + (change ? '/api/change' : '/api/state') + '?since=' + encodeURIComponent(context.cursor()),
      { method: change ? 'POST' : 'GET', headers, body: change ? JSON.stringify(change) : undefined });
    assert.equal(res.status, 200);
    const text = await res.text();
    size = text.length;
    return context.mergeState(JSON.parse(text));
  };
  const full = async () => (await (await fetch(url.origin + '/api/state', { headers })).json())[0];
  let [o] = await poll({ Action: 'office', Name: 'Test office', Root: dir,
    Lead: { Name: 'Orchestrator', Engine: 'Custom', Command: process.execPath } });
  const settle = async () => {
    for (let i = 0; i < 100; i++) {
      [o] = await poll();
      if (!o.Running && !o.Queue.length) return;
      await new Promise(ok => setTimeout(ok, 10));
    }
  };
  for (let i = 0; i < 30; i++) {
    [o] = await poll({ Action: 'message', OfficeID: o.ID, Revision: o.Revision, Text: 'Message ' + i + ' ' + 'x'.repeat(400) });
    await settle();
  }
  assert.ok(o.Inbox.length > 60);
  assert.equal(JSON.stringify(o.Inbox), JSON.stringify((await full()).Inbox));
  // With nothing new, a poll carries no messages however long the conversation is.
  await poll();
  const quiet = size;
  assert.ok(quiet < JSON.stringify(o.Inbox).length / 4, 'idle poll was ' + quiet + ' of ' + JSON.stringify(o.Inbox).length + ' bytes');
  for (let i = 0; i < 30; i++) {
    [o] = await poll({ Action: 'message', OfficeID: o.ID, Revision: o.Revision, Text: 'Later ' + i + ' ' + 'x'.repeat(400) });
    await settle();
  }
  await poll();
  assert.ok(size < quiet + 200, 'idle poll grew from ' + quiet + ' to ' + size);
  assert.equal(JSON.stringify(o.Inbox), JSON.stringify((await full()).Inbox));
  // Tasks travel once too: an edit sends that task alone and a quiet poll sends none.
  for (const title of ['Alpha', 'Beta']) {
    [o] = await poll({ Action: 'task', OfficeID: o.ID, Revision: o.Revision,
      Task: { Title: title, Brief: 'y'.repeat(3000), Status: 'To-Do', Assignee: '' } });
    await settle();
  }
  [o] = await poll();
  assert.ok(size < 6000, 'idle poll with two long tasks was ' + size + ' bytes');
  [o] = await poll({ Action: 'task', OfficeID: o.ID, Revision: o.Revision, Task: { ...o.Tasks[0], Title: 'Alpha edited' } });
  await settle();
  assert.deepEqual(o.Tasks.map(t => t.Title), ['Alpha edited', 'Beta']);
  assert.equal(JSON.stringify(o.Tasks), JSON.stringify((await full()).Tasks));
  assert.equal(JSON.stringify(o.Questions), JSON.stringify((await full()).Questions));
  // A cursor from another host run, or none, receives the whole conversation.
  const other = await (await fetch(url.origin + '/api/state?since=elsewhere:5', { headers })).json();
  assert.equal(other.Offices[0].Inbox.length, o.Inbox.length);
  // An answer that arrives after a newer one leaves the newer messages in place.
  const held = context.cursor();
  context.mergeState({ Cursor: held.split(':')[0] + ':1', Offices: [{ ID: o.ID, InboxLength: 1, InboxChanges: [],
    QuestionOrder: [], QuestionChanges: [], TaskOrder: [], TaskChanges: [] }] });
  assert.equal(context.cursor(), held);
  assert.equal((await poll())[0].Inbox.length, o.Inbox.length);
});
test('a failing verify command keeps the orchestrator from marking a task Done until it passes', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-verify-'));
  let dispatch = true, host;
  const seen = [];
  host = makeOffices(dir, dir, async (agent, cwd, prompt, worker) => {
    if (worker) return 'Work completed.';
    seen.push(prompt);
    const o = host.list[0], task = { ID: o.Tasks[0]?.ID, Title: 'Run tests', Brief: 'Make them pass', Assignee: o.Agents[1].ID };
    if (!dispatch) return JSON.stringify({ Reply: 'All finished.', Task: { ...task, Status: 'Done' } });
    dispatch = false;
    return JSON.stringify({ Task: task, Dispatch: true });
  });
  t.after(() => { host.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const o = host.list[0];
  const edit = v => host.change({ OfficeID: o.ID, Revision: o.Revision, ...v });
  const idle = async () => { for (let i = 0; i < 300 && (o.Running || o.Queue.length); i++) await new Promise(ok => setTimeout(ok, 10)); };
  const base = require('../dist/guardrails').defaultGuardrails;
  assert.throws(() => edit({ Action: 'guardrails', Guardrails: { ...base, verifyArgs: ['test'] } }), /command before its arguments/);
  assert.throws(() => edit({ Action: 'guardrails', Guardrails: { ...base, tokenPrice: -1 } }), /token price/);
  edit({ Action: 'guardrails', Guardrails: { ...base, tokenPrice: 12.5, verifyCommand: process.execPath,
    verifyArgs: ['-e', "console.log('checked in ' + require('path').basename(process.cwd())); process.exit(require('fs').existsSync('pass') ? 0 : 3)"] } });
  assert.equal(o.Guardrails.tokenPrice, 12.5);
  edit({ Action: 'agent', Agent: { Name: 'Worker', Engine: 'Codex' } });
  edit({ Action: 'message', Text: 'Run the tests' });
  await idle();
  const task = () => o.Tasks[0];
  assert.equal(task().Verification.ok, false);
  assert.match(task().Verification.summary, /^Exit code 3\.\nchecked in captain-verify-/);
  assert.notEqual(task().Status, 'Done');
  const failed = o.Inbox.find(m => m.From === 'Host' && m.Text.startsWith('Verification failed after Worker'));
  assert.match(failed.Text, /will not accept Done/);
  // The orchestrator was told why, asked once to correct itself, then the operator was told.
  assert.ok(seen.some(p => p.includes('cannot be Done')));
  assert.match(o.Inbox.at(-1).Text, /Invalid orchestrator decision.*verification command failed/);
  assert.ok(o.Inbox.at(-1).RetryJob);
  // Once the command passes after a new work turn, the same decision is accepted.
  fs.writeFileSync(path.join(dir, 'pass'), '');
  dispatch = true;
  edit({ Action: 'message', Text: 'Try again' });
  await idle();
  assert.equal(task().Verification.ok, true);
  assert.equal(task().Status, 'Done');
  assert.ok(o.Inbox.some(m => m.From === 'Host' && m.Text.startsWith('Verification passed after Worker')));
  // The operator keeps the final say: a failed check does not stop a manual Done.
  edit({ Action: 'task', Task: { Title: 'Manual', Brief: '', Status: 'To-Do', Assignee: '' } });
  await idle();
  o.Tasks[1].Verification = { ok: false, at: new Date().toISOString(), summary: 'Exit code 1.' };
  edit({ Action: 'task', Task: { ...o.Tasks[1], Status: 'Done' } });
  assert.equal(o.Tasks[1].Status, 'Done');
});
test('an interrupted turn resumes on one click, or automatically when the office allows it', async t => {
  const base = require('../dist/guardrails').defaultGuardrails;
  for (const mode of ['ask', 'resume', 'exhausted']) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-resume-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const briefs = [];
    let reviews = 0;
    const runner = async (a, cwd, prompt, worker) => {
      if (worker) { briefs.push(prompt); return 'completed fixture'; }
      reviews++;
      return '{"Reply":"Reviewed."}';
    };
    let host = makeOffices(dir, dir, runner), o = host.list[0];
    host.change({ Action: 'agent', OfficeID: o.ID, Revision: o.Revision, Agent: { Name: 'Worker', Engine: 'Codex' } });
    if (mode !== 'ask')
      host.change({ Action: 'guardrails', OfficeID: o.ID, Revision: o.Revision, Guardrails: { ...base, interrupted: 'resume' } });
    host.stop();
    const worker = o.Agents[1].ID;
    o.Tasks.push({ ID: 'work', Title: 'Fix the form', Brief: 'Single execution', Status: 'In-Progress', Assignee: worker });
    o.Running = { Kind: 'work', RunID: 'run', AgentID: worker, Brief: 'Fix the form\nSingle execution', TaskID: 'work', Depth: 1,
      ...(mode === 'exhausted' && { Resumed: 2 }) };
    o.Flight = { run: 'run', board: '', sent: true };
    fs.writeFileSync(path.join(dir, 'offices.json'), JSON.stringify([o]));
    host = makeOffices(dir, dir, runner);
    o = host.list[0];
    const idle = async () => { for (let n = 0; n < 200 && (o.Running || o.Queue.length); n++) await new Promise(r => setTimeout(r, 5)); };
    await idle();
    const open = () => o.Questions.filter(q => q.State === 'open');
    if (mode === 'resume') {
      // No question: the worker went straight back to the same assignment.
      assert.equal(open().length, 0);
      assert.equal(briefs.length, 1);
      assert.match(briefs[0], /interrupted when the office host stopped[\s\S]*Fix the form/);
      assert.ok(o.Inbox.some(m => m.From === 'Host' && /Worker was interrupted .*Resuming automatically/.test(m.Text)));
      assert.equal(o.Inbox.filter(m => m.Text === 'completed fixture').length, 1);
    } else {
      // One short question with a Resume choice, and nothing has run yet.
      assert.equal(briefs.length, 0);
      const [q] = open();
      assert.match(q.items[0].question, /^Worker was interrupted while working on “Fix the form” .* Resume it\?$/);
      assert.deepEqual(q.items[0].options.map(v => v.id), ['resume', 'stop']);
      assert.equal(o.Tasks[0].Status, 'Needs-Input');
      const before = reviews;
      host.change({ Action: 'answer', OfficeID: o.ID, Revision: o.Revision, ID: q.ID,
        Answers: [{ id: 'recovery', choices: ['resume'], text: '' }] });
      assert.equal(o.Tasks[0].Status, 'In-Progress');
      assert.equal(o.Queue[0]?.Kind ?? o.Running?.Kind, 'work');
      await idle();
      assert.equal(briefs.length, 1);
      assert.equal(q.Delivery, 'delivered');
      // Only the review of the worker's report followed; the answer itself needed no orchestrator turn.
      assert.equal(reviews, before + 1);
    }
    host.stop();
  }
});
test('a tool call keeps its command for the conversation and out of orchestrator prompts', async t => {
  const { toolUse } = require('../dist/sessions');
  assert.deepEqual(toolUse('Bash', { command: 'npm test', description: 'Run tests' }), { name: 'Bash', detail: 'npm test' });
  assert.deepEqual(toolUse('Read', { file_path: 'src/a.ts' }), { name: 'Read', detail: 'src/a.ts' });
  assert.deepEqual(toolUse('TodoWrite', {}), { name: 'TodoWrite', detail: '' });
  assert.equal(toolUse('Custom', { rows: [1] }).detail, '{\n  "rows": [\n    1\n  ]\n}');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-tool-'));
  const prompts = [];
  let workerID;
  const host = makeOffices(dir, dir, async (agent, cwd, prompt, worker, usage, signal, activity) => {
    if (worker) {
      activity('Using Bash.', toolUse('Bash', { command: 'git status --short' }));
      return 'Checked.';
    }
    prompts.push(prompt);
    return prompts.length === 1
      ? JSON.stringify({ Reply: 'Assigning.', Task: { Title: 'Check', Brief: 'Check the tree', Assignee: workerID }, Dispatch: true })
      : '{"Reply":"Reviewed."}';
  });
  t.after(() => { host.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const o = host.list[0];
  host.change({ Action: 'agent', OfficeID: o.ID, Revision: o.Revision, Agent: { Name: 'Worker', Engine: 'Codex' } });
  workerID = o.Agents[1].ID;
  host.change({ Action: 'message', OfficeID: o.ID, Text: 'Check the tree' });
  for (let n = 0; n < 200 && (o.Running || o.Queue.length); n++) await new Promise(r => setTimeout(r, 5));
  const row = o.Inbox.find(m => m.Tool);
  assert.deepEqual([row.From, row.Text, row.Tool], ['Worker', 'Using Bash.', { name: 'Bash', detail: 'git status --short' }]);
  assert.ok(prompts.length >= 2);
  assert.ok(prompts.every(p => !p.includes('git status --short')));
  assert.ok(prompts.at(-1).includes('Using Bash.'));
  // The command is stored with the history and returns after a restart.
  host.stop();
  const again = makeOffices(dir, dir, async () => '{"Reply":"Ready"}');
  t.after(() => again.stop());
  assert.deepEqual(again.list[0].Inbox.find(m => m.Tool).Tool, row.Tool);
});
test('a finished tool call joins its output to the step that announced it', async t => {
  const { toolUse, toolResult } = require('../dist/sessions');
  assert.deepEqual(toolResult('a', [{ type: 'text', text: 'one' }, { type: 'text', text: 'two' }], true),
    { name: '', detail: '', id: 'a', output: 'one\ntwo', failed: true });
  assert.equal(toolResult('a', 'x'.repeat(5000), false).output.length, 4002);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-steps-'));
  const prompts = [];
  let workerID, during;
  const host = makeOffices(dir, dir, async (agent, cwd, prompt, worker, usage, signal, activity) => {
    if (worker) {
      activity('Thinking.', toolUse('Thinking', 'Compare the two validators first.'));
      activity('Running npm test', toolUse('Shell', 'npm test', 'call-1'));
      during = { ...host.list[0].Running, steps: host.list[0].Inbox.length };
      activity('', toolResult('call-1', '2 passing\n1 failing', true, 4200));
      activity('', toolResult('unknown', 'ignored', false));
      return 'One test fails.';
    }
    prompts.push(prompt);
    return prompts.length === 1
      ? JSON.stringify({ Reply: 'Assigning.', Task: { Title: 'Check', Brief: 'Run the tests', Assignee: workerID }, Dispatch: true })
      : '{"Reply":"Reviewed."}';
  });
  t.after(() => { host.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const o = host.list[0];
  host.change({ Action: 'agent', OfficeID: o.ID, Revision: o.Revision, Agent: { Name: 'Worker', Engine: 'Codex' } });
  workerID = o.Agents[1].ID;
  host.change({ Action: 'message', OfficeID: o.ID, Text: 'Run the tests' });
  for (let n = 0; n < 200 && (o.Running || o.Queue.length); n++) await new Promise(r => setTimeout(r, 5));
  const steps = o.Inbox.filter(m => m.Tool);
  // The result added no row of its own.
  assert.deepEqual(steps.map(m => [m.Text, m.Tool.name]), [['Thinking.', 'Thinking'], ['Running npm test', 'Shell']]);
  assert.deepEqual(steps[1].Tool, { name: 'Shell', id: 'call-1', detail: 'npm test', output: '2 passing\n1 failing', failed: true, ms: 4200 });
  assert.ok(!Number.isNaN(Date.parse(during.Started)));
  assert.equal(during.RunID, steps[1].RunID);
  assert.ok(prompts.every(p => !p.includes('1 failing') && !p.includes('Compare the two validators')));
});

test('Antigravity turns are read-only for the orchestrator and follow the worker approval mode', () => {
  const { antigravityArgs } = require('../dist/antigravity');
  const settings = { Model: '', Effort: 'medium' };
  const denied = args => JSON.parse(args.find(a => a.startsWith('--settings='))?.slice(11) || 'null')?.permissions.deny;
  const orchestrator = antigravityArgs(settings, false);
  assert.ok(denied(orchestrator).includes('write_file(*)') && denied(orchestrator).includes('command(*)'));
  assert.ok(!orchestrator.includes('--mode=accept-edits'));
  assert.ok(orchestrator.includes('--effort=medium'));
  const worker = antigravityArgs(settings, true);
  assert.ok(worker.includes('--mode=accept-edits'));
  assert.equal(denied(worker), undefined);
  assert.ok(denied(antigravityArgs(settings, true, 'block')).includes('write_file(*)'));
  assert.throws(() => antigravityArgs(settings, true, 'ask'), /Needs You/);
  // A chosen model names its effort or takes none, so a second setting is left out.
  for (const Model of ['gemini-4-carbon-low', 'gemini-pro-orchestrator-neon']) {
    const chosen = antigravityArgs({ Model, Effort: 'medium' }, false);
    assert.ok(chosen.includes('--model=' + Model));
    assert.ok(!chosen.some(a => a.startsWith('--effort')));
  }
});

test('an Antigravity turn sends the prompt on stdin, resumes its conversation and records its steps', async (t) => {
  const { antigravityTurn } = require('../dist/antigravity');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-agy-'));
  t.after(() => fs.rmSync(dir, {recursive:true,force:true}));
  const mock = path.join(dir, 'agy-mock.js');
  fs.writeFileSync(mock, `
const args = process.argv.slice(2);
const resumed = args.find(a => a.startsWith('--conversation='))?.slice(15);
let input = '';
process.stdin.on('data', d => input += d);
process.stdin.on('end', () => {
  const prompt = JSON.parse(input).message.content;
  const send = value => console.log(JSON.stringify(value));
  const fail = error => { send({event:'result',result:{status:'ERROR',response:'',error}}); process.exitCode = 1; };
  if (resumed === 'gone') return fail('conversation "gone" not found');
  send({event:'init',conversation_id:resumed || 'talk-1'});
  if (prompt.includes('REFUSED'))
    return send({event:'result',result:{status:'SUCCESS',response:'',denied_actions:[{action:'command',display_name:'Bash'}]}});
  const step = (step_update) => send({event:'step_update',step_update});
  step({step_index:1,state:'ACTIVE',step_type:'tool',tool_name:'run_command',
    tool_info:{parameters:{CommandLine:'git status'}}});
  step({step_index:1,state:'DONE',step_type:'tool',tool_name:'run_command',duration_seconds:1.5,
    tool_info:{parameters:{CommandLine:'git status'},output:'clean'}});
  step({step_index:2,state:'ACTIVE',step_type:'agent_response',text_delta:'Long prompt '});
  step({step_index:2,state:'DONE',step_type:'agent_response',text_delta:'received.',
    usage:{total_tokens:1200,cache_read_tokens:300}});
  send({event:'result',result:{status:'SUCCESS',response:'Read ' + prompt.length + ' characters.\\n',
    usage:{total_tokens:5000,cache_read_tokens:1000}}});
});
`);
  const seen = { records: [], unavailable: 0, metered: [], usage: [], activity: [] };
  const turn = (prompt, id) => antigravityTurn('Ada', process.execPath, [mock], dir, prompt, true, {
    key: 'k', id, keepWarm: false,
    record: value => seen.records.push(value),
    unavailable: () => seen.unavailable++,
    meter: (value, cumulative) => seen.metered.push([value, cumulative]),
  }, new AbortController().signal, {
    usage: value => seen.usage.push(value),
    activity: (message, tool) => seen.activity.push([message, tool]),
  });
  // Longer than a Windows command line allows.
  const long = 'x'.repeat(100000);
  const reply = await turn(long);
  assert.ok(Number(reply.match(/\d+/)[0]) > long.length);
  assert.deepEqual(seen.records, ['talk-1']);
  assert.deepEqual(seen.metered, [[6000, true]]);
  assert.deepEqual(seen.usage, ['1,500 tokens']);
  assert.deepEqual(seen.activity.map(([message]) => message), ['Using run_command.', '', 'Long prompt received.']);
  assert.equal(seen.activity[0][1].detail, 'git status');
  assert.equal(seen.activity[1][1].output, 'clean');
  assert.equal(seen.activity[1][1].id, seen.activity[0][1].id);
  await turn('again', 'talk-7');
  assert.equal(seen.records.at(-1), 'talk-7');
  await assert.rejects(turn('REFUSED'), /refused permission \(Bash\).*permissions\.allow/);
  assert.equal(seen.unavailable, 0);
  await assert.rejects(turn('hello', 'gone'), /not found/);
  assert.equal(seen.unavailable, 1);
});

test('an office accepts Antigravity agents and keeps their workers out of Ask mode', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-agy-office-'));
  const host = makeOffices(dir, dir, async () => '{"Reply":"ok"}');
  t.after(() => { host.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const o = host.list[0];
  host.change({ Action: 'agent', OfficeID: o.ID, Revision: o.Revision, Agent: { Name: 'Ada', Engine: 'Antigravity' } });
  assert.equal(o.Agents[1].Engine, 'Antigravity');
  const { defaultGuardrails } = require('../dist/guardrails');
  const set = native => host.change({ Action: 'guardrails', OfficeID: o.ID, Revision: o.Revision,
    Guardrails: { ...defaultGuardrails, native } });
  assert.throws(() => set('ask'), /Antigravity workers/);
  set('block');
});

test('the orchestrator adds a specialist and hands the work to it', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-hire-'));
  const prompts = [], workers = [];
  const host = makeOffices(dir, dir, async (agent, cwd, prompt, worker) => {
    if (worker) { workers.push(agent.Name); return 'Tests pass.'; }
    prompts.push(prompt);
    return prompts.length === 1
      ? JSON.stringify({ Reply: 'Hiring.', Hire: { Name: 'Tess', Role: 'Tester' },
          Task: { Title: 'Run tests', Brief: 'Run them', Assignee: 'Tess' }, Dispatch: true })
      : '{"Reply":"Reviewed."}';
  });
  t.after(() => { host.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const o = host.list[0];
  host.change({ Action: 'message', OfficeID: o.ID, Text: 'Run the tests' });
  for (let n = 0; n < 200 && (o.Running || o.Queue.length); n++) await new Promise(r => setTimeout(r, 5));
  assert.match(prompts[0], /add one: return Hire/);
  assert.deepEqual(o.Agents.slice(1).map(a => [a.Name, a.Role, a.Engine]), [['Tess', 'Tester', 'Codex']]);
  assert.deepEqual(workers, ['Tess']);
  assert.equal(o.Tasks[0].Assignee, o.Agents[1].ID);
});

test('a specialist hired by an orchestrator model does not run on that model', async (t) => {
  for (const [lead, expected] of [['gemini-pro-orchestrator-neon', ''], ['gemini-4-neon-medium', 'gemini-4-neon-medium']]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-hire-model-'));
    let turns = 0;
    const host = makeOffices(dir, dir, async (agent, cwd, prompt, worker) => {
      if (worker) return 'Reviewed.';
      return ++turns === 1
        ? JSON.stringify({ Hire: { Name: 'Rae', Role: 'Code reviewer' },
            Task: { Title: 'Review', Brief: 'Review it', Assignee: 'Rae' }, Dispatch: true })
        : '{"Reply":"Done."}';
    });
    t.after(() => { host.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
    const o = host.list[0];
    o.Agents[0].Model = lead;
    host.change({ Action: 'message', OfficeID: o.ID, Text: 'Review the code' });
    for (let n = 0; n < 200 && (o.Running || o.Queue.length); n++) await new Promise(r => setTimeout(r, 5));
    assert.equal(o.Agents[1].Model, expected);
  }
});

test('a hire is dropped unless its dispatch passes every task check', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-hire-checks-'));
  const host = makeOffices(dir, dir, async () => '{"Reply":"ok"}');
  t.after(() => { host.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  host.stop();
  const o = host.list[0], lead = o.Agents[0];
  const job = { Kind: 'review', AgentID: lead.ID, Brief: 'x', TaskID: '', Depth: 0 };
  const decide = value => host.decide(o, lead, { ...job }, JSON.stringify({ Hire: { Name: 'Rae' }, ...value }));
  const task = { Title: 'Review', Brief: 'Review it', Assignee: 'Rae', Status: 'To-Do' };
  // Not dispatched: the task is kept, without a new agent.
  assert.equal(decide({ Task: { ...task }, Dispatch: false }), true);
  assert.equal(o.Agents.length, 1);
  assert.equal(o.Tasks[0].Assignee, '');
  // A blocking question makes reassigning the task fail.
  o.Questions.push({ ID: 'q', TaskID: o.Tasks[0].ID, blocking: true, State: 'open', items: [] });
  assert.throws(() => decide({ Task: { ...task, ID: o.Tasks[0].ID }, Dispatch: true }), /outstanding question/);
  assert.equal(o.Agents.length, 1);
  assert.ok(!o.Inbox.some(m => /^Added /.test(m.Text)));
  // A task that is not an object asks for a correction.
  assert.equal(decide({ Task: 'Review it', Dispatch: true }), false);
  assert.equal(o.Agents.length, 1);
  assert.match(o.Queue[0].Correction, /Dispatch needs a task/);
});

test('malformed Antigravity output fails only its own turn', async (t) => {
  const { antigravityTurn } = require('../dist/antigravity');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-agy-bad-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const mock = path.join(dir, 'agy-mock.js');
  const turn = (lines) => {
    fs.writeFileSync(mock, 'process.stdin.resume(); process.stdin.on("end", () => console.log(' +
      JSON.stringify(lines.join('\n')) + '));');
    return antigravityTurn('Ada', process.execPath, [mock], dir, 'go', false, undefined,
      new AbortController().signal, { usage() {}, activity() {} });
  };
  for (const line of ['null', '7', '"text"'])
    await assert.rejects(turn([line]), /malformed output/);
  // A wrongly shaped list in the result is ignored.
  await assert.rejects(turn([JSON.stringify({ event: 'result',
    result: { status: 'SUCCESS', response: '', denied_actions: 'command' } })]), /no final response/);
});

test('the agent editor keeps a role that has no template', () => {
  const vm = require('node:vm');
  const ctx = { URLSearchParams, location: { hash: '' }, localStorage: { getItem: () => null },
    document: { querySelector: () => ({}), addEventListener() {} },
    fetch: () => new Promise(() => {}), setInterval() {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../web/app.js'), 'utf8'), ctx);
  const values = role => Array.from(ctx.roleOptions(role), ([value]) => value);
  assert.equal(values('Tester').at(-1), 'Tester');
  assert.equal(values('Software Engineer').filter(v => v === 'Software Engineer').length, 1);
  assert.ok(!values('').includes(undefined));
});

test('the compaction preview skips sessions that cannot be compacted', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-preview-'));
  const host = makeOffices(dir, dir, async () => '{"Reply":"ok"}');
  t.after(() => { host.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  host.stop();
  const o = host.list[0], lead = o.Agents[0];
  const rule = o.Automations.find(r => r.When === 'context');
  o.Sessions = { [lead.ID + '/office']: { scope: 's', id: 'i', usage: '90,000 / 100,000 tokens' } };
  assert.match(host.preview(o.ID, rule).message, /Would compact/);
  lead.Engine = 'Antigravity';
  assert.match(host.preview(o.ID, rule).message, /No eligible session/);
});

const samplePlan = { Outcome: 'Focus stays visible', Criteria: ['Tab moves focus', 'Escape closes'],
  Phases: ['Code', 'QA', 'Release'], Phase: 'QA' };
function planOffice(t, runner = async () => '{"Reply":"Reviewed."}') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-plan-'));
  const hosts = [];
  const open = () => { const host = makeOffices(dir, dir, runner); hosts.push(host); return host; };
  t.after(() => { hosts.forEach(h => h.stop()); fs.rmSync(dir, { recursive: true, force: true }); });
  const host = open(), o = host.list[0];
  return { dir, host, o, open,
    save: Task => host.change({ Action: 'task', OfficeID: o.ID, Revision: o.Revision, Task }),
    drain: async () => {
      for (let n = 0; n < 400 && (o.Running || o.Queue.length); n++) await new Promise(r => setTimeout(r, 5));
      assert.ok(!o.Running && !o.Queue.length, 'the office finished its queue');
    } };
}

test('a delivery plan survives a restart and reaches a second client', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-plan-api-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const runner = async () => '{"Reply":"Reviewed."}';
  let h = await startHost({ dir, root: dir, port: 0 }, runner);
  t.after(() => h.close());
  const connect = async () => {
    const url = new URL(h.url), headers = { Authorization: 'Bearer ' + url.hash.slice(9), 'Content-Type': 'application/json' };
    return (route, data) => fetch(url.origin + '/api/' + route,
      { method: data ? 'POST' : 'GET', headers, body: data && JSON.stringify(data) });
  };
  let call = await connect();
  let [o] = await (await call('change', { Action: 'office', Name: 'Test office', Root: dir,
    Lead: { Name: 'Orchestrator', Engine: 'Custom', Command: process.execPath } })).json();
  // The second client is already up to date before the plan is saved.
  const { Cursor } = await (await call('state?since=none:0')).json();
  const saved = await call('change', { Action: 'task', OfficeID: o.ID, Revision: o.Revision,
    Task: { Title: 'Fix focus', Brief: 'Keep it visible', Status: 'In-Progress', Assignee: '', Plan: samplePlan } });
  assert.equal(saved.status, 200);
  const update = await (await call('state?since=' + encodeURIComponent(Cursor))).json();
  assert.deepEqual(update.Offices[0].TaskChanges.map(v => v.Plan), [samplePlan]);
  for (let n = 0; n < 200; n++) {
    [o] = await (await call('state')).json();
    if (!o.Running && !o.Queue.length) break;
    await new Promise(r => setTimeout(r, 10));
  }
  h.close();
  h = await startHost({ dir, root: dir, port: 0 }, runner);
  call = await connect();
  [o] = await (await call('state')).json();
  assert.deepEqual(o.Tasks[0].Plan, samplePlan);
  assert.equal(o.Tasks[0].Status, 'In-Progress');
});

test('a task without a plan gains no field on load, an untouched save or a restart', async (t) => {
  const { dir, host, o, open, save, drain } = planOffice(t);
  save({ Title: 'Plain', Brief: 'Do it', Status: 'To-Do', Assignee: '' });
  await drain();
  // The editor always submits its plan fields, empty when unused.
  save({ ...o.Tasks[0], Plan: { Outcome: ' ', Criteria: [''], Phases: [], Phase: '' } });
  await drain();
  assert.ok(!('Plan' in o.Tasks[0]));
  const before = JSON.stringify(o.Tasks);
  host.stop();
  const again = open();
  assert.equal(JSON.stringify(again.list[0].Tasks), before);
  const stored = JSON.parse(fs.readFileSync(path.join(dir, 'offices.json'), 'utf8'));
  assert.ok(!('Plan' in stored[0].Tasks[0]));
  assert.ok(o.Inbox.some(m => m.Text === 'Plain · To-Do'));
});

test('plan values are validated, normalized and merged field by field', async (t) => {
  const { o, save, drain } = planOffice(t);
  const task = { Title: 'Fix focus', Brief: 'Keep it visible', Status: 'To-Do', Assignee: '' };
  for (const [Plan, message] of [
    [{ Phases: ['Deploy'] }, /Choose applicable phases from: Analysis, Design, Code, Tests, QA, Release/],
    [{ Phases: 'QA' }, /list of phase names/], [{ Phases: [1] }, /list of phase names/],
    [{ Criteria: 'one' }, /list of text/], [{ Criteria: [null] }, /list of text/],
    [{ Outcome: 5 }, /must be text/], [{ Phase: null }, /must be text/],
    [null, /must be an object/], [[], /must be an object/], ['QA', /must be an object/],
    [{ Phases: ['Code'], Phase: 'QA' }, /^Error: Choose a current phase from the applicable phases\.$/],
    [{ Phase: 'QA' }, /Choose a current phase from the applicable phases\./],
  ]) assert.throws(() => save({ ...task, Plan }), message);
  assert.equal(o.Tasks.length, 0);
  save({ ...task, Plan: { Outcome: ' Visible\r\nfocus ', Criteria: [' one ', '', '  ', 'two\nlines'],
    Phases: ['Release', ' QA', 'Code', 'QA'], Phase: ' QA ' } });
  await drain();
  const plan = { Outcome: 'Visible\nfocus', Criteria: ['one', 'two lines'], Phases: ['Code', 'QA', 'Release'], Phase: 'QA' };
  assert.deepEqual(o.Tasks[0].Plan, plan);
  const change = async (fields) => { save({ ...task, ID: o.Tasks[0].ID, ...fields }); await drain(); return o.Tasks[0]; };
  assert.deepEqual((await change({})).Plan, plan);
  // Any applicable phase can follow any other, and neither phase nor status moves the other.
  assert.deepEqual((await change({ Plan: { Phase: 'Code' } })).Plan, { ...plan, Phase: 'Code' });
  assert.equal(o.Tasks[0].Status, 'To-Do');
  assert.equal((await change({ Status: 'Blocked' })).Plan.Phase, 'Code');
  assert.throws(() => save({ ...o.Tasks[0], Plan: { Phases: ['QA'] } }), /applicable phases/);
  assert.equal((await change({ Plan: { Phase: '' } })).Plan.Phase, '');
  assert.ok(!('Plan' in await change({ Plan: { Outcome: '', Criteria: [], Phases: [] } })));
});

test('the orchestrator keeps, advances and corrects a plan without blocking the task', async (t) => {
  const replies = [], corrections = [];
  let prompt = '';
  const { o, save, drain } = planOffice(t, async (agent, cwd, text) => {
    prompt = text;
    const { trigger } = JSON.parse(text.slice(text.indexOf('\n{') + 1));
    if (trigger.Correction) corrections.push(trigger.Correction);
    return JSON.stringify(replies.shift() || { Reply: 'Reviewed.' });
  });
  save({ Title: 'Fix focus', Brief: 'Keep it visible', Status: 'In-Progress', Assignee: '', Plan: samplePlan });
  await drain();
  assert.match(prompt, /Valid phases: Analysis, Design, Code, Tests, QA, Release/);
  const { ID } = o.Tasks[0], task = { ID, Title: 'Fix focus', Brief: 'Keep it visible', Status: 'In-Progress' };
  const ask = async (...values) => {
    replies.push(...values);
    save({ ...o.Tasks[0] });
    await drain();
  };
  await ask({ Task: task });
  assert.deepEqual(o.Tasks[0].Plan, samplePlan);
  await ask({ Task: { ...task, Plan: { Phase: 'Release' } } });
  assert.deepEqual(o.Tasks[0].Plan, { ...samplePlan, Phase: 'Release' });
  assert.ok(o.Inbox.some(m => m.To === 'Board' && m.Text === 'Fix focus · Release · In-Progress'));
  assert.equal(corrections.length, 0);
  await ask({ Task: { ...task, Plan: { Phase: 'Design' } } }, { Task: { ...task, Plan: { Phase: 'Code' } } });
  assert.deepEqual(corrections, ['Choose a current phase from the applicable phases.']);
  assert.equal(o.Tasks[0].Plan.Phase, 'Code');
  assert.equal(o.Tasks[0].Status, 'In-Progress');
  assert.ok(!o.Agents[0].LastError);
});

test('a plan can be edited during a blocking question while status and assignee stay the same', async (t) => {
  const { host, o, save, drain } = planOffice(t);
  save({ Title: 'Fix focus', Brief: '', Status: 'Needs-Input', Assignee: o.Lead, Plan: samplePlan });
  await drain();
  host.stop();
  o.Questions.push({ ID: 'q', TaskID: o.Tasks[0].ID, AgentID: o.Lead, blocking: true, State: 'open', items: [] });
  save({ ...o.Tasks[0], Plan: { Phase: 'Code' } });
  assert.equal(o.Tasks[0].Plan.Phase, 'Code');
  assert.equal(o.Questions[0].State, 'open');
  for (const change of [{ Status: 'In-Progress' }, { Assignee: '' }])
    assert.throws(() => save({ ...o.Tasks[0], ...change, Plan: { Phase: 'QA' } }), /outstanding question/);
  assert.equal(o.Tasks[0].Plan.Phase, 'Code');
});

test('a Done task keeps its phase and stays read-only for the operator', async (t) => {
  const { o, save, drain } = planOffice(t);
  save({ Title: 'Fix focus', Brief: '', Status: 'In-Progress', Assignee: '', Plan: samplePlan });
  await drain();
  save({ ...o.Tasks[0], Status: 'Done' });
  await drain();
  assert.equal(o.Tasks[0].Status, 'Done');
  assert.deepEqual(o.Tasks[0].Plan, samplePlan);
  assert.throws(() => save({ ...o.Tasks[0], Plan: { Phase: 'Release' } }), /read-only/);
  assert.equal(o.Tasks[0].Plan.Phase, 'QA');
});

test('a worker receives the plan with its brief, and an unplanned dispatch is unchanged', async (t) => {
  for (const [Plan, extra] of [
    [undefined, ''],
    [samplePlan, '\n\nDelivery plan\nExpected outcome: Focus stays visible\nAcceptance criteria:\n' +
      '- Tab moves focus\n- Escape closes\nCurrent phase: QA'],
  ]) {
    let sent = '', dispatched = false;
    const { o, host, drain } = planOffice(t, async (agent, cwd, prompt, work) => {
      if (work) { sent = prompt; return 'Finished.'; }
      if (dispatched) return '{"Reply":"Reviewed."}';
      dispatched = true;
      return JSON.stringify({ Dispatch: true,
        Task: { Title: 'Fix focus', Brief: 'Keep it visible', Assignee: o.Agents[1].ID, Plan } });
    });
    host.change({ Action: 'agent', OfficeID: o.ID, Revision: o.Revision, Agent: { Engine: 'Codex', Name: 'Builder' } });
    host.change({ Action: 'message', OfficeID: o.ID, Text: 'Start' });
    await drain();
    assert.equal(sent.slice(sent.indexOf('\n') + 1), 'Fix focus\nKeep it visible' + extra);
    assert.equal(o.Tasks[0].Brief, 'Keep it visible');
  }
});

test('changing an existing outcome or criteria records the old and new text', async (t) => {
  let reply;
  const { o, save, drain } = planOffice(t, async () => {
    const next = reply; reply = undefined;
    return JSON.stringify(next || { Reply: 'Reviewed.' });
  });
  const changes = () => o.Inbox.filter(m => / changed: Fix focus/.test(m.Text)).map(m => [m.From, m.Text]);
  save({ Title: 'Fix focus', Brief: '', Status: 'To-Do', Assignee: '', Plan: samplePlan });
  await drain();
  save({ ...o.Tasks[0], Plan: { Phase: 'Code' } });
  await drain();
  assert.deepEqual(changes(), [], 'a new plan and a phase change are not text changes');
  reply = { Task: { ...o.Tasks[0], Plan: { Criteria: [] } } };
  save({ ...o.Tasks[0], Plan: { Outcome: 'Focus is obvious' } });
  await drain();
  assert.deepEqual(changes(), [
    ['You', 'Expected outcome changed: Fix focus\n\nPrevious:\nFocus stays visible\n\nNew:\nFocus is obvious'],
    ['Orchestrator', 'Acceptance criteria changed: Fix focus\n\nPrevious:\n- Tab moves focus\n- Escape closes\n\nNew:\nNone'],
  ]);
});

test('the task editor resets a removed current phase and escapes plan text', async () => {
  const vm = require('node:vm');
  const nodes = {}, node = () => ({ innerHTML: '', textContent: '', showModal() {}, close() {} });
  let phone = false;
  const ctx = { URLSearchParams, location: { hash: '' }, localStorage: { getItem: () => null },
    matchMedia: () => ({ matches: phone }),
    document: { querySelector: s => (nodes[s] ??= node()), addEventListener() {} },
    fetch: () => new Promise(() => {}), setInterval() {} };
  const boxes = ['Code', 'QA'].map(value => ({ type: 'checkbox', value, checked: true }));
  const current = { value: 'QA', set innerHTML(html) {
    this.html = html;
    this.value = /value="([^"]*)" selected/.exec(html)?.[1] ?? '';
  } };
  let revealed = 0;
  const note = { scrollIntoView: () => revealed++ }, heading = {};
  nodes['#fields .delivery-plan'] = {
    querySelector: s => ({ '[name="Phase"]': current, '.plan-note': note, '.plan-heading': heading })[s],
    querySelectorAll: s => s === 'textarea' ? [{ value: '' }] : boxes };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../web/app.js'), 'utf8'), ctx);
  vm.runInNewContext("office={ID:'o',Revision:3,Agents:[],Tasks:[]}; change=async v=>{globalThis.sent=v}", ctx);
  const attack = '</textarea><img src=x onerror=alert(1)>';
  const task = { ID: 't', Title: 'Fix', Brief: '', Status: 'To-Do', Assignee: '',
    Plan: { Outcome: attack, Criteria: [attack], Phases: ['Code', 'QA'], Phase: 'QA' } };
  ctx.editTask(task);
  const html = nodes['#fields'].innerHTML;
  assert.ok(!html.includes('<img'));
  assert.equal(html.split('&lt;/textarea&gt;&lt;img').length, 3);
  assert.match(html, /<details class="delivery-plan" open>.*Delivery plan · <span class="plan-heading">QA</);
  assert.match(html, /<option value="QA" selected>QA\/UAT<\/option><\/select>/);
  const section = nodes['#fields .delivery-plan'];
  boxes[0].checked = false;
  section.oninput({ target: boxes[0] });
  assert.equal(current.value, 'QA');
  assert.ok(!note.textContent);
  boxes[1].checked = false;
  section.oninput({ target: boxes[1] });
  assert.equal(current.value, '');
  assert.equal(note.textContent, 'Current phase was reset to Not set because QA/UAT is no longer applicable.');
  assert.equal(revealed, 1);
  assert.equal(heading.textContent, 'None');
  // Checking the phase again clears the notice and leaves the current phase unset.
  boxes[1].checked = true;
  section.oninput({ target: boxes[1] });
  assert.equal(note.textContent, '');
  assert.equal(current.value, '');
  assert.equal(revealed, 1);
  await vm.runInNewContext("modalAction({Title:'Fix',Brief:'',Status:'To-Do',Assignee:'',Outcome:'Works',Criteria:'a\\nb'," +
    "'Phase-Code':'Code','Phase-QA':'QA',Phase:'QA'})", ctx);
  assert.equal(JSON.stringify(ctx.sent.Task), JSON.stringify({ ID: 't', Title: 'Fix', Brief: '', Status: 'To-Do', Assignee: '',
    Plan: { Outcome: 'Works', Criteria: ['a', 'b'], Phases: ['Code', 'QA'], Phase: 'QA' } }));
  phone = true;
  ctx.editTask(task);
  assert.match(nodes['#fields'].innerHTML, /<details class="delivery-plan">/);
  phone = false;
  ctx.editTask();
  assert.match(nodes['#fields'].innerHTML, /<details class="delivery-plan"><summary>Delivery plan · <span class="plan-heading">None</);
  ctx.editTask({ ...task, Status: 'Done' });
  assert.ok(!nodes['#fields'].innerHTML.includes('<img'));
  assert.match(nodes['#fields'].innerHTML, /<dt>Last phase<\/dt><dd>QA\/UAT<\/dd>/);
  ctx.editTask({ ...task, Status: 'Done', Plan: undefined });
  assert.doesNotMatch(nodes['#fields'].innerHTML, /Last phase|Expected outcome/);
});

test('Home shows the current worker report, last observed checks and who needs to act', () => {
  const vm = require('node:vm');
  const ctx = { URLSearchParams, location: { hash: '' }, localStorage: { getItem: () => null },
    document: { querySelector: () => ({}), addEventListener() {} }, fetch: () => new Promise(() => {}), setInterval() {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../web/app.js'), 'utf8'), ctx);
  const stamp = new Date().toISOString();
  const message = (run, text, tool) => ({ Time: stamp, RunID: run, From: 'Marcus', Text: text, Tool: tool });
  ctx.sample = { ID: 'o', Agents: [{ID:'m', Name:'Marcus'},{ID:'r', Name:'Rob'}], Questions: [],
    Tasks: [{ID:'t',Title:'Publish branch'}], Running: {Kind:'work',AgentID:'m',TaskID:'t',RunID:'new'},
    Queue: [{Kind:'review',AgentID:'r',TaskID:'t'}],
    Inbox: [message('old','Old <status>'), message('new','Using Bash.',{name:'Bash',detail:'gh pr checks',output:"no checks reported on the 'feature' branch"}),
      message('new','PR #4 is open. Waiting for CI. <check>'), message('new','Using Bash.',{name:'Bash',detail:'gh api check-runs'})] };
  const paint = () => vm.runInNewContext('office=sample; homeActivity()',ctx);
  const active = paint();
  for (const label of ['Marcus','Publish branch','PR #4 is open','&lt;check&gt;','no checks on the branch','gh api check-runs','No open questions','Waiting for Marcus'])
    assert.ok(active.includes(label), label);
  assert.doesNotMatch(active,/Old &lt;status&gt;/);
  ctx.sample.Questions = [{State:'open', AgentID:'m'}];
  assert.match(paint(),/Needs You \(1\)/);
  ctx.sample.Running = null;
  ctx.sample.Failures = {t:{paused:true}};
  assert.match(paint(),/Paused after repeated failures/);
  assert.doesNotMatch(paint(),/PR #4|no checks on the branch/);
});

test('Claude keeps live percentages tied to the model that reported its window', async t => {
  const { claudeTurn, releaseClaude } = require('../dist/claude-session');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-claude-window-'));
  const script = path.join(dir, 'mock.cjs');
  const key = 'window/' + dir;
  t.after(async () => { releaseClaude(key); await fs.promises.rm(dir, {recursive:true,force:true,maxRetries:5}); });
  fs.writeFileSync(script, `
    require('node:readline').createInterface({input:process.stdin}).on('line', model => {
      const send = value => console.log(JSON.stringify(value));
      send({type:'system',subtype:'init',session_id:'session'});
      send({type:'assistant',message:{model,usage:{input_tokens:500},content:[]}});
      send({type:'result',session_id:'session',result:'ok',modelUsage:{small:{contextWindow:1000},large:{contextWindow:5000}}});
    });`);
  const session = { key, keepWarm:true, record(){}, unavailable(){} };
  const controller = new AbortController();
  async function read(model) {
    const readings = [];
    await claudeTurn('Priya',process.execPath,[script],dir,session,model+'\n',true,controller.signal,
      {usage:v=>readings.push(v),activity(){}});
    return readings;
  }
  assert.deepEqual(await read('large'), ['500 tokens','500 / 5,000 tokens']);
  assert.equal((await read('large'))[0], '500 / 5,000 tokens');
  assert.deepEqual(await read('unknown'), ['500 tokens']);
});

test('a hire runs on the engine the orchestrator asks for, when the host and policy allow it', async (t) => {
  const { Offices } = require('../dist/office');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-hire-engine-'));
  const prompts = [];
  const host = new Offices(dir, dir, async (agent, cwd, prompt) => { prompts.push(prompt); return '{"Reply":"ok"}'; },
    undefined, engine => engine === 'Antigravity');
  t.after(() => { host.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  host.change({ Action: 'office', Name: 'Test office', Root: dir,
    Lead: { Name: 'Orchestrator', Engine: 'Claude', Model: 'opus', Effort: 'high' } });
  host.stop();
  const o = host.list[0], lead = o.Agents[0];
  const job = { Kind: 'review', AgentID: lead.ID, Brief: 'x', TaskID: '', Depth: 0 };
  const hire = (Name, Engine) => host.decide(o, lead, { ...job }, JSON.stringify({ Hire: { Name, Engine },
    Task: { Title: Name, Brief: 'Do it', Assignee: Name, Status: 'To-Do' }, Dispatch: true }));
  const settings = name => { const a = o.Agents.find(v => v.Name === name); return [a.Engine, a.Model, a.Effort]; };
  assert.equal(hire('Uma', 'antigravity'), true);
  assert.deepEqual(settings('Uma'), ['Antigravity', '', '']);
  assert.equal(hire('Ben'), true);
  assert.deepEqual(settings('Ben'), ['Claude', 'opus', 'high']);
  // Codex is not installed on this host.
  assert.equal(hire('Cal', 'Codex'), false);
  assert.match(o.Queue[0].Correction, /one of Claude, Antigravity/);
  assert.equal(o.Agents.length, 3);
});

test('a signed-out Claude turn says how to sign in', () => {
  const { signInError } = require('../dist/runner');
  const cli = { executable: 'C:\\Tools Here\\claude.exe', args: [] };
  const message = signInError(Error('Not logged in · Please run /login'), cli, 'win32').message;
  assert.match(message, /not signed in/);
  assert.ok(message.includes('& "C:\\Tools Here\\claude.exe" auth login'));
  assert.ok(!signInError(Error('Please run /login'), cli, 'linux').message.includes('& '));
  const other = Error('Rate limit reached.');
  assert.equal(signInError(other, cli), other);
});

const waitFor = async (check, what) => {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw Error('Timed out waiting for ' + what);
};

test('stopping a turn parks its task without restarting it or touching another office', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-stop-'));
  const calls = [], signals = {};
  const host = makeOffices(dir, dir, (agent, cwd, prompt, worker, usage, signal) => {
    calls.push(agent.Name);
    if (!worker)
      return Promise.resolve(JSON.stringify({ Hire: { Name: 'Wes' }, Dispatch: true,
        Task: { Title: 'Long job', Brief: 'Work', Assignee: 'Wes', Status: 'To-Do' } }));
    signals[cwd] = signal;
    // Ends only when aborted, and otherwise ignores the request to stop.
    return new Promise(resolve => signal.addEventListener('abort', () => resolve('late reply'), { once: true }));
  });
  t.after(() => { host.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const second = fs.mkdtempSync(path.join(dir, 'other-'));
  host.change({ Action: 'office', Name: 'Other', Root: second, Lead: { Name: 'Boss', Engine: 'Codex' } });
  const [o, other] = host.list;
  for (const office of [o, other]) host.change({ Action: 'message', OfficeID: office.ID, Text: 'Go' });
  await waitFor(() => Object.keys(signals).length === 2, 'both workers');
  const run = o.Running.RunID;
  assert.throws(() => host.change({ Action: 'stop', OfficeID: o.ID, RunID: 'old' }), /already ended/);
  host.change({ Action: 'stop', OfficeID: o.ID, RunID: run });
  await waitFor(() => !o.Running, 'the stop');
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(o.Running, null);
  assert.equal(o.Queue.length, 0);
  assert.equal(o.Flight, undefined);
  assert.equal(o.Tasks[0].Status, 'Needs-Input');
  assert.match(o.Inbox.at(-1).Text, /You stopped Wes/);
  assert.ok(!o.Inbox.some(m => m.Text === 'late reply'));
  assert.ok(other.Running);
  assert.equal(signals[other.Root].aborted, false);
  assert.throws(() => host.change({ Action: 'stop', OfficeID: o.ID, RunID: run }), /already ended/);
});

// A stand-in CLI that starts a long command of its own, as a test run would be.
const busyCli = (dir) => {
  const file = path.join(dir, 'busy-cli.js');
  const pidFile = path.join(dir, 'command.pid');
  fs.writeFileSync(file, 'const { spawn } = require("child_process");' +
    'const c = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", detached: true });' +
    'require("fs").writeFileSync(' + JSON.stringify(pidFile) + ', String(c.pid));' +
    'setInterval(() => {}, 1000);');
  const alive = () => { try { process.kill(Number(fs.readFileSync(pidFile, 'utf8')), 0); return true; } catch { return false; } };
  return { file, pidFile, alive };
};

test('a stopped turn ends the commands its CLI started', async (t) => {
  const { antigravityTurn } = require('../dist/antigravity');
  const { claudeTurn } = require('../dist/claude-session');
  const { runAgent } = require('../dist/runner');
  const { stoppedByOperator } = require('../dist/processes');
  const callbacks = { usage() {}, activity() {} };
  const session = { key: 'stop-test', record() {}, meter() {} };
  const engines = {
    custom: (cli, dir, signal) => runAgent({ Name: 'C', Engine: 'Custom', Command: process.execPath, Args: [cli],
      Model: '', Effort: '' }, dir, 'go', true, () => {}, signal, () => {}),
    antigravity: (cli, dir, signal) =>
      antigravityTurn('A', process.execPath, [cli], dir, 'go', true, undefined, signal, callbacks),
    claude: (cli, dir, signal) =>
      claudeTurn('Cl', process.execPath, [cli, '--'], dir, session, '{}\n', true, signal, callbacks),
  };
  for (const [name, start] of Object.entries(engines)) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-stop-' + name + '-'));
    const cli = busyCli(dir);
    const controller = new AbortController();
    const turn = start(cli.file, dir, AbortSignal.any([controller.signal]));
    const settled = assert.rejects(turn, undefined, name);
    await waitFor(() => fs.existsSync(cli.pidFile) && fs.readFileSync(cli.pidFile, 'utf8'), name + ' command');
    assert.ok(cli.alive(), name);
    controller.abort(stoppedByOperator);
    await settled;
    await waitFor(() => !cli.alive(), name + ' command to end');
    await new Promise(resolve => setTimeout(resolve, 200));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// An office whose orchestrator hires one worker, whose turns last until stopped.
const stoppable = (t, extra = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-halt-'));
  const worker = (agent, cwd, prompt, isWorker, usage, signal) => {
    if (!isWorker)
      return Promise.resolve(JSON.stringify({ Hire: { Name: 'Wes' }, Dispatch: true,
        Task: { Title: 'Long job', Brief: 'Work', Assignee: 'Wes', Status: 'To-Do' }, ...extra }));
    return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(Error('ended')), { once: true }));
  };
  const host = makeOffices(dir, dir, worker);
  t.after(() => { host.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const o = host.list[0];
  const start = async () => {
    host.change({ Action: 'message', OfficeID: o.ID, Text: 'Go' });
    await waitFor(() => o.Running?.Kind === 'work', 'the worker');
  };
  return { dir, host, o, start, worker };
};

test('a stopped task loses its old verification and is left alone by the heartbeat', async (t) => {
  const { host, o, start } = stoppable(t);
  await start();
  o.Tasks[0].Verification = { ok: true, at: new Date().toISOString(), summary: 'Exit code 0.' };
  host.change({ Action: 'stop', OfficeID: o.ID, RunID: o.Running.RunID });
  await waitFor(() => !o.Running, 'the stop');
  assert.equal(o.Tasks[0].Stopped, true);
  assert.equal(o.Tasks[0].Verification.ok, false);
  const rule = o.Automations.find(r => r.When === 'heartbeat');
  assert.match(host.heartbeatReason(o, rule, Date.now() + 86400000), /no outstanding work/);
});

test('a restart while a turn is stopping does not resume it', async (t) => {
  const { dir, host, o, start, worker } = stoppable(t);
  o.Guardrails = { ...require('../dist/guardrails').defaultGuardrails, interrupted: 'resume' };
  await start();
  host.change({ Action: 'stop', OfficeID: o.ID, RunID: o.Running.RunID });
  // Closed before the aborted turn has settled.
  host.stop();
  const reopened = makeOffices(dir, dir, worker);
  t.after(() => reopened.stop());
  const again = reopened.list[0];
  assert.equal(again.Running, null);
  assert.equal(again.Queue.length, 0);
  assert.equal(again.Tasks[0].Stopped, true);
  assert.match(again.Inbox.at(-1).Text, /You stopped Wes/);
});

test('stopping a turn that was using an answer leaves a question to reply to', async (t) => {
  const { host, o, start } = stoppable(t);
  await start();
  o.Questions.push({ ID: 'q', TaskID: o.Tasks[0].ID, State: 'answered', Delivery: 'running', items: [] });
  o.Running.DeliveryIDs = ['q'];
  host.halt(o, o.Running);
  assert.equal(o.Questions[0].Delivery, 'cancelled');
  assert.ok(o.Questions.some(q => q.State === 'open' && q.TaskID === o.Tasks[0].ID));
});

test('a hire that names an existing agent on another engine is corrected', async (t) => {
  const { host, o, start } = stoppable(t);
  await start();
  const lead = o.Agents[0], job = { Kind: 'review', AgentID: lead.ID, Brief: 'x', TaskID: '', Depth: 0 };
  assert.equal(host.decide(o, lead, job, JSON.stringify({ Hire: { Name: 'Wes', Engine: 'Antigravity' }, Reply: 'ok' })), false);
  assert.match(o.Queue[0].Correction, /Wes already exists on Codex/);
});

test('stop ends a turn even when a background program holds its output open', async (t) => {
  const { antigravityTurn } = require('../dist/antigravity');
  const { runAgent } = require('../dist/runner');
  const { stoppedByOperator } = require('../dist/processes');
  const engines = {
    custom: (cli, dir, signal) => runAgent({ Name: 'C', Engine: 'Custom', Command: process.execPath, Args: [cli],
      Model: '', Effort: '' }, dir, 'go', true, () => {}, signal, () => {}),
    antigravity: (cli, dir, signal) => antigravityTurn('A', process.execPath, [cli], dir, 'go', true, undefined,
      signal, { usage() {}, activity() {} }),
  };
  for (const [name, start] of Object.entries(engines)) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-orphan-'));
    const pidFile = path.join(dir, 'orphan.pid'), cli = path.join(dir, 'cli.js'), launcher = path.join(dir, 'launch.js');
    // The launcher exits at once, so nothing links the program it leaves behind to the CLI.
    fs.writeFileSync(launcher, 'const c = require("child_process").spawn(process.execPath,' +
      ' ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: ["ignore", 1, 2] });' +
      'require("fs").writeFileSync(' + JSON.stringify(pidFile) + ', String(c.pid)); c.unref();');
    fs.writeFileSync(cli, 'require("child_process").spawnSync(process.execPath, [' + JSON.stringify(launcher) +
      '], { stdio: "inherit" }); setInterval(() => {}, 1000);');
    const controller = new AbortController();
    let settled = false;
    start(cli, dir, controller.signal).catch(() => {}).finally(() => { settled = true; });
    await waitFor(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8'), name + ' orphan');
    await new Promise(resolve => setTimeout(resolve, 300));
    const orphan = Number(fs.readFileSync(pidFile, 'utf8'));
    try {
      controller.abort(stoppedByOperator);
      await waitFor(() => settled, name + ' turn to end');
    } finally {
      try { process.kill(orphan); } catch { /* It already exited. */ }
      await new Promise(resolve => setTimeout(resolve, 300));
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('queued reviews cannot restart or complete a stopped task; fresh direction can restart it', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-stop-review-'));
  let attempts = 0;
  const host = makeOffices(dir, dir, async (agent, root, prompt, work, usage, signal) => {
    if (work) {
      attempts++;
      return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(Error('ended')), { once: true }));
    }
    const o = host.list[0], job = o.Running;
    if (!o.Tasks.length) return JSON.stringify({ Hire: { Name: 'Builder' }, Dispatch: true,
      Task: { Title: 'Build release', Assignee: 'Builder' } });
    if (job.Correction) return '{"Reply":"Leaving the stopped task alone."}';
    return JSON.stringify({ Dispatch: job.Brief !== 'Review the board',
      Task: { ...o.Tasks[0], Status: 'Done' } });
  });
  t.after(() => { host.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const o = host.list[0], edit = values => host.change({ OfficeID: o.ID, Revision: o.Revision, ...values });
  edit({ Action: 'message', Text: 'Start' });
  await waitFor(() => attempts === 1, 'first worker turn');
  edit({ Action: 'message', Text: 'Resume Build release' });
  o.Queue.push({ Kind: 'review', AgentID: o.Lead, TaskID: '', Depth: 0, Brief: 'Review the board' });
  edit({ Action: 'stop', RunID: o.Running.RunID });
  await waitFor(() => !o.Running && !o.Queue.length, 'queued reviews');
  assert.equal(attempts, 1);
  assert.equal(o.Tasks[0].Status, 'Needs-Input');
  assert.equal(o.Tasks[0].Stopped, true);
  const notice = o.Inbox.find(m => m.Text.includes('You stopped Builder'));
  assert.ok(notice.AgentIDs.includes(o.Lead));
  assert.equal(notice.TaskID, o.Tasks[0].ID);
  edit({ Action: 'message', Text: 'Resume Build release' });
  edit({ Action: 'message', Text: 'Resume Build release' });
  await waitFor(() => attempts === 2, 'authorized work');
  edit({ Action: 'stop', RunID: o.Running.RunID });
  await waitFor(() => !o.Running && !o.Queue.length, 'review authorized before second stop');
  assert.equal(attempts, 2);
  assert.equal(o.Tasks[0].Status, 'Needs-Input');
});

test('a human answer after stopping worker question triage resumes that worker once across restart', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-stop-triage-'));
  let resumed = 0;
  const runner = async (agent, root, prompt, work, usage, signal) => {
    if (prompt.startsWith('Review this clarification'))
      return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(Error('ended')), { once: true }));
    if (work && prompt.includes('Resume from these checkpoints')) {
      assert.ok(prompt.includes('Ship the blue build'));
      resumed++;
      return '{"Report":"Completed"}';
    }
    if (work) return JSON.stringify({ Question: { kind: 'clarification', checkpoint: 'Ready to ship',
      items: [{ id: 'target', question: 'Which build?' }] } });
    if (!host.list[0].Tasks.length) return JSON.stringify({ Hire: { Name: 'Builder' }, Dispatch: true,
      Task: { Title: 'Ship build', Assignee: 'Builder' } });
    return '{"Reply":"Reviewed"}';
  };
  let host = makeOffices(dir, dir, runner);
  t.after(() => { host.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  let o = host.list[0];
  const edit = values => host.change({ OfficeID: o.ID, Revision: o.Revision, ...values });
  edit({ Action: 'message', Text: 'Ship' });
  await waitFor(() => o.Running?.TriageID, 'clarification triage');
  edit({ Action: 'stop', RunID: o.Running.RunID });
  await waitFor(() => !o.Running && o.Questions[0].State === 'open', 'reopened question');
  const response = { Action: 'answer', ID: o.Questions[0].ID,
    Answers: [{ id: 'target', choices: [], text: 'Ship the blue build' }] };
  edit(response);
  edit(response);
  host.stop();
  host = makeOffices(dir, dir, runner);
  o = host.list[0];
  await waitFor(() => !o.Running && !o.Queue.length, 'resumed worker and review');
  assert.equal(resumed, 1);
  assert.equal(o.Questions[0].Delivery, 'delivered');
  assert.equal(o.Tasks[0].Status, 'In-Progress');
  assert.equal(o.Tasks[0].Stopped, undefined);
});

// Invented values in the shapes the services use, with private fields that must never be passed on.
const secretText = 'person@example.test', account = 'account-7781', planName = 'plan-secret';
const claudeReply = (limits) => ({ type: 'assistant', message: { model: '<synthetic>' }, account: secretText,
  usage_report: { plan: planName, session: { cost: 12 }, rate_limits: { extra_usage: { spent: 99 }, limits } } });
const claudeLimits = [
  { kind: 'session', percent: 42, resets_at: '2030-01-02T00:00:00+00:00', scope: null },
  { kind: 'weekly_all', percent: 61, resets_at: '2030-01-08T02:00:00+00:00', scope: null },
  { kind: 'weekly_scoped', percent: 83, resets_at: null, scope: { model: { display_name: 'Example' }, surface: null } },
];
const codexReply = (codex, more = {}, rest = {}) => ({ accountId: account, planType: planName, credits: { balance: 5 },
  ordinaryUsageAllowed: true, rateLimitsByLimitId: { codex: { limitId: 'codex', rateLimitReachedType: null,
    spendControlReached: false, ...codex }, ...more }, ...rest });
const codexWindow = (usedPercent, windowDurationMins, resetsAt = 1893974400) => ({ usedPercent, windowDurationMins, resetsAt });
const antigravityReply = (...groups) => ({ status: 'SUCCESS', account: secretText, response: 'Plan ' + planName,
  command: { name: 'usage', data: { groups } } });
const geminiWeekly = { id: 'gemini-weekly', name: 'Weekly', description: secretText, window: 'weekly',
  remaining_fraction: 0.7, reset_time: '2030-01-08T19:54:17Z' };
const brief = (reading) => reading.groups.flatMap((group) => group.limits.map((limit) => [limit.kind, limit.label, limit.used]));

test('usage replies are read by kind and window length, whatever their order', () => {
  assert.deepEqual(brief(usage.parseClaude(claudeReply(claudeLimits))), [
    ['session', 'Session · 5-hour', 42], ['weekly', 'Weekly', 61], ['weekly', 'Weekly · Example', 83]]);
  assert.equal(usage.parseClaude(claudeReply(claudeLimits)).groups[0].limits[2].resetsAt, null);
  assert.deepEqual(brief(usage.parseClaude(claudeReply([{ kind: 'new_kind', percent: 5 }]))), [['other', 'Other limit', 5]]);
  // Codex can report the weekly limit first, with no session limit at all.
  const weekly = usage.parseCodex(codexReply({ primary: codexWindow(35, 10080), secondary: null }));
  assert.deepEqual(brief(weekly), [['weekly', 'Weekly', 35]]);
  assert.equal(weekly.groups[0].limits[0].resetsAt, 1893974400000);
  assert.equal(weekly.blocked, false);
  assert.deepEqual(brief(usage.parseCodex(codexReply({ primary: codexWindow(1, 300), secondary: codexWindow(2, 10080) },
    { other: { limitName: 'Review', primary: codexWindow(90, 43200), secondary: null } }))), [
    ['session', 'Session · 5-hour', 1], ['weekly', 'Weekly', 2], ['other', '30-day · Review', 90]]);
  assert.deepEqual(brief(usage.parseCodex({ rateLimits: { primary: codexWindow(7, null), secondary: null } })), [['other', 'Other limit', 7]]);
  for (const [limit, rest] of [[{ rateLimitReachedType: 'primary' }], [{ spendControlReached: true }], [{}, { ordinaryUsageAllowed: false }]])
    assert.equal(usage.parseCodex(codexReply({ primary: codexWindow(35, 10080), ...limit }, {}, rest)).blocked, true);
  const two = usage.parseAntigravity(antigravityReply({ name: 'Gemini Models', buckets: [geminiWeekly,
    { window: '5h', remaining_fraction: 0.25 }, { window: 'weekly', disabled: true, remaining_fraction: 0 }] },
  { name: 'Other Models', buckets: [{ id: 'x-weekly' }, { window: 'monthly', remaining_fraction: 1 }] }));
  assert.deepEqual(two.groups.map((group) => group.name), ['Gemini Models', 'Other Models']);
  assert.deepEqual(brief(two), [['weekly', 'Weekly', 30], ['session', 'Session · 5-hour', 75], ['weekly', 'Weekly', null], ['other', 'monthly', 0]]);
});

test('usage percentages never round up to a full limit, and malformed replies give no figure', () => {
  const left = (remaining_fraction) => usage.parseAntigravity(antigravityReply({ name: 'A', buckets: [{ ...geminiWeekly, remaining_fraction }] }))
    .groups[0].limits[0].used;
  assert.deepEqual([0.996, 0.004, 0, 1, 2, -1].map(left), [0, 99, 100, 0, 0, 100]);
  for (const value of [NaN, '0.5', null, undefined]) assert.equal(left(value), null);
  assert.equal(usage.parseCodex(codexReply({ primary: codexWindow(35, 10080, 1e13) })).groups[0].limits[0].resetsAt, null);
  assert.equal(brief(usage.parseClaude(claudeReply([{ kind: 'session', percent: '42', resets_at: 'soon' }])))[0][2], null);
  for (const reply of [{}, null, { usage_report: null }, claudeReply(null), claudeReply([]), claudeReply([null])])
    assert.equal(usage.parseClaude(reply), undefined);
  for (const reply of [{}, null, codexReply({ primary: null, secondary: null }), { rateLimits: 'none' }]) assert.equal(usage.parseCodex(reply), undefined);
  for (const reply of [{}, null, antigravityReply(), antigravityReply({ name: 'Empty', buckets: 'none' }, null)])
    assert.equal(usage.parseAntigravity(reply), undefined);
  assert.throws(() => usage.parseClaude(claudeReply('none')));
  assert.throws(() => usage.parseAntigravity({ command: { data: { groups: {} } } }));
  // Names come from the provider, so they are shortened and anything like an address is dropped.
  const named = (name) => usage.parseAntigravity(antigravityReply({ name, buckets: [geminiWeekly] })).groups[0].name;
  assert.equal(named(secretText), '');
  assert.equal(named('A\u0000\u202eB' + 'x'.repeat(60)), 'AB' + 'x'.repeat(38));
  // An untouched limit whose reset is a full window away has not started yet.
  const now = Date.parse('2030-01-01T19:54:00Z');
  const fresh = (reset_time, remaining_fraction = 1) => usage.parseAntigravity(antigravityReply({ name: 'A',
    buckets: [{ ...geminiWeekly, remaining_fraction, reset_time }] }), now).groups[0].limits[0].idle;
  assert.deepEqual([fresh('2030-01-08T19:54:17Z'), fresh('2030-01-08T10:00:00Z'), fresh('2030-01-08T19:54:17Z', 0.9)], [true, false, false]);
});

const settle = () => new Promise((resolve) => setImmediate(resolve));
// Supply fake services for one test, and put the refusing ones back afterwards.
function fakeUsage(t, readers) {
  const saved = { installed: usage.providers.installed, readers: { ...usage.providers.readers } };
  const calls = {};
  usage.providers.installed = (engine) => engine in readers;
  for (const [engine, read] of Object.entries(readers)) {
    calls[engine] = 0;
    usage.providers.readers[engine] = async (...args) => { calls[engine]++; return read(...args); };
  }
  t.after(() => { usage.providers.installed = saved.installed; Object.assign(usage.providers.readers, saved.readers); });
  return calls;
}

test('usage checks follow the page: ten minutes apart, thirty after a failure, refresh once a minute', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-usage-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const minute = 60_000, start = Date.parse('2030-01-01T00:00:00Z');
  let now = start, answer = () => usage.parseCodex(codexReply({ primary: codexWindow(35, 10080, (start + 200 * minute) / 1000), secondary: null }), now);
  const calls = fakeUsage(t, { Codex: () => answer() });
  const service = new usage.Usage(path.join(dir, 'usage'), () => now);
  const at = async (minutes, refresh) => { now = start + minutes * minute; service.view(refresh); await settle(); return service.view().services[0]; };
  await settle();
  assert.equal(calls.Codex, 0, 'nothing runs before a page asks');
  const first = service.view();
  assert.equal(first.checking, true);
  assert.equal(first.services[0].state, 'checking');
  for (let i = 0; i < 5; i++) service.view(i % 2 === 0);
  await settle();
  assert.equal(calls.Codex, 1, 'several pages share one check');
  assert.equal(service.view().services[0].groups[0].limits[0].used, 35);
  await at(9.9);
  assert.equal(calls.Codex, 1);
  await at(0.9, true);
  assert.equal(calls.Codex, 1, 'refresh waits a minute');
  await at(1, true);
  assert.equal(calls.Codex, 2);
  await at(10.9);
  assert.equal(calls.Codex, 2);
  await at(11);
  assert.equal(calls.Codex, 3);
  // No page asks for hours: no check happens, and the old figure is marked when one returns.
  now = start + 11 * minute + 25 * minute;
  answer = () => { throw Error(secretText); };
  assert.equal(service.view().services[0].stale, false);
  await settle();
  assert.equal(calls.Codex, 4);
  const failed = service.view().services[0];
  assert.deepEqual([failed.state, failed.message, failed.groups.length], ['failed', "The last check didn't finish.", 1]);
  const late = await at(37);
  assert.deepEqual([late.stale, late.groups], [true, []], 'a failed service shows a dash once its figure is out of date');
  await at(65.9);
  assert.equal(calls.Codex, 4, 'a failure waits thirty minutes');
  answer = () => undefined;
  const none = await at(66);
  assert.equal(calls.Codex, 5);
  assert.deepEqual([none.state, none.checkedAt, none.groups], ['unavailable', null, []]);
  assert.match(none.message, /may be signed out or using an API key/);
  await at(95.9);
  assert.equal(calls.Codex, 5);
  answer = () => usage.parseCodex(codexReply({ primary: codexWindow(100, 10080, (start + 200 * minute) / 1000), rateLimitReachedType: 'primary' }), now);
  assert.equal((await at(96)).blocked, true);
  await at(195);
  assert.equal(calls.Codex, 7);
  const reset = await at(200);
  assert.equal(calls.Codex, 7);
  assert.deepEqual([reset.groups[0].limits[0].used, reset.blocked], [null, false], 'a passed reset hides the old figure');
  now = start + 300 * minute;
  answer = () => new Promise(() => {});
  const old = service.view();
  assert.deepEqual([old.checking, old.services[0].stale, old.services[0].groups.length], [true, true, 1]);
});

test('a clock moving back still checks once without repeating', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-usage-clock-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const minute = 60_000, start = Date.parse('2030-01-01T01:00:00Z');
  let now = start;
  let fails = false;
  const calls = fakeUsage(t, { Codex: () => {
    if (fails) throw Error('offline');
    return usage.parseCodex(codexReply({ primary: codexWindow(20, 10080), secondary: null }), now);
  } });
  const service = new usage.Usage(path.join(dir, 'usage'), () => now);
  service.view();
  await settle();
  assert.equal(calls.Codex, 1);
  // Automatic check after the clock moves back.
  now = start - 30 * minute;
  service.view();
  await settle();
  assert.equal(calls.Codex, 2, 'an earlier clock triggers one automatic check');
  service.view();
  await settle();
  assert.equal(calls.Codex, 2, 'it does not repeat immediately');
  now = start - 20.1 * minute;
  service.view();
  await settle();
  assert.equal(calls.Codex, 2, 'normal 10-minute wait applies after recovery');
  now = start - 20 * minute;
  service.view();
  await settle();
  assert.equal(calls.Codex, 3);
  // Refresh after the clock moves back.
  now = start - 50 * minute;
  service.view(true);
  await settle();
  assert.equal(calls.Codex, 4, 'an earlier clock allows Refresh');
  service.view(true);
  await settle();
  assert.equal(calls.Codex, 4, 'Refresh does not repeat immediately');
  now = start - 49.1 * minute;
  service.view(true);
  await settle();
  assert.equal(calls.Codex, 4, 'normal 1-minute Refresh wait applies after recovery');
  now = start - 49 * minute;
  service.view(true);
  await settle();
  assert.equal(calls.Codex, 5);
  // A check that fails after the clock moves back still waits thirty minutes.
  fails = true;
  for (const [minutes, count] of [[-90, 6], [-90, 6], [-60.1, 6], [-60, 7]]) {
    now = start + minutes * minute;
    service.view();
    await settle();
    assert.equal(calls.Codex, count, 'after a failure, at ' + minutes + ' minutes');
  }
});

test('the usage address needs a sign-in and returns only the allowed fields', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-usage-api-'));
  const logged = [];
  for (const method of ['log', 'warn', 'error']) t.mock.method(console, method, (...args) => logged.push(args.join(' ')));
  const calls = fakeUsage(t, {
    Claude: () => usage.parseClaude(claudeReply(claudeLimits)),
    Codex: () => usage.parseCodex(codexReply({ primary: codexWindow(35, 10080), secondary: null })),
    Antigravity: () => { throw Error(secretText + account); },
  });
  const h = await startHost({ dir, root: dir, port: 0 });
  t.after(() => { h.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const [origin, token] = h.url.split('/#desktop=');
  const ask = (key, method = 'GET') => fetch(origin + '/api/usage', { method,
    headers: key ? { Authorization: 'Bearer ' + key } : {}, body: method === 'POST' ? '{}' : undefined });
  for (const method of ['GET', 'POST']) for (const key of ['', 'wrong']) assert.equal((await ask(key, method)).status, 401);
  assert.deepEqual(calls, { Claude: 0, Codex: 0, Antigravity: 0 }, 'a refused request starts nothing');
  const post = (route, body, key) => fetch(origin + route, { method: 'POST', body: JSON.stringify(body),
    headers: key ? { Authorization: 'Bearer ' + key } : {} });
  const { code } = await (await post('/api/pair', {}, token)).json();
  const phone = (await (await post('/api/redeem', { code })).json()).token;
  await Promise.all([ask(token), ask(phone), ask(token, 'POST'), ask(phone, 'POST')]);
  const response = await ask(phone);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const text = await response.text(), reply = JSON.parse(text);
  assert.deepEqual(calls, { Claude: 1, Codex: 1, Antigravity: 1 });
  assert.deepEqual(reply.services.map((s) => [s.id, s.state]), [['claude', 'ok'], ['codex', 'ok'], ['antigravity', 'failed']]);
  const keys = (rows) => [...new Set(rows.flatMap(Object.keys))].sort();
  assert.deepEqual(keys([reply]), ['checking', 'now', 'services']);
  assert.deepEqual(keys(reply.services), ['blocked', 'checkedAt', 'groups', 'id', 'message', 'name', 'short', 'stale', 'state']);
  const groups = reply.services.flatMap((s) => s.groups);
  assert.deepEqual(keys(groups), ['limits', 'name']);
  assert.deepEqual(keys(groups.flatMap((g) => g.limits)), ['idle', 'kind', 'label', 'resetsAt', 'scope', 'short', 'used']);
  for (const secret of [secretText, account, planName, 'synthetic', 'credits', 'spent'])
    assert.ok(!text.includes(secret) && !logged.join().includes(secret), secret);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'usage')), [], 'nothing is saved');
  // Nothing is shown for a program that is not installed.
  usage.providers.installed = () => false;
  assert.deepEqual(new usage.Usage(dir).view().services, []);
});

// A stand-in for each service's program. It records its process ID, arguments and input.
const standIn = `
const fs = require('node:fs'), [log, mode, ...args] = process.argv.slice(1);
const note = (text) => fs.appendFileSync(log, text + '\\n');
note('pid ' + process.pid); note('args ' + JSON.stringify(args));
const say = (value) => process.stdout.write(JSON.stringify(value) + '\\n');
if (mode === 'hang' || mode === 'stay') {
  const child = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' });
  note('pid ' + child.pid); setInterval(() => {}, 1000);
}
if (mode === 'exit') process.exit(3);
if (mode === 'print') { process.stdout.write(process.env.USAGE_REPLY); }
else if (mode === 'flood') setInterval(() => process.stdout.write('x'.repeat(65536)), 1);
else require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  note('in ' + line);
  if (mode === 'hang') return;
  const message = JSON.parse(line);
  if (message.method === 'initialize') { say({ method: 'notice' }); say({ id: 1, result: {} }); }
  else if (message.id === 2 || message.type === 'user') { process.stdout.write('not json\\n'); say(JSON.parse(process.env.USAGE_REPLY)); }
});`;
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function ended(log) {
  const pids = fs.readFileSync(log, 'utf8').split('\n').filter((line) => line.startsWith('pid ')).map((line) => Number(line.slice(4)));
  assert.ok(pids.length);
  for (let i = 0; i < 100 && pids.some(alive); i++) await new Promise((resolve) => setTimeout(resolve, 50));
  return !pids.some(alive);
}

test('usage programs are asked once, and every process ends after a reply, a failure, a time limit or a close', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-usage-cli-'));
  t.after(() => { delete process.env.USAGE_REPLY; fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); });
  let count = 0;
  const run = (read, mode, reply, { signal = new AbortController().signal, timeout = 15000 } = {}) => {
    const log = path.join(dir, 'log-' + count++);
    process.env.USAGE_REPLY = typeof reply === 'string' ? reply : JSON.stringify(reply);
    const result = read({ executable: process.execPath, args: ['-e', standIn, '--', log, mode] }, dir, signal, timeout);
    result.catch(() => {}); // Several run at once, and each is checked below.
    return { result, log, text: () => fs.readFileSync(log, 'utf8') };
  };
  const { readClaude, readCodex, readAntigravity } = usage;

  const claude = run(readClaude, 'reply', claudeReply(claudeLimits));
  assert.equal((await claude.result).groups[0].limits.length, 3);
  assert.match(claude.text(), /"--safe-mode","--no-session-persistence"/);
  assert.deepEqual(claude.text().split('\n').filter((line) => line.startsWith('in ')).map((line) => JSON.parse(line.slice(3)).message.content[0].text), ['/usage']);
  const codex = run(readCodex, 'reply', { id: 2, result: codexReply({ primary: codexWindow(35, 10080), secondary: null }) });
  assert.deepEqual(brief(await codex.result), [['weekly', 'Weekly', 35]]);
  assert.deepEqual(codex.text().split('\n').filter((line) => line.startsWith('in ')).map((line) => JSON.parse(line.slice(3)).method),
    ['initialize', 'initialized', 'account/rateLimits/read']);
  const agy = run(readAntigravity, 'print', antigravityReply({ name: 'Gemini Models', buckets: [geminiWeekly] }));
  assert.deepEqual(brief(await agy.result), [['weekly', 'Weekly', 30]]);
  assert.match(agy.text(), /args \["usage","--json"\]/);
  const refused = run(readCodex, 'reply', { id: 2, error: { message: secretText } });
  assert.equal(await refused.result, undefined);
  const signedOut = run(readClaude, 'reply', { type: 'result' });
  assert.equal(await signedOut.result, undefined);

  // A reply from a model means the check is spending the operator's allowance, so it stops.
  const model = run(readClaude, 'stay', { type: 'assistant', message: { model: 'real-model' }, usage_report: {} });
  const badJson = run(readAntigravity, 'print', 'not json');
  const crashed = run(readCodex, 'exit', {});
  const hung = run(readClaude, 'hang', {}, { timeout: 1500 });
  const flood = run(readAntigravity, 'flood', {});
  const missing = readCodex({ executable: path.join(dir, 'absent-program'), args: [] }, dir, new AbortController().signal);
  missing.catch(() => {});
  await assert.rejects(model.result, /A model answered/);
  await assert.rejects(badJson.result);
  await assert.rejects(crashed.result, /without a reply/);
  await assert.rejects(hung.result, /too long/);
  await assert.rejects(flood.result, /reply was too long/);
  await assert.rejects(missing);
  // A program that answers but stays open is ended too.
  const stays = run(readClaude, 'stay', claudeReply(claudeLimits));
  await stays.result;
  const closing = new AbortController();
  const open = run(readCodex, 'hang', {}, { signal: closing.signal });
  const lingering = run(readClaude, 'stay', claudeReply(claudeLimits), { signal: closing.signal });
  await lingering.result;
  for (let i = 0; i < 100 && !(fs.existsSync(open.log) && /in /.test(open.text())); i++) await new Promise((resolve) => setTimeout(resolve, 50));
  closing.abort();
  await assert.rejects(open.result, /closing/);
  for (const [name, job] of Object.entries({ claude, codex, agy, refused, signedOut, model, badJson, crashed, hung, flood, stays, open, lingering }))
    assert.ok(await ended(job.log), name + ' left a process running');
});

test('closing the host stops a usage check', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-usage-close-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let signal;
  fakeUsage(t, { Claude: (_cwd, given) => { signal = given; return new Promise(() => {}); } });
  const h = await startHost({ dir, root: dir, port: 0 });
  const [origin, token] = h.url.split('/#desktop=');
  await fetch(origin + '/api/usage', { headers: { Authorization: 'Bearer ' + token } });
  assert.equal(signal.aborted, false);
  h.close();
  assert.equal(signal.aborted, true);
});

test('a page asks for usage only while it is visible, and ages its figures without the host', async () => {
  const nodes = {}, events = {};
  let now = Date.parse('2030-01-01T00:00:00Z'), tick, online = true, checking = false;
  const requests = [];
  const element = () => ({ attributes: {}, innerHTML: '', textContent: '', addEventListener() {}, contains: () => false,
    setAttribute(name, value) { this.attributes[name] = value; } });
  const document = { hidden: true, querySelector: (selector) => nodes[selector] ??= element(),
    addEventListener: (name, fn) => { events[name] = fn; } };
  class Clock extends Date { static now() { return now; } }
  const ctx = { document, window: { addEventListener() {} }, Date: Clock, setInterval: (fn) => { tick = fn; } };
  require('node:vm').runInNewContext(fs.readFileSync(path.join(__dirname, '../web/usage.js'), 'utf8') + '\nglobalThis.meters = CaptainUsage;', ctx);
  const checkedAt = now, hostAhead = 3600_000; // The host's clock can differ from the phone's.
  ctx.meters.start(async (body, route) => {
    requests.push([body === undefined ? 'GET' : 'POST', route]);
    if (!online) throw Error('offline');
    return { now: now + hostAhead, checking, services: [{ id: 'codex', name: 'Codex', short: 'Cx', state: 'ok', checkedAt: checkedAt + hostAhead,
      stale: false, blocked: false, message: '', groups: [{ name: '', limits: [{ kind: 'weekly', label: 'Weekly', short: 'wk', scope: '',
        used: 85, resetsAt: checkedAt + hostAhead + 40 * 60_000, idle: false }] }] }] };
  });
  const pass = async (minutes) => { now = checkedAt + minutes * 60_000; tick(); await settle(); };
  const bar = () => nodes['#usage > summary'].innerHTML;
  await pass(5);
  assert.equal(requests.length, 0, 'a hidden page asks for nothing');
  document.hidden = false;
  events.visibilitychange();
  await settle();
  assert.deepEqual(requests, [['GET', '/api/usage']]);
  assert.match(bar(), /usage-state warn.*85%/);
  await pass(5.9);
  assert.equal(requests.length, 1);
  await pass(6);
  assert.equal(requests.length, 2);
  checking = true;
  await pass(7);
  await pass(7.05);
  assert.equal(requests.length, 4, 'it asks again soon while a check runs');
  online = false;
  await pass(24);
  assert.match(bar(), /85%/);
  await pass(26);
  assert.match(bar(), /usage-bar stale.*26m/);
  assert.doesNotMatch(bar(), /warn|>85%/);
  await pass(40);
  assert.match(bar(), /—/);
  assert.doesNotMatch(bar() + nodes['.usage-body'].innerHTML, /85/);
  assert.match(nodes['#usage > summary'].attributes['aria-label'], /Codex unavailable/);
  // The page's own clock moves back: it asks once, then keeps its normal pace.
  const before = requests.length;
  for (const [minutes, count] of [[-30, 1], [-29.1, 1], [-29, 2]]) {
    await pass(minutes);
    assert.equal(requests.length - before, count, 'after the clock moves back, at ' + minutes + ' minutes');
  }
});

test('any limit at 80% or more without its own bar warns once with an icon and spoken text', async () => {
  const nodes = {}, events = {};
  const now = Date.parse('2030-01-01T00:00:00Z'), resetsAt = now + 60 * 60_000;
  let services = [];
  const element = () => ({ attributes: {}, innerHTML: '', textContent: '', addEventListener() {}, contains: () => false,
    setAttribute(name, value) { this.attributes[name] = value; } });
  const document = { hidden: false, querySelector: (selector) => nodes[selector] ??= element(),
    addEventListener: (name, fn) => { events[name] = fn; } };
  class Clock extends Date { static now() { return now; } }
  const ctx = { document, window: { addEventListener() {} }, Date: Clock, setInterval() {} };
  require('node:vm').runInNewContext(fs.readFileSync(path.join(__dirname, '../web/usage.js'), 'utf8') + '\nglobalThis.meters = CaptainUsage;', ctx);
  ctx.meters.start(async () => ({ now, checking: false, services }));
  await settle(); // Starting asks once by itself, and a second request would be skipped until that ends.
  const show = async (next) => { services = next; await ctx.meters.poll(); return {
    html: nodes['#usage > summary'].innerHTML,
    label: nodes['#usage > summary'].attributes['aria-label'],
    icons: (nodes['#usage > summary'].innerHTML.match(/<svg /g) || []).length,
  }; };
  const make = (name, short, limits) => ({ id: name.toLowerCase(), name, short, state: 'ok', checkedAt: now,
    stale: false, blocked: false, message: '', groups: [{ name: '', limits }] });
  const entry = (kind, label, short, used, scope = '') => ({ kind, label, short, scope, used, resetsAt, idle: false });

  // Codex: weekly bar at 2% plus an unnamed 30-day limit at 95% (no bar of its own).
  const codex = await show([make('Codex', 'Cx', [
    entry('weekly', 'Weekly', 'wk', 2),
    entry('other', '30-day', '30d', 95),
  ])]);
  assert.equal(codex.icons, 1, 'unnamed hidden 95% limit shows a warning icon');
  assert.match(codex.html, /usage-state warn/);
  assert.match(codex.label, /Codex weekly 2 percent used, 30-day 95 percent used/);

  // Claude: separately named weekly limit still warns.
  const claude = await show([make('Claude', 'Cl', [
    entry('session', 'Session · 5-hour', '5h', 10),
    entry('weekly', 'Weekly', 'wk', 20),
    entry('weekly', 'Weekly · Example', 'wk', 83, 'Example'),
  ])]);
  assert.equal(claude.icons, 1, 'scoped weekly limit still shows a warning icon');
  assert.match(claude.label, /Weekly · Example 83 percent used/);

  // A limit that already has its own bar does not warn twice.
  const single = await show([make('Codex', 'Cx', [
    entry('weekly', 'Weekly', 'wk', 85),
  ])]);
  assert.equal(single.icons, 1, 'shown 85% bar warns only once');
  assert.equal((single.label.match(/85 percent used/g) || []).length, 1, 'shown 85% bar is spoken only once');
  const pair = await show([make('Codex', 'Cx', [
    entry('weekly', 'Weekly', 'wk', 85),
    entry('other', '30-day', '30d', 95),
  ])]);
  assert.equal(pair.icons, 1, 'a bar and a hidden limit share one warning icon');
  assert.match(pair.label, /Codex weekly 85 percent used, 30-day 95 percent used\. Show/, 'each limit is spoken once');
});
