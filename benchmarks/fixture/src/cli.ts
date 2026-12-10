#!/usr/bin/env node
import { normalizeKey } from './utils/strings.js';

const raw = process.argv[2] ?? 'hello world';
console.log(normalizeKey(raw));
