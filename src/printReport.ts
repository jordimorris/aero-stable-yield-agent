import { loadPaperLedger, writeAccuracyReport } from './ledger/paperLedger.js';
import { readFileSync } from 'node:fs';

const ledger = loadPaperLedger();
const { mdPath } = writeAccuracyReport(ledger);
console.log(readFileSync(mdPath, 'utf8'));
