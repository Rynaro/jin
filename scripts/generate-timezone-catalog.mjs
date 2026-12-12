#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const sourcePath = process.argv[2];
if (!sourcePath) throw new Error('Usage: node scripts/generate-timezone-catalog.mjs /path/to/chrono-tz/src/prebuilt/timezones.rs');
const source = readFileSync(sourcePath, 'utf8');
const variantsStart = source.indexOf('pub static TZ_VARIANTS');
const names = new Map([...source.matchAll(/Tz::([A-Za-z0-9_]+) => "([^"]+)",/g)]
  .map(([, variant, name]) => [variant, name]));
const variants = source.slice(variantsStart, variantsStart + 50_000)
  .match(/Tz::([A-Za-z0-9_]+),/g)?.map(entry => entry.slice(4, -1)) ?? [];
const zones = variants.map(variant => names.get(variant));
if (zones.length !== 597 || zones.some(zone => !zone)) throw new Error(`Expected 597 complete chrono-tz entries, received ${zones.length}.`);
writeFileSync(resolve('jin-gui/src/lib/timezones/catalog.json'), `${JSON.stringify(zones, null, 2)}\n`);
