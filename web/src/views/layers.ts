import { boardGroup, layerQueryMatch } from '../board';
import { nodeCaption, nodeColor } from '../graph';
import { esc } from '../inspector';
import { state } from '../state';
import { canvasNotes } from '../shell';
import { choose } from './detail';

export function renderLayerTree() {
  const mount = document.querySelector<HTMLElement>('#targets');
  if (!mount || !state.version) return;
  const notes = canvasNotes.get(state.version.id);
  const query = document.querySelector<HTMLInputElement>('#layer-find')?.value ?? '';
  const groups = [
    { id: 'frontend', title: 'Frontend' },
    { id: 'backend', title: 'Backend logic' },
  ] as const;
  mount.innerHTML = groups.map(group => {
    const nodes = state.version.nodes.filter(node => boardGroup(node.kind) === group.id && layerQueryMatch(nodeCaption(node), node.id, query));
    const rows = nodes.map(node => {
      const note = notes?.get(node.id);
      const selected = node.id === state.selected ? ' selected' : '';
      return `<button type="button" class="layer-row${selected}" data-node="${esc(node.id)}"><i class="dot" style="background:${nodeColor(node)}"></i><span>${esc(nodeCaption(node))}</span><small>${esc(node.kind)}${note ? ' · note' : ''}</small></button>`;
    }).join('') || `<p class="muted">${query.trim() ? 'None match.' : 'None in this snapshot.'}</p>`;
    return `<section class="layer-group"><h3>${group.title}</h3>${rows}</section>`;
  }).join('');
  mount.querySelectorAll<HTMLButtonElement>('.layer-row').forEach(row => {
    row.onclick = () => choose(row.dataset.node!, true);
  });
  mount.querySelector<HTMLElement>('.layer-row.selected')?.scrollIntoView({ block: 'nearest' });
}
