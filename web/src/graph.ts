export type CodeLink = {path:string;symbol:string;language?:string;revision?:string};
export type Confirmation = {state:'confirmed'|'unresolved'|'stale';note?:string;sinceVersion?:string};
export type Check = {revision:string;method:string;expected:string;observed:string};
export type Node = {id:string;label:string;kind:string;contextLabel?:string;description?:string;status?:string;content?:string;source?:string;pluginData?:Record<string,string>;codeLinks?:CodeLink[];check?:Check};
export type Edge = {from:string;to:string;type:string;inferred?:boolean;confirmation?:Confirmation;note?:string};
export type Version = {id:string;label:string;nodes:Node[];edges:Edge[]};
export type GraphFilter = 'all'|'logic'|'evidence';

export function displayContextLabel(value:unknown):string|undefined{
  if(typeof value!=='string'||/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(value))return;
  const trimmed=value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu,'');
  if(trimmed&&[...trimmed].length<=120)return trimmed;
}
export function nodeCaption(node:Pick<Node,'label'|'contextLabel'>):string{
  const context=displayContextLabel(node.contextLabel);
  return context?`${node.label} · ${context}`:node.label;
}

const logic = new Set(['dependsOn','readsFrom','calls']);
const provenance = new Set(['supportedBy','derivedFrom','affects','documentedBy','recordedIn','performedBy']);
export const isRecord = (node:Node) => ['evidence','session','agent','action'].includes(node.kind);
export const edgeGroup = (edge:Edge) => logic.has(edge.type) ? 'logic' : provenance.has(edge.type) ? 'evidence' : 'other';
export const group = (node:Node) => isRecord(node) ? 2 : ['target','component'].includes(node.kind) ? 0 : 1;
export const nodeColor = (node:Node) => node.status === 'missing' ? '#ea786f' : ({
  target:'#c4a15a', decision:'#8aa0b5', component:'#9bb8a4', service:'#7f9a8c', data:'#b7a48a',
  evidence:'#e0a15a', session:'#d7c4a2', agent:'#c4957a', action:'#d08a62',
} as Record<string,string>)[node.kind] ?? '#9cafbf';
export const edgeColor = (edge:Edge) => edgeGroup(edge) === 'logic' ? '#8faf98' : edgeGroup(edge) === 'evidence' ? '#d4b483' : '#a89880';
export const isInferredEdge = (edge:Edge) => edge.inferred === true;
// Lifecycle of a link. `inferred` marks the link's origin (importer-asserted);
// `confirmation` is the review state set later and overrides it.
export const edgeState = (edge:Edge):'confirmed'|'unresolved'|'stale'|'inferred'|'declared' =>
  edge.confirmation ? edge.confirmation.state : isInferredEdge(edge) ? 'inferred' : 'declared';
export const isUnconfirmedEdge = (edge:Edge) => edgeState(edge) !== 'confirmed' && edgeState(edge) !== 'declared';
export const edgeStateLabel = (edge:Edge) => { const state = edgeState(edge); return state === 'declared' ? '' : ` · ${state}`; };

// A usable source locator — the same rule the Rust index and path query
// apply: a bounded single-line `source` label or at least one codeLinks
// entry. An empty string or non-string source does not count.
export function sourceLabel(node:Pick<Node,'source'>):string|undefined{
  const value=node.source;
  if(typeof value!=='string'||/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(value))return;
  const trimmed=value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu,'');
  if(trimmed&&[...trimmed].length<=256)return trimmed;
}
export const hasLocator=(node:Pick<Node,'source'|'codeLinks'>)=>sourceLabel(node)!==undefined||!!node.codeLinks?.length;

// Hover text for a recorded locator. It names only what the bundle already
// stores. It does not open a file and it is not a confirmed call.
export function anchorHint(node:Pick<Node,'source'|'codeLinks'>):string{
  const links=(node.codeLinks??[]).filter(link=>link.path.trim()&&link.symbol.trim()).slice(0,3);
  if(links.length){
    const shown=links.map(link=>`${link.path} :: ${link.symbol}`).join('; ');
    const extra=(node.codeLinks?.length??0)-links.length;
    return `Recorded anchor, not a confirmed call: ${shown}${extra>0?` (+${extra} more)`:''}`;
  }
  const source=sourceLabel(node);
  if(source)return `Recorded source label, not a confirmed call: ${source}`;
  return 'No source anchor recorded';
}

