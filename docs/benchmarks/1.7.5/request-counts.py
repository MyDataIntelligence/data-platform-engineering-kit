"""Replay the same targeted API fixtures against source trees for 1.7.4 and 1.7.5.

Run on Linux from an isolated directory, with prepared cli/node_modules on
the 1.7.5 tree (npm ci). The lock graph must agree. Neither source tree
is changed. Git, npm and Node must be on PATH. The fixture never contacts
a service. These are counts, not a latency or model benchmark.
"""
from pathlib import Path
import argparse, csv, hashlib, io, json, os, re, shutil, subprocess as sp, sys, tempfile

# Source lines in the 1.7.5 fixtures. Only the title and request-count
# assertions are replaced. The expected functional result is shared.
# The separate local-only safety probes record both outcomes directly.
SCENARIOS={
    'pr-tldr':([777,791,833],{
        785:'capture("current-"+argv[0],s.calls);',
        802:'capture("concurrent-"+argv[0],s.calls);',
        840:'capture("no-summary-three-checks",s.calls);'}),
    'prThreads':([195],{
        200:'capture("repeated-review",calls);',201:'',202:''}),
    'story-flow':([146,320],{
        161:'capture("start-across-projects",r.calls);',
        329:'capture("finish-across-projects",r.calls);'}),
    'status-current-build':([67],{
        74:'capture("delivery-two-checks",calls);'}),
    'pr-story-link':([126],{
        143:'capture("new-branch-link",calls);'}),
    'browse-change-pr':([56],{
        83:'capture("browse-push-and-pr",w.calls);'}),
    'pr-create-choice':([112,126],{
        120:'const code=await t.run("create", "main", "--draft");',
        121:'capture("local-"+kind,t.calls,{code,writes:t.writes().length,',
        122:'sameRefs:JSON.stringify(t.refs())===JSON.stringify(before),',
        123:'warning:/no commits ahead.*local changes.*dpek commit --pr/i.test(t.errs.join(" "))});',
        134:'capture("committed-plus-local",t.calls);\n  });'})}
NAMES=set(('current-wait current-pipeline concurrent-wait concurrent-pipeline no-summary-three-checks '
           'repeated-review start-across-projects finish-across-projects delivery-two-checks '
           'new-branch-link browse-push-and-pr local-staged local-unstaged local-untracked committed-plus-local').split())
EXTRA=r"""
import { appendFileSync as keepCount } from "node:fs";
function capture(id: string,calls: {method:string,url:string}[],result:Record<string,unknown>={}) {
  const events=calls.map(c=>{
    const url=new URL(c.url);
    const path=url.pathname.toLowerCase();
    const kind=[
      ["/states$","states"], ["/refs$","refs"], ["/iterations$","iterations"],
      ["/threads$","threads"], ["/pullrequests/[0-9]+$","pr"],
      ["/items$","items"], ["/policy/configurations$","policy-config"],
      ["/repositories/[^/]+$","repo"], ["/policy/evaluations$","policies"]
    ].find(([pattern])=>new RegExp(pattern).test(path))?.[1] || "other";
    return c.method+" "+kind;
  });
  keepCount(process.env.DPEK_COUNTER_RESULT!, JSON.stringify({id,events,result})+"\n");
}
"""
def digest(data):
    return hashlib.sha256(data).hexdigest()
