import { revisions, route } from './gate.mjs';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
const source = readFileSync(new URL('./gate.mjs', import.meta.url), 'utf8');
export function receipt(build, powered, caseId = 'gate-outage') {
  const gate = revisions[build](powered);
  const observed = {gate, route:route(gate)};
  const expected = powered ? {gate:'open',route:'Via the gate'} : {gate:'closed',route:'South detour'};
  const line = source.split('\n').findIndex(t => t.startsWith('  '+build+':')) + 1;
  return {build,caseId,powered,scene:'riverside',run:'outage-01',object:caseId==='gate-outage'?'main-gate':'east-gate',check:'gate-outage',observed,expected,pass: observed.gate===expected.gate && observed.route===expected.route,line,source:source.split('\n')[line-1]?.trim(),sha:createHash('sha256').update(source).digest('hex')};
}
