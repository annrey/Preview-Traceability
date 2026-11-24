import './style.css';
import { loadProjectIndex } from './project-index';
import { loadImpact } from './impact';
import { explicitNodeLinks, resolveCanvasIntent, type CanvasTool } from './canvas';
import { hotspotPercent, readCapture } from './capture';
import { createFinding, type FindingAnchor, type FindingInput } from './finding';
import { assemble, fixtureCore, isAssemblySnapshot, type AssemblyRun, type Cell } from './assembly';
import { displayContextLabel, diffVersions, edgeColor, edgeGroup, group, isInferredEdge, isRecord, neighborhood, nodeCaption, nodeColor, trace, type Edge, type GraphFilter, type Node, type Version } from './graph';
import { createSpace, type SpaceHandle, type SpaceOptions } from './space';
type BundleVersion = Version & {capture?:unknown};
type Bundle = {schemaVersion:number;versions:BundleVersion[]};
const esc=(s:string='')=>s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
let bundle:Bundle, version:BundleVersion, selected='', mode='space', filter:GraphFilter='all', updateContext: (()=>void)|undefined;
let spaceHandle:SpaceHandle|undefined, spaceCompare='', tourIndex=-1, tourSteps:{id:string;title:string;detail:string}[]=[], protoObserver:ResizeObserver|undefined;
let previewMode:string|null=null;
let canvasTool:CanvasTool='use';
const canvasPins=new Map<string,Set<string>>();
const pinned=(id:string)=>canvasPins.get(version.id)?.has(id)??false;
const app=document.querySelector<HTMLDivElement>('#app')!;
app.innerHTML=`<header><div class="brand"><span class="mark">P<span>↗</span></span><div>Preview <span class="muted">&</span> Provenance<small>TRACE THE REASON. NOT JUST THE RESULT.</small></div></div><div class="top-right"><span class="badge">LOCAL REVIEW</span><label>Snapshot <select id="version" aria-label="Select snapshot"></select></label></div></header><main><section class="workspace"><div class="section-head"><div><span class="eyebrow">01 / ARTIFACT</span><h1>Every detail has a history.</h1></div><span class="live">● LOCAL BUNDLE</span></div><nav aria-label="Preview format"><button data-mode="space" class="active">3D Space</button><button data-mode="canvas">Canvas</button><button data-mode="html">HTML preview</button><button data-mode="flow">Mermaid flow</button><button data-mode="project">Project Map</button><button data-mode="logic">2D Logic Map</button></nav><div id="viewer"></div><div class="legend"><span><i class="dot target"></i>Target</span><span><i class="dot decision"></i>Decision</span><span><i class="dot evidence"></i>Evidence</span><span class="legend-hint">Select an element to inspect its lineage →</span></div><div id="targets" class="target-list" aria-label="Accessible graph node selection"></div></section><aside><div class="section-head"><div><span class="eyebrow">02 / LINEAGE</span><h2>Evidence desk</h2></div><span id="count" class="count"></span></div><section id="finding-editor" aria-label="Finding editor" hidden></section><section id="impact-panel" aria-label="Reverse dependencies" hidden></section><div id="detail" aria-live="polite" tabindex="-1">Loading local bundle…</div></aside></main><footer><span>PROTOTYPE / NOT A VERIFIED AUDIT TRAIL</span><span>Versioned targets · Forward tracing · Reverse impact</span></footer>`;
const viewer=document.querySelector<HTMLDivElement>('#viewer')!;
const detail=document.querySelector<HTMLDivElement>('#detail')!;
document.addEventListener('keydown',event=>{
  if(event.key==='Escape'&&canvasTool!=='select'&&viewer.querySelector('[data-canvas-tool]')){
    canvasTool='select';
    renderCanvasDock();
    if(canRunAssembly())renderAssembly();
  }
});
const runs=new Map<string,AssemblyRun>();
const canRunAssembly=()=>version.capture==null&&isAssemblySnapshot(previewMode,version);
const currentRun=()=>canRunAssembly()?runs.get(version.id):undefined;
let runNumber=0;
const findingEditor=document.querySelector<HTMLElement>('#finding-editor')!;
const findingFields=['title','reproduction','expected','actual'] as const;
type FindingDraft = {input:FindingInput;runId?:string;candidateId?:string};
const findingDrafts=new WeakMap<Bundle,Map<string,FindingDraft>>();
let renderedFindingKey='';

function renderFinding(){
  const node=version.nodes.find(n=>n.id===selected);
  if(!node){
    findingEditor.hidden=true;
    renderedFindingKey='';
    return;
  }
  const snapshotId=version.id;
  const run=currentRun();
  const draftKey=JSON.stringify([snapshotId,node.id]);
  const renderKey=JSON.stringify([draftKey,run?.id]);
  if(renderedFindingKey===renderKey)return;
  renderedFindingKey=renderKey;
  let drafts=findingDrafts.get(bundle);
  if(!drafts){drafts=new Map();findingDrafts.set(bundle,drafts);}
  const draft=drafts.get(draftKey)??{input:{title:'',reproduction:'',expected:'',actual:''}};
  drafts.set(draftKey,draft);
  if(draft.runId!==run?.id){
    delete draft.runId;
    delete draft.candidateId;
  }
  const open=findingEditor.querySelector('details')?.open;
  const labels=['Title','Steps to reproduce','Expected result','Actual result'];
  findingEditor.hidden=false;
  findingEditor.innerHTML=`<details${open?' open':''}><summary>Log a finding</summary>
    <p class="finding-anchor"><strong>${esc(nodeCaption(node))}</strong><br><code>${esc(snapshotId)} / ${esc(node.id)}</code></p>
    <p>Drafts stay in this page until it closes or reloads. Nothing is uploaded.</p>
    <form>
      ${findingFields.map((key,i)=>`<label>${labels[i]}
        ${key==='title'?`<input name="${key}" required>`:`<textarea name="${key}" rows="2" required></textarea>`}
      </label>`).join('')}
      ${run?`<label>Local runtime reference <select name="run"><option value="">None</option><option value="${esc(run.id)}">${esc(run.id)}</option></select></label>
      <label>Candidate (optional) <select name="candidate"><option value="">None</option>${run.observations.map(({candidate})=>`<option value="${esc(candidate.id)}">Candidate ${esc(candidate.id)}</option>`).join('')}</select></label>
      <p>Runtime references do not create a development evidence link.</p>`:''}
      <button type="submit">Download finding JSON</button>
      <p class="finding-status" role="status" aria-live="polite"></p>
    </form>
  </details>`;
  const form=findingEditor.querySelector('form')!;
  const status=form.querySelector<HTMLElement>('.finding-status')!;
  for(const key of findingFields){
    const field=form.elements.namedItem(key) as HTMLInputElement|HTMLTextAreaElement;
    field.value=draft.input[key];
    field.oninput=()=>{draft.input[key]=field.value;status.textContent='';};
  }
  if(run){
    const runField=form.elements.namedItem('run') as HTMLSelectElement;
    const candidateField=form.elements.namedItem('candidate') as HTMLSelectElement;
    runField.value=draft.runId??'';
    candidateField.value=draft.candidateId??'';
    candidateField.disabled=!draft.runId;
    runField.onchange=()=>{
      draft.runId=runField.value===run.id?run.id:undefined;
      candidateField.disabled=!draft.runId;
      if(!draft.runId){draft.candidateId=undefined;candidateField.value='';}
      status.textContent='';
    };
    candidateField.onchange=()=>{
      draft.candidateId=run.observations.some(o=>o.candidate.id===candidateField.value)?candidateField.value:undefined;
      status.textContent='';
    };
  }
  form.onsubmit=event=>{
    event.preventDefault();
    for(const key of findingFields){
      draft.input[key]=(form.elements.namedItem(key) as HTMLInputElement|HTMLTextAreaElement).value;
    }
    const anchor:FindingAnchor={snapshotId,objectId:node.id};
    if(run && draft.runId===run.id){
      anchor.runId=run.id;
      if(draft.candidateId)anchor.candidateId=draft.candidateId;
    }
    try{
      const finding=createFinding(anchor,draft.input);
      const blob=new Blob([JSON.stringify(finding,null,2)+'\n'],{type:'application/json'});
      const url=URL.createObjectURL(blob);
      const download=document.createElement('a');
      download.href=url;
      download.download=`finding-${(snapshotId+'-'+node.id).replace(/[^A-Za-z0-9_-]/g,'-').slice(0,90)}.json`;
      findingEditor.append(download);
      download.click();
      download.remove();
      setTimeout(()=>URL.revokeObjectURL(url),1000);
      status.textContent='Download requested. The draft is still in this page.';
    }catch(error){
      status.textContent=error instanceof Error?error.message:'Could not create the finding.';
    }
  };
}


