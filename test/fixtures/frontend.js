const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '../../public');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const modules = [...html.matchAll(/<script src="\/ui\/([\w-]+)\.js"><\/script>/g)].map((match) => match[1]);

module.exports = function loadFrontend(context, names = modules) {
  for (const name of names) {
    const filename = path.join(root, 'ui', name + '.js');
    vm.runInContext(fs.readFileSync(filename, 'utf8'), context, { filename });
  }
};