def patch(test,text,full):
    lines=text.splitlines()
    titles,replace=SCENARIOS[test]
    for num in titles:
        line=lines[num-1]
        assert 'it(' in line or '])(' in line
        idx=line.index('("')+2
        lines[num-1]=line[:idx]+'request-count | '+line[idx:]
    for num,new in replace.items():
        assert 'expect(' in lines[num-1] or num==134 and lines[num-1].strip()=='});'
        lines[num-1]='    '+new
    if full and test in ('pr-story-link','browse-change-pr'):
        # The shipped fixture has a 404 for configuration. Give the same
        # successful answers to both builds as a separate observation.
        policy=r'    { match: /\/policy\/configurations\?/, respond: () => { ++policiesRead; return {body:{value:[],count:0}}; } },'
        if test=='pr-story-link':
            assert 'const { fn, calls }' in lines[127]
            lines[127]='    let policiesRead=0;\n'+lines[127]+'\n'+policy+r'''
      { match: /\/repositories\/test-repo\?/, respond: () => ({body:{id:"test-repo",defaultBranch:"refs/heads/main"}}) },'''
            lines[142]=lines[142].replace(',calls);',',calls,{policiesRead});')
        else:
            assert 'repo-a' in lines[30] and 'defaultBranch' in lines[30]
            lines[30]=lines[30].replace('defaultBranch:', 'id:"repo-a", defaultBranch:')+'\n'+policy
            lines[0]='let policiesRead=0;\n'+lines[0]
            lines[82]=lines[82].replace(',w.calls);',',w.calls,{policiesRead});')
    return '\n'.join(lines)+'\n'+EXTRA
def lock(root,version):
    data=json.loads((root/'cli/package-lock.json').read_bytes())
    assert data.pop('version')==data['packages'][''].pop('version')==version
    return data
def archive(source,target):
    # Both trees are local checkouts. Extract only tracked source in a fresh directory.
    revision=sp.check_output(['git','-C',source,'rev-parse','HEAD'],text=True).strip()
    assert re.fullmatch('[a-f0-9]{40}',revision)
    assert not sp.check_output(['git','-C',source,'status','--porcelain','--untracked-files=no'])
    with tempfile.TemporaryFile(dir=target.parent) as tmp:
        sp.run(['git','-C',source,'archive',revision],check=True,stdout=tmp)
        tmp.seek(0)
        sp.run(['tar','-x','--no-same-owner','--no-same-permissions','-C',target],check=True,stdin=tmp)
    return revision
def setup(sources,tmp,full):
    assert lock(sources[0],'1.7.4')==lock(sources[1],'1.7.5')
    meta={}
    files=[]
    for test in SCENARIOS:
        p=Path('cli/test/'+test+'.test.ts')
        content=patch(test,(sources[1]/p).read_text(),full)
        files.append((p,content))
    for role,src in zip(('baseline','candidate'),sources):
        root=tmp/role
        root.mkdir()
        revision=archive(src,root)
        for p,body in files:(root/p).write_text(body)
        for p,_ in files:assert (root/p).read_bytes()==(tmp/'baseline'/p).read_bytes()
        meta[role]=dict(revision=revision,fixtures={p.name:digest(body.encode()) for p,body in files})
    return meta
def measure(tmp,role,output,env):
    root=tmp/role
    cli=root/'cli'
    tmpdir=tmp/(role+'-tmp')
    tmpdir.mkdir()
    raw=tmp/(role+'.jsonl')
    env=dict(env,TMPDIR=str(tmpdir),HOME=str(tmpdir),DPEK_COUNTER_RESULT=str(raw))
    result=output/(role+'.log')
    tests=['test/'+test+'.test.ts' for test in SCENARIOS]
    cmd=['bwrap','--unshare-net','--die-with-parent','--ro-bind','/','/','--dev','/dev','--proc','/proc',
         '--bind',str(tmp),str(tmp),'--chdir',str(cli),'--','node','node_modules/vitest/vitest.mjs',
         'run','--minWorkers=1','--maxWorkers=1','--no-file-parallelism','--testNamePattern','request-count [|]',*tests]
    with result.open('xb') as log:
        proc=sp.run(cmd,cwd=cli,env=env,stdout=log,stderr=sp.STDOUT,timeout=240)
    if raw.is_file():shutil.copyfile(raw,output/raw.name)
    proc.check_returncode()
    return collect(output,role)
