const path = require('node:path');

// The fixture servers normally die by signal, before V8 can write their counters.
if (process.env.NODE_V8_COVERAGE && process.argv[1] === path.resolve(__dirname, '../server.js')) {
  process.once('SIGTERM', () => process.exit(0));
}