const cellsText=(cells:readonly Cell[])=>cells.map(([x,y])=>`[${x}, ${y}]`).join(', ');
function renderAssembly(){
  const board=document.querySelector('#assembly-board');
  const summary=document.querySelector('#runtime-observations');
  const run=currentRun();
  if(board){
    const core=run?.core??fixtureCore;
    board.innerHTML=[0,1,2].map(x=>{
      const placed=run?.installed?.cells.some(([cx,cy])=>x===cx&&cy===0);
      const isCore=core.some(([cx,cy])=>x===cx&&cy===0);
      return `<li class="${isCore?'core':placed?'installed':'vacant'}"><strong>${isCore?'Core':placed?`Part ${run!.installed!.id}`:'Empty'}</strong><code>[${x}, 0]</code></li>`;
    }).join('');
  }
  if(summary){
    summary.innerHTML=`<h3>Runtime observations</h3>
      ${run?`<p><code>${esc(run.id)}</code> <span>${esc(version.label)}</span></p><ol>${run.observations.map(o=>`<li><strong>Candidate ${esc(o.candidate.id)}:</strong> ${o.result==='placed'?'Placed':o.result==='overlap'?`Rejected: overlaps the core at ${cellsText(o.overlaps)}`:'Rejected: no shared edge'} <code>${cellsText(o.candidate.cells)}</code></li>`).join('')}</ol>
      <p><strong>Occupied cells:</strong> <code>${cellsText(run.occupied)}</code></p>`:'<p>No run for this snapshot. Start Auto-assemble in the prototype.</p>'}
      <p class="runtime-disclaimer">Local execution only. Not linked to Codex or archived development evidence.</p>`;
  }
  const start=document.querySelector<HTMLButtonElement>('#run-assembly');
  const reset=document.querySelector<HTMLButtonElement>('#reset-assembly');
  if(start)start.disabled=canvasTool==='use'&&!!run;
  if(reset)reset.disabled=canvasTool!=='use'||!run;
}

function wireAssembly(){
  const start=document.querySelector<HTMLButtonElement>('#run-assembly')!;
  const reset=document.querySelector<HTMLButtonElement>('#reset-assembly')!;
  start.onclick=()=>activateCanvas(start.dataset.node,()=>{
    if(currentRun())return;
    const id=`local-run-${String(++runNumber).padStart(3,'0')}`;
    runs.set(version.id,assemble(id,version.id));
    renderAssembly();renderFinding();reset.focus();
  });
  reset.onclick=()=>activateCanvas(undefined,()=>{
    if(!currentRun())return;
    runs.delete(version.id);
    renderAssembly();renderFinding();start.focus();
  });
  const inspect=document.querySelector<HTMLButtonElement>('#inspect-logic')!;
  inspect.onclick=()=>activateCanvas(inspect.dataset.node,()=>{
    choose(inspect.dataset.node!);
    inspectLogic();
  });
  renderAssembly();
}

function activateCanvas(id?:string,action?:()=>void){
  if(mode!=='html'&&mode!=='canvas'&&mode!=='space')return;
  const intent=resolveCanvasIntent(canvasTool,!!action&&canRunAssembly());
  if(intent==='pan')return;
  if(intent==='run'){action?.();return;}
  if(!id||!version.nodes.some(node=>node.id===id))return;
  if(intent==='mark'){
    let pins=canvasPins.get(version.id);
    if(!pins){pins=new Set();canvasPins.set(version.id,pins);}
    pins.add(id);
  }
  choose(id);
  if(intent==='mark'){
    renderCanvasDock();
    const draft=findingEditor.querySelector('details');
    if(draft){
      draft.open=true;
      draft.querySelector<HTMLInputElement>('[name="title"]')?.focus();
    }
  }
}