def collect(output,role):
    rows={}
    for s in (output/(role+'.jsonl')).read_text().splitlines():
        r=json.loads(s)
        key=r['id']
        assert key in NAMES and key not in rows
        assert all(re.fullmatch(r'(GET|POST|PUT|PATCH|DELETE) [a-z-]+',a) for a in r['events'])
        changes=r['result']
        if key.startswith('local-'):
            assert changes['writes']==sum(not x.startswith('GET ') for x in r['events'])
            if role=='candidate':assert changes==dict(code=1,writes=0,sameRefs=True,warning=True)
        elif changes:
            assert key in ('new-branch-link','browse-push-and-pr') and changes=={'policiesRead':r['events'].count('GET policy-config')}
        else:assert not changes
        rows[key]=r
    assert set(rows)==NAMES
    return rows
def calculate(rows):
    csvout=io.StringIO(newline='')
    writer=csv.writer(csvout,lineterminator='\n')
    writer.writerow(['case','1.7.4 requests','1.7.5 requests','1.7.4 GET','1.7.5 GET','1.7.4 other','1.7.5 other'])
    details={}
    for key in sorted(NAMES):
        a,b=[side[key] for side in rows]
        totals=[len(r['events']) for r in (a,b)]
        gets=[sum(x.startswith('GET ') for x in r['events']) for r in (a,b)]
        other=[t-g for t,g in zip(totals,gets)]
        writer.writerow([key,*totals,*gets,*other])
        if not key.startswith('local-'):
            assert [x for x in a['events'] if not x.startswith('GET ')]==[x for x in b['events'] if not x.startswith('GET ')]
        routes=set(a['events']+b['events'])
        details[key]=dict(totals=totals,gets=gets,other=other,observed=[a['result'],b['result']],
                          routes={q:[r['events'].count(q) for r in (a,b)] for q in sorted(routes)})
    return {'counts.csv':csvout.getvalue(),'results.json':json.dumps(details,indent=2,sort_keys=True)+'\n'}
def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action',choices=['plan','run','verify'])
    parser.add_argument('baseline',type=Path)
    parser.add_argument('candidate',type=Path)
    parser.add_argument('output',type=Path)
    parser.add_argument('--policy-success',action='store_true',help='Supply successful responses for the separate policy probes')
    args=parser.parse_args()
    roots=[x.resolve() for x in (args.baseline,args.candidate)]
    output=args.output.resolve()
    with tempfile.TemporaryDirectory(prefix='dpek-read-count-') as name:
        tmp=Path(name)
        meta=setup(roots,tmp,args.policy_success)
        info=json.dumps(meta,sort_keys=True,indent=2)+'\n'
        if args.action=='plan':
            print(len(SCENARIOS),'test files,',len(NAMES),'comparisons, adapted fixture list',digest(info.encode()))
            return
        if args.action=='run':
            output.mkdir()
            (output/'fixtures.json').write_text(info)
            env=dict(PATH=os.environ['PATH'],LANG='C.UTF-8',TZ='UTC',CI='true',NO_COLOR='1',
                     GIT_CONFIG_GLOBAL='/dev/null',GIT_CONFIG_NOSYSTEM='1',GIT_TERMINAL_PROMPT='0')
            for role in meta:
                shutil.copytree(roots[1]/'cli/node_modules',tmp/role/'cli/node_modules',symlinks=True,
                                ignore=shutil.ignore_patterns('.vite','.vite-temp','.dpek','.cache'))
                measure(tmp,role,output,env)
        assert info==(output/'fixtures.json').read_text()
        rows=[collect(output,role) for role in meta]
        for side in rows:
            for key in ('new-branch-link','browse-push-and-pr'):
                assert ('policiesRead' in side[key]['result'])==args.policy_success
        products=calculate(rows)
        for file,body in products.items():
            path=output/file
            if args.action=='run':
                with path.open('x') as out:out.write(body)
            assert path.read_text()==body
        print(len(NAMES),'paired fixtures',digest(products['results.json'].encode()))
if __name__=='__main__':
    assert __debug__ and sys.flags.isolated and sys.flags.dont_write_bytecode
    os.umask(0o077)
    main()
