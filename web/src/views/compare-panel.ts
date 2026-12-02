// Markup for the Before|After comparison view. Everything is derived from
// the two snapshots at call time; the view itself holds no state beyond
// which base snapshot the reviewer picked.

import { esc } from '../inspector.ts';
import { diffCodeLinks, diffLinks, diffNodeFields, evidenceCheckRows, compareChapters, type CheckRow, type CodeLinkDiff, type DiffState, type FieldDiff, type LinkDiff } from '../compare.ts';
import { type Node, type Version } from '../graph.ts';

const STATE_LABEL: Record<DiffState, string> = {
  added: 'added',
  removed: 'removed',
  changed: 'changed',
  unchanged: '',
};

function fieldRowsMarkup(rows: FieldDiff[]): string {
  const visible = rows.filter(row => row.state !== 'unchanged' || row.before);
  if (!visible.length) return '<p class="muted">No scalar fields recorded on either side.</p>';
  return `<table class="compare-table"><tbody>${visible.map(row => `<tr class="diff-${row.state}">
    <th>${esc(row.field)}</th>
    <td>${row.before ? esc(row.before) : '<span class="muted">—</span>'}</td>
    <td>${row.after ? esc(row.after) : '<span class="muted">—</span>'}</td>
    <td class="diff-state">${STATE_LABEL[row.state]}</td>
  </tr>`).join('')}</tbody></table>`;
}

function linkRowsMarkup(rows: LinkDiff[], captionFor: (versionId: string, nodeId: string) => string, beforeId: string, afterId: string): string {
  if (!rows.length) return '<p class="muted">No direct links on either side.</p>';
  return `<table class="compare-table"><tbody>${rows.map(row => {
    const caption = captionFor(row.state === 'added' ? afterId : beforeId, row.otherId);
    return `<tr class="diff-${row.state}">
      <th>${esc(row.direction)}</th>
      <td colspan="2">${esc(row.type)} · ${esc(caption)} <code>${esc(row.otherId)}</code>${row.edgeState === 'confirmed' || row.edgeState === 'declared' ? '' : ` <small>(${esc(row.edgeState)} — unconfirmed)</small>`}</td>
      <td class="diff-state">${STATE_LABEL[row.state]}</td>
    </tr>`;
  }).join('')}</tbody></table>`;
}

function codeLinkRowsMarkup(rows: CodeLinkDiff[]): string {
  if (!rows.length) return '<p class="muted">No code links on either side.</p>';
  const display = (key: string) => {
    try {
      const [path, symbol, language, revision] = JSON.parse(key) as string[];
      const meta = [language, revision ? `rev ${revision}` : ''].filter(Boolean).join(' · ');
      return `${path} :: ${symbol}${meta ? ` (${meta})` : ''}`;
    } catch {
      return key;
    }
  };
  return `<table class="compare-table"><tbody>${rows.map(row => `<tr class="diff-${row.state}">
    <td colspan="3"><code>${esc(display(row.key))}</code></td>
    <td class="diff-state">${STATE_LABEL[row.state]}</td>
  </tr>`).join('')}</tbody></table>`;
}

// The evidence strip: every check row from both snapshots, labeled with the
// snapshot the record lives in and the revision the check applies to. A
// record without a check is an absence ("No check recorded"), never an
// execution outcome; "Not run" is reserved for an identified check with no
// observed result.
export function checkStripMarkup(rows: CheckRow[]): string {
  if (!rows.length) return '<p class="muted">No evidence records linked to this object in either snapshot.</p>';
  const SUPPORT_LABEL: Record<string, string> = {
    confirmed: 'confirmed support',
    candidate: 'candidate association — unconfirmed',
    adjacent: 'adjacent context — not support',
  };
  return `<table class="compare-table check-strip"><thead><tr><th>Record</th><th>Revision</th><th>Method</th><th>Expected</th><th>Observed</th></tr></thead><tbody>${rows.map(row => `<tr>
    <td>${esc(row.evidenceLabel)}<br><code>${esc(row.evidenceId)}</code> <small>in ${esc(row.snapshot)}</small><br><small class="support-${esc(row.support)}">${esc(row.relation)} · ${esc(row.direction)} · ${esc(SUPPORT_LABEL[row.support] ?? row.support)}</small></td>
    ${row.check
      ? row.check.observed.trim()
        ? `<td>${esc(row.check.revision)}</td><td>${esc(row.check.method)}</td><td>${esc(row.check.expected)}</td><td>${esc(row.check.observed)}</td>`
        : `<td>${esc(row.check.revision)}</td><td>${esc(row.check.method)}</td><td>${esc(row.check.expected)}</td><td class="not-tested">Not run</td>`
      : '<td colspan="4" class="not-tested">No check recorded.</td>'}
  </tr>`).join('')}</tbody></table><p class="muted">Recorded results as supplied — never a computed verdict. Candidate or adjacent records do not close an evidence gap.</p>`;
}