const dock=`<div class="canvas-dock" role="group" aria-label="Preview tools">
  <div class="canvas-tools">
    <button type="button" data-canvas-tool="use">Use</button>
    <button type="button" data-canvas-tool="select">Select</button>
    <button type="button" data-canvas-tool="mark">Mark</button>
  </div>
  <span id="canvas-hint" class="muted"></span><span id="canvas-count" role="status"></span>
</div>`;
function renderCanvasDock(){
  const runnable=canRunAssembly();
  viewer.querySelectorAll<HTMLButtonElement>('[data-canvas-tool]').forEach(button=>{
    button.disabled=button.dataset.canvasTool==='use'&&!runnable;
    button.setAttribute('aria-pressed',String(button.dataset.canvasTool===canvasTool));
  });
  viewer.querySelectorAll<HTMLElement>('.canvas-pin-target').forEach(target=>
    target.classList.toggle('canvas-pinned',pinned(target.dataset.node!)));
  viewer.querySelectorAll<SVGElement>('#logic-map [data-node]').forEach(target=>
    target.classList.toggle('logic-pinned',pinned(target.dataset.node!)));
  viewer.querySelectorAll<HTMLElement>('[data-canvas-action]').forEach(reflectSelection);
  const hint=viewer.querySelector('#canvas-hint')!;
  hint.textContent=(runnable?'':'Read-only: ')+(canvasTool==='use'?'Run the built-in controls.'
    :canvasTool==='select'?'Inspect a mapped object without running it.'
    :canvasTool==='hand'?'Drag the board to pan.':'Pin a mapped object and open its local finding draft.');
  viewer.querySelector('.canvas-board')?.classList.toggle('hand-cursor',canvasTool==='hand');
  const count=canvasPins.get(version.id)?.size??0;
  viewer.querySelector('#canvas-count')!.textContent=`${count} local ${count===1?'pin':'pins'}`;
}
function renderCapture(host:HTMLElement=viewer,withDock=true){
  const capture=readCapture(version.capture,version.nodes);
  const shell='<div class="flow-caption">CAPTURED PNG / READ-ONLY</div>';
  if(!capture){
    host.innerHTML=shell+'<p class="empty">This capture is invalid. No image or hotspots are shown.</p>'+(withDock?dock:'');
    return;
  }
  const nodes=new Map(version.nodes.map(node=>[node.id,node]));
  const hotspots=capture.hotspots.map(box=>({box,node:nodes.get(box.nodeId)!}));
  const contextual=hotspots.filter(({node})=>displayContextLabel(node.contextLabel));
  host.innerHTML=shell+`<p id="capture-status" class="capture-status" role="status">Stored pixels only. ${capture.hotspots.length?'Select one of the explicitly mapped regions.':'No regions are mapped in this snapshot.'}</p>
    <div id="capture-frame" style="aspect-ratio:${capture.width}/${capture.height}">
      <img id="capture-image" src="${capture.imageSrc}" alt="Stored screenshot of ${esc(version.label)}">
      ${hotspots.map(({box,node})=>{
        const caption=esc(nodeCaption(node)+' · '+node.id);
        const {left,top,width,height}=hotspotPercent(box,capture);
        return `<button class="capture-hotspot canvas-pin-target" type="button" data-node="${esc(box.nodeId)}"
          aria-label="${caption}" title="${caption}" style="left:${left}%;top:${top}%;width:${width}%;height:${height}%"></button>`;
      }).join('')}
    </div>
    ${contextual.length?`<div id="capture-captions" role="group" aria-label="Mapped objects">
      <span>Mapped objects</span>
      ${contextual.map(({node})=>`<button type="button" data-node="${esc(node.id)}"
        aria-label="${esc(nodeCaption(node)+' · '+node.id)}">${esc(nodeCaption(node))}</button>`).join('')}
    </div>`:''}${withDock?dock:''}`;
  const image=viewer.querySelector<HTMLImageElement>('#capture-image')!;
  const showImageError=()=>{
    if(!image.isConnected)return;
    viewer.querySelector<HTMLElement>('#capture-frame')!.hidden=true;
    const captions=viewer.querySelector<HTMLElement>('#capture-captions');
    if(captions)captions.hidden=true;
    viewer.querySelector('#capture-status')!.textContent='The stored screenshot could not be decoded. No hotspots are shown.';
  };
  image.onerror=showImageError;
  if(image.complete&&image.naturalWidth===0)showImageError();
}
function wireCanvasDock(){
  if(!canRunAssembly()&&canvasTool==='use')canvasTool='select';
  if(!viewer.querySelector('[data-canvas-tool="hand"]')&&canvasTool==='hand')canvasTool='select';
  viewer.querySelectorAll<HTMLButtonElement>('[data-canvas-tool]').forEach(button=>button.onclick=()=>{
    if(button.disabled)return;
    canvasTool=button.dataset.canvasTool as CanvasTool;
    renderCanvasDock();
    if(canRunAssembly())renderAssembly();
  });
  renderCanvasDock();
}

let canvasZoom=1,canvasPan={x:0,y:0};
function applyCanvasTransform(){
  const stage=viewer.querySelector<HTMLElement>('.canvas-stage');
  if(stage)stage.style.transform=`translate(${canvasPan.x}px, ${canvasPan.y}px) scale(${canvasZoom})`;
}
function setCanvasZoom(next:number){
  canvasZoom=Math.min(2.5,Math.max(0.25,next));
  const level=viewer.querySelector('#canvas-zoom');
  if(level)level.textContent=`${Math.round(canvasZoom*100)}%`;
  applyCanvasTransform();
}
function renderCanvasBoard(targets:Node[]){
  canvasZoom=1;canvasPan={x:0,y:0};
  viewer.innerHTML=`<div class="canvas-board" aria-label="Canvas workbench">
    <div class="canvas-stage">
      <section class="canvas-frame" aria-label="Mapped product prototype">
        <header class="canvas-frame-head"><span>PRODUCT PROTOTYPE</span><b>${esc(version.label)}</b></header>
        <div class="canvas-artifact"></div>
      </section>
      <section class="canvas-frame" aria-label="Logic behind the selected object">
        <header class="canvas-frame-head"><span>LOGIC</span><b id="canvas-logic-focus"></b></header>
        <div class="canvas-logic-head"><label>Relationships <select id="graph-filter"><option value="all">All</option><option value="logic">Logic</option><option value="evidence">Development Evidence</option></select></label><span id="graph-scope"></span></div>
        <div id="logic-map"></div><div id="graph-relationships"></div>
      </section>
    </div>
    <div class="canvas-toolbar" role="toolbar" aria-label="Canvas tools">
      <button type="button" data-canvas-tool="use">Use</button>
      <button type="button" data-canvas-tool="select">Select</button>
      <button type="button" data-canvas-tool="mark">Mark</button>
      <button type="button" data-canvas-tool="hand">Hand</button>
      <span class="canvas-toolbar-sep" aria-hidden="true"></span>
      <button type="button" id="canvas-zoom-out" aria-label="Zoom out">−</button>
      <span id="canvas-zoom" role="status">100%</span>
      <button type="button" id="canvas-zoom-in" aria-label="Zoom in">+</button>
      <span id="canvas-hint" class="muted"></span><span id="canvas-count" role="status"></span>
    </div>
  </div>`;
  const artifact=viewer.querySelector<HTMLElement>('.canvas-artifact')!;
  if(version.capture!=null)renderCapture(artifact,false);
  else if(canRunAssembly()){artifact.innerHTML=assemblyMarkup();wireAssembly();}
  else artifact.innerHTML=genericMarkup(targets);
  const filterSelect=viewer.querySelector<HTMLSelectElement>('#graph-filter')!;
  filterSelect.value=filter;
  filterSelect.onchange=()=>{filter=filterSelect.value as GraphFilter;renderLogicMap();choose(selected);};
  renderLogicMap();
  wireCanvasDock();
  viewer.querySelector<HTMLButtonElement>('#canvas-zoom-out')!.onclick=()=>setCanvasZoom(canvasZoom/1.25);
  viewer.querySelector<HTMLButtonElement>('#canvas-zoom-in')!.onclick=()=>setCanvasZoom(canvasZoom*1.25);
  const board=viewer.querySelector<HTMLElement>('.canvas-board')!;
  board.onpointerdown=event=>{
    if(canvasTool!=='hand'||event.button!==0)return;
    if((event.target as HTMLElement).closest('.canvas-toolbar'))return;
    event.preventDefault();
    board.classList.add('panning');
    board.setPointerCapture(event.pointerId);
    const startX=event.clientX-canvasPan.x,startY=event.clientY-canvasPan.y;
    board.onpointermove=move=>{canvasPan={x:move.clientX-startX,y:move.clientY-startY};applyCanvasTransform();};
    board.onpointerup=board.onpointercancel=()=>{
      board.classList.remove('panning');
      board.onpointermove=board.onpointerup=board.onpointercancel=null;
    };
  };
}
function assemblyMarkup(){
  const hero=nodeFor(0),cta=nodeFor(1),flow=nodeFor(2);
  return `<div class="browser-bar"><i></i><i></i><i></i><span>demo.local / launch-preview</span><b>RUNNABLE PROTOTYPE</b></div>
    <div class="mock">
      <div class="mock-nav"><strong>◈ ASSEMBLY LAB</strong><span>Product &nbsp; Journal &nbsp; Company</span></div>
      <button class="hero-anchor canvas-pin-target" data-node="${esc(hero?.id||'')}"><span class="anchor-label">${esc(hero?.id||'unmapped')}</span><span class="pill">LIVE DEMO / SYNTHETIC FIXTURE</span><h2>${esc(hero?.label||'Assembly workbench')}<span>.</span></h2><p>Fit a new part to the core without moving any installed cell.</p></button>
      <section class="assembly-workbench" aria-label="Runnable assembly">
        <ul id="assembly-board" class="assembly-board" aria-label="Installed grid cells"></ul>
        <div class="assembly-actions">
          <button type="button" class="mock-cta canvas-pin-target" id="run-assembly" data-canvas-action data-node="${esc(cta?.id||'')}">${esc(cta?.label||'Auto-assemble')}</button>
          <button type="button" class="assembly-control" id="reset-assembly">Reset</button>
          <button type="button" class="assembly-control" id="inspect-logic" data-canvas-action data-node="${esc(cta?.id||'')}">Inspect Logic ↗</button>
        </div>
        <section id="runtime-observations" class="runtime-observations" aria-label="Runtime observations" aria-live="polite"></section>
      </section>
      <button class="mock-card canvas-pin-target" data-node="${esc(flow?.id||'')}"><span>01 — RESEARCH TO RELEASE</span><strong>${esc(flow?.label||'Review before you publish')}</strong><span>${version.id==='v1'?'Confirm placement → Check the join':'Validate edge contact → Confirm placement'}</span></button>
      <div class="mock-bottom">STABLE ANCHORS. VISIBLE DECISIONS.<span>${esc(version.label)}</span></div>
    </div>`;
}
function genericMarkup(targets:Node[]){
  return `<div class="browser-bar"><i></i><i></i><i></i><span>demo.local / artifact-preview</span><b>READ-ONLY PREVIEW</b></div>
    <div class="mock generic-preview"><span class="pill">NON-EXECUTING ARTIFACT PREVIEW</span><h2>${esc(version.label)}</h2><p>Select a recorded target to inspect it. This view does not execute imported project code.</p>
    ${targets.map(target=>`<button class="mock-card canvas-pin-target" data-node="${esc(target.id)}"><strong>${esc(target.label)}</strong><span>${esc(target.description||target.id)}</span></button>`).join('')}</div>`;
}