// Key order in an adapter's pluginData/codeLinks is not meaningful — compare
// canonically so a reorder alone is not a change.
const stableJson=(v:unknown):string=>{
  if(Array.isArray(v))return `[${[...new Set(v.map(stableJson))].sort().join(',')}]`;
  if(v&&typeof v==='object')return `{${Object.entries(v as Record<string,unknown>).sort(([a],[b])=>a.localeCompare(b)).map(([k,x])=>JSON.stringify(k)+':'+stableJson(x)).join(',')}}`;
  return JSON.stringify(v);
};

// An omitted channel and an explicitly empty one carry the same
// meaning — normalize both before comparing so exporters that emit
// `codeLinks: []` or `pluginData: {}` do not manufacture diffs.
const channelValue=(v:unknown):unknown=>
  v&&typeof v==='object'&&!Object.keys(v).length?null:v??null;

export type VersionDiff = {added:string[];removed:string[];changed:string[];addedEdges:Edge[];removedEdges:Edge[];stateChangedEdges:{before:Edge;after:Edge}[]};

type NodeDiff = {added:string[];removed:string[];changed:string[]};
type EdgeDiff = {addedEdges:Edge[];removedEdges:Edge[];stateChangedEdges:{before:Edge;after:Edge}[]};

// A node counts as changed when any recorded field differs; channel
// fields compare canonically so key order alone is not a change.
const nodeChanged=(a:Node,b:Node):boolean=>
  a.label!==b.label||a.kind!==b.kind||a.status!==b.status
  ||(a.description??'')!==(b.description??'')
  ||(a.content??'')!==(b.content??'')||(a.source??'')!==(b.source??'')
  ||stableJson(channelValue(a.pluginData))!==stableJson(channelValue(b.pluginData))
  ||stableJson(channelValue(a.codeLinks))!==stableJson(channelValue(b.codeLinks))
  ||stableJson(a.check??null)!==stableJson(b.check??null)
  ||displayContextLabel(a.contextLabel)!==displayContextLabel(b.contextLabel);

function diffNodes(from:Version,to:Version):NodeDiff{
  const before=new Map(from.nodes.map(n=>[n.id,n])),after=new Map(to.nodes.map(n=>[n.id,n]));
  return {
    added:[...after.keys()].filter(id=>!before.has(id)),
    removed:[...before.keys()].filter(id=>!after.has(id)),
    changed:[...after.keys()].filter(id=>{
      const a=before.get(id);return !!a&&nodeChanged(a,after.get(id)!);
    }),
  };
}

// Edge identity is the structured (from,to,type) triple — a joined
// string collides when an ID contains the separator. Within one
// identity, pair same-state links first; the leftovers pair up as
// state changes, and any remainder is a genuine add or remove.
function diffEdges(from:Version,to:Version,after:Set<string>,before:Set<string>):EdgeDiff{
  const edgeId=(e:Edge)=>JSON.stringify([e.from,e.to,e.type]);
  const groupBy=(edges:Edge[])=>{
    const m=new Map<string,Edge[]>();
    for(const e of edges){const k=edgeId(e);const g=m.get(k);g?g.push(e):m.set(k,[e]);}
    return m;
  };
  const beforeEdges=groupBy(from.edges),afterEdges=groupBy(to.edges);
  const linksAdded:Edge[]=[],linksRemoved:Edge[]=[],stateChangedEdges:{before:Edge;after:Edge}[]=[];
  for(const [key,group] of afterEdges){
    const pending=[...(beforeEdges.get(key)??[])];
    const unmatched:Edge[]=[];
    for(const edge of group){
      const i=pending.findIndex(b=>edgeState(b)===edgeState(edge));
      if(i>=0)pending.splice(i,1);else unmatched.push(edge);
    }
    const pairs=Math.min(unmatched.length,pending.length);
    for(let i=0;i<pairs;i++)stateChangedEdges.push({before:pending[i]!,after:unmatched[i]!});
    linksAdded.push(...unmatched.slice(pairs));
    linksRemoved.push(...pending.slice(pairs));
  }
  for(const [key,group] of beforeEdges){
    if(!afterEdges.has(key))linksRemoved.push(...group);
  }
  return {
    addedEdges:linksAdded.filter(e=>after.has(e.from)&&after.has(e.to)),
    removedEdges:linksRemoved.filter(e=>before.has(e.from)&&before.has(e.to)),
    stateChangedEdges:stateChangedEdges.filter(p=>after.has(p.after.from)&&after.has(p.after.to)),
  };
}