function columnHead(version: Version, node: Node | undefined, side: 'Before' | 'After'): string {
  return `<div class="compare-col-head"><strong>${side} · ${esc(version.id)}</strong><span>${esc(version.label)}</span>${node ? '' : '<p class="compare-missing">Not present in this snapshot. The original selection is unchanged — no counterpart is guessed from labels.</p>'}</div>`;
}

// Explicit cross-bundle pairing: IDs may differ; never infer a counterpart.
export function comparePortableMarkup(before: Version, beforeId: string, after: Version | undefined, afterId: string): string {
  const first = before.nodes.find(n => n.id === beforeId);
  const second = after?.nodes.find(n => n.id === afterId);
  if (!after || !second) return `<p class="compare-missing">Candidate counterpart unavailable: <code>${esc(afterId)}</code>. No object was guessed; original selection is unchanged.</p>`;
  return `<div class="compare-view"><div class="compare-columns">${columnHead(before, first, 'Before')}${columnHead(after, second, 'After')}</div><h3>Fields</h3>${fieldRowsMarkup(diffNodeFields(first, second))}<p class="muted">Explicit pairing is supplied by the reviewer; it is not proof of lineage or execution.</p></div>`;
}

export function compareMarkup(
  versions: Version[],
  baseId: string,
  currentId: string,
  nodeId: string,
): string {
  const ordered = [baseId, currentId]
    .map(id => ({ id, index: versions.findIndex(v => v.id === id) }))
    .sort((a, b) => a.index - b.index);
  const beforeVersion = versions[ordered[0].index];
  const afterVersion = versions[ordered[1].index];
  const beforeNode = beforeVersion.nodes.find(n => n.id === nodeId);
  const afterNode = afterVersion.nodes.find(n => n.id === nodeId);
  const captionFor = (versionId: string, otherId: string) => {
    const version = versions.find(v => v.id === versionId);
    return version?.nodes.find(n => n.id === otherId)?.label ?? otherId;
  };
  const checkRows = [
    ...evidenceCheckRows(beforeVersion, nodeId),
    ...evidenceCheckRows(afterVersion, nodeId),
  ];
  const chapters = compareChapters(beforeVersion, afterVersion, nodeId);
  const chapterMarkup = chapters.length
    ? `<ol class="compare-chapters">${chapters.map(chapter => `<li><strong>${esc(chapter.title)}</strong><p>${esc(chapter.detail)}</p></li>`).join('')}</ol>`
    : '<p class="muted">No change that alters the object, its direct links, or their confirmation.</p>';
  return `
    <div class="compare-view">
      <div class="compare-columns">
        ${columnHead(beforeVersion, beforeNode, 'Before')}
        ${columnHead(afterVersion, afterNode, 'After')}
      </div>
      <h3>What changed, most important first</h3>
      ${chapterMarkup}
      <h3>Fields</h3>
      ${fieldRowsMarkup(diffNodeFields(beforeNode, afterNode))}
      <h3>Recorded code links</h3>
      ${codeLinkRowsMarkup(diffCodeLinks(beforeNode, afterNode))}
      <h3>Direct links</h3>
      ${linkRowsMarkup(diffLinks(beforeVersion, afterVersion, nodeId), captionFor, beforeVersion.id, afterVersion.id)}
      <h3>Checks and evidence</h3>
      ${checkStripMarkup(checkRows)}
    </div>
  `;
}
