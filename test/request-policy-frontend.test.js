const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function loadPolicy() {
  const context = {window:{}, Date, JSON, Number, String, Object, FormData:class {}};
  context.window.window = context.window;
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../public/request-policy.js'), 'utf8'), context);
  return context.window.ProvisionarrRequestPolicy;
}

test('requester view states limits, resets, and allowance without owner delivery details', () => {
  const policy = loadPolicy();
  const html = policy.requesterMarkup({
    quota:{
      policy:{ownerExempt:false,active:{limit:5},windows:{hourly:{limit:1},twelveHours:{limit:null},twentyFourHours:{limit:4}}},
      usage:{active:{used:2,remaining:3},windows:{hourly:{used:1,remaining:0,resetAt:'2026-12-05T12:00:00.000Z'},twelveHours:{used:3,remaining:null},twentyFourHours:{used:4,remaining:0}}},
      pendingAllowanceRequest:{state:'pending',requestedItems:2,reason:'Family visit',delivery:{owner:'smtp_accepted',user:'queued'}}
    },
    requests:[{id:'mine',title:'A held movie',holdReason:'quota_reached'}]
  });
  assert.match(html, /Your request availability/);
  assert.match(html, /Past hour/);
  assert.match(html, /Resets/);
  assert.match(html, /Ask for an allowance/);
  assert.match(html, /Notification: queued/);
  assert.doesNotMatch(html, /smtp accepted/);
  assert.match(html, /A held movie/);
});

test('owner policy controls keep active cap separate and serialize blank rolling limits as null', () => {
  const policy = loadPolicy();
  const html = policy.settingsMarkup({userRequestLimitHourly:1,userRequestLimit12Hours:null,userRequestLimit24Hours:5});
  assert.match(html, /Active requests remain a separate cap/);
  assert.match(html, /name="userRequestLimitHourly"/);
  const data = policy.addSettingsToPayload({elements:{userRequestLimitHourly:{value:'2'},userRequestLimit12Hours:{value:' '},userRequestLimit24Hours:{value:'0'}}}, {userActiveRequestLimit:5});
  assert.deepEqual(data, {userActiveRequestLimit:5,userRequestLimitHourly:2,userRequestLimit12Hours:null,userRequestLimit24Hours:0});
});

test('per-user override maps blank to inherit and unlimited to null', () => {
  const policy = loadPolicy();
  const fields = {
    active:{value:'',checked:false},
    hourly:{value:'7',checked:false},
    twelveHours:{value:'',checked:true},
    twentyFourHours:{value:'0',checked:false}
  };
  const form = {querySelector(selector) {
    const match = selector.match(/data-user-quota-(?:unlimited|value)="([^"]+)"/);
    const key = match?.[1];
    return selector.includes('unlimited') ? fields[key] : fields[key];
  }};
  assert.deepEqual(JSON.parse(JSON.stringify(policy.parseUserQuota(form))), {active:'inherit',hourly:7,twelveHours:null,twentyFourHours:0});
});

test('owner allowance queue supports partial approval and exposes delivery state only to owner controls', () => {
  const policy = loadPolicy();
  const html = policy.ownerQueueMarkup([{id:'allow-1',requester:{displayName:'Sam'},requestedItems:3,reason:'A weekend marathon',revision:4,windows:['hourly'],delivery:{owner:'smtp_accepted'}}]);
  assert.match(html, /Sam/);
  assert.match(html, /Approve up to 3/);
  assert.match(html, /Owner email: smtp accepted/);
  assert.match(html, /data-allowance-decision="deny"/);
});