function reflectSelection(el:HTMLElement){
  const actionOnly=el.dataset.canvasAction!==undefined&&canvasTool==='use';
  const active=!actionOnly&&el.dataset.node===selected;
  el.classList.toggle('selected',active);
  if(actionOnly)el.removeAttribute('aria-pressed');
  else el.setAttribute('aria-pressed',String(active));
}

function choose(id:string){
  if(!version.nodes.some(node=>node.id===id))return;
  const changed=selected!==id;
  const source = document.activeElement?.closest('[data-node]');
  const fromImpact = source?.closest('#impact-panel');
  const focusRegion = source?.closest('#viewer') ? viewer : source?.closest('#detail') ? detail : undefined;
  selected=id;
  renderDetail();
  renderImpactControl();
  renderFinding();
  if(changed && (mode==='logic'||mode==='canvas'))renderLogicMap();
  if(changed && mode==='space'){renderRelationships();updateContext?.();}
  document.querySelectorAll<HTMLElement>('[data-node]').forEach(reflectSelection);
  if(source && !source.isConnected && focusRegion){
    Array.from(focusRegion.querySelectorAll<HTMLElement|SVGElement>('[data-node]')).find(el=>el.dataset.node===id)?.focus();
  }else if(source && !source.isConnected && fromImpact){
    detail.focus();
  }
}
function wire(){
  document.querySelectorAll<HTMLElement>('[data-node]:not([data-canvas-action])').forEach(el=>{
    el.onclick=()=>(mode==='html'||mode==='canvas'||mode==='space')&&viewer.contains(el)?activateCanvas(el.dataset.node):choose(el.dataset.node!);
  });
}
function inspectLogic(){
  document.querySelector<HTMLButtonElement>('[data-mode="logic"]')!.click();
  document.querySelector<HTMLSelectElement>('#graph-filter')?.focus();
}
const nodeButton=(node:Node)=>`<button data-node="${esc(node.id)}" title="${esc(node.kind)}"><i class="dot" style="background:${nodeColor(node)}"></i>${esc(nodeCaption(node))}<span>${esc(node.kind)}</span></button>`;
function renderDetail(){
  const node=version.nodes.find(n=>n.id===selected);
  if(!node){detail.innerHTML='<p>Select a target in the preview.</p>';return;}
  const evidenceSelection=isRecord(node);
  const trimmedSource=typeof node.source==='string'?node.source.trim():'';
  const sourceHint=trimmedSource&&[...trimmedSource].length<=256&&!/[\x00-\x1f\x7f-\x9f]/.test(trimmedSource)?trimmedSource:'';
  const evidencePath=trace(version.edges,node.id,'evidence',evidenceSelection);
  const logicPath=trace(version.edges,node.id,'logic');
  const records=evidenceSelection?[node]:version.nodes.filter(n=>n.id!==node.id && isRecord(n) && evidencePath.has(n.id));
  const hasContent=(n:Node)=>n.status!=='missing'&&!!n.content?.trim();
  const missing=node.status==='missing'||records.length===0||!records.some(hasContent)||records.some(n=>n.status==='missing'||(n.kind==='evidence'&&!hasContent(n)));
  const links=version.nodes.filter(n=>n.id!==node.id&&evidencePath.has(n.id)&&(evidenceSelection?!isRecord(n):n.kind==='decision'));
  const contextPath=evidenceSelection?trace(version.edges,node.id,'evidence'):new Set<string>();
  const recordContext=version.nodes.filter(n=>n.id!==node.id&&isRecord(n)&&(contextPath.has(n.id)||evidencePath.has(n.id)));
  const dependencies=version.nodes.filter(n=>n.id!==node.id&&logicPath.has(n.id));
  const {incoming,outgoing}=explicitNodeLinks(version,node.id);
  const byId=new Map(version.nodes.map(item=>[item.id,item]));
  const linkButton=(id:string,edge:Edge)=>`<button type="button" data-node="${esc(id)}">
    ${esc(nodeCaption(byId.get(id)??{label:id}))}<span>${esc(edge.type)}${isInferredEdge(edge)?' · inferred':''}</span></button>`;
  document.querySelector('#count')!.textContent=String(records.length).padStart(2,'0');
  detail.innerHTML=`<div class="selected-heading"><span class="eyebrow">${esc(node.kind)} / ${esc(version.label)}</span><h2>${esc(nodeCaption(node))}</h2><code>${esc(node.id)}</code></div><p class="description">${esc(node.description||'No description provided for this node.')}</p>${!evidenceSelection&&sourceHint?`<p class="source">Source hint: ${esc(sourceHint)}</p>`:''}<div class="status ${missing?'warning':''}">${missing?'◌ Evidence gap detected':'✓ Supporting records available'}<small>${missing?'Missing records are not inferred or fabricated.':'Linked records are not independently verified.'}</small></div>
    <h3>${evidenceSelection?'Selected development record':'Supporting evidence'}</h3>
    ${records.map(n=>`<article class="record ${n.status==='missing'?'missing':''}"><button class="record-link" data-node="${esc(n.id)}"><i class="dot" style="background:${nodeColor(n)}"></i> ${esc(n.label)} <span>${esc(n.kind)} · ↗</span></button><div class="source">${esc(typeof n.source==='string'&&n.source?n.source:'SOURCE NOT PROVIDED')}</div><p>${esc(n.content||n.description||'Evidence content is missing from this snapshot.')}</p><code>${esc(n.id)}</code></article>`).join('')||'<div class="empty">No development records are reachable from this node.</div>'}
    <h3>${evidenceSelection?'Affected targets and logic nodes · reverse trace':'Decision path'}</h3><div class="path">${links.map(nodeButton).join('')||'<p class="muted">No linked records in this snapshot.</p>'}</div>
    ${evidenceSelection&&recordContext.length?`<h3>Linked development records</h3><div class="path">${recordContext.map(nodeButton).join('')}</div>`:''}
    ${!evidenceSelection?`<h3>Logical dependencies</h3><div class="path">${dependencies.map(nodeButton).join('')||'<p class="muted">No linked dependencies in this snapshot.</p>'}</div>`:''}
    <details class="direct-links" open><summary>Direct links in this snapshot</summary>
      <h3>Incoming</h3><div class="path">${incoming.map(edge=>linkButton(edge.from,edge)).join('')||'<p class="muted">No explicit incoming links.</p>'}</div>
      <h3>Outgoing</h3><div class="path">${outgoing.map(edge=>linkButton(edge.to,edge)).join('')||'<p class="muted">No explicit outgoing links.</p>'}</div>
    </details>
    ${pinned(node.id)?'<p class="local-pin-reference"><strong>Local pin.</strong> Kept in this page only. Not a graph link or development evidence.</p>':''}`;
  wire();
}
const impactPanel=document.querySelector<HTMLElement>('#impact-panel')!;
let impactNode:Node|undefined;
let impactRequest:AbortController|undefined;

