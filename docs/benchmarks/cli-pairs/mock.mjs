// Isolated fake service for two authorized changes in a temporary project.
import { readFileSync, writeFileSync } from 'node:fs';
import { strict as assert } from 'node:assert';
const path = '/home/bench/state.json';
const state = JSON.parse(readFileSync(path, 'utf8'));
const base = '/ferron-test/test-project/_apis/git/repositories/test-repo';
const detail = base + '/pullrequests/42';
const threads = detail + '/threads';
const operator = { id: 'operator' };
let active = 0;
const note = () => writeFileSync(path, JSON.stringify(state));
globalThis.fetch = async (target, options = {}) => {
  const request = target instanceof Request ? target : new Request(target, options);
  const url = new URL(request.url);
  const p = url.pathname;
  const method = request.method;
  const { pr, thread } = state;
  state.calls.push([method, p]);
  state.peak = Math.max(state.peak, ++active);
  try {
    assert.equal(url.origin, 'https://dev.azure.com');
    if (state.delay)
      await new Promise(done => setTimeout(done, state.delay));
    let payload;
    if (method === 'GET') {
      if (p === detail)
        payload = pr;
      else if (p === base + '/refs') {
        assert.equal(url.searchParams.get('filter'), 'heads/main');
        payload = { value: [{ name: pr.sourceRefName, objectId: pr.lastMergeSourceCommit.commitId }] };
      }
      else if (p === threads)
        payload = { value: [thread] };
      else if (p === '/ferron-test/_apis/connectionData')
        payload = { authenticatedUser: operator };
      else
        throw new Error('unexpected GET ' + p);
    }
    else {
      const body = await request.json();
      if (method === 'PATCH' && p === detail) {
        assert.deepEqual(Object.keys(body), ['description']);
        assert.equal(pr.description, state.before);
        assert.equal(body.description, state.before + '\n' + state.observation + '\n');
        pr.description = body.description;
        payload = state.receipt === 'short' ? { pullRequestId: 42, description: pr.description } : pr;
      }
      else if (method === 'POST' && p === threads + '/7/comments') {
        assert.equal(thread.comments.length, 1);
        assert.equal(thread.status, 'active');
        assert.equal(body.content, state.answer);
        assert.ok(pr.description.includes(state.observation));
        payload = { id: 2, parentCommentId: 1, content: body.content, author: operator };
        thread.comments.push(payload);
      }
      else if (method === 'PATCH' && p === threads + '/7') {
        assert.equal(thread.comments.length, 2);
        assert.equal(thread.status, 'active');
        assert.equal(body.status, 'fixed');
        thread.status = body.status;
        payload = thread;
      }
      else
        throw new Error('unexpected write ' + p);
    }
    return Response.json(payload);
  }
  catch (e) {
    state.error = String(e.message).slice(0, 160);
    return Response.json({ message: state.error }, { status: 400 });
  }
  finally {
    active--;
    note();
  }
};
