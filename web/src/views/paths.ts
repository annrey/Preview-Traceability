import { nodeCaption } from '../graph';
import { esc } from '../inspector';
import { explicitNodeLinks } from '../canvas';
import { isUnconfirmedEdge } from '../graph';
import { createPathQuery, loadPath } from '../path-query';
import { state } from '../state';
import { renderLogicMap, renderRelationships } from './graph-view';
import { currentGraph, ui, viewer } from '../shell';
import { spaceOptions } from './space';

export const pathQuery = createPathQuery(
  (snapshot, from, to, signal) => loadPath(snapshot, from, to, signal, state.bundleSha256),
  result => {
    if (result.snapshotId !== state.version.id || result.fromId !== state.selected) return;
    state.pathResult = result;
    if (state.mode === 'space') {
      renderPathPanel();
      renderRelationships();
      ui.spaceHandle?.update(spaceOptions());
      if (result.status === 'found') ui.spaceHandle?.flyTo(result.fromId);
    } else if (state.mode === 'logic') {
      renderLogicMap();
    } else if (state.mode === 'context') {
      renderRelationships();
      ui.scene3D?.rebuild(currentGraph(), state.selected, 'none');
    }
  },
);

function noPathMarkup(): string {
  const links = explicitNodeLinks(state.version, state.selected);
  const confirmed = [
    ...links.outgoing.filter(e => !isUnconfirmedEdge(e)).map(e => e.to + ' (' + e.type + ')'),
    ...links.incoming.filter(e => !isUnconfirmedEdge(e)).map(e => e.from + ' (' + e.type + ', incoming)'),
  ];
  const unconfirmed = links.outgoing.filter(isUnconfirmedEdge).length + links.incoming.filter(isUnconfirmedEdge).length;
  const list = confirmed.length
    ? '<p>Confirmed direct links on the selected object: <code>' + confirmed.map(esc).join('</code> · <code>') + '</code></p>'
    : '<p>The selected object has no confirmed direct links in this snapshot.</p>';
  const candidates = unconfirmed ? '<p>' + unconfirmed + ' unconfirmed candidate link(s) exist — not counted as confirmed.</p>' : '';
  return 'No direct call found (1 hop).' + list + candidates + '<p>Unconfirmed candidates are never counted as a path.</p>';
}

export function renderPathPanel() {
  const panel=viewer.querySelector<HTMLElement>('#path-panel');
  if(!panel)return;
  panel.classList.toggle('collapsed',ui.pathPanelCollapsed??viewer.clientHeight<300);
  const result=state.pathResult;
  const collapsed=panel.classList.contains('collapsed');
  panel.innerHTML=`<header class="path-head"><span>PATH QUERY</span><button type="button" id="path-toggle" aria-expanded="${!collapsed}" aria-label="${collapsed?'Expand':'Collapse'} path query">${collapsed?'+':'–'}</button></header><div class="path-body"><form id="path-form"><label>One-hop calls from <code>${esc(state.selected)}</code> to <select id="path-to" aria-label="Path destination">${state.version.nodes.filter(n=>n.id!==state.selected).map(n=>`<option value="${esc(n.id)}" ${n.id===result?.toId?'selected':''}>${esc(nodeCaption(n))} · ${esc(n.id)}</option>`).join('')}</select></label><button>Find path</button></form><div id="path-status" role="status">${result ? result.status==='found' ? `<strong>Declared calls path</strong><p><code>${esc(result.fromId)}</code> → calls → <code>${esc(result.toId)}</code></p>${result.nodes.map(n=>(n.source!=null?`<p>${esc(n.id)} source: ${esc(typeof n.source==='string'?n.source:JSON.stringify(n.source))}</p>`:'')+(n.codeLinks??[]).map(l=>`<p>${esc(n.id)} code link: ${esc(l.path)} :: ${esc(l.symbol)}${l.language||l.revision?` (${esc([l.language,l.revision?`rev ${l.revision}`:''].filter(Boolean).join(', '))})`:''}</p>`).join('')).join('')}<p>${result.gaps.map(g=>esc((g.nodeId ? g.nodeId+': ' : '')+g.kind)).join(' · ')}</p><p>Declared links do not verify source authenticity or causality.</p>` : result.status==='inferred_only' ? 'Only unconfirmed calls edges exist; none is confirmed.' : noPathMarkup() : 'Select a destination to query the local bundle.'}</div></div>`;
  panel.querySelector<HTMLButtonElement>('#path-toggle')!.onclick=()=>{
    const nowCollapsed=ui.pathPanelCollapsed=panel.classList.toggle('collapsed');
    const toggle=panel.querySelector<HTMLButtonElement>('#path-toggle')!;
    toggle.textContent=nowCollapsed?'+':'–';
    toggle.setAttribute('aria-expanded',String(!nowCollapsed));
    toggle.setAttribute('aria-label',nowCollapsed?'Expand path query':'Collapse path query');
  };
  panel.querySelector<HTMLFormElement>('#path-form')!.onsubmit=event=>{
    event.preventDefault();
    // Submitting from a visible form is an explicit choice to keep the panel open.
    ui.pathPanelCollapsed=false;
    const destination=panel.querySelector<HTMLSelectElement>('#path-to')!.value;
    state.pathResult=null; ui.spaceHandle?.update(spaceOptions());
    panel.querySelector<HTMLElement>('#path-status')!.textContent='Querying path…';
    void pathQuery.submit(state.version.id,state.selected,destination).catch(error=>{
      // A newer submission aborts the previous request — not a failure.
      if((error as {name?:string})?.name==='AbortError')return;
      if(panel.isConnected)panel.querySelector<HTMLElement>('#path-status')!.textContent=error instanceof Error?error.message:'Path lookup failed.';
    });
  };
}