function clearImpact(){
  impactRequest?.abort();
  impactNode=undefined;
  impactPanel.hidden=true;
  impactPanel.replaceChildren();
}
function renderImpactControl(){
  const node=version.nodes.find(n=>n.id===selected);
  if(impactNode===node)return;
  clearImpact();
  if(!node||isRecord(node))return;
  impactNode=node;
  impactPanel.hidden=false;
  impactPanel.innerHTML=`<button type="button" id="find-dependents">Find dependents</button>
    <span class="muted">of ${esc(nodeCaption(node))}</span>
    <p id="impact-status" class="muted" role="status"></p>
    <div id="impact-results"></div>`;
  const button=impactPanel.querySelector<HTMLButtonElement>('#find-dependents')!;
  const status=impactPanel.querySelector<HTMLElement>('#impact-status')!;
  const results=impactPanel.querySelector<HTMLElement>('#impact-results')!;
  const snapshot=version;
  button.onclick=async()=>{
    impactRequest?.abort();
    const request=impactRequest=new AbortController();
    const live=()=>!request.signal.aborted&&results.isConnected;
    results.replaceChildren();
    status.textContent='Finding dependents in this snapshot…';
    try{
      const impact=await loadImpact(snapshot.id,node.id,request.signal);
      if(!live())return;
      const byId=new Map(snapshot.nodes.map(item=>[item.id,item]));
      if(impact.items.some(item=>!byId.has(item.id)))throw new Error('Dependency response contains objects outside this snapshot.');
      status.textContent=impact.items.length
        ? `Showing ${impact.items.length} of ${impact.total} potential structural dependents within ${impact.maxHops} hops.`
        : `No structural dependents found within ${impact.maxHops} hops in this snapshot.`;
      results.innerHTML=`<p class="muted">Follows recorded incoming logic links. This does not show which objects changed or what caused a change.</p>
        <div class="path">${impact.items.map(item=>`<button type="button" data-node="${esc(item.id)}">
          <i class="dot" style="background:${nodeColor(byId.get(item.id)!)}"></i>${esc(item.label)}
          <span>${esc(item.kind)} · ${item.hops} ${item.hops===1?'hop':'hops'}</span>
        </button>`).join('')}</div>`;
      wire();
    }catch(error){
      if(live())status.textContent=error instanceof Error?error.message:'Dependency lookup unavailable.';
    }
  };
}

