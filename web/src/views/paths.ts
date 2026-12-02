import { nodeCaption } from '../graph';
import { esc } from '../inspector';
import { createPathQuery, loadPath } from '../path-query';
import { state } from '../state';
import { renderLogicMap, renderRelationships } from './graph-view';
import { currentGraph, ui, viewer } from '../shell';
import { pathEndpointMarkup, pathStatusMarkup } from './path-copy';
import { spaceOptions } from './space';

const workbenchMaxHops = 4;

export const pathQuery = createPathQuery(
  (snapshot, from, to, signal) => loadPath(snapshot, from, to, signal, state.bundleSha256, workbenchMaxHops),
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

export function renderPathPanel() {
  const panel=viewer.querySelector<HTMLElement>('#path-panel');
  if(!panel)return;
  panel.classList.toggle('collapsed',ui.pathPanelCollapsed??viewer.clientHeight<300);
  const result=state.pathResult;
  const collapsed=panel.classList.contains('collapsed');
  const shown=result&&result.fromId===state.selected?result:null;
  panel.innerHTML=`<header class="path-head"><span>PATH QUERY</span><button type="button" id="path-toggle" aria-expanded="${!collapsed}" aria-label="${collapsed?'Expand':'Collapse'} path query">${collapsed?'+':'–'}</button></header><div class="path-body"><form id="path-form"><label>Calls (up to ${workbenchMaxHops} hops) from ${pathEndpointMarkup(state.version.nodes, state.selected)} to <select id="path-to" aria-label="Path destination">${state.version.nodes.filter(n=>n.id!==state.selected).map(n=>`<option value="${esc(n.id)}" ${n.id===shown?.toId?'selected':''}>${esc(nodeCaption(n))} · ${esc(n.id)}</option>`).join('')}</select></label><button>Find path</button></form><div id="path-status" role="status">${pathStatusMarkup(state.version, state.selected, shown)}</div></div>`;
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
