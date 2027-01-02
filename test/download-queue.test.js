const test = require('node:test');
const assert = require('node:assert/strict');
const { createDownloads, queueState } = require('../lib/download-queue');
const { createHealth } = require('../lib/health');
const services = {
  sonarr: { id: 'sonarr', type: 'series', label: 'TV' },
  radarr: { id: 'radarr', type: 'movie', label: 'Movies' },
};

test('pending imports reflect warnings, not completed client transfers', () => {
  const row = { status: 'completed', trackedDownloadState: 'importPending' };
  const client = { state: 'stoppedUP', progress: 1 };
  assert.equal(queueState(row, client), 'importPending');
  assert.equal(queueState({ ...row, trackedDownloadStatus: 'warning' }, client), 'importBlocked');
  assert.equal(queueState({ ...row, trackedDownloadStatus: 'error' }, client), 'failed');
  assert.equal(queueState({ ...row, trackedDownloadState: 'importing' }, client), 'importing');
  assert.equal(queueState({ status: 'downloading' }, { state: 'stoppedDL' }), 'paused');
});

test('later pages, missing queues and client leftovers are reconciled on every read', async () => {
  let records = [
    { id: 1, downloadId: 'OLD', trackedDownloadState: 'imported' },
    {
      id: 2,
      title: 'Example',
      downloadId: 'NEW',
      status: 'completed',
      trackedDownloadStatus: 'warning',
      trackedDownloadState: 'importPending',
      statusMessages: [{ title: 'Example', messages: ['Sample file', 'Other reason'] }],
    },
  ];
  let offline = false;
  const api = async (s, path) => {
    if (s.id === 'radarr') return { status: offline ? 503 : 200, data: { records: [] } };
    const page = Number(new URL(path, 'http://fixture').searchParams.get('page'));
    return { status: 200, data: { totalRecords: records.length, records: records.slice(page - 1, page) } };
  };
  const qbit = async () => ({
    status: 200,
    data: ['old', 'new', 'gone'].map((hash) => ({
      hash,
      name: 'Job',
      progress: 1,
      state: 'stoppedUP',
      category: 'radarr',
      eta: 8640000,
    })),
  });
  const { downloadSnapshot, publicDownloads } = createDownloads({ api, services, qbit });
  const snapshot = await downloadSnapshot();
  assert.equal(snapshot.rows.length, 1);
  const [item] = publicDownloads(snapshot).rows;
  assert.equal(item.id, 'sonarr-2');
  assert.equal(item.eta, 0);
  assert.equal(item.progress, 100);
  assert.equal(item.importing, false);
  assert.equal(item.error, 'Sample file; Other reason');
  assert.equal(item.canReplace, false);
  assert.equal(item.canDelete, true);
  assert.equal('downloadId' in item, false);
  records = [];
  assert.deepEqual((await downloadSnapshot()).rows, []);
  offline = true;
  assert.deepEqual((await downloadSnapshot()).unavailable, ['radarr']);
});

test('metadata and version notices stay upstream while operational failures retain their controls', async () => {
  const api = async (s, path) => ({
    status: 200,
    data: path.endsWith('/health')
      ? [
          { source: 'UpdateCheck', message: 'Available version 4' },
          { message: 'New update is available: v1' },
          { source: 'RemovedMovieCheck', message: 'Old title' },
          { message: 'Release ID changed on IMDb' },
          { source: 'ImportListStatusCheck', message: 'IMDb import list unavailable' },
          { message: 'Indexers are unavailable' },
          { message: 'TMDB authentication failed' },
        ]
      : path.includes('/queue')
        ? { records: [] }
        : {},
  });
  const { operationalHealth, health } = createHealth({
    services: { radarr: services.radarr },
    api,
    diskStatus: async () => ({ low: true, freeGb: 2, freePercent: 1 }),
  });
  const normal = await health();
  assert.deepEqual(
    normal.alerts.map((a) => a.service),
    ['Storage', 'Movies', 'Movies'],
  );
  assert.match(normal.alerts[1].message, /Indexer/);
  assert.match(normal.alerts[2].message, /authentication/);
  const result = await operationalHealth(
    Promise.resolve({
      readOnly: true,
      unavailable: [],
      rows: [
        {
          id: 'radarr-5',
          title: 'Film',
          service: 'Movies',
          state: 'importBlocked',
          error: 'Not an upgrade',
          canDelete: true,
          canReplace: true,
        },
      ],
    }),
  );
  assert.equal(result.readOnly, true);
  assert.equal(result.alerts[3].message, 'Not an upgrade');
  assert.equal(result.alerts[3].controls.id, 'radarr-5');
  assert.equal(result.alerts[3].controls.canReplace, true);
});