function nodeFor(index:number){const ids=['target:hero','target:cta','target:flow-review'];return version.nodes.find(n=>n.id===ids[index]);}
let generation=0;
let projectQuery='';
let projectRequest:AbortController|undefined;
function renderProjectMap(){
  viewer.innerHTML=`<div class="flow-caption">PROJECT MAP / SELECTED SNAPSHOT</div>
    <section class="project-map" aria-label="Project search">
      <form id="project-search">
        <label>Search project objects<input name="q" type="search" value="${esc(projectQuery)}" placeholder="Label, ID, or source"></label>
        <button type="submit">Search</button>
        <button type="button" id="project-logic">Inspect Logic ↗</button>
      </form>
      <p class="muted">Select an object to open it in the Evidence desk. Inspect Logic opens that same object in the 2D map.</p>
      <p id="project-status" role="status"></p>
      <div id="project-results"></div>
    </section>`;
  const form=viewer.querySelector<HTMLFormElement>('#project-search')!;
  const input=form.querySelector<HTMLInputElement>('input')!;
  const status=viewer.querySelector<HTMLParagraphElement>('#project-status')!;
  const results=viewer.querySelector<HTMLDivElement>('#project-results')!;
  const logic=viewer.querySelector<HTMLButtonElement>('#project-logic')!;
  logic.disabled=!selected;
  logic.onclick=inspectLogic;
  const snapshotId=version.id;
  const ids=new Set(version.nodes.map(node=>node.id));
  async function search(query:string){
    projectRequest?.abort();
    const request=projectRequest=new AbortController();
    const live=()=>!request.signal.aborted&&results.isConnected;
    results.replaceChildren();
    status.textContent='Loading project index…';
    try{
      const data=await loadProjectIndex(snapshotId,query,request.signal);
      if(!live())return;
      if(data.items.some(item=>!ids.has(item.id)))throw new Error('Project index contains objects outside the selected snapshot.');
      if(!data.items.length){
        status.textContent=data.query?'No matching objects. Clear the search for an overview.':'No indexed objects in this snapshot.';
        return;
      }
      status.textContent=(data.query?'Search results: ':'Snapshot overview: ')+data.items.length+' of '+data.total+' objects';
      const groups=new Map<string,typeof data.items>();
      for(const item of data.items){
        const group=groups.get(item.kind);
        if(group)group.push(item);
        else groups.set(item.kind,[item]);
      }
      results.innerHTML=Array.from(groups,([kind,items])=>`<section><h3>${esc(kind)}</h3>
        <div class="project-items">${items.map(item=>`<button type="button" data-node="${esc(item.id)}">
          <strong>${esc(nodeCaption(item))}</strong><code>${esc(item.id)}</code>
          ${item.source?`<small>${esc(item.source)}</small>`:''}</button>`).join('')}</div></section>`).join('');
      if(selected)choose(selected);
    }catch(error){
      if(live())status.textContent=error instanceof Error?error.message:'Project index unavailable.';
    }
  }
  form.onsubmit=event=>{
    event.preventDefault();
    projectQuery=input.value;
    void search(projectQuery);
  };
  void search(projectQuery);
}
async function renderView(){if(!bundle)return;projectRequest?.abort();clearImpact();generation++;const gen=generation;updateContext=undefined;viewer.className=mode;document.querySelectorAll('[data-mode]').forEach(b=>b.classList.toggle('active',(b as HTMLElement).dataset.mode===mode));
const targets=version.nodes.filter(n=>n.kind==='target');document.querySelector('#targets')!.innerHTML=version.nodes.map(nodeButton).join('');
const initial=version.nodes.some(node=>node.id===selected)?selected:targets[0]?.id||version.nodes[0]?.id||'';
selected=initial;
document.querySelector('.top-right .badge')!.textContent=previewMode==='assembly-demo'&&version.capture==null
  ?'BUILT-IN SYNTHETIC DEMO':'LOCAL READ-ONLY REVIEW';
renderFinding();
if(mode==='html'){
  if(version.capture!=null){
    renderCapture();
  }else if(canRunAssembly()){
  viewer.innerHTML=assemblyMarkup()+dock;
  wireAssembly();
  }else{
    viewer.innerHTML=genericMarkup(targets)+dock;
  }
  wireCanvasDock();
}
if(mode==='canvas')renderCanvasBoard(targets);
if(mode==='project')renderProjectMap();
if(mode==='flow'){viewer.innerHTML='<div class="flow-caption">MERMAID / stable target anchors</div><div id="diagram" class="diagram"></div>';const diagram=document.querySelector<HTMLDivElement>('#diagram')!;try{const {default:mermaid}=await import('mermaid');if(gen!==generation)return;mermaid.initialize({startOnLoad:false,securityLevel:'strict',theme:'neutral',themeVariables:{primaryColor:'#ffffff',primaryTextColor:'#2c3843',primaryBorderColor:'#7fd8c6',lineColor:'#9db0bf',fontFamily:'system-ui'}});const safeLabel=(s:string)=>s.replace(/["<>\[\]{}]/g,'');const schematic=canRunAssembly()?'\nconfirm["Confirm placement · Demo step"]\nn0 --> n1 --> n2 --> confirm':'';const chart='flowchart TD\n'+targets.map((n,i)=>`n${i}["${safeLabel(n.label)}"]`).join('\n')+schematic;const result=await mermaid.render(`flow${gen}`,chart);if(gen!==generation)return;diagram.innerHTML=result.svg;diagram.querySelectorAll<SVGGElement>('g.node').forEach(el=>{const m=el.id.match(/flowchart-n(\d+)-/);if(m&&targets[+m[1]]){el.dataset.node=targets[+m[1]].id;el.setAttribute('tabindex','0');el.setAttribute('role','button');el.setAttribute('aria-label',targets[+m[1]].label);el.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();choose(el.dataset.node!);}}}});}catch{diagram.innerHTML='<p>Mermaid renderer unavailable. The stable-ID flow remains usable below.</p>'+targets.map(n=>`<button data-node="${esc(n.id)}">${esc(n.label)}<small>${esc(n.id)}</small></button><span>↓</span>`).join('');}}

if(mode==='logic'){
  viewer.innerHTML=`<div class="flow-caption">2D / LOGIC MAP <span>select a node to refocus</span></div>
  <div class="graph-tools"><label>Relationships <select id="graph-filter"><option value="all">All</option><option value="logic">Logic</option><option value="evidence">Development Evidence</option></select></label><span id="graph-scope"></span></div>
  ${canRunAssembly()?'<section id="runtime-observations" class="runtime-observations graph-runtime" aria-label="Runtime observations" aria-live="polite"></section>':''}
  <div id="logic-map"></div><div id="graph-relationships"></div>`;
  renderAssembly();
  const select=document.querySelector<HTMLSelectElement>('#graph-filter')!;
  select.value=filter;
  select.onchange=()=>{
    filter=select.value as GraphFilter;
    renderLogicMap();
    choose(selected);
  };
  renderLogicMap();
}
if(mode==='space'){await renderSpaceView(gen);}
if(gen!==generation)return;
wire();
if(selected)choose(selected);
else {renderFinding();detail.innerHTML='<p>No nodes in this snapshot.</p>';document.querySelector('#count')!.textContent='00';}
}

const layers = ['Surface','Logic & design','Development evidence'];
const currentGraph=()=>neighborhood(version,selected,filter);
function renderRelationships(){
  const {nodes,edges,limited}=currentGraph();
  const byId=new Map(nodes.map(n=>[n.id,n]));
  document.querySelector('#graph-scope')!.textContent=`${nodes.length} nodes · ${edges.length} edges · up to 2 hops${limited?' · limited view':''}`;
  const focusLabel=document.querySelector('#canvas-logic-focus');
  if(focusLabel)focusLabel.textContent=version.nodes.find(n=>n.id===selected)?.label??'—';
  document.querySelector('#graph-relationships')!.innerHTML=`<details class="graph-links" open><summary>Relationship list</summary>${edges.map(e=>`<div class="graph-link"><button data-node="${esc(e.from)}">${esc(nodeCaption(byId.get(e.from)!))}</button><code style="color:${edgeColor(e)}">${esc(e.type)}${isInferredEdge(e)?' · inferred':''} →</code><button data-node="${esc(e.to)}">${esc(nodeCaption(byId.get(e.to)!))}</button></div>`).join('')||'<p class="muted">No connections match this filter for the selected node.</p>'}</details>`;
  wire();
}
function renderLogicMap(){
  const {nodes,edges}=currentGraph();
  const rows=layers.map((_,i)=>nodes.filter(n=>group(n)===i));
  const width=780, height=Math.max(285,80+Math.max(...rows.map(row=>row.length))*66);
  const positions=new Map<string,{x:number;y:number}>();
  rows.forEach((row,i)=>row.forEach((n,j)=>positions.set(n.id,{x:135+i*255,y:78+64*j})));
  const connections=edges.map((e,i)=>{
    const a=positions.get(e.from)!,b=positions.get(e.to)!,color=edgeColor(e),delta=(i%5-2)*5;
    const sameColumn=a.x===b.x;
    const ax=a.x+(sameColumn?87:Math.sign(b.x-a.x)*87),bx=b.x+(sameColumn?87:-Math.sign(b.x-a.x)*87);
    const bend=sameColumn?ax+20+Math.abs(delta):(ax+bx)/2+delta;
    const self=e.from===e.to;
    const ay=a.y+delta+(self?-8:0),by=b.y+delta+(self?8:0);
    const labelY=self?ay-10:(ay+by)/2-4+delta;
    return `<g class="map-edge${isInferredEdge(e)?' inferred':''}"><title>${esc(e.from)} ${esc(e.type)} ${esc(e.to)}${isInferredEdge(e)?' (inferred)':''}</title><path d="M${ax} ${ay} C${bend} ${ay},${bend} ${by},${bx} ${by}" fill="none" stroke="${color}" stroke-opacity="${isInferredEdge(e)?'.4':'.66'}" stroke-width="1.25" ${isInferredEdge(e)?'stroke-dasharray="1.5 2.5"':edgeGroup(e)==='evidence'?'stroke-dasharray="4 3"':''} marker-end="url(#graph-arrow)"/><text class="map-edge-label" x="${bend}" y="${labelY}" text-anchor="middle" fill="${color}">${esc(e.type)}${isInferredEdge(e)?' · inferred':''}</text></g>`;
  }).join('');
  const trunc=(s:string,len:number)=>s.length>len?s.slice(0,len-1)+'…':s;
  const cards=nodes.map(n=>{
    const {x,y}=positions.get(n.id)!;
    const caption=nodeCaption(n);
    return `<g class="map-node" role="button" tabindex="0" data-node="${esc(n.id)}" aria-label="${esc(n.kind)}: ${esc(caption)}" transform="translate(${x-87} ${y-22})"><title>${esc(caption)} · ${esc(n.id)}</title><rect width="174" height="44" rx="6" stroke="${nodeColor(n)}"/><text x="10" y="15" fill="${nodeColor(n)}" class="map-kind">${esc(n.kind)}</text><text x="10" y="32" class="map-title">${esc(trunc(caption,25))}</text></g>`;
  }).join('');
  const mount=document.querySelector('#logic-map')!;
  mount.innerHTML=`<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" aria-label="Classified relationship map" role="group"><defs><marker id="graph-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#94aabd"/></marker></defs>${layers.map((label,i)=>`<rect class="map-column" x="${i*255+15}" y="11" width="240" height="${height-23}" rx="8"/><text class="map-layer" text-anchor="middle" x="${i*255+135}" y="36">${label}</text>`).join('')}${connections}${cards}</svg>`;
  mount.querySelectorAll<SVGGElement>('[data-node]').forEach(el=>{
    el.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();
      (mode==='html'||mode==='canvas')&&viewer.contains(el)?activateCanvas(el.dataset.node):choose(el.dataset.node!);}};
  });
  renderRelationships();

}

function spaceDiff(){
  const other=spaceCompare?bundle.versions.find(v=>v.id===spaceCompare&&v.id!==version.id):undefined;
  if(!other)return null;
  const d=diffVersions(other,version);
  const visible=new Set(currentGraph().nodes.map(n=>n.id));
  const addedEdges=d.addedEdges.filter(e=>filter==='all'||edgeGroup(e)===filter);
  const addedPaths=new Set(addedEdges.map(e=>`${e.from}→${e.to}→${e.type}`));
  // A link whose only change is the inferred flag appears as added+removed on
  // the same path; keep the new-state link and drop the overlapping old one.
  const removedEdges=d.removedEdges.filter(e=>(filter==='all'||edgeGroup(e)===filter)&&!addedPaths.has(`${e.from}→${e.to}→${e.type}`));
  const flippedEdges=addedEdges.filter(a=>d.removedEdges.some(r=>r.from===a.from&&r.to===a.to&&r.type===a.type));
  const contextIds=new Set([...removedEdges,...addedEdges].flatMap(e=>[e.from,e.to]));
  const ghostIds=new Set(d.removed.filter(id=>!visible.has(id)));
  const context=new Set([...contextIds].filter(id=>!visible.has(id)&&!ghostIds.has(id)));
  return {other,d,addedEdges,removedEdges,flippedEdges,diff:{added:new Set(d.added),removed:new Set(d.removed),changed:new Set(d.changed),addedEdges,removedEdges,ghosts:other.nodes.filter(n=>ghostIds.has(n.id)),context:version.nodes.filter(n=>context.has(n.id))}};
}

function spaceOptions():SpaceOptions{
  const {nodes,edges}=currentGraph();
  return {nodes,edges,selected,diff:spaceDiff()?.diff??null,onSelect:id=>activateCanvas(id)};
}

function updateTourButton(){
  const btn=viewer.querySelector<HTMLButtonElement>('#space-tour');if(!btn)return;
  const s=spaceDiff();
  const count=s?s.d.added.length+s.d.removed.length+s.d.changed.length+s.addedEdges.length+s.removedEdges.length:0;
  btn.hidden=!count;
  btn.textContent=`Walk through ${count} change${count===1?'':'s'}`;
  syncProtoTop();
}
function syncProtoTop(){
  const hud=viewer.querySelector<HTMLElement>('.space-hud'),proto=viewer.querySelector<HTMLElement>('.space-proto');
  if(hud&&proto){
    const top=hud.offsetTop+hud.offsetHeight+10;
    proto.style.top=`${top}px`;
    proto.style.maxHeight=`calc(100% - ${top+70}px)`;
  }
}
function renderTourStep(dir:number){
  tourIndex=Math.min(tourSteps.length-1,Math.max(0,tourIndex+dir));
  const step=tourSteps[tourIndex];if(!step)return;
  const bar=viewer.querySelector<HTMLElement>('#space-tour-bar')!;
  bar.hidden=false;
  bar.innerHTML=`<span>${tourIndex+1}/${tourSteps.length} · <b>${esc(step.title)}</b> — ${esc(step.detail)}</span>
    <button type="button" data-tour="prev" ${tourIndex===0?'disabled':''}>← Prev</button>
    <button type="button" data-tour="next" ${tourIndex===tourSteps.length-1?'disabled':''}>Next →</button>
    <button type="button" data-tour="close">End</button>`;
  bar.querySelectorAll<HTMLButtonElement>('[data-tour]').forEach(b=>b.onclick=()=>{
    if(b.dataset.tour==='close'){bar.hidden=true;tourIndex=-1;tourSteps=[];return;}
    renderTourStep(b.dataset.tour==='next'?1:-1);
  });
  if(version.nodes.some(n=>n.id===step.id))choose(step.id);
  spaceHandle?.flyTo(step.id);
}
function startTour(){
  const s=spaceDiff();if(!s)return;
  const {other,d}=s;
  const cap=(id:string)=>nodeCaption(version.nodes.find(n=>n.id===id)??other.nodes.find(n=>n.id===id)??{label:id});
  const link=(e:Edge)=>`${cap(e.from)} → ${cap(e.to)} · ${e.type}${isInferredEdge(e)?' · inferred':''}`;
  const anchor=(e:Edge)=>e.from;
  tourSteps=[
    ...d.added.map(id=>({id,title:'Added',detail:`${cap(id)} is new in ${version.label}.`})),
    ...d.changed.map(id=>({id,title:'Changed',detail:`${cap(id)} differs from ${other.label}.`})),
    ...d.removed.map(id=>({id,title:'Removed',detail:`${cap(id)} existed in ${other.label} only.`})),
    ...s.addedEdges.filter(e=>!s.flippedEdges.includes(e)).map(e=>({id:anchor(e),title:'New link',detail:`${link(e)} is new in ${version.label}.`})),
    ...s.removedEdges.map(e=>({id:anchor(e),title:'Removed link',detail:`${link(e)} existed in ${other.label} only.`})),
    ...s.flippedEdges.map(e=>({id:anchor(e),title:'Inference changed',detail:`${link(e)} — ${isInferredEdge(e)?`confirmed in ${other.label}`:`inferred in ${other.label}`}.`})),
  ];
  tourIndex=-1;
  renderTourStep(1);
}

async function renderSpaceView(gen:number){
  tourIndex=-1;tourSteps=[];protoObserver?.disconnect();protoObserver=undefined;
  const others=bundle.versions.filter(v=>v.id!==version.id);
  if(!others.some(v=>v.id===spaceCompare))spaceCompare='';
  const targets=version.nodes.filter(n=>n.kind==='target');
  viewer.innerHTML=`<div class="space-shell">
    <div id="space-scene"></div>
    <div class="space-hud">
      <label>Relationships <select id="graph-filter"><option value="all">All</option><option value="logic">Logic</option><option value="evidence">Development Evidence</option></select></label>
      <span id="graph-scope"></span>
      ${others.length?`<label>Compare with <select id="space-compare"><option value="">Off</option>${others.map(v=>`<option value="${esc(v.id)}">${esc(v.label)}</option>`).join('')}</select></label>`:''}
      <button type="button" id="space-tour" hidden></button>
    </div>
    <section class="space-proto" aria-label="Mapped product prototype">
      <header class="canvas-frame-head"><span>PRODUCT PROTOTYPE</span><b>${esc(version.label)}</b><button type="button" id="space-proto-toggle" aria-label="Collapse prototype">–</button></header>
      <div class="space-proto-body"></div>
    </section>
    <div id="graph-relationships"></div>
    <div id="space-tour-bar" role="status" hidden></div>
    ${dock}
  </div>`;
  const filterSelect=viewer.querySelector<HTMLSelectElement>('#graph-filter')!;
  filterSelect.value=filter;
  filterSelect.onchange=()=>{
    filter=filterSelect.value as GraphFilter;
    tourIndex=-1;tourSteps=[];viewer.querySelector<HTMLElement>('#space-tour-bar')!.hidden=true;
    spaceHandle?.update(spaceOptions());
    updateTourButton();
    renderRelationships();
    choose(selected);
  };
  const compare=viewer.querySelector<HTMLSelectElement>('#space-compare');
  if(compare){
    compare.value=spaceCompare;
    compare.onchange=()=>{spaceCompare=compare.value;tourIndex=-1;tourSteps=[];viewer.querySelector<HTMLElement>('#space-tour-bar')!.hidden=true;spaceHandle?.update(spaceOptions());updateTourButton();renderRelationships();};
  }
  const body=viewer.querySelector<HTMLElement>('.space-proto-body')!;
  if(version.capture!=null)renderCapture(body,false);
  else if(canRunAssembly()){body.innerHTML=assemblyMarkup();wireAssembly();}
  else body.innerHTML=genericMarkup(targets);
  viewer.querySelector<HTMLButtonElement>('#space-proto-toggle')!.onclick=()=>{
    const proto=viewer.querySelector<HTMLElement>('.space-proto')!;
    const collapsed=proto.classList.toggle('collapsed');
    viewer.querySelector<HTMLButtonElement>('#space-proto-toggle')!.textContent=collapsed?'+':'–';
  };
  viewer.querySelector<HTMLButtonElement>('#space-tour')!.onclick=startTour;
  updateTourButton();
  renderRelationships();
  wireCanvasDock();
  wire();
  const mount=viewer.querySelector<HTMLElement>('#space-scene')!;
  try{
    const hud=viewer.querySelector<HTMLElement>('.space-hud');
    if(hud)protoObserver=new ResizeObserver(syncProtoTop),protoObserver.observe(hud);
    const handle=await createSpace(mount,spaceOptions());
    if(gen!==generation){handle.dispose();return;}
    spaceHandle=handle;
    updateContext=()=>{spaceHandle?.update(spaceOptions());if(selected)spaceHandle?.flyTo(selected);};
    updateContext();
  }catch{
    if(gen===generation)mount.innerHTML='<div class="empty">3D rendering is unavailable in this browser. The relationship list and prototype overlay remain usable.</div>';
  }
}

const disposeSpace=()=>{spaceHandle?.dispose();spaceHandle=undefined;protoObserver?.disconnect();protoObserver=undefined;};
document.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach(b=>b.onclick=()=>{disposeSpace();mode=b.dataset.mode!;void renderView();});
document.querySelector<HTMLSelectElement>('#version')!.onchange=e=>{if(!bundle)return;disposeSpace();version=bundle.versions.find(v=>v.id===(e.target as HTMLSelectElement).value)!;if(!version.nodes.some(n=>n.id===selected))selected=version.nodes.find(n=>n.kind==='target')?.id||'';void renderView();};
async function init(){
  try{
    const response=await fetch('/api/bundle',{headers:{Accept:'application/json'}});
    if(!response.ok)throw new Error(`HTTP ${response.status}`);
    const loaded:Bundle=await response.json();
    if(loaded?.schemaVersion!==1||!Array.isArray(loaded.versions)||!loaded.versions.length)throw new Error('Expected schemaVersion 1 with nonempty versions');
    bundle=loaded;
    previewMode=response.headers.get('X-Preview-Mode');
    version=bundle.versions.find(v=>v.id==='v2')??bundle.versions[0];
    const select=document.querySelector<HTMLSelectElement>('#version')!;
    select.innerHTML=bundle.versions.map(v=>`<option value="${esc(v.id)}">${esc(v.label)}</option>`).join('');
    select.value=version.id;
    await renderView();
  }catch(e){
    viewer.innerHTML=`<div class="empty"><h2>Bundle could not be loaded</h2><p>${esc(String(e))}</p><p>Check the local bundle server and reload. No synthetic evidence has been substituted.</p></div>`;
    detail.textContent='No data loaded.';
  }
}
void init();
