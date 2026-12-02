import { isUnconfirmedEdge, type Check, type Edge, type Node } from './graph.ts';

const esc = (value: string) => value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char] ?? char));

export type InteriorKey = 'frame' | 'trigger' | 'code' | 'receipt';

export type InteriorCell = {
  key: InteriorKey;
  title: string;
  text: string;
  recorded: boolean;
};

const EMPTY = {
  frame: '没有记录画面',
  trigger: '没有记录触发条件',
  code: '没有记录代码锚点',
  receipt: '没有测试回执',
} as const;

export function nodeInterior(
  node: Pick<Node, 'description' | 'source' | 'codeLinks' | 'check'>,
  hasFrame: boolean,
  receiptNote = '',
): InteriorCell[] {
  const trigger = node.description?.trim() || node.check?.expected.trim() || '';
  const link = node.codeLinks?.find(item => item.path.trim() && item.symbol.trim());
  const code = link ? `${link.path} :: ${link.symbol}` : node.source?.trim() || '';
  const receipt = formatReceipt(node.check) || receiptNote.trim();
  return [
    { key: 'frame', title: '画面', text: hasFrame ? '已记录画面' : EMPTY.frame, recorded: hasFrame },
    { key: 'trigger', title: '触发条件', text: trigger || EMPTY.trigger, recorded: Boolean(trigger) },
    { key: 'code', title: '代码', text: code || EMPTY.code, recorded: Boolean(code) },
    { key: 'receipt', title: '测试回执', text: receipt || EMPTY.receipt, recorded: Boolean(receipt) },
  ];
}

export function interiorMarkup(cells: readonly InteriorCell[], imageSrc = ''): string {
  return cells.map(cell => {
    const image = cell.key === 'frame' && cell.recorded && imageSrc
      ? `<img alt="" src="${esc(imageSrc)}">`
      : '';
    return `<section class="interior-cell" data-interior="${cell.key}"><h3>${cell.title}</h3>${image}<p>${esc(cell.text)}</p></section>`;
  }).join('');
}

export type ProposedLine = { text: string; verified: false; confirmsEdge: false };

function formatReceipt(check?: Check): string {
  const observation = check?.observed.trim();
  if (!observation) return '';
  const scope = [check?.revision.trim(), check?.method.trim()].filter(Boolean).join(' · ');
  return scope ? `${observation} (${scope})` : observation;
}

export function recordedReceipt(
  nodeId: string,
  nodes: readonly Pick<Node, 'id' | 'kind' | 'check'>[],
  edges: readonly Edge[] = [],
): string {
  const own = formatReceipt(nodes.find(node => node.id === nodeId)?.check);
  if (own) return own;

  // Only an explicit subject-to-evidence association can scope a separate
  // receipt. A dependency, reverse link, or candidate never supplies one.
  const evidenceIds = new Set(edges.filter(edge =>
    edge.from === nodeId && edge.type === 'supportedBy' && !isUnconfirmedEdge(edge),
  ).map(edge => edge.to));
  const receipts = nodes.filter(node => node.kind === 'evidence' && evidenceIds.has(node.id))
    .map(node => formatReceipt(node.check)).filter(Boolean);
  return receipts.join(' / ');
}

export function threadFromVersions(
  versions: readonly {
    nodes: readonly Pick<Node, 'id' | 'kind' | 'check'>[];
    edges?: readonly Edge[];
  }[],
  candidates: readonly { objectId: string; source: string; rank: number }[] = [],
) {
  const latest = versions.at(-1);
  const previous = versions.length > 1 ? versions.at(-2) : undefined;
  const previousIds = new Set(previous?.nodes.map(node => node.id) ?? []);
  const addedNodeIds = (latest?.nodes ?? []).map(node => node.id).filter(id => !previousIds.has(id));
  const receiptNodeIds = addedNodeIds.filter(id => recordedReceipt(id, latest?.nodes ?? [], latest?.edges ?? []));
  return threadNewContent({ addedNodeIds, receiptNodeIds, candidates });
}

export function threadNewContent(input: {
  addedNodeIds: readonly string[];
  receiptNodeIds: readonly string[];
  candidates: readonly { objectId: string; source: string; rank: number }[];
}): { added: string[]; receipt: string[]; proposed: ProposedLine[] } {
  const added = [...input.addedNodeIds].sort();
  const covered = new Set(input.receiptNodeIds);
  return {
    added: added.map(id => `${id} is new in this scan.`),
    receipt: added.filter(id => covered.has(id)).map(id => `${id} is named by the test receipt.`),
    proposed: [...input.candidates]
      .sort((a, b) => a.rank - b.rank || a.objectId.localeCompare(b.objectId))
      .map(candidate => ({
        text: `${candidate.objectId} ranks ${candidate.rank} toward ${candidate.source}. 未验证`,
        verified: false as const,
        confirmsEdge: false as const,
      })),
  };
}
