const fs = require('fs');
const path = require('path');
const dbPath = path.join(__dirname, 'data', 'dev.db');
console.log('dbPath', dbPath);
console.log('exists', fs.existsSync(dbPath));
const stat = fs.statSync(dbPath);
console.log('size', stat.size);
const buf = fs.readFileSync(dbPath, {start: 0, end: 15});
console.log('header', buf.toString('hex'));