export function diffVersions(from:Version,to:Version):VersionDiff{
  const nodes=diffNodes(from,to);
  const edges=diffEdges(from,to,new Set(to.nodes.map(n=>n.id)),new Set(from.nodes.map(n=>n.id)));
  return {...nodes,...edges};
}

// Returns each reached node with its hop distance — the candidates
// helper needs the depth to apply the same hop bound as impact.
export function trace(edges:Edge[], id:string, filter:'logic'|'evidence', reverse=false, maxDepth=3) {
  const seen = new Map([[id,0]]);
  let frontier = [id];
  for(let depth=0;depth<maxDepth && frontier.length;depth++){
    const next:string[] = [];
    const layer=new Set(frontier);
    for(const e of edges){
      if(edgeGroup(e)!==filter || isUnconfirmedEdge(e))continue;
      // The affects relation is stored evidence → target, unlike the other provenance relations.
      const invert=reverse !== (e.type==='affects');
      const [from,to]=invert?[e.to,e.from]:[e.from,e.to];
      if(layer.has(from) && !seen.has(to)){seen.set(to,depth+1);next.push(to);}
    }
    frontier=next;
  }
  return seen;
}

// Nodes one unconfirmed link away from a traced set — candidates, kept
// separate from the traversal result and never traversed past. The
// unconfirmed hop counts toward the same bound the Rust impact
// analysis applies, so a candidate beyond `maxHops` is not listed.
export function candidates(edges:Edge[], seen:Map<string,number>, filter:'logic'|'evidence', reverse=false, maxHops=3){
  const out=new Set<string>();
  for(const e of edges){
    if(edgeGroup(e)!==filter||!isUnconfirmedEdge(e))continue;
    const invert=reverse!==(e.type==='affects');
    const [from,to]=invert?[e.to,e.from]:[e.from,e.to];
    const hops=seen.get(from);
    if(hops!==undefined&&!seen.has(to)&&hops+1<=maxHops)out.add(to);
  }
  return out;
}

export function neighborhood(version:Version, id:string, filter:GraphFilter, maxDepth=2, maxNodes=15, maxEdges=24) {
  const known = new Map(version.nodes.map(node => [node.id,node]));
  const edges = version.edges.filter(edge => known.has(edge.from) && known.has(edge.to) && (filter === 'all' || edgeGroup(edge) === filter));
  const seen = new Set(known.has(id) ? [id] : []);
  let frontier = [...seen];
  for(let depth=0;depth<maxDepth && frontier.length && seen.size<maxNodes;depth++){
    const layer = new Set(frontier);
    const next:string[] = [];
    for(const edge of edges){
      const adjacent = layer.has(edge.from) ? edge.to : layer.has(edge.to) ? edge.from : undefined;
      if(adjacent && !seen.has(adjacent)){seen.add(adjacent);next.push(adjacent);}
      if(seen.size>=maxNodes)break;
    }
    frontier=next;
  }
  const nodes = [...seen].map(key=>known.get(key)!);
  const connected = edges.filter(edge=>seen.has(edge.from)&&seen.has(edge.to));
  return {nodes, edges:connected.slice(0,maxEdges), limited: (seen.size<known.size && edges.some(edge=>seen.has(edge.from)!==seen.has(edge.to)))||connected.length>maxEdges};
}
