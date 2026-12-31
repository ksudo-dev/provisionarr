const test = require('node:test');
const assert = require('node:assert/strict');
const {requestQueue, failureSummaries, failureEmails, FAILURE_BATCH_MS} = require('../lib/request-notifications');

test('finite episode requests ignore unrelated episodes and unmapped season packs', () => {
  const queue=[{seriesId:10,episodeId:1,status:'failed'},{seriesId:10,episodeId:2,status:'failed'},{seriesId:10,seasonNumber:1,status:'failed'},{seriesId:11,episodeId:1,status:'failed'}];
  assert.deepEqual(requestQueue({episodeIds:[1],allSeasons:true},{id:10},queue,true),[queue[0]]);
  assert.deepEqual(requestQueue({episodeIds:[]},{id:10},queue,true),[]);
});

const users = [{id: 'owner', role: 'owner'}, {id: 'a', role: 'user'}, {id: 'b', role: 'user'}];
const request = {id: 'request', service: 'TV', arrId: 10, title: 'Example Series', requestedBy: 'a', requestedSeason: 2, displayStatus: 'failed'};
const failed = (episodeId, seasonNumber = 2) => ({seriesId: 10, seasonNumber, episodeId, status: 'failed'});

test('season scope counts unique failed episodes and excludes unrelated seasons and series', () => {
  const queue = [failed(1), failed(2), failed(2), failed(3), failed(4, 3), {...failed(5), seriesId: 99}];
  const summaries = failureSummaries(requestQueue(request, {id: 10}, queue, true));
  assert.deepEqual(summaries, [{seasonNumber: 2, failedEpisodeCount: 3, unknownDownloadCount: 0}]);
});

test('TV failures batch for five minutes, email the owner once, and keep requesters separate', () => {
  const requests = [{...request, failureSummaries: failureSummaries([failed(1)])}, {...request, id: 'other', requestedBy: 'b', failureSummaries: failureSummaries([failed(1)])}];
  const initial = failureEmails(requests, users, {}, 0);
  assert.equal(initial.emails.length, 0);
  requests.forEach(item => { item.failureSummaries = failureSummaries([failed(1), failed(2), failed(3)]); });
  const summary = failureEmails(requests, users, initial.batches, FAILURE_BATCH_MS);
  assert.deepEqual(summary.emails.map(email => email.recipient.id).sort(), ['a', 'b', 'owner']);
  assert.ok(summary.emails.every(email => /Season 2/.test(email.subject) && /3 episodes failed/.test(email.text)));
  assert.equal(failureEmails(requests, users, JSON.parse(JSON.stringify(summary.batches)), FAILURE_BATCH_MS * 100).emails.length, 0);
  const recovered = failureEmails([], users, summary.batches, FAILURE_BATCH_MS * 101);
  const next = failureEmails(requests, users, recovered.batches, FAILURE_BATCH_MS * 102);
  assert.equal(next.emails.length, 0);
  assert.equal(failureEmails(requests, users, next.batches, FAILURE_BATCH_MS * 103).emails.length, 3);
});

test('unknown episode counts are disclosed and an upstream outage does not rearm sent summaries', () => {
  const requests = [{...request, failureSummaries: failureSummaries([{seriesId: 10, seasonNumber: 2, downloadId: 'pack', status: 'failed'}])}];
  const initial = failureEmails(requests, users, {}, 0);
  const sent = failureEmails(requests, users, initial.batches, FAILURE_BATCH_MS);
  assert.match(sent.emails[0].text, /episode count is unavailable/);
  assert.match(sent.emails[0].text, /1 additional download/);
  const outage = failureEmails([{...request, notificationUnavailable: true}], users, sent.batches, FAILURE_BATCH_MS * 2);
  assert.equal(outage.emails.length, 0);
  assert.equal(failureEmails(requests, users, outage.batches, FAILURE_BATCH_MS * 3).emails.length, 0);
});

test('movie failures include the owner even when a requester is missing', () => {
  const result = failureEmails([{service: 'Movies', arrId: 1, title: 'Example Movie', displayStatus: 'failed', requestedBy: 'deleted'}], users, {}, 0);
  assert.deepEqual(result.emails.map(email => email.recipient.id), ['owner']);
});
